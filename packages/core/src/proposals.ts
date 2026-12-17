import { createAccount, getAccount, updateAccount, type AccountType } from './accounts';
import { audit, emit } from './audit';
import { type Ctx, fail, requirePost, requirePropose, requireRead } from './ctx';
import type { Db } from './db';
import { ensureContact, getEntry, postEntryIn, reverseEntryIn, validateLines, type LineInput } from './entries';
import { recategorizeWaiting } from './categorizer';
import { assertDate } from './money';
import { assertOpenDates } from './periods';
import {
  amortizationPlan,
  amortizeIn,
  checkAmortization,
  defaultPrepaidAccount,
  getAmortization,
  undoAmortizationIn,
  type AmortizationInput,
} from './amortization';
import { createRuleIn, type RuleActions, type RuleConditions } from './rules';
import {
  categorizeIn,
  getTransaction,
  linesForCategorization,
  matchTransferIn,
  recategorizeIn,
  type CategorizeInput,
  type SourceTransaction,
} from './transactions';

export type ProposalKind =
  | 'categorize'
  | 'journal_entry'
  | 'recategorize'
  | 'transfer'
  | 'rule'
  | 'account_change'
  | 'reverse'
  | 'amortize'
  | 'unamortize';

export type ProposalStatus = 'open' | 'approved' | 'rejected' | 'superseded' | 'withdrawn';

export interface ProposalPayloads {
  categorize: { transactionId: string } & CategorizeInput;
  recategorize: { transactionId: string } & CategorizeInput;
  journal_entry: {
    date: string;
    memo: string;
    lines: (Omit<LineInput, 'contactId'> & { contactName?: string | null })[];
  };
  transfer: { transactionIdA: string; transactionIdB: string };
  rule: { name: string; conditions: RuleConditions; actions: RuleActions; priority?: number };
  account_change:
    | { op: 'create'; code: string; name: string; type: AccountType; subtype?: string; parentId?: string }
    | { op: 'rename'; accountId: string; name: string }
    | { op: 'deactivate'; accountId: string };
  reverse: { entryId: string; date?: string; memo?: string };
  amortize: { transactionId: string } & AmortizationInput;
  /** transactionId and expenseAccountId are copied from the schedule when proposed, for showing it. */
  unamortize: { scheduleId: string; transactionId?: string; expenseAccountId?: string };
}

export interface PreviewLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}

export interface Proposal {
  id: string;
  kind: ProposalKind;
  status: ProposalStatus;
  changeSet: string | null;
  summary: string;
  reasoning: string | null;
  confidence: number | null;
  payload: any;
  transactionId: string | null;
  resultingEntryId: string | null;
  actorKind: string;
  actorLabel: string;
  channel: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** Why it was withdrawn, such as its month being closed. */
  reviewNote: string | null;
  createdAt: string;
  /** The lines this would post, where that applies. */
  preview: PreviewLine[];
  comments: { id: string; actorKind: string; actorLabel: string; body: string; createdAt: string }[];
  /** The bank transaction it is about, and the category it moves from and to, so a list can say what it is. */
  subject: ProposalSubject | null;
}

export interface ProposalSubject {
  date: string;
  description: string;
  merchantName: string | null;
  /** Signed minor units from the account's point of view: positive is money in. */
  amount: number;
  /** The bank or card account it came through. */
  accountName: string;
  /** Where it is categorized now; null when it is not posted yet. */
  from: string | null;
  /** Where the proposal would put it. */
  to: string | null;
}

const toProposal = (r: Record<string, any>): Proposal => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  changeSet: r.change_set,
  summary: r.summary,
  reasoning: r.reasoning,
  confidence: r.confidence,
  payload: r.payload,
  transactionId: r.source_transaction_id,
  resultingEntryId: r.resulting_entry_id,
  actorKind: r.actor_kind,
  actorLabel: r.actor_label,
  channel: r.channel,
  reviewedBy: r.reviewed_by,
  reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
  reviewNote: r.review_note ?? null,
  createdAt: new Date(r.created_at).toISOString(),
  preview: [],
  comments: [],
  subject: null,
});

async function namedLines(ctx: Ctx, db: Db, lines: LineInput[]): Promise<PreviewLine[]> {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const rows = await db.query<{ id: string; code: string; name: string }>(
    `select id, code, name from accounts where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    fail('validation', `Unknown account id(s): ${missing.join(', ')}. Use list_accounts to find valid ids.`);
  }
  return lines.map((l) => ({
    accountId: l.accountId,
    accountCode: byId.get(l.accountId)!.code,
    accountName: byId.get(l.accountId)!.name,
    debit: l.debit ?? 0,
    credit: l.credit ?? 0,
  }));
}

/**
 * Validate a proposal's payload and work out the lines it would post. Runs when
 * a proposal is created (so an agent hears about mistakes at once) and again
 * when it is displayed.
 */
type TxnReader = (id: string) => Promise<SourceTransaction>;

/** Reads each transaction once for the life of one call: building a proposal looked the same one up twice. */
function txnReader(ctx: Ctx, db: Db): TxnReader {
  const seen = new Map<string, Promise<SourceTransaction>>();
  return (id) => {
    let found = seen.get(id);
    if (!found) {
      found = getTransaction(ctx, id, db);
      seen.set(id, found);
    }
    return found;
  };
}

/** The dates a proposal would post on if approved. */
async function datesTouched(
  ctx: Ctx,
  db: Db,
  kind: ProposalKind,
  payload: any,
  read: TxnReader = txnReader(ctx, db),
): Promise<(string | null | undefined)[]> {
  switch (kind) {
    case 'categorize':
    case 'recategorize': {
      const p = payload as ProposalPayloads['categorize'];
      const txn = await read(p.transactionId);
      if (p.postOn) return [p.postOn];
      // a recategorize reverses the old entry on its own date
      const old = kind === 'recategorize' && txn.entryId ? await getEntry({ ...ctx, db }, txn.entryId) : null;
      return [txn.date, old?.date];
    }
    case 'journal_entry':
      return [(payload as ProposalPayloads['journal_entry']).date];
    case 'transfer': {
      const p = payload as ProposalPayloads['transfer'];
      return [(await read(p.transactionIdA)).date, (await read(p.transactionIdB)).date];
    }
    case 'reverse': {
      const p = payload as ProposalPayloads['reverse'];
      return [p.date ?? (await getEntry({ ...ctx, db }, p.entryId)).date];
    }
    case 'amortize': {
      // checkAmortization refuses closed months itself; the payment's own date may move to the first open day
      const p = payload as ProposalPayloads['amortize'];
      return amortizationPlan(Math.abs((await read(p.transactionId)).amount), p.months, p.startDate).map((m) => m.date);
    }
    case 'unamortize': {
      // every monthly entry is reversed on its own date
      const p = payload as ProposalPayloads['unamortize'];
      return (await getAmortization({ ...ctx, db }, p.scheduleId, db)).entries.map((e) => e.date);
    }
    default:
      return [];
  }
}

async function previewFor(
  ctx: Ctx,
  db: Db,
  kind: ProposalKind,
  payload: any,
  strict: boolean,
  read: TxnReader = txnReader(ctx, db),
): Promise<PreviewLine[]> {
  switch (kind) {
    case 'categorize':
    case 'recategorize': {
      const p = payload as ProposalPayloads['categorize'];
      const txn = await read(p.transactionId);
      if (strict) {
        if (kind === 'categorize' && !['needs_review', 'proposed'].includes(txn.status)) {
          fail('conflict', `Transaction is ${txn.status}; ${txn.status === 'posted' ? 'use a recategorize proposal' : 'it cannot be categorized'}.`);
        }
        if (kind === 'recategorize' && txn.status !== 'posted') {
          fail('conflict', `Transaction is ${txn.status}; only a posted transaction can be recategorized.`);
        }
        if (txn.cryptoTransactionId) fail('validation', 'A crypto transaction is categorized with categorize_crypto_transaction, not a proposal.');
      }
      return namedLines(ctx, db, linesForCategorization(txn, p, null));
    }
    case 'journal_entry': {
      const p = payload as ProposalPayloads['journal_entry'];
      assertDate(p.date);
      validateLines(p.lines);
      return namedLines(ctx, db, p.lines);
    }
    case 'transfer': {
      const p = payload as ProposalPayloads['transfer'];
      const [a, b] = await Promise.all([read(p.transactionIdA), read(p.transactionIdB)]);
      if (a.amount !== -b.amount) fail('validation', 'The two sides of a transfer must be equal and opposite.');
      if (a.sourceAccountId === b.sourceAccountId) fail('validation', 'A transfer needs two different accounts.');
      const out = a.amount < 0 ? a : b;
      const inn = a.amount < 0 ? b : a;
      return namedLines(ctx, db, [
        { accountId: inn.ledgerAccountId, debit: Math.abs(out.amount) },
        { accountId: out.ledgerAccountId, credit: Math.abs(out.amount) },
      ]);
    }
    case 'reverse': {
      const p = payload as ProposalPayloads['reverse'];
      const entry = await getEntry({ ...ctx, db }, p.entryId);
      if (strict && entry.reversedByEntryId) fail('conflict', `Entry #${entry.entryNumber} is already reversed.`);
      return entry.lines.map((l) => ({
        accountId: l.accountId,
        accountCode: l.accountCode,
        accountName: l.accountName,
        debit: l.credit,
        credit: l.debit,
      }));
    }
    case 'amortize': {
      // the payment as it is booked to the prepaid account, then the first month's move into the expense
      const { transactionId, ...input } = payload as ProposalPayloads['amortize'];
      const checked = strict
        ? await checkAmortization(ctx, db, transactionId, input)
        : {
            txn: await read(transactionId),
            plan: amortizationPlan(Math.abs((await read(transactionId)).amount), input.months, input.startDate),
            prepaidAccountId: input.prepaidAccountId || (await defaultPrepaidAccount(ctx, db)) || '',
          };
      if (!checked.prepaidAccountId) return [];
      const first = checked.plan[0]!;
      return namedLines(ctx, db, [
        ...linesForCategorization(checked.txn, { accountId: checked.prepaidAccountId }, null),
        { accountId: input.expenseAccountId, debit: first.amount },
        { accountId: checked.prepaidAccountId, credit: first.amount },
      ]);
    }
    case 'unamortize': {
      // what it comes to: what is left in the prepaid account moves into the expense, all of it now
      const p = payload as ProposalPayloads['unamortize'];
      const schedule = await getAmortization({ ...ctx, db }, p.scheduleId, db);
      if (strict && schedule.status !== 'active') fail('conflict', 'This amortization was already undone.');
      return namedLines(ctx, db, [
        { accountId: schedule.expenseAccountId, debit: schedule.total },
        { accountId: schedule.prepaidAccountId, credit: schedule.total },
      ]);
    }
    case 'rule': {
      const p = payload as ProposalPayloads['rule'];
      if (!p.actions?.accountId) fail('validation', 'A rule must set an account.');
      await getAccount({ ...ctx, db }, p.actions.accountId);
      return [];
    }
    case 'account_change': {
      const p = payload as ProposalPayloads['account_change'];
      if (p.op === 'create') {
        if (!p.code || !p.name || !p.type) fail('validation', 'A new account needs code, name and type.');
      } else {
        await getAccount({ ...ctx, db }, p.accountId);
      }
      return [];
    }
    default:
      return fail('validation', `Unknown proposal kind "${kind}".`);
  }
}

export interface NewProposal<K extends ProposalKind = ProposalKind> {
  kind: K;
  payload: ProposalPayloads[K];
  summary: string;
  reasoning?: string | null;
  confidence?: number | null;
  changeSet?: string | null;
  idempotencyKey?: string | null;
}

/** Record a change for a person to approve. Nothing reaches the ledger here. */
export async function createProposal<K extends ProposalKind>(ctx: Ctx, input: NewProposal<K>): Promise<Proposal> {
  requirePropose(ctx);
  if (!input.summary?.trim()) fail('validation', 'A proposal needs a one-line summary.');
  const made = await ctx.db.tx(async (tx): Promise<{ id: string; proposal?: Proposal }> => {
    if (input.idempotencyKey) {
      const [existing] = await tx.query<{ id: string }>(
        `select id from proposals where company_id = $1 and idempotency_key = $2`,
        [ctx.companyId, input.idempotencyKey],
      );
      if (existing) return { id: existing.id };
    }
    const read = txnReader(ctx, tx);
    const preview = await previewFor(ctx, tx, input.kind, input.payload, true, read);
    // nothing dated in a closed month can change, so a proposal to change it is refused now, not on approval
    await assertOpenDates(ctx, await datesTouched(ctx, tx, input.kind, input.payload, read), tx);
    const transactionId =
      input.kind === 'categorize' || input.kind === 'recategorize' || input.kind === 'amortize'
        ? (input.payload as ProposalPayloads['categorize']).transactionId
        : null;
    if (transactionId) {
      // a newer proposal for the same transaction replaces the older one
      await tx.query(
        `update proposals set status = 'superseded', updated_at = now()
          where company_id = $1 and source_transaction_id = $2 and status = 'open'`,
        [ctx.companyId, transactionId],
      );
      if (input.kind === 'categorize' || input.kind === 'amortize') {
        await tx.query(
          `update source_transactions set status = 'proposed'
            where company_id = $1 and id = $2 and status = 'needs_review'`,
          [ctx.companyId, transactionId],
        );
      }
    }
    const [row] = await tx.query<Record<string, any>>(
      `insert into proposals
         (company_id, change_set, kind, summary, reasoning, confidence, payload, source_transaction_id,
          actor_kind, actor_id, actor_label, channel, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
       returning *`,
      [
        ctx.companyId,
        input.changeSet ?? null,
        input.kind,
        input.summary.trim(),
        input.reasoning ?? null,
        input.confidence ?? null,
        JSON.stringify(input.payload),
        transactionId,
        ctx.actor.kind,
        ctx.actor.id ?? null,
        ctx.actor.label,
        ctx.actor.channel,
        input.idempotencyKey ?? null,
      ],
    );
    await audit(ctx, 'proposal.created', 'proposal', row!.id, { kind: input.kind, summary: input.summary }, tx);
    await emit(tx, ctx.companyId, 'proposal.created', {
      proposalId: row!.id,
      kind: input.kind,
      summary: input.summary.trim(),
      changeSet: input.changeSet ?? null,
      actor: ctx.actor.label,
      channel: ctx.actor.channel,
    });
    // the proposal as just written, with the preview already worked out: reading it back cost the preview again
    const proposal = toProposal(row!);
    proposal.preview = preview;
    proposal.comments = [];
    return { id: row!.id, proposal };
  });
  return made.proposal ?? getProposal(ctx, made.id);
}

export async function getProposal(ctx: Ctx, id: string): Promise<Proposal> {
  requireRead(ctx);
  const [row] = await ctx.db.query<Record<string, any>>(`select * from proposals where company_id = $1 and id = $2`, [
    ctx.companyId,
    id,
  ]);
  if (!row) fail('not_found', `No proposal ${id} in this company.`);
  const [proposal] = await withDetail(ctx, [row!]);
  return proposal!;
}

/** Previews built at once; the pool has 10 connections and other requests need some. */
const PREVIEW_CONCURRENCY = 8;

/**
 * Previews and comments for proposal rows. Comments come in one query; previews a few at a time, since
 * one each in turn took about 300ms apiece against a remote database and a list of 200 never finished.
 */
async function withDetail(ctx: Ctx, rows: Record<string, any>[]): Promise<Proposal[]> {
  const proposals = rows.map(toProposal);
  const comments = proposals.length
    ? await ctx.db.query<Record<string, any>>(
        `select * from proposal_comments where company_id = $1 and proposal_id = any($2::uuid[]) order by created_at`,
        [ctx.companyId, proposals.map((p) => p.id)],
      )
    : [];
  const byProposal = new Map<string, Proposal['comments']>();
  for (const c of comments) {
    const list = byProposal.get(c.proposal_id) ?? [];
    list.push({
      id: c.id,
      actorKind: c.actor_kind,
      actorLabel: c.actor_label,
      body: c.body,
      createdAt: new Date(c.created_at).toISOString(),
    });
    byProposal.set(c.proposal_id, list);
  }
  let next = 0;
  const worker = async () => {
    while (next < proposals.length) {
      const p = proposals[next++]!;
      p.preview = await previewFor(ctx, ctx.db, p.kind, p.payload, false).catch(() => []);
    }
  };
  await Promise.all([Array.from({ length: Math.min(PREVIEW_CONCURRENCY, proposals.length) }, worker), attachSubjects(ctx, proposals)].flat());
  for (const p of proposals) p.comments = byProposal.get(p.id) ?? [];
  return proposals;
}

/** Each proposal's transaction, where it posts now and where it would go: two queries for the whole page. */
async function attachSubjects(ctx: Ctx, proposals: Proposal[]): Promise<void> {
  const txnIds = [...new Set(proposals.map((p) => p.transactionId ?? p.payload?.transactionId).filter((id): id is string => typeof id === 'string'))];
  const targetIds = [
    ...new Set(
      proposals
        .filter((p) => p.kind === 'categorize' || p.kind === 'recategorize' || p.kind === 'amortize' || p.kind === 'unamortize')
        .map((p) => (p.kind === 'amortize' || p.kind === 'unamortize' ? p.payload?.expenseAccountId : p.payload?.accountId))
        .filter((id): id is string => typeof id === 'string'),
    ),
  ];
  if (!txnIds.length) return;
  const [txns, targets] = await Promise.all([
    ctx.db.query<Record<string, any>>(
      `select t.id, t.posted_date::text as date, t.description, t.merchant_name, t.amount, sa.name as account_name,
              (select string_agg(distinct a.name, ', ')
                 from entry_lines l join accounts a on a.id = l.account_id
                where l.entry_id = t.entry_id and l.account_id <> sa.ledger_account_id) as current_category
         from source_transactions t
         join source_accounts sa on sa.id = t.source_account_id
        where t.company_id = $1 and t.id = any($2::uuid[])`,
      [ctx.companyId, txnIds],
    ),
    targetIds.length
      ? ctx.db.query<{ id: string; name: string }>(`select id, name from accounts where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, targetIds])
      : Promise.resolve([]),
  ]);
  const txnById = new Map(txns.map((t) => [t.id as string, t]));
  const nameById = new Map(targets.map((a) => [a.id, a.name]));
  for (const p of proposals) {
    const t = txnById.get(p.transactionId ?? p.payload?.transactionId);
    if (!t) continue;
    p.subject = {
      date: t.date,
      description: t.description,
      merchantName: t.merchant_name ?? null,
      amount: Number(t.amount),
      accountName: t.account_name,
      from: t.current_category ?? null,
      to:
        p.kind === 'amortize' && p.payload?.expenseAccountId
          ? `${nameById.get(p.payload.expenseAccountId) ?? 'Expense'}, over ${p.payload.months} months`
          : p.kind === 'unamortize' && p.payload?.expenseAccountId
            ? `${nameById.get(p.payload.expenseAccountId) ?? 'Expense'}, all at once`
            : (p.kind === 'categorize' || p.kind === 'recategorize') && p.payload?.accountId
            ? (nameById.get(p.payload.accountId) ?? null)
            : null,
    };
  }
}

export async function listProposals(
  ctx: Ctx,
  f: { status?: ProposalStatus; changeSet?: string; limit?: number } = {},
): Promise<Proposal[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select * from proposals
      where company_id = $1
        and ($2::text is null or status = $2)
        and ($3::text is null or change_set = $3)
      order by created_at desc limit $4`,
    [ctx.companyId, f.status ?? null, f.changeSet ?? null, Math.min(f.limit ?? 100, f.changeSet ? 2000 : 300)],
  );
  return withDetail(ctx, rows);
}

/** These proposals with their previews, built a few at once; ids not in this company are left out. */
export async function listProposalsById(ctx: Ctx, ids: string[]): Promise<Proposal[]> {
  requireRead(ctx);
  if (ids.length === 0) return [];
  const rows = await ctx.db.query<Record<string, any>>(
    `select * from proposals where company_id = $1 and id = any($2::uuid[]) order by created_at`,
    [ctx.companyId, ids],
  );
  return withDetail(ctx, rows);
}

/** How many proposals there are, without building each one. */
export async function countProposals(ctx: Ctx, f: { status?: ProposalStatus } = {}): Promise<number> {
  requireRead(ctx);
  const [row] = await ctx.db.query<{ n: number | string }>(
    `select count(*) as n from proposals where company_id = $1 and ($2::text is null or status = $2)`,
    [ctx.companyId, f.status ?? null],
  );
  return Number(row?.n ?? 0);
}

async function openProposal(ctx: Ctx, db: Db, id: string): Promise<Proposal> {
  const [row] = await db.query<Record<string, any>>(
    `select * from proposals where company_id = $1 and id = $2 for update`,
    [ctx.companyId, id],
  );
  if (!row) fail('not_found', `No proposal ${id} in this company.`);
  if (row!.status !== 'open') fail('conflict', `This proposal is already ${row!.status}.`);
  return toProposal(row!);
}

async function addComment(ctx: Ctx, db: Db, proposalId: string, body: string): Promise<void> {
  await db.query(
    `insert into proposal_comments (company_id, proposal_id, actor_kind, actor_label, body) values ($1, $2, $3, $4, $5)`,
    [ctx.companyId, proposalId, ctx.actor.kind, ctx.actor.label, body.trim()],
  );
}

/** Apply a proposal to the books. The entry records both who proposed and who approved. */
export async function approveProposal(ctx: Ctx, id: string, opts: { comment?: string } = {}): Promise<Proposal> {
  requirePost(ctx);
  const rule = await ctx.db.tx((tx) => approveIn(ctx, tx, id, opts));
  // a new rule goes to work on what is already waiting, not only on what arrives next
  if (rule) await recategorizeWaiting(ctx, { matching: rule.conditions });
  return getProposal(ctx, id);
}

/** Approve one proposal inside a transaction. Returns the rule it created, if it was a rule proposal. */
async function approveIn(ctx: Ctx, tx: Db, id: string, opts: { comment?: string } = {}): Promise<ProposalPayloads['rule'] | null> {
  {
    const p = await openProposal(ctx, tx, id);
    const explanation = [
      `Proposed by ${p.actorLabel} via ${p.channel}, approved by ${ctx.actor.label}.`,
      p.reasoning ? `Reason: ${p.reasoning}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    let entryId: string | null = null;
    switch (p.kind) {
      case 'categorize': {
        const { transactionId, ...input } = p.payload as ProposalPayloads['categorize'];
        // the proposal moved the transaction to "proposed"; categorizing expects it reviewable
        entryId = await categorizeIn(ctx, tx, transactionId, { ...input, explanation });
        break;
      }
      case 'recategorize': {
        const { transactionId, ...input } = p.payload as ProposalPayloads['recategorize'];
        entryId = await recategorizeIn(ctx, tx, transactionId, { ...input, explanation });
        break;
      }
      case 'journal_entry': {
        const payload = p.payload as ProposalPayloads['journal_entry'];
        const lines: LineInput[] = [];
        for (const { contactName, ...line } of payload.lines) {
          lines.push({
            ...line,
            contactId: contactName ? await ensureContact(tx, ctx.companyId, contactName) : null,
          });
        }
        entryId = await postEntryIn(ctx, tx, {
          date: payload.date,
          memo: payload.memo,
          lines,
          sourceType: 'proposal',
          sourceId: p.id,
          explanation,
        });
        break;
      }
      case 'transfer': {
        const payload = p.payload as ProposalPayloads['transfer'];
        entryId = await matchTransferIn(ctx, tx, payload.transactionIdA, payload.transactionIdB, explanation);
        break;
      }
      case 'reverse': {
        const payload = p.payload as ProposalPayloads['reverse'];
        // its bank lines go back to the review queue with it
        entryId = await reverseEntryIn(ctx, tx, payload.entryId, { date: payload.date, memo: payload.memo });
        break;
      }
      case 'amortize': {
        const { transactionId, ...input } = p.payload as ProposalPayloads['amortize'];
        // the proposal's own row is still open here; amortizeIn supersedes the others for this transaction
        entryId = (await amortizeIn(ctx, tx, transactionId, input, { explanation })).entryId;
        break;
      }
      case 'unamortize': {
        const payload = p.payload as ProposalPayloads['unamortize'];
        entryId = (await undoAmortizationIn(ctx, tx, payload.scheduleId, { explanation })).entryId;
        break;
      }
      case 'rule': {
        await createRuleIn(ctx, tx, p.payload as ProposalPayloads['rule']);
        break;
      }
      case 'account_change': {
        const payload = p.payload as ProposalPayloads['account_change'];
        const inTx = { ...ctx, db: tx };
        if (payload.op === 'create') await createAccount(inTx, payload);
        else if (payload.op === 'rename') await updateAccount(inTx, payload.accountId, { name: payload.name });
        else await updateAccount(inTx, payload.accountId, { isActive: false });
        break;
      }
    }
    await tx.query(
      `update proposals
          set status = 'approved', resulting_entry_id = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now()
        where company_id = $1 and id = $2`,
      [ctx.companyId, id, entryId, ctx.actor.label],
    );
    if (opts.comment?.trim()) await addComment(ctx, tx, id, opts.comment);
    await audit(ctx, 'proposal.approved', 'proposal', id, { entryId }, tx);
    await emit(tx, ctx.companyId, 'proposal.resolved', {
      proposalId: id,
      status: 'approved',
      summary: p.summary,
      entryId,
      reviewer: ctx.actor.label,
    });
    return p.kind === 'rule' ? (p.payload as ProposalPayloads['rule']) : null;
  }
}

export async function rejectProposal(ctx: Ctx, id: string, opts: { comment?: string } = {}): Promise<Proposal> {
  requirePost(ctx);
  await ctx.db.tx((tx) => rejectIn(ctx, tx, id, opts));
  return getProposal(ctx, id);
}

async function rejectIn(ctx: Ctx, tx: Db, id: string, opts: { comment?: string }): Promise<void> {
  {
    const p = await openProposal(ctx, tx, id);
    await tx.query(
      `update proposals set status = 'rejected', reviewed_by = $3, reviewed_at = now(), updated_at = now()
        where company_id = $1 and id = $2`,
      [ctx.companyId, id, ctx.actor.label],
    );
    if ((p.kind === 'categorize' || p.kind === 'amortize') && p.transactionId) {
      await tx.query(
        `update source_transactions set status = 'needs_review'
          where company_id = $1 and id = $2 and status = 'proposed'`,
        [ctx.companyId, p.transactionId],
      );
    }
    if (opts.comment?.trim()) await addComment(ctx, tx, id, opts.comment);
    await audit(ctx, 'proposal.rejected', 'proposal', id, { comment: opts.comment ?? null }, tx);
    await emit(tx, ctx.companyId, 'proposal.resolved', {
      proposalId: id,
      status: 'rejected',
      summary: p.summary,
      reviewer: ctx.actor.label,
    });
  }
}

/** Reject every open proposal in a change set, all or nothing. Returns how many. */
export async function rejectChangeSet(ctx: Ctx, changeSet: string, opts: { comment?: string } = {}): Promise<number> {
  requirePost(ctx);
  return ctx.db.tx(async (tx) => {
    const open = await tx.query<{ id: string }>(
      `select id from proposals where company_id = $1 and status = 'open' and change_set = $2 order by created_at`,
      [ctx.companyId, changeSet],
    );
    if (open.length === 0) fail('not_found', `No open proposals in change set "${changeSet}".`);
    for (const p of open) await rejectIn(ctx, tx, p.id, opts);
    return open.length;
  });
}

/** Revise an open proposal after review comments. */
export async function updateProposal(
  ctx: Ctx,
  id: string,
  patch: { payload?: unknown; summary?: string; reasoning?: string },
): Promise<Proposal> {
  requirePropose(ctx);
  await ctx.db.tx(async (tx) => {
    const p = await openProposal(ctx, tx, id);
    // Whoever proposed it may revise it, and so may anyone who could post it themselves. Anyone else would be
    // changing what a reviewer is about to approve under a summary they already read.
    const [by] = await tx.query<{ actor_kind: string; actor_id: string | null }>(
      `select actor_kind, actor_id from proposals where company_id = $1 and id = $2`,
      [ctx.companyId, id],
    );
    const theirs = by?.actor_kind === ctx.actor.kind && by.actor_id != null && by.actor_id === (ctx.actor.id ?? null);
    if (!theirs) requirePost(ctx);
    if (patch.payload !== undefined) await previewFor(ctx, tx, p.kind, patch.payload, true);
    await tx.query(
      `update proposals
          set payload = coalesce($3::jsonb, payload), summary = coalesce($4, summary),
              reasoning = coalesce($5, reasoning), updated_at = now()
        where company_id = $1 and id = $2`,
      [
        ctx.companyId,
        id,
        patch.payload === undefined ? null : JSON.stringify(patch.payload),
        patch.summary?.trim() || null,
        patch.reasoning ?? null,
      ],
    );
    await audit(ctx, 'proposal.updated', 'proposal', id, patch, tx);
  });
  return getProposal(ctx, id);
}

export async function commentOnProposal(ctx: Ctx, id: string, body: string): Promise<Proposal> {
  requirePropose(ctx);
  if (!body?.trim()) fail('validation', 'A comment cannot be empty.');
  await getProposal(ctx, id);
  await addComment(ctx, ctx.db, id, body);
  return getProposal(ctx, id);
}

/** How many open proposals each change set holds: a list shows a page of them, and this is the whole of it. */
export async function openChangeSets(ctx: Ctx): Promise<{ changeSet: string; open: number }[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<{ change_set: string; n: number | string }>(
    `select change_set, count(*) as n from proposals
      where company_id = $1 and status = 'open' and change_set is not null
      group by change_set`,
    [ctx.companyId],
  );
  return rows.map((r) => ({ changeSet: r.change_set, open: Number(r.n) }));
}

/** Approve every open proposal in a change set, all or nothing. */
export async function approveChangeSet(ctx: Ctx, changeSet: string): Promise<Proposal[]> {
  requirePost(ctx);
  const open = await ctx.db.query<{ id: string }>(
    `select id from proposals
      where company_id = $1 and status = 'open' and change_set = $2
      order by created_at asc`,
    [ctx.companyId, changeSet],
  );
  if (open.length === 0) fail('not_found', `No open proposals in change set "${changeSet}".`);
  await ctx.db.tx(async (tx) => {
    const inTx = { ...ctx, db: tx };
    for (const p of open) {
      const rule = await approveIn(ctx, tx, p.id);
      if (rule) await recategorizeWaiting(inTx, { matching: rule.conditions });
    }
  });
  // built once the set is in, a few at a time: building each inside the transaction made a long set slow
  return listProposalsById(
    ctx,
    open.map((p) => p.id),
  );
}
