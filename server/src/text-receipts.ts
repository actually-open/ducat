import { randomUUID } from 'node:crypto';
import * as core from '@florin/core';
import type { FileStore } from './storage';
import { MediaError, type MediaReader, type readMedia } from './text-media';
import { interrupt, interrupted, type Turn } from './text-thread';
import { assertCurrent } from './text-actions';

type Photo = Extract<Awaited<ReturnType<typeof readMedia>>, { kind: 'photo' }>;
type Match = Pick<core.SourceTransaction, 'id' | 'date' | 'sourceAccountName' | 'description' | 'merchantName' | 'status'>;
interface Pending {
  prompt: string;
  amount: number;
  currency: string;
  choices: Match[];
  category?: { id: string; name: string };
  note: string;
  size: number;
  type: string;
}

const label = (t: Match) => `${(t.merchantName || t.description).slice(0, 45)} on ${t.sourceAccountName} (${t.date})`;
const question = (p: Pending) => {
  const amount = core.formatMoney(p.amount, p.currency);
  if (p.choices.length !== 1) {
    return `Which ${amount} charge matches this receipt? Reply with a number or “cancel”.\n${p.choices.map((t, i) => `${i + 1}. ${label(t)}`).join('\n')}`;
  }
  const t = p.choices[0]!;
  const category = t.status === 'needs_review' && p.category;
  const booking = category ? ` and book it under ${category.name}${p.note ? ` with the memo “${p.note}”` : ''}` : '';
  return `Attach the receipt to ${label(t)} for ${amount}${booking}? Reply “yes”${category ? ', “attach only”' : ''} or “cancel”.`;
};

/** Null when the picture is not a receipt at all. */
export async function stageReceipt(ctx: core.Ctx, link: core.MessagingLink, turn: Turn, photo: Photo, reader: MediaReader) {
  const company = await core.getCompany(ctx);
  const categories = (await core.listAccounts(ctx)).filter((a) => ['expense', 'cogs', 'other_expense'].includes(a.type));
  const item = await reader.receipt(
    ctx,
    photo.bytes,
    photo.type,
    categories.map((a) => `${a.code} ${a.name}`),
  );
  if (!item.isReceipt) return null;
  core.requirePropose(ctx);
  if (!item.date || !item.total || !item.merchant || !/^\d+(\.\d{1,2})?$/.test(item.total)) {
    throw new MediaError('I couldn’t read the date, merchant and total. Please send a clearer photo of the whole receipt.');
  }
  const amount = core.parseMoney(item.total);
  const date = core.assertDate(item.date);
  if (!Number.isSafeInteger(amount) || amount <= 0 || core.addDays(date, 0) !== date)
    throw new MediaError('Please check the total and date in the photo.');
  const { transactions } = await core.listTransactions(ctx, {
    direction: 'out',
    from: core.addDays(date, -2),
    to: core.addDays(date, 5),
    minAmount: amount,
    maxAmount: amount,
    status: ['needs_review', 'proposed', 'posted'],
    limit: 1000,
  });
  const currency = item.currency?.toUpperCase() || company.baseCurrency;
  const words = item.merchant.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
  const matches = transactions.filter((t) => t.currency === currency && !t.pending);
  const named = matches.filter((t) => words.some((word) => `${t.merchantName ?? ''} ${t.description}`.toLowerCase().includes(word)));
  const choices = (named.length ? named : matches).map(({ id, date, sourceAccountName, description, merchantName, status }) => ({
    id,
    date,
    sourceAccountName,
    description,
    merchantName,
    status,
  }));
  if (!choices.length || choices.length > 6)
    throw new MediaError('I couldn’t narrow this down to a settled charge. Nothing was saved. You can attach it from Transactions.');
  const category = categories.find((a) => a.code === item.categoryCode);
  const pending: Pending = {
    prompt: turn.id,
    amount,
    currency,
    choices,
    type: photo.type,
    size: photo.bytes.length,
    note: turn.text.trim().slice(0, 160),
    category: category && { id: category.id, name: category.name },
  };
  const id = randomUUID();
  const sealed = await core.sealFile(id, photo.bytes);
  await ctx.db.query(
    `insert into message_receipts (link_id,id,details,sealed,wrapped_key) values ($1,$2,$3::jsonb,$4,$5)
     on conflict (link_id) do update set id=excluded.id, details=excluded.details, sealed=excluded.sealed,
       wrapped_key=excluded.wrapped_key, expires_at=excluded.expires_at`,
    [link.id, id, JSON.stringify(pending), Buffer.from(sealed.body), sealed.wrappedKey],
  );
  return question(pending);
}

/** Handle a choice or confirmation only while the receipt question is the one the sender saw.
 * No model may choose a card or save an attachment. The second step checks the bank row again. */
export async function receiptReply(ctx: core.Ctx, link: core.MessagingLink, turn: Turn, store: FileStore) {
  const [previous] = await ctx.db.query<{ kind: string; turn_id: string; external_id: string; seen: boolean }>(
    `select kind, turn_id, external_id, seq<$2 as seen from messages where link_id=$1 and direction='out'
       and ($3::text is null or external_id=$3) order by seq desc limit 1`,
    [link.id, turn.first.seq, turn.last.reply_to],
  );
  if (previous?.kind !== 'receipt') return;
  // A caption can arrive while the photo is still being analyzed. A yes at that
  // point cannot confirm a question the sender hasn't seen yet.
  const input = turn.instruction
    .toLowerCase()
    .trim()
    .replace(/[.!]+$/, '');
  if (input.includes('?')) return;
  const [row] = await ctx.db.query<{ id: string; details: Pending }>(
    'select id,details from message_receipts where link_id=$1 and expires_at>now()',
    [link.id],
  );
  if (!row || previous.turn_id !== row.details.prompt) return { text: 'That match expired. Please send the receipt again.' };
  const p = row.details;
  if (/^(no|nope|cancel|skip|never ?mind|discard)$/.test(input)) {
    await ctx.db.query('delete from message_receipts where id=$1', [row.id]);
    return { text: 'Discarded the receipt. Nothing changed.' };
  }
  const attachOnly = /^(attach only|just attach it)$/.test(input);
  const confirm = /^(yes|yep|yes,? just (that|this) one|confirm|approve|save it)$/.test(input);
  if (!previous.seen || p.choices.length > 1 || (!confirm && !attachOnly)) {
    const matching = p.choices.filter(
      (t, i) => input === String(i + 1) || (input.length >= 3 && t.sourceAccountName.toLowerCase().includes(input)),
    );
    if (previous.seen && matching.length === 1) p.choices = matching;
    else if (input && !confirm && !attachOnly && !/^\d+$/.test(input)) {
      // A caption sent separately can still become the memo before confirmation.
      if (interrupt(input)) return;
      if (!input.startsWith('no')) p.note = turn.instruction.slice(0, 160);
    }
    p.prompt = turn.id;
    await ctx.db.query('update message_receipts set details=$1::jsonb where id=$2', [JSON.stringify(p), row.id]);
    return { text: question(p), pending: true };
  }

  const chosen = p.choices[0]!;
  const book = !attachOnly && chosen.status === 'needs_review' ? p.category : undefined;
  const name = `receipt-${chosen.date}.${p.type.split('/')[1]}`;
  const storageKey = core.attachmentKey(ctx.companyId, chosen.id, row.id, name);
  let uploaded = false;
  try {
    await ctx.db.tx(async (tx) => {
      const user = { ...ctx, db: tx };
      core.requirePropose(user);
      if (book) {
        core.requirePost(user);
        const account = (await core.listAccounts(user)).find((a) => a.id === book.id && a.name === book.name);
        if (!account) core.fail('conflict', 'The category changed. Please send the receipt again.');
      }
      const [file] = await tx.query<{ sealed: Uint8Array; wrapped_key: string }>(
        'delete from message_receipts where link_id=$1 and id=$2 and expires_at>now() returning sealed,wrapped_key',
        [link.id, row.id],
      );
      if (!file) core.fail('conflict', 'That receipt has expired.');
      await tx.query('select id from source_transactions where company_id=$1 and id=$2 for update', [ctx.companyId, chosen.id]);
      const current = await core.getTransaction(user, chosen.id);
      if (
        current.status !== chosen.status ||
        current.pending ||
        current.amount !== -p.amount ||
        current.currency !== p.currency ||
        current.date !== chosen.date ||
        current.sourceAccountName !== chosen.sourceAccountName ||
        current.description !== chosen.description ||
        current.merchantName !== chosen.merchantName ||
        (await interrupted(tx, link, turn, true))
      ) {
        core.fail('conflict', 'The match or your instructions changed. Nothing was saved. Please send the receipt again.');
      }
      const entries: string[] = [];
      if (book)
        entries.push(
          await core.categorizeIn(user, tx, chosen.id, {
            accountId: book.id,
            memo: p.note || undefined,
            explanation: 'Confirmed receipt by iMessage.',
          }),
        );
      await core.addAttachment(user, chosen.id, {
        id: row.id,
        name,
        storageKey,
        size: p.size,
        contentType: p.type,
        wrappedKey: file!.wrapped_key,
      });
      await tx.query('insert into message_actions(message_id,call_id,entry_ids) values ($1,$2,$3)', [
        turn.last.id,
        'receipt',
        book ? entries : null,
      ]);
      await store.put(storageKey, file!.sealed, 'application/octet-stream');
      uploaded = true;
      await assertCurrent(user, link, turn);
    });
    return {
      text: `Attached the receipt to ${chosen.sourceAccountName} for ${core.formatMoney(p.amount, p.currency)}.${book ? ` Filed under ${book.name}.` : ' Category unchanged.'}`,
      done: true,
      transactionId: chosen.id,
    };
  } catch (err) {
    if (uploaded) await store.delete(storageKey).catch(() => {});
    throw err;
  }
}
