import { createHash } from 'node:crypto';
import * as core from '@florin/core';
import { z } from 'zod';
import { trackAction } from './text-actions';
import type { Turn } from './text-thread';

/** A preview changes nothing. The exact rows and category shown are frozen with the outbound
 * message, not reselected from a merchant name when the person types "approve those 10". */
export interface Review {
  ids: string[];
  accountId: string;
  digest: string;
  prompt: string;
  amount: string;
  category: string;
}

async function preview(ctx: core.Ctx, ids: string[], accountId: string): Promise<Review> {
  core.requirePost(ctx);
  const txns = await core.getTransactions(ctx, ids);
  txns.sort((a, b) => a.id.localeCompare(b.id));
  const [first] = txns;
  if (
    !first ||
    txns.length !== ids.length ||
    txns.some(
      (t) => t.status !== 'needs_review' || t.pending || t.currency !== first.currency || Math.sign(t.amount) !== Math.sign(first.amount),
    )
  ) {
    core.fail('conflict', 'Select distinct, settled, unreviewed transactions in one currency and direction.');
  }
  const account = (await core.listAccounts(ctx)).find((a) => a.id === accountId);
  if (!account || !['expense', 'cogs', 'other_expense', 'income', 'other_income'].includes(account.type)) {
    core.fail('validation', 'Choose an active income or expense category.');
  }
  const merchants = [...new Set(txns.map((t) => t.merchantName || t.description))];
  if (merchants.length > 3) core.fail('validation', 'Review up to three merchants at a time.');
  const amount = core.formatMoney(
    txns.reduce((sum, t) => sum + Math.abs(t.amount), 0),
    first!.currency,
  );
  const dates = txns.map((t) => t.date).sort();
  const span = dates[0] === dates.at(-1) ? dates[0] : `${dates[0]} to ${dates.at(-1)}`;
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        account!.name,
        txns.map((t) => [t.id, t.amount, t.currency, t.date, t.description, t.merchantName, t.sourceAccountId]),
      ]),
    )
    .digest('hex');
  const prompt = `File ${ids.length} ${merchants.map((m) => m.slice(0, 38)).join(', ')} transaction${ids.length === 1 ? '' : 's'} (${amount}, ${span}) under ${account!.name}? Reply “approve” or tell me what to leave out.`;
  return { ids, accountId, digest, prompt, amount, category: account!.name };
}

/** Use the actual difference between previews when someone narrows the selection. */
export async function reviewPrompt(ctx: core.Ctx, review: Review, previous?: string[]) {
  if (!previous || !review.ids.every((id) => previous.includes(id))) return review.prompt;
  const removed = previous.filter((id) => !review.ids.includes(id));
  if (!removed.length) return review.prompt;
  const leftOut = await core.getTransactions(ctx, removed);
  if (leftOut.length !== removed.length) return review.prompt;
  const total = core.formatMoney(
    leftOut.reduce((sum, t) => sum + Math.abs(t.amount), 0),
    leftOut[0]!.currency,
  );
  const when = leftOut.every((t) => t.date === leftOut[0]!.date) ? ` on ${leftOut[0]!.date}` : '';
  return `I’ll leave out ${removed.length} charge${removed.length === 1 ? '' : 's'}${when} (${total}). ${review.prompt}`;
}

const reviewInput = { transaction_ids: z.array(z.string().uuid()).min(1).max(250), account_id: z.string().uuid() };

export const previewTool: core.ToolDef<typeof reviewInput> = {
  name: 'preview_text_review',
  title: 'Preview a batch',
  description:
    'Prepare a single confirmation by text for categorizing specific unreviewed charges. Use list_review_queue or search_transactions first. Supply exactly the ids to include after exclusions. This only previews. End the turn after this call. The server shows the exact confirmation question.',
  scope: 'read',
  input: reviewInput,
  run: (ctx, i) => preview(ctx, i.transaction_ids, i.account_id),
};

export async function confirmReview(ctx: core.Ctx, link: core.MessagingLink, turn: Turn) {
  const input = turn.instruction;
  if (!/^(?:yes|yep|yeah|confirm|approve|do it|go ahead|ok|no|nope|cancel)\b/i.test(input)) return;
  const [message] = await ctx.db.query<{ kind: string; details?: { review: Review }; fresh: boolean }>(
    `select kind,details,created_at>now()-interval '1 day' and not exists (
       select 1 from messages newer where newer.link_id=messages.link_id and newer.direction='in'
         and newer.seq>messages.seq and newer.seq<$2) as fresh from messages
     where link_id=$1 and seq<$2 and direction='out' and ($3::text is null or external_id=$3)
     order by seq desc limit 1`,
    [link.id, turn.first.seq, turn.last.reply_to],
  );
  if (message?.kind !== 'review') return;
  const review = message.details!.review;
  if (!message.fresh) return { text: 'That review expired. Ask me to check the charges again.' };
  if (/^(no|nope|cancel)[.!]*$/i.test(input)) return { text: 'I left those transactions in review.' };
  const match = /^(?:approve|yes|yep|yeah|confirm|ok|do it|go ahead)(?: (?:them|those|all))?(?: (\d+))?[.!]*$/i.exec(input);
  if (!match) return { adjusting: true };
  if (match[1] && Number(match[1]) !== review.ids.length)
    return { text: `That preview had ${review.ids.length} transactions. Nothing changed. Which ones should I include?` };
  const tool: core.ToolDef<any> = {
    name: 'confirm_text_review',
    title: 'Confirm review',
    scope: 'post',
    input: {},
    description: 'Confirm this batch',
    async run(user) {
      await user.db.query('select id from source_transactions where company_id=$1 and id=any($2::uuid[]) order by id for update', [
        user.companyId,
        review.ids,
      ]);
      const fresh = await preview(user, review.ids, review.accountId);
      if (fresh.digest !== review.digest)
        core.fail('conflict', 'Those transactions changed. Nothing was posted. Ask me for an updated review.');
      for (const id of review.ids)
        await core.categorizeIn(user, user.db, id, { accountId: review.accountId, explanation: 'Confirmed the preview by iMessage.' });
      return { posted: review.ids.length };
    },
  };
  await trackAction(tool, link, turn).run(ctx, {}, { webUrl: '' });
  const one = review.ids.length === 1;
  return {
    text: `Filed ${review.ids.length} transaction${one ? '' : 's'} (${review.amount}) under ${review.category}. Reply “undo” to reopen ${one ? 'it' : 'them'}.`,
    done: true,
  };
}
