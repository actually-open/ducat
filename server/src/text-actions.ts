import * as core from '@florin/core';
import { z } from 'zod';
import { interrupted, type Turn } from './text-thread';

export async function assertCurrent(ctx: core.Ctx, link: core.MessagingLink, turn: Turn) {
  if (!(await core.findLink(ctx.db, link.id)) || (await interrupted(ctx.db, link, turn, true))) {
    core.fail('conflict', 'A newer instruction arrived. Stop here without changing anything else. Ask for fresh confirmation.');
  }
  const role = await core.membership(ctx.db, link.userId, link.companyId);
  if (!role || role === 'viewer') core.fail('forbidden', 'You no longer have permission to make this change.');
}

/** The undo record commits with the work. Re-running an interrupted step returns its original
 * answer. Mixed actions (a rule plus a batch, a transfer or a recategorization) block undo. */
export function trackAction(tool: core.ToolDef<any>, link: core.MessagingLink, turn: Turn): core.ToolDef<any> {
  return {
    ...tool,
    run: async (ctx, input, env) => {
      core.requirePost(ctx);
      if (tool.name === 'fix_books_by_text') {
        await assertCurrent(ctx, link, turn);
        const result = await tool.run(ctx, input, env);
        await ctx.db.query(`insert into message_actions(message_id,call_id) values($1,'fix') on conflict do nothing`, [turn.last.id]);
        return result;
      }
      return ctx.db.tx(async (tx) => {
        const call = env.callId ?? tool.name;
        await tx.query('select id from messages where id=$1 for update', [turn.last.id]);
        const [done] = await tx.query<{ result: unknown }>('select result from message_actions where message_id=$1 and call_id=$2', [
          turn.last.id,
          call,
        ]);
        if (done) return done.result;
        const entries: string[] = [];
        let reversible = !input.create_rule && !/^(?:create_rule|reject_)/.test(tool.name);
        const user = {
          ...ctx,
          db: tx,
          onEntryPosted(id: string, source: string) {
            if (source !== 'bank') reversible = false;
            entries.push(id);
          },
        };
        await assertCurrent(user, link, turn);
        const result = await tool.run(user, input, env);
        // A partial set of entry ids is insufficient to undo a mixed batch.
        const count = (result as { approved?: number; posted?: number }).approved ?? (result as { posted?: number }).posted;
        if (typeof count === 'number' && count !== entries.length) reversible = false;
        if (typeof count === 'number' && !count && !input.create_rule) return result;
        await assertCurrent(user, link, turn);
        await tx.query('insert into message_actions(message_id,call_id,entry_ids,result) values($1,$2,$3,$4::jsonb)', [
          turn.last.id,
          call,
          reversible && entries.length ? entries : null,
          JSON.stringify(result),
        ]);
        return result;
      });
    },
  };
}

export const wantsUndo = (text: string) => /^undo(?: (?:that|it|last|the last (?:change|batch)))?[.!]*$/i.test(text.trim());

export async function undoLast(ctx: core.Ctx, link: core.MessagingLink, turn: Turn) {
  core.requirePost(ctx);
  return ctx.db.tx(async (tx) => {
    const user = { ...ctx, db: tx };
    await assertCurrent(user, link, turn);
    const rows = await tx.query<{
      entry_ids: string[] | null;
      undone_at: Date | null;
      message_id: string;
      call_id: string;
      turn_id: string;
    }>(
      `select a.*, m.turn_id from message_actions a join messages m on m.id=a.message_id
       where m.id=(select q.id from messages q where q.link_id=$1 and q.company_id=$2 and q.seq<$3
          and exists(select 1 from message_actions x where x.message_id=q.id) order by q.seq desc limit 1)
       for update of a`,
      [link.id, ctx.companyId, turn.first.seq],
    );
    if (!rows.length) return { text: 'There’s no recent categorization in this conversation to undo.' };
    if (rows.some((r) => r.undone_at)) return { text: 'That change has already been undone.' };
    if (rows.some((r) => !r.entry_ids?.length)) return { text: 'I can’t safely undo the last change by text. Please review it in Ducat.' };
    if (turn.last.reply_to) {
      const [match] = await tx.query('select 1 from messages where link_id=$1 and external_id=$2 and turn_id=$3', [
        link.id,
        turn.last.reply_to,
        rows[0]!.turn_id,
      ]);
      if (!match) return { text: 'That isn’t the latest change in this conversation. Nothing changed.' };
    }
    const entries = rows.flatMap((r) => r.entry_ids!);
    const current = await tx.query(
      `select t.id from source_transactions t join journal_entries e on e.company_id=t.company_id and e.id=t.entry_id
       where t.company_id=$1 and t.entry_id=any($2::uuid[]) and t.id=e.source_id and e.source_type='bank'
       and e.actor_id=$3 and e.channel=$4 order by t.id for update of t`,
      [ctx.companyId, entries, link.userId, ctx.actor.channel],
    );
    if (current.length !== entries.length)
      return { text: 'One of those transactions has changed since then. I left the entire batch alone.' };
    for (const id of entries) await core.reverseEntryIn(user, tx, id, { memo: 'Undo categorization by text' });
    await assertCurrent(user, link, turn);
    await tx.query('update message_actions set undone_at=now() where message_id=$1', [rows[0]!.message_id]);
    return {
      text: `Reopened ${entries.length} transaction${entries.length === 1 ? '' : 's'} for review.${rows[0]!.call_id === 'receipt' ? ' The receipt is still attached.' : ''}`,
      done: true,
    };
  });
}

/** Aggregate all matching charges, not just the first page, and return ids for one-off follow-ups. */
export const spendingBreakdown: core.ToolDef<any> = {
  name: 'spending_breakdown',
  title: 'Compare spending',
  description:
    'Settled outflows in the company currency, excluding transfers. Use for spend questions with exclusions. Run again per comparison period, preserving the filters. Category exclusions use posted categories, merchant exclusions match bank text. Use exclude_transactions for a specific one-off charge.',
  scope: 'read',
  input: {
    from: z.string().date(),
    to: z.string().date(),
    source_account_id: z.string().uuid().optional(),
    merchant: z.string().trim().min(1).max(80).optional(),
    exclude_merchants: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    exclude_categories: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    exclude_transactions: z.array(z.string().uuid()).max(100).optional(),
  },
  async run(ctx, input) {
    core.requireRead(ctx);
    const currency = (await core.getCompany(ctx)).baseCurrency;
    const [result] = await ctx.db.query<{ total: number; count: number; unposted: number; vendors: unknown; charges: unknown }>(
      `with charges as (
        select t.id,t.posted_date,coalesce(nullif(t.merchant_name,''), t.description) as merchant, -t.amount as amount,t.status
        from source_transactions t where t.company_id=$1 and t.posted_date between $2 and $3
          and t.currency=$4 and t.amount<0 and not t.pending and t.status not in ('pending','excluded')
          and ($5::uuid is null or t.source_account_id=$5) and not(t.id=any($6::uuid[]))
          and strpos(lower(concat_ws(' ',t.merchant_name,t.description)),lower($7))>0
          and not exists(select 1 from unnest($8::text[]) as w where strpos(lower(concat_ws(' ',t.merchant_name,t.description)),lower(w))>0)
          and not exists(select 1 from source_transactions other where other.company_id=t.company_id and other.entry_id=t.entry_id and other.id<>t.id)
          and not exists(select 1 from entry_lines l join accounts a on a.id=l.account_id and a.company_id=l.company_id, unnest($9::text[]) w
            where l.company_id=t.company_id and l.entry_id=t.entry_id and l.debit>0 and strpos(lower(a.name),lower(w))>0)
       ) select coalesce(sum(amount),0) as total,count(*) as count,count(*) filter(where status<>'posted') as unposted,
         (select json_agg(v) from (select merchant, (sum(amount)/100.0)::numeric(22,2)::text as amount from charges group by merchant order by sum(amount) desc limit 15) v) vendors,
         (select json_agg(c) from (select id,posted_date,merchant,(amount/100.0)::numeric(22,2)::text as amount from charges order by charges.amount desc limit 12) c) charges
       from charges`,
      [
        ctx.companyId,
        input.from,
        input.to,
        currency,
        input.source_account_id ?? null,
        input.exclude_transactions ?? [],
        input.merchant ?? '',
        input.exclude_merchants ?? [],
        input.exclude_categories ?? [],
      ],
    );
    return { ...result, total: core.toDecimal(result!.total), currency, from: input.from, to: input.to };
  },
};
