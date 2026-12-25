import { audit, emit } from './audit';
import { type Actor, type Ctx, FlorinError, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { knownMerchant } from './merchants';
import { closedThrough } from './periods';
import { createRuleIn, listRules, matchingRules, bumpRuleMatch, ruleMatches, type RuleConditions } from './rules';
import {
  categorizeIn,
  postCategorization,
  recategorizeIn,
  findPostedCounterparts,
  findSplitTransfers,
  findTransferCandidates,
  getTransaction,
  matchTransferIn,
  ownTransferIds,
  setSuggestion,
  type SourceTransaction,
  type SplitTransfer,
  type Suggestion,
} from './transactions';

/** At or above this, a suggestion may post on its own under the auto_confident policy. */
export const AUTO_POST_CONFIDENCE = 0.9;
/** Below this, Ducat asks the owner rather than guessing. */
export const ASK_BELOW_CONFIDENCE = 0.6;

export interface ModelRequest {
  /** Whose books these are: a company may run on its own model key. */
  companyId?: string;
  companyName: string;
  /** What the company does, when that is known: it decides what a payout, a hosting bill or a contractor is to these books. */
  companyAbout?: string | null;
  accounts: { id: string; code: string; name: string; type: string }[];
  transactions: {
    id: string;
    date: string;
    amount: string;
    direction: 'money in' | 'money out';
    description: string;
    merchantName: string | null;
    account: string;
  }[];
  examples: { description: string; accountName: string }[];
}

export interface ModelSuggestion {
  transactionId: string;
  accountId: string;
  confidence: number;
  reason: string;
  contactName?: string | null;
}

/** The model step, injected so the ledger never depends on a provider being configured. */
export interface ModelSuggester {
  suggest(request: ModelRequest): Promise<ModelSuggestion[]>;
  /** Whether there is a model for this company, its own key or the server's. Missing means always. */
  available?(companyId: string): Promise<boolean>;
}

/** Whether a model step can run for this company. */
export async function modelAvailable(model: ModelSuggester | null | undefined, companyId: string): Promise<boolean> {
  if (!model) return false;
  return model.available ? model.available(companyId) : true;
}

/** "AMZN Mktp US*2K4AB1" and "AMZN Mktp US*9ZZ0Q2" should count as the same merchant. */
export function merchantKey(t: { merchantName: string | null; description: string }): string {
  const base = (t.merchantName ?? t.description).toLowerCase();
  return base
    .replace(/[*#].*$/, ' ')
    .replace(/\d+/g, ' ')
    .replace(/[^a-z ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(' ');
}

/**
 * What history is kept by: the merchant, and which way the money went. Money in from a business is not money out
 * to it: Stripe's deposits were revenue, and its fees are not; a refund from a vendor is not what was bought.
 */
function historyKey(t: { merchantName: string | null; description: string; amount: number }): string {
  const key = merchantKey(t);
  return key ? `${t.amount < 0 ? 'out' : 'in'}:${key}` : '';
}

interface History {
  accountId: string;
  accountName: string;
}

async function loadHistory(ctx: Ctx, opts: { peopleOnly?: boolean } = {}): Promise<Map<string, History[]>> {
  const rows = await ctx.db.query<Record<string, any>>(
    `select t.merchant_name, t.description, t.amount, a.id as account_id, a.name as account_name
       from source_transactions t
       join source_accounts sa on sa.id = t.source_account_id
       join entry_lines l on l.entry_id = t.entry_id and l.account_id <> sa.ledger_account_id
       join accounts a on a.id = l.account_id
       join journal_entries e on e.id = t.entry_id
      where t.company_id = $1 and t.status = 'posted' and ($2::boolean is not true or e.actor_kind = 'user')
        and not exists (select 1 from quickbooks_links q where q.company_id = t.company_id and q.transaction_id = t.id and q.entry_id = t.entry_id)
        -- a movement between our own accounts is a transfer, not a category to learn
        and coalesce(a.subtype, '') not in ('bank', 'credit_card', 'clearing', 'processor')
        and (select count(*) from entry_lines x where x.entry_id = t.entry_id) = 2
      order by t.posted_date desc, t.created_at desc
      limit 3000`,
    [ctx.companyId, opts.peopleOnly ?? false],
  );
  const map = new Map<string, History[]>();
  for (const r of rows) {
    const key = historyKey({ merchantName: r.merchant_name, description: r.description, amount: Number(r.amount) });
    if (!key) continue;
    const list = map.get(key) ?? [];
    if (list.length < 5) list.push({ accountId: r.account_id, accountName: r.account_name });
    map.set(key, list);
  }
  return map;
}

/**
 * One earlier choice is enough to suggest the same again; it takes three that agree before
 * the suggestion is confident enough to post on its own.
 */
function fromHistory(history: History[] | undefined): Suggestion | null {
  if (!history || history.length === 0) return null;
  const first = history[0]!;
  const same = history.filter((h) => h.accountId === first.accountId).length;
  if (same !== history.length) return null;
  return {
    method: 'history',
    accountId: first.accountId,
    accountName: first.accountName,
    confidence: history.length >= 3 ? 0.93 : history.length === 2 ? 0.8 : 0.7,
    reason:
      history.length === 1
        ? `Categorized as ${first.accountName} last time.`
        : `Categorized as ${first.accountName} the last ${history.length} times.`,
  };
}

type Chart = Map<string, { id: string; name: string; type: string }>;

async function loadChart(ctx: Ctx): Promise<Chart> {
  const chart = await ctx.db.query<{ id: string; code: string; name: string; type: string }>(
    `select id, code, name, type from accounts where company_id = $1 and is_active`,
    [ctx.companyId],
  );
  return new Map(chart.map((a) => [a.code, a]));
}

/** What the list of well-known vendors says, in this company's chart; null when it says nothing usable. */
function fromKnown(txn: SourceTransaction, byCode: Chart): Suggestion | null {
  const known = knownMerchant(txn);
  const account = known ? byCode.get(known.code) : undefined;
  // a chart that has repurposed the code is not the chart this list was written for
  if (!known || !account || account.type !== known.type || account.id === txn.ledgerAccountId) return null;
  return {
    method: 'merchant',
    accountId: account.id,
    accountName: account.name,
    confidence: known.confidence,
    reason: known.why ?? `${txn.merchantName?.trim() || 'This vendor'} is usually ${account.name}.`,
  };
}

const actorFor = (s: Suggestion): Actor => {
  if (s.method === 'merchant') return { kind: 'system', label: 'Ducat (common vendor)', channel: 'system' };
  if (s.method === 'rule') return { kind: 'rule', id: s.ruleId, label: `Rule: ${s.reason}`, channel: 'system' };
  if (s.method === 'model') return { kind: 'agent', label: 'Claude categorizer', channel: 'system' };
  return { kind: 'system', label: 'Ducat', channel: 'system' };
};

export interface CategorizeResult {
  posted: string[];
  queued: string[];
  /** Queued with no usable suggestion; worth asking a person about. */
  needsInput: string[];
  /** Why the model step failed for some of them, when it did: those keep whatever suggestion they had. */
  modelError?: string;
}

/**
 * Categorize newly arrived transactions by the cheapest method that is
 * confident: rules, then history, then the model. What happens to each
 * suggestion depends on the company's posting policy.
 */
export async function categorizeTransactions(
  ctx: Ctx,
  txnIds: string[],
  opts: {
    model?: ModelSuggester | null;
    /** A second pass over transactions people already know about: do not announce them again. */
    quiet?: boolean;
    /**
     * Queue every suggestion for a person, whatever the company's posting policy. For lines that did not come
     * from a bank feed, such as a file someone who may only propose imported.
     */
    holdForReview?: boolean;
  } = {},
): Promise<CategorizeResult> {
  const result: CategorizeResult = { posted: [], queued: [], needsInput: [] };
  if (txnIds.length === 0) return result;
  try {
    return await categorizeAll(ctx, txnIds, opts, result);
  } finally {
    // looked at, whatever came of it: the sweep for missed lines (uncategorizedIds) leaves these alone. Only on the
    // way out, so a run that stops part way leaves the rest for the sweep.
    const done = [...result.posted, ...result.queued];
    if (done.length) await ctx.db.query(`update source_transactions set categorized_at = now() where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, done]);
  }
}

const splitTransferReason = (pair: SplitTransfer) => {
  const posted = [pair.out, pair.in].filter((t) => t.status === 'posted').map((t) => `${t.sourceAccountName} (${t.category[0]?.accountName ?? 'no category'})`);
  return `The same money leaving ${pair.out.sourceAccountName} and arriving in ${pair.in.sourceAccountName}. Booked on its own before the two were matched: ${posted.join(' and ')}.`;
};

/** Book the two sides as one transfer, reversing what either was posted to. False when something else holds one of them. */
async function mergeSplitTransfer(ctx: Ctx, pair: SplitTransfer): Promise<boolean> {
  const system = { ...ctx, actor: { kind: 'system' as const, label: 'Ducat transfer detection', channel: 'system' as const } };
  try {
    await ctx.db.tx((tx) => matchTransferIn(system, tx, pair.out.id, pair.in.id, splitTransferReason(pair), { rebookPosted: true }));
    return true;
  } catch (err) {
    // amortized, or changed under us: left as it is
    if (!(err instanceof FlorinError)) throw err;
    return false;
  }
}

/** How far back self-correction looks for transfers that came apart. */
const SPLIT_TRANSFER_DAYS = 90;

/** Merge transfers whose two sides were both posted on their own. Under review_all nothing is posted without a person. */
async function healSplitTransfers(ctx: Ctx): Promise<string[]> {
  const [company] = await ctx.db.query<{ posting_policy: string }>(`select posting_policy from companies where id = $1`, [ctx.companyId]);
  if (!company || company.posting_policy === 'review_all') return [];
  const since = new Date(Date.now() - SPLIT_TRANSFER_DAYS * 86_400_000).toISOString().slice(0, 10);
  const merged: string[] = [];
  for (const pair of await findSplitTransfers(ctx, { since })) {
    if (await mergeSplitTransfer(ctx, pair)) merged.push(pair.out.id, pair.in.id);
  }
  if (merged.length) await audit(ctx, 'categorizer.transfers_merged', 'company', ctx.companyId, { transfers: merged.length / 2 });
  return merged;
}

async function categorizeAll(
  ctx: Ctx,
  txnIds: string[],
  opts: { model?: ModelSuggester | null; quiet?: boolean; holdForReview?: boolean },
  result: CategorizeResult,
): Promise<CategorizeResult> {

  const [company] = await ctx.db.query<{ name: string; posting_policy: string; about: string | null }>(
    `select name, posting_policy, settings->'about'->>'text' as about from companies where id = $1`,
    [ctx.companyId],
  );
  const policy = opts.holdForReview ? 'review_all' : (company?.posting_policy ?? 'review_all');
  const closedTo = await closedThrough(ctx);
  const wanted = new Set(txnIds);

  const transferred = new Set<string>();
  const system = { ...ctx, actor: { kind: 'system' as const, label: 'Ducat transfer detection', channel: 'system' as const } };

  // 0. A payout from a processor whose bank deposit was already booked to a category (revenue, usually, from
  //    before the processor was connected): the deposit's entry is reversed and the pair booked as one transfer,
  //    or offered that way under review_all. Otherwise the money would count once as the processor's charges
  //    and again as the deposit.
  for (const pair of await findPostedCounterparts(ctx, [...wanted])) {
    const reason = `The deposit in ${pair.counterpartAccountName} was booked to ${pair.categoryName}. It is this payout arriving, so the two are one transfer and the revenue comes from the charges.`;
    if (policy !== 'review_all') {
      try {
        await ctx.db.tx((tx) => matchTransferIn(system, tx, pair.ownId, pair.counterpartId, reason, { rebookPosted: true }));
        result.posted.push(pair.ownId);
        transferred.add(pair.ownId);
        continue;
      } catch (err) {
        if (!(err instanceof FlorinError)) throw err;
        // something else holds the deposit (a schedule, a bigger entry): offered instead, for a person
      }
    }
    await setSuggestion(ctx.db, pair.ownId, {
      method: 'transfer',
      confidence: 0.95,
      reason,
      counterpartTransactionId: pair.counterpartId,
      rebooksCounterpart: true,
    });
    result.queued.push(pair.ownId);
    transferred.add(pair.ownId);
  }

  // 0b. The other side of a transfer that was already posted to a guess, because it arrived in an earlier sync.
  for (const pair of await findSplitTransfers(ctx, { ids: [...wanted] })) {
    if (transferred.has(pair.out.id) || transferred.has(pair.in.id)) continue;
    if (policy !== 'review_all') {
      if (!(await mergeSplitTransfer(ctx, pair))) continue;
      for (const t of [pair.out, pair.in]) if (wanted.has(t.id)) result.posted.push(t.id);
    } else {
      // offered on whichever side still waits for a decision
      for (const [t, other] of [[pair.out, pair.in], [pair.in, pair.out]] as const) {
        if (t.status === 'posted') continue;
        await setSuggestion(ctx.db, t.id, {
          method: 'transfer',
          confidence: 0.95,
          reason: splitTransferReason(pair),
          counterpartTransactionId: other.id,
          rebooksCounterpart: true,
        });
        if (wanted.has(t.id)) result.queued.push(t.id);
      }
    }
    transferred.add(pair.out.id);
    transferred.add(pair.in.id);
  }

  // 1. Transfers between the company's own accounts are one entry, not two.
  for (const pair of await findTransferCandidates(ctx)) {
    if (!wanted.has(pair.out.id) && !wanted.has(pair.in.id)) continue;
    if (transferred.has(pair.out.id) || transferred.has(pair.in.id)) continue;
    const reason = `Matches an equal and opposite movement in ${pair.out.sourceAccountName} and ${pair.in.sourceAccountName}.`;
    if (policy !== 'review_all' && pair.daysApart <= 3) {
      await ctx.db.tx((tx) => matchTransferIn(system, tx, pair.out.id, pair.in.id, reason));
      result.posted.push(pair.out.id, pair.in.id);
    } else {
      await setSuggestion(ctx.db, pair.out.id, {
        method: 'transfer',
        confidence: 0.95,
        reason,
        counterpartTransactionId: pair.in.id,
      });
      await setSuggestion(ctx.db, pair.in.id, {
        method: 'transfer',
        confidence: 0.95,
        reason,
        counterpartTransactionId: pair.out.id,
      });
      result.queued.push(pair.out.id, pair.in.id);
    }
    transferred.add(pair.out.id);
    transferred.add(pair.in.id);
  }

  const rules = await listRules(ctx);
  const history = await loadHistory(ctx);
  const byCode = await loadChart(ctx);
  const suggestions = new Map<string, Suggestion>();
  const forModel: SourceTransaction[] = [];
  const txns: SourceTransaction[] = [];

  // a payout the provider marked as a move between own accounts never gets a category of its own: under
  // auto_all it would post to whatever was guessed. It waits for its deposit, which step 1 matches when it lands.
  const ownTransfers = await ownTransferIds(ctx, txnIds.filter((id) => !transferred.has(id)));
  for (const id of txnIds) {
    if (transferred.has(id)) continue;
    if (ownTransfers.has(id)) {
      result.queued.push(id);
      continue;
    }
    const txn = await getTransaction(ctx, id);
    if (txn.status !== 'needs_review') continue;
    txns.push(txn);

    // 2. Rules: explicit and user-visible. Conflicting rules are flagged, not resolved by order.
    const matches = matchingRules(rules, txn);
    if (matches.length > 0) {
      const top = matches[0]!;
      const conflict = matches.some((m) => m.actions.accountId !== top.actions.accountId);
      suggestions.set(id, {
        method: 'rule',
        ruleId: top.id,
        accountId: top.actions.accountId,
        contactName: top.actions.contactName,
        confidence: conflict ? 0.5 : 1,
        reason: conflict
          ? `${top.name} (conflicts with ${matches.length - 1} other rule${matches.length > 2 ? 's' : ''})`
          : top.name,
      });
      continue;
    }
    // 3. History: the same merchant, categorized the same way before.
    const past = fromHistory(history.get(historyKey(txn)));
    if (past) {
      suggestions.set(id, past);
      continue;
    }
    // a vendor that is almost always booked one way (a processor's fees) needs no guess
    const sure = fromKnown(txn, byCode);
    if (sure && sure.confidence >= AUTO_POST_CONFIDENCE) {
      suggestions.set(id, sure);
      continue;
    }
    forModel.push(txn);
  }

  // 4. The model, for whatever is left.
  if (opts.model && forModel.length > 0 && (await modelAvailable(opts.model, ctx.companyId))) {
    const accounts = await ctx.db.query<{ id: string; code: string; name: string; type: string; subtype: string | null }>(
      `select id, code, name, type, subtype from accounts
        where company_id = $1 and is_active and coalesce(subtype, '') not in ('bank', 'clearing')
        order by code`,
      [ctx.companyId],
    );
    const accountById = new Map(accounts.map((a) => [a.id, a]));
    const examples = [...history.entries()].slice(0, 40).map(([key, h]) => ({
      description: key,
      accountName: h[0]!.accountName,
    }));
    for (let i = 0; i < forModel.length; i += 40) {
      const batch = forModel.slice(i, i + 40);
      try {
        const answers = await opts.model.suggest({
          companyId: ctx.companyId,
          companyName: company?.name ?? 'the company',
          companyAbout: company?.about?.trim() || null,
          accounts,
          examples,
          transactions: batch.map((t) => ({
            id: t.id,
            date: t.date,
            amount: (Math.abs(t.amount) / 100).toFixed(2),
            direction: t.amount > 0 ? 'money in' : 'money out',
            description: t.description,
            merchantName: t.merchantName,
            account: `${t.sourceAccountName} (${t.sourceAccountKind})`,
          })),
        });
        for (const a of answers) {
          const account = accountById.get(a.accountId);
          if (!account || !batch.some((t) => t.id === a.transactionId)) continue;
          suggestions.set(a.transactionId, {
            method: 'model',
            accountId: account.id,
            accountName: account.name,
            contactName: a.contactName ?? undefined,
            confidence: Math.max(0, Math.min(1, a.confidence)),
            reason: a.reason,
          });
        }
      } catch (err) {
        // the model is optional: a failure leaves these in the review queue, and says why
        // a failed call is no reason to forget what an earlier run suggested
        for (const t of batch) if (t.suggestion && !suggestions.has(t.id)) suggestions.set(t.id, t.suggestion);
        result.modelError ??= err instanceof Error ? err.message : String(err);
        await audit(ctx, 'categorizer.model_failed', 'company', ctx.companyId, { error: String(err) });
      }
    }
  }

  // 5. Vendors nearly every company books the same way, for whatever still has no suggestion.
  const leftover = txns.filter((t) => !suggestions.has(t.id));
  for (const txn of leftover) {
    const known = fromKnown(txn, byCode);
    if (known) suggestions.set(txn.id, known);
  }

  for (const txn of txns) {
    const s = suggestions.get(txn.id) ?? null;
    if (s && !s.accountName && s.accountId) {
      const [a] = await ctx.db.query<{ name: string }>(`select name from accounts where id = $1 and company_id = $2`, [s.accountId, ctx.companyId]);
      s.accountName = a?.name;
    }
    const autoPost =
      !!s?.accountId &&
      // a transaction in a closed month waits for a person, who posts it in an open month
      !(closedTo && txn.date <= closedTo) &&
      ((policy === 'auto_confident' && s.confidence >= AUTO_POST_CONFIDENCE) || policy === 'auto_all');
    if (s && autoPost) {
      const explanation =
        s.method === 'rule'
          ? `Rule: ${s.reason}`
          : s.method === 'history'
            ? `History: ${s.reason}`
            : s.method === 'merchant'
              ? `Common vendor: ${s.reason}`
              : `Claude (${Math.round(s.confidence * 100)}% confident): ${s.reason}`;
      await ctx.db.tx(async (tx) => {
        await categorizeIn({ ...ctx, actor: actorFor(s) }, tx, txn.id, {
          accountId: s.accountId,
          contactName: s.contactName ?? null,
          explanation,
        });
        if (s.ruleId) await bumpRuleMatch(tx, s.ruleId);
      });
      result.posted.push(txn.id);
      continue;
    }
    await setSuggestion(ctx.db, txn.id, s);
    result.queued.push(txn.id);
    if (!s || s.confidence < ASK_BELOW_CONFIDENCE) {
      result.needsInput.push(txn.id);
      if (opts.quiet) continue;
      await emit(ctx.db, ctx.companyId, 'transaction.needs_input', {
        transactionId: txn.id,
        amount: txn.amount,
        date: txn.date,
        description: txn.merchantName ?? txn.description,
        sourceAccountName: txn.sourceAccountName,
        suggestion: s,
      });
    }
  }
  return result;
}

/**
 * Transactions waiting in review that the categorizer has never looked at: a sync that stopped part way through a
 * long history, say. Newest first, a batch at a time; each sync takes the next batch, so a backlog clears on its own
 * and a line nobody can place is not asked about again.
 */
export async function uncategorizedIds(ctx: Ctx, limit = 400): Promise<string[]> {
  const rows = await ctx.db.query<{ id: string }>(
    // an hour old at least: a sync still categorizing what it just brought in is left to finish
    `select id from source_transactions
      where company_id = $1 and status = 'needs_review' and categorized_at is null and created_at < now() - interval '1 hour'
      order by posted_date desc, created_at desc
      limit $2`,
    [ctx.companyId, limit],
  );
  return rows.map((r) => r.id);
}

/** Companies with transactions the categorizer has never looked at, for the sweep. */
export async function companiesWithUncategorized(db: Db): Promise<string[]> {
  const rows = await db.query<{ company_id: string }>(
    `select distinct company_id from source_transactions
      where status = 'needs_review' and categorized_at is null and created_at < now() - interval '1 hour'`,
  );
  return rows.map((r) => r.company_id);
}

/** Every transaction still waiting for a category, oldest page last. */
async function waitingIds(ctx: Ctx, matching?: RuleConditions): Promise<string[]> {
  const rows = await ctx.db.query<Record<string, any>>(
    `select id, amount, description, merchant_name, source_account_id
       from source_transactions
      where company_id = $1 and status = 'needs_review'
      order by posted_date desc, created_at desc
      limit 5000`,
    [ctx.companyId],
  );
  return rows
    .filter(
      (r) =>
        !matching ||
        ruleMatches(matching, {
          amount: r.amount,
          description: r.description,
          merchantName: r.merchant_name,
          sourceAccountId: r.source_account_id,
        }),
    )
    .map((r) => r.id);
}

/**
 * Run the categorizer again over what is waiting in review: after a rule is added or changed,
 * or when someone asks for it. Pass a rule's conditions to touch only what that rule matches.
 * These are not new transactions, so nobody is told about them a second time.
 */
export async function recategorizeWaiting(
  ctx: Ctx,
  opts: { model?: ModelSuggester | null; matching?: RuleConditions } = {},
): Promise<CategorizeResult> {
  requirePost(ctx);
  const ids = await waitingIds(ctx, opts.matching);
  return categorizeTransactions(ctx, ids, { model: opts.model, quiet: true });
}

export interface SimilarWaiting {
  /** Waiting transactions from the same merchant that now carry this suggestion. */
  ids: string[];
  merchant: string;
  accountId: string;
  accountName: string;
}

/**
 * After someone categorizes a transaction, offer the same category for the other waiting
 * transactions from that merchant, so one decision can clear the rest.
 */
export async function suggestForSimilar(ctx: Ctx, txnId: string): Promise<SimilarWaiting | null> {
  const txn = await getTransaction(ctx, txnId);
  if (txn.status !== 'posted' || txn.category.length !== 1) return null;
  const key = merchantKey(txn);
  if (!key) return null;
  // history goes by which way the money went too; the waiting ones below are already the same way
  const past = fromHistory((await loadHistory(ctx)).get(historyKey(txn)));
  if (!past?.accountId) return null;
  const waiting = await ctx.db.query<Record<string, any>>(
    `select id, merchant_name, description, suggestion from source_transactions
      where company_id = $1 and status = 'needs_review' and (amount < 0) = $2
      limit 5000`,
    [ctx.companyId, txn.amount < 0],
  );
  const ids: string[] = [];
  for (const w of waiting) {
    if (merchantKey({ merchantName: w.merchant_name, description: w.description }) !== key) continue;
    // a rule or a matched transfer says more than one earlier choice does
    const method = w.suggestion?.method;
    if (method === 'rule' || method === 'transfer') {
      // a rule that already says the same thing is part of the offer as it stands
      if (method === 'rule' && w.suggestion.accountId === past.accountId) ids.push(w.id);
      continue;
    }
    await setSuggestion(ctx.db, w.id, past);
    ids.push(w.id);
  }
  if (ids.length === 0) return null;
  return {
    ids,
    merchant: txn.merchantName?.trim() || txn.description,
    accountId: past.accountId,
    accountName: past.accountName ?? txn.category[0]!.accountName,
  };
}

/** Who posts on Ducat's own behalf: what self-correction may change. A person's decision it never touches. */
const AUTOMATIC = `e.channel = 'system' and (e.actor_kind in ('system', 'rule') or e.actor_label = 'Claude categorizer')
  and e.actor_label <> 'Ducat transfer detection'`;

/**
 * Books that heal themselves: lines Ducat posted on its own are checked again against what is surest, a rule, three
 * decisions a person made the same way, or a vendor nearly everyone books one way, and rebooked when that disagrees.
 * A rule added or a decision made today corrects last month's guesses; a guess never overrides a person.
 *
 * Each line is checked once, and again only after something new has been learned (a rule, a person's decision), a
 * batch at a time. Two lines that turn out to be one transfer between own accounts are merged first, so a side a
 * person puts in Transfers in Transit finds its other half. Closed months, matched transfers, split entries and amortized lines are left as they are.
 */
export async function healAutomaticPostings(ctx: Ctx, limit = 400): Promise<{ checked: number; corrected: string[] }> {
  const [learned] = await ctx.db.query<{ at: string | null }>(
    `select greatest(
       (select max(created_at) from rules where company_id = $1),
       (select max(created_at) from journal_entries where company_id = $1 and actor_kind = 'user' and source_type = 'bank')
     ) as at`,
    [ctx.companyId],
  );
  const closedTo = await closedThrough(ctx);
  const corrected: string[] = [];
  const merged = await healSplitTransfers(ctx);
  const rows = await ctx.db.query<{ id: string }>(
    `select t.id from source_transactions t
       join journal_entries e on e.id = t.entry_id
      where t.company_id = $1 and t.status = 'posted' and e.source_type = 'bank' and ${AUTOMATIC}
        and (t.heal_checked_at is null or t.heal_checked_at < $2::timestamptz)
        and ($3::date is null or t.posted_date > $3::date)
        and (select count(*) from entry_lines x where x.entry_id = e.id) = 2
      order by t.posted_date desc, t.created_at desc
      limit $4`,
    [ctx.companyId, learned?.at ?? null, closedTo ?? null, limit],
  );
  if (rows.length === 0) return { checked: 0, corrected: merged };

  const rules = await listRules(ctx);
  const people = await loadHistory(ctx, { peopleOnly: true });
  const byCode = await loadChart(ctx);
  const healer = { ...ctx, actor: { kind: 'system' as const, label: 'Ducat (self-correction)', channel: 'system' as const } };
  for (const { id } of rows) {
    const txn = await getTransaction(ctx, id);
    const current = txn.category.length === 1 ? txn.category[0]!.accountId : null;
    if (!current) continue;
    let surest: Suggestion | null = null;
    const matches = matchingRules(rules, txn);
    if (matches.length > 0) {
      const top = matches[0]!;
      // rules that disagree settle nothing
      if (!matches.some((m) => m.actions.accountId !== top.actions.accountId)) {
        surest = { method: 'rule', ruleId: top.id, accountId: top.actions.accountId, confidence: 1, reason: top.name };
      }
    } else {
      const past = fromHistory(people.get(historyKey(txn)));
      if (past && past.confidence >= AUTO_POST_CONFIDENCE) surest = past;
      else {
        const known = fromKnown(txn, byCode);
        if (known && known.confidence >= AUTO_POST_CONFIDENCE) surest = known;
      }
    }
    if (!surest?.accountId || surest.accountId === current) continue;
    const why =
      surest.method === 'rule' ? `the rule ${surest.reason}` : surest.method === 'history' ? `your own decisions: ${surest.reason}` : surest.reason;
    try {
      await ctx.db.tx(async (tx) => {
        await recategorizeIn(healer, tx, id, {
          accountId: surest!.accountId!,
          contactName: surest!.contactName ?? null,
          explanation: `Corrected by Ducat, going by ${why}`,
        });
        if (surest!.ruleId) await bumpRuleMatch(tx, surest!.ruleId);
      });
      corrected.push(id);
    } catch (err) {
      // amortized, or changed under us: left as it is
      if (!(err instanceof FlorinError)) throw err;
    }
  }
  await ctx.db.query(`update source_transactions set heal_checked_at = now() where company_id = $1 and id = any($2::uuid[])`, [
    ctx.companyId,
    rows.map((r) => r.id),
  ]);
  if (corrected.length) await audit(ctx, 'categorizer.self_corrected', 'company', ctx.companyId, { transactions: corrected.length });
  return { checked: rows.length, corrected: [...merged, ...corrected] };
}

/**
 * Companies with automatic postings self-correction would check: the same lines healAutomaticPostings picks up, so a
 * company whose only unchecked lines are ones it leaves alone (a closed month, a split entry) is not swept for ever.
 *
 * What was last learned and what is closed are worked out once a company, never once a transaction: this runs across
 * every company every few minutes.
 */
export async function companiesToHeal(db: Db): Promise<string[]> {
  const rows = await db.query<{ company_id: string }>(
    `with learned as (
       select c.id as company_id,
              greatest(
                (select max(r.created_at) from rules r where r.company_id = c.id),
                (select max(j.created_at) from journal_entries j
                  where j.company_id = c.id and j.actor_kind = 'user' and j.source_type = 'bank')
              ) as at,
              (select max(p.end_date) from periods p where p.company_id = c.id and p.status = 'locked') as closed_to
         from companies c
     )
     select l.company_id from learned l
      where exists (
        select 1 from source_transactions t
          join journal_entries e on e.id = t.entry_id
         where t.company_id = l.company_id and t.status = 'posted' and e.source_type = 'bank' and ${AUTOMATIC}
           and (t.heal_checked_at is null or t.heal_checked_at < l.at)
           and (l.closed_to is null or t.posted_date > l.closed_to)
           and (select count(*) from entry_lines x where x.entry_id = e.id) = 2)`,
  );
  return rows.map((r) => r.company_id);
}

export interface RuleOffer {
  /** What the rule would be called, and when it applies: the merchant's name, and which way the money went. */
  name: string;
  conditions: RuleConditions;
  accountId: string;
  accountName: string;
  /** Other transactions it would match: waiting ones it would categorize, posted ones it would correct if Ducat booked them. */
  others: number;
}

/**
 * The words a rule can go by: the merchant's name, or the start of the description up to the first token that
 * changes from one transaction to the next (a charge id, a card number, a date). Null when there are none worth it.
 */
export function ruleText(t: { merchantName: string | null; description: string }): string | null {
  const name = t.merchantName?.trim();
  if (name && name.length >= 3) return name;
  const words: string[] = [];
  for (const w of t.description.trim().split(/\s+/)) {
    if (!/^[A-Za-z][A-Za-z&.'-]*[;:,]?$/.test(w) || words.length === 4) break;
    words.push(w);
  }
  const text = words.join(' ').replace(/[;:,]+$/, '');
  return text.length >= 4 ? text : null;
}

/**
 * After someone categorizes a transaction by hand, the rule that would do it for them every time: offered, never
 * made. Only when it would matter (something else matches) and no rule already decides this merchant.
 */
export async function ruleOfferFor(ctx: Ctx, txnId: string): Promise<RuleOffer | null> {
  const txn = await getTransaction(ctx, txnId);
  // a wallet's rows are booked from its ledger, so no rule reaches them
  if (txn.status !== 'posted' || txn.category.length !== 1 || txn.cryptoTransactionId) return null;
  const text = ruleText(txn);
  if (!text) return null;
  if (matchingRules(await listRules(ctx), txn).length > 0) return null;
  const conditions: RuleConditions = { textContains: text, direction: txn.amount < 0 ? 'out' : 'in' };
  const [row] = await ctx.db.query<{ n: string }>(
    `select count(*) as n from source_transactions
      where company_id = $1 and id <> $2 and status in ('needs_review', 'posted') and (amount < 0) = $3
        and (strpos(lower(coalesce(merchant_name, '')), lower($4)) > 0 or strpos(lower(description), lower($4)) > 0)`,
    [ctx.companyId, txn.id, txn.amount < 0, text],
  );
  const others = Number(row?.n ?? 0);
  if (others === 0) return null;
  const category = txn.category[0]!;
  return {
    name: `${text} ${conditions.direction === 'out' ? 'payments' : 'deposits'} are ${category.accountName}`,
    conditions,
    accountId: category.accountId,
    accountName: category.accountName,
    others,
  };
}

export interface ReviewGroup {
  /** The steady words these transactions share, as ruleText finds them, and which way the money went. */
  text: string;
  direction: 'in' | 'out';
  count: number;
  /** Their amounts added up, in cents, signed from the account. */
  total: number;
  /** One of them, as the bank wrote it. */
  example: string;
  firstDate: string;
  lastDate: string;
  /** The category most of them are already suggested, when any are. */
  suggestion: { accountId: string; accountName: string } | null;
}

/** Waiting rows a group decision may post: a payout waiting for its deposit is a transfer, not a category. */
const GROUPABLE = `status = 'needs_review' and coalesce(raw->>'_ownTransfer', '') <> 'true'`;

/**
 * What is waiting for review, by what the transactions have in common, the biggest groups first: one decision can
 * then clear hundreds. A transaction with nothing steady to go by is in no group.
 */
export async function reviewGroups(ctx: Ctx, limit = 40): Promise<ReviewGroup[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select merchant_name, description, amount, posted_date::text as date,
            suggestion->>'accountId' as account_id, suggestion->>'accountName' as account_name
       from source_transactions where company_id = $1 and ${GROUPABLE}
      order by posted_date desc limit 50000`,
    [ctx.companyId],
  );
  const groups = new Map<string, ReviewGroup & { votes: Map<string, { name: string; n: number }> }>();
  for (const r of rows) {
    const text = ruleText({ merchantName: r.merchant_name, description: r.description });
    if (!text) continue;
    const amount = Number(r.amount);
    const direction = amount < 0 ? 'out' : 'in';
    const key = `${direction}:${text.toLowerCase()}`;
    let g = groups.get(key);
    if (!g) {
      g = { text, direction, count: 0, total: 0, example: r.description, firstDate: r.date, lastDate: r.date, suggestion: null, votes: new Map() };
      groups.set(key, g);
    }
    g.count += 1;
    g.total += amount;
    if (r.date < g.firstDate) g.firstDate = r.date;
    if (r.date > g.lastDate) g.lastDate = r.date;
    if (r.account_id) {
      const v = g.votes.get(r.account_id) ?? { name: r.account_name ?? '', n: 0 };
      v.n += 1;
      g.votes.set(r.account_id, v);
    }
  }
  const byCode = await loadChart(ctx);
  const out: ReviewGroup[] = [];
  for (const g of [...groups.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, limit)) {
    const { votes, ...group } = g;
    const top = [...votes.entries()].sort((a, b) => b[1].n - a[1].n)[0];
    if (top) group.suggestion = { accountId: top[0], accountName: top[1].name };
    else {
      // nothing suggested yet (never categorized): what a well-known vendor is usually booked to
      const known = knownMerchant({ merchantName: null, description: g.example, amount: g.total < 0 ? -1 : 1 });
      const account = known ? byCode.get(known.code) : undefined;
      if (known && account && account.type === known.type) group.suggestion = { accountId: account.id, accountName: account.name };
    }
    out.push(group);
  }
  return out;
}

/**
 * One decision for a whole group: every waiting transaction with these words, going this way, is posted to the
 * category, up to `limit` a call (the caller asks again while `remaining` is not zero), and, when asked, a rule is
 * made so the next ones never wait. A transaction in a closed month is posted on the first open day.
 */
export async function categorizeGroup(
  ctx: Ctx,
  input: { text: string; direction: 'in' | 'out'; accountId: string; makeRule?: boolean; postOn?: string | null },
  limit = 300,
): Promise<{ posted: number; skipped: { id: string; reason: string }[]; remaining: number; ruleId: string | null }> {
  requirePost(ctx);
  const text = input.text.trim();
  if (text.length < 3) fail('validation', 'A group needs at least three letters to go by.');
  const conditions: RuleConditions = { textContains: text, direction: input.direction };
  let ruleId: string | null = null;
  if (input.makeRule) {
    const [account] = await ctx.db.query<{ name: string }>(`select name from accounts where company_id = $1 and id = $2`, [ctx.companyId, input.accountId]);
    if (!account) fail('validation', `Unknown account id ${input.accountId}.`);
    const same = (await listRules(ctx)).find(
      (r) => r.conditions.textContains?.toLowerCase() === text.toLowerCase() && (r.conditions.direction ?? input.direction) === input.direction,
    );
    ruleId =
      same?.id ??
      (
        await createRuleIn(ctx, ctx.db, {
          name: `${text} ${input.direction === 'out' ? 'payments' : 'deposits'} are ${account!.name}`,
          conditions,
          actions: { accountId: input.accountId },
        })
      ).id;
  }
  const rows = await ctx.db.query<Record<string, any>>(
    `select id, merchant_name, description, amount, source_account_id, posted_date::text as date
       from source_transactions
      where company_id = $1 and ${GROUPABLE} and (amount < 0) = $2
        and (strpos(lower(coalesce(merchant_name, '')), lower($3)) > 0 or strpos(lower(description), lower($3)) > 0)
      order by posted_date desc`,
    [ctx.companyId, input.direction === 'out', text],
  );
  const through = await closedThrough(ctx);
  const skipped: { id: string; reason: string }[] = [];
  let posted = 0;
  for (const r of rows.slice(0, limit)) {
    try {
      await postCategorization(ctx, r.id, {
        accountId: input.accountId,
        postOn: through && r.date <= through ? (input.postOn ?? undefined) : undefined,
        explanation: `Categorized by ${ctx.actor.label}, with everything from ${text}`,
      });
      posted += 1;
    } catch (err) {
      if (!(err instanceof FlorinError)) throw err;
      skipped.push({ id: r.id, reason: err.message });
    }
  }
  if (posted) {
    await ctx.db.query(`update source_transactions set categorized_at = now() where company_id = $1 and id = any($2::uuid[])`, [
      ctx.companyId,
      rows.slice(0, limit).map((r) => r.id),
    ]);
  }
  // what was skipped stays waiting, and is not asked about again by the caller's next call
  return { posted, skipped, remaining: Math.max(0, rows.length - limit), ruleId };
}
