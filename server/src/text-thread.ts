import * as core from '@florin/core';
import { setTimeout as wait } from 'node:timers/promises';
import type { Inbound } from './spectrum';
import type { ReplyRequest } from './jobs';

type Bubble = {
  id: string;
  seq: number;
  body: string;
  direction: 'in' | 'out';
  kind: string | null;
  turn_id: string | null;
  reply_to: string | null;
  external_id: string;
  created_at: Date;
  source_transaction_id?: string;
  proposal_id?: string;
  details?: unknown;
};

export const interrupt = (text: string) =>
  /^(?:wait|hold (?:on|off|up)|cancel|never ?mind|stop|don['’]?t|do not|actually|except|exclude|skip|leave out)\b/i.test(text.trim());

/** Store each bubble before queuing anything. A burst shares its first provider id. A reply to a
 * different message, an attachment, and a command are always boundaries. Lock just for assignment. */
export async function recordBubble(db: core.Db, link: core.MessagingLink, message: Inbound, burstMs: number) {
  const kind = message.multipleFiles ? 'album' : message.media ? 'media' : 'text';
  return db.tx(async (tx) => {
    await tx.query('select id from messaging_links where id=$1 for update', [link.id]);
    // Keep a continuous stream bounded, even if every gap is shorter than the quiet interval.
    const recent =
      burstMs && kind === 'text'
        ? await tx.query<Pick<Bubble, 'direction' | 'kind' | 'turn_id' | 'reply_to'> & { fresh: boolean }>(
            `select direction,kind,turn_id,reply_to,created_at > clock_timestamp() - $2::int * interval '1 millisecond' as fresh
       from messages where link_id=$1 order by seq desc limit 8`,
            [link.id, burstMs],
          )
        : [];
    const last = recent[0];
    const joins =
      last?.fresh &&
      last.direction === 'in' &&
      last.kind === 'text' &&
      last.turn_id &&
      last.reply_to === (message.replyTo ?? null) &&
      recent[7]?.turn_id !== last.turn_id;
    const turnId = joins ? last.turn_id! : message.id;
    await core.recordMessage(tx, link, 'in', message.text.trim(), { externalId: message.id, replyTo: message.replyTo, kind, turnId });
    return turnId;
  });
}

export interface Turn {
  first: Bubble;
  last: Bubble;
  text: string;
  id: string;
  /** Only one explicit typed instruction can confer authority. */
  instruction: string;
}

/** Every bubble gets a durable job, but only the tail of a burst may answer. Re-read after
 * the quiet window, so a job arriving during a deploy makes the same choice as a live one. */
export async function readTurn(db: core.Db, request: ReplyRequest, burstMs: number): Promise<Turn | undefined> {
  const read = () =>
    db.query<Bubble & { age_ms: number }>(
      `select m.*, extract(epoch from clock_timestamp()-m.created_at)*1000 as age_ms
     from messages q join messages m on m.link_id=q.link_id and m.direction='in'
       and (m.id=q.id or m.turn_id=q.turn_id)
     where q.link_id=$1 and q.external_id=$2 and q.direction='in' order by m.seq`,
      [request.linkId, request.messageId],
    );
  let rows = await read();
  const tail = rows.at(-1);
  if (!tail || tail.external_id !== request.messageId || tail.kind === 'command') return;
  const left = Math.ceil(burstMs - tail.age_ms);
  if (left > 0 && tail.kind === 'text') {
    await wait(Math.min(left, burstMs));
    rows = await read();
  }
  const last = rows.at(-1);
  if (!last || last.external_id !== request.messageId) return;
  return {
    first: rows[0]!,
    last,
    id: last.turn_id ?? last.external_id,
    text: rows.map((m) => m.body).join('\n'),
    instruction: rows.length === 1 && last.kind === 'text' ? last.body : '',
  };
}

export async function interrupted(db: core.Db, link: core.MessagingLink, turn: Turn, anyNewer = false) {
  const later = await db.query<{ body: string }>(
    `select body from messages where link_id=$1 and seq>$2 and direction='in' order by seq desc limit 25`,
    [link.id, turn.last.seq],
  );
  return anyNewer ? later.length > 0 : later.some((m) => interrupt(m.body));
}

const describe = (m: Bubble) => {
  const refs = [
    m.source_transaction_id && `transaction ${m.source_transaction_id}`,
    m.proposal_id && `proposal ${m.proposal_id}`,
    m.details && JSON.stringify(m.details).slice(0, 1400),
  ].filter(Boolean);
  return `${m.direction === 'in' ? 'Them' : 'You'}: ${m.body.slice(0, 1800)}${refs.length ? ` [${refs.join(' ')}]` : ''}`;
};

/** Quotes are resolved against our own record of that exact link. Never use provider-supplied
 * quoted text or import an earlier company's conversation after a phone is relinked. */
export async function threadBefore(db: core.Db, link: core.MessagingLink, turn: Turn) {
  const earlier = await db.query<Bubble>(
    `select * from messages m where link_id=$1 and (seq < $2 or (direction='out' and
        ((kind='answer' and exists (select 1 from messages q where q.link_id=m.link_id and q.turn_id=m.turn_id and q.direction='in' and q.seq<$2))
          or (kind is null and proposal_id is null and source_transaction_id is null)) and turn_id is distinct from $3))
      and coalesce(kind,'') not in ('command','progress','attachment') and body <> '[contact card]'
      order by seq desc limit 24`,
    [link.id, turn.first.seq, turn.id],
  );
  const context = earlier.length ? ['Earlier in this text thread (oldest first):', ...earlier.reverse().map(describe)] : [];
  let subject = earlier.at(-1);
  if (turn.last.reply_to) {
    const target = await db.query<Bubble>(
      `select m.* from messages q join messages m on m.link_id=q.link_id and (m.id=q.id or m.turn_id=q.turn_id)
       where q.link_id=$1 and q.external_id=$2 and q.seq<$3 and m.seq<$3 and coalesce(m.kind,'') <> 'command'
       order by m.seq desc limit 10`,
      [link.id, turn.last.reply_to, turn.first.seq],
    );
    if (!target.length) return { missing: true, context: '' };
    subject = target.find((m) => m.external_id === turn.last.reply_to);
    context.push(
      'They replied directly to this earlier exchange. Use it as the subject of the new question:',
      ...target.reverse().map(describe),
    );
  }
  return {
    missing: false,
    context: context.join('\n'),
    subject: subject?.kind,
    awaitingAnswer: subject && (subject.direction === 'in' || subject.seq >= turn.first.seq),
    reviewIds: subject?.kind === 'review' ? (subject.details as { review: { ids: string[] } }).review.ids : undefined,
  };
}

/** Keep the tool's query, not old numbers or whole pages of bank data. */
export function rememberQuery(queries: string[], name: string, input: Record<string, unknown>) {
  if (
    !/^(?:spending_breakdown|search_transactions|list_review_queue|list_proposals|run_report|get_cash_summary|build_chart|link_to_page|get_chart_image)$/.test(
      name,
    )
  )
    return;
  const filter = Object.fromEntries(
    Object.entries(input).filter(([k]) =>
      /^(?:source|report|name|type|page|chart_id|transaction_id|proposal_id|change_set|from|to|as_of|period|month|direction|account_id|source_account_id|text|text_any|merchant|category|exclude_\w+|status|min_amount|max_amount)$/.test(
        k,
      ),
    ),
  );
  const query = `${name} ${JSON.stringify(filter).slice(0, 350)}`;
  if (!queries.includes(query)) queries.push(query);
  if (queries.length > 4) queries.shift();
}
