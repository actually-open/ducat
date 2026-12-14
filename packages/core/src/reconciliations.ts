import { isDebitNormal, type AccountType } from './accounts';
import { audit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requireRead } from './ctx';
import type { Db } from './db';
import { assertDate, endOfMonth, isoDate } from './money';
import { closedThrough, longDate, monthName } from './periods';

/**
 * A reconciliation is a person's sign-off that a bank or card account agreed with its statement on a date. It keeps
 * the statement's balance and the ledger's as they were then, so a later change dated on or before the statement
 * shows up as drift rather than quietly undoing the sign-off.
 *
 * Every balance is in the account's own direction: what a bank account holds, what is owed on a card.
 */
export interface Reconciliation {
  id: string;
  accountId: string;
  accountName: string;
  statementDate: string;
  statementBalance: number;
  /** The ledger through statementDate when it was signed off. */
  ledgerBalance: number;
  /** Bank lines dated through statementDate that were still in review then: they explain part of a gap. */
  inReview: number;
  /** statementBalance - ledgerBalance - inReview, when it was signed off. Zero means it agreed. */
  difference: number;
  note: string | null;
  reconciledBy: string;
  reconciledAt: string;
  /**
   * How far the ledger through statementDate has moved since: the ledger now less ledgerBalance. Not zero means
   * something dated on or before the statement was posted or reversed afterwards, and it should be done again.
   */
  changedSince: number;
  /** The statement's month is closed, so this sign-off can no longer be replaced or removed. */
  final: boolean;
}

export interface ReconcilePreview {
  accountId: string;
  accountName: string;
  statementDate: string;
  ledgerBalance: number;
  inReview: number;
  inReviewCount: number;
  /** The last sign-off before this date, for its balance and the activity since. */
  previous: Reconciliation | null;
  /** A sign-off already on this date, which saving replaces. */
  existing: Reconciliation | null;
}

/** An account and where its reconciliations stand. */
export interface ReconcileAccount {
  accountId: string;
  code: string;
  name: string;
  subtype: 'bank' | 'credit_card';
  last: Reconciliation | null;
}

const RECONCILABLE = `a.type in ('asset', 'liability') and a.subtype in ('bank', 'credit_card')`;

async function reconcilable(ctx: Ctx, accountId: string, db: Db = ctx.db) {
  const [a] = await db.query<{ id: string; name: string; type: AccountType; subtype: string }>(
    `select a.id, a.name, a.type, a.subtype from accounts a where a.company_id = $1 and a.id = $2 and ${RECONCILABLE}`,
    [ctx.companyId, accountId],
  );
  if (!a) fail('not_found', 'No bank or card account with that id in this company.');
  return a!;
}

/** The ledger balance of one account through a date, and the bank lines still waiting through it, in its own direction. */
async function balancesAt(ctx: Ctx, account: { id: string; type: AccountType }, date: string, db: Db = ctx.db) {
  const [[l], [w]] = await Promise.all([
    db.query<{ net: number }>(
      `select coalesce(sum(l.debit) - sum(l.credit), 0) as net
         from entry_lines l join journal_entries e on e.id = l.entry_id
        where l.company_id = $1 and l.account_id = $2 and e.entry_date <= $3::date`,
      [ctx.companyId, account.id, date],
    ),
    db.query<{ total: number; n: number }>(
      `select coalesce(sum(t.amount), 0) as total, count(*)::int as n
         from source_transactions t join source_accounts sa on sa.id = t.source_account_id
        where t.company_id = $1 and sa.ledger_account_id = $2
          and t.status in ('needs_review', 'proposed') and t.posted_date <= $3::date`,
      [ctx.companyId, account.id, date],
    ),
  ]);
  const debitNormal = isDebitNormal(account.type);
  const net = Number(l?.net ?? 0);
  // a feed's amounts are signed from the account's view: money in is positive, and spending on a card raises what is owed
  const waiting = Number(w?.total ?? 0);
  return {
    ledger: debitNormal ? net : -net,
    inReview: debitNormal ? waiting : -waiting,
    inReviewCount: Number(w?.n ?? 0),
  };
}

const SELECT = `
  select r.*, r.statement_date::text as statement_text, a.name as account_name, a.type as account_type,
         coalesce((select sum(l.debit) - sum(l.credit) from entry_lines l join journal_entries e on e.id = l.entry_id
                    where l.company_id = r.company_id and l.account_id = r.account_id and e.entry_date <= r.statement_date), 0) as net_now
    from reconciliations r join accounts a on a.company_id = r.company_id and a.id = r.account_id`;

function toReconciliation(r: Record<string, any>, through: string | null): Reconciliation {
  const now = isDebitNormal(r.account_type) ? Number(r.net_now) : -Number(r.net_now);
  const statementDate = String(r.statement_text);
  return {
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    statementDate,
    statementBalance: Number(r.statement_balance),
    ledgerBalance: Number(r.ledger_balance),
    inReview: Number(r.in_review),
    difference: Number(r.difference),
    note: r.note ?? null,
    reconciledBy: r.reconciled_by_label,
    reconciledAt: new Date(r.created_at).toISOString(),
    changedSince: now - Number(r.ledger_balance),
    final: !!through && statementDate <= through,
  };
}

/** Every sign-off, newest statement first; for one account when accountId is given. */
export async function listReconciliations(ctx: Ctx, opts: { accountId?: string } = {}): Promise<Reconciliation[]> {
  requireRead(ctx);
  const [rows, through] = await Promise.all([
    ctx.db.query<Record<string, any>>(
      `${SELECT} where r.company_id = $1 and ($2::uuid is null or r.account_id = $2::uuid)
        order by r.statement_date desc, a.code`,
      [ctx.companyId, opts.accountId ?? null],
    ),
    closedThrough(ctx),
  ]);
  return rows.map((r) => toReconciliation(r, through));
}

/** Each bank and card account in the books, with its latest sign-off. */
export async function reconcileAccounts(ctx: Ctx): Promise<ReconcileAccount[]> {
  requireRead(ctx);
  const [accounts, all] = await Promise.all([
    ctx.db.query<{ id: string; code: string; name: string; subtype: 'bank' | 'credit_card' }>(
      `select a.id, a.code, a.name, a.subtype from accounts a
        where a.company_id = $1 and a.is_active and ${RECONCILABLE}
          and not exists (select 1 from accounts c where c.company_id = a.company_id and c.parent_id = a.id)
        order by a.code`,
      [ctx.companyId],
    ),
    listReconciliations(ctx),
  ]);
  return accounts.map((a) => ({
    accountId: a.id,
    code: a.code,
    name: a.name,
    subtype: a.subtype,
    last: all.find((r) => r.accountId === a.id) ?? null,
  }));
}

/** What the ledger says through a statement date, before a person enters the statement's balance. */
export async function previewReconciliation(ctx: Ctx, accountId: string, statementDate: string): Promise<ReconcilePreview> {
  requireRead(ctx);
  const date = assertDate(statementDate, 'statementDate');
  const account = await reconcilable(ctx, accountId);
  const [balances, history] = await Promise.all([balancesAt(ctx, account, date), listReconciliations(ctx, { accountId })]);
  return {
    accountId,
    accountName: account.name,
    statementDate: date,
    ledgerBalance: balances.ledger,
    inReview: balances.inReview,
    inReviewCount: balances.inReviewCount,
    previous: history.find((r) => r.statementDate < date) ?? null,
    existing: history.find((r) => r.statementDate === date) ?? null,
  };
}

/**
 * Sign off an account against its statement. The ledger's side is read now, never taken from the caller. A gap
 * needs a note saying why it is fine. A sign-off may be recorded for a closed month, since it changes nothing in the
 * books, but one already there can be replaced only while its month is open. People only, never an agent.
 */
export async function saveReconciliation(
  ctx: Ctx,
  input: { accountId: string; statementDate: string; statementBalance: number; note?: string | null },
): Promise<Reconciliation> {
  requireHumanAdmin(ctx);
  const date = assertDate(input.statementDate, 'statementDate');
  if (date > isoDate()) fail('validation', 'A statement cannot be dated in the future.');
  if (!Number.isSafeInteger(input.statementBalance)) fail('validation', 'statementBalance must be a whole number of minor units.');
  const note = input.note?.trim().slice(0, 500) || null;
  const id = await ctx.db.tx(async (tx) => {
    const account = await reconcilable(ctx, input.accountId, tx);
    // one sign-off per account at a time: a second one waits here and then sees the first
    await tx.query(`select 1 from accounts where company_id = $1 and id = $2 for update`, [ctx.companyId, account.id]);
    const [existing] = await tx.query<{ id: string }>(
      `select id from reconciliations where company_id = $1 and account_id = $2 and statement_date = $3::date`,
      [ctx.companyId, account.id, date],
    );
    if (existing) await assertReplaceable(ctx, date, tx);
    const b = await balancesAt(ctx, account, date, tx);
    const difference = input.statementBalance - b.ledger - b.inReview;
    if (difference !== 0 && !note) {
      fail('validation', `The statement and the books are ${(Math.abs(difference) / 100).toFixed(2)} apart. Say why in a note to sign off anyway.`);
    }
    const [row] = await tx.query<{ id: string }>(
      `insert into reconciliations
         (company_id, account_id, statement_date, statement_balance, ledger_balance, in_review, difference, note, reconciled_by, reconciled_by_label)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (company_id, account_id, statement_date) do update set
         statement_balance = excluded.statement_balance, ledger_balance = excluded.ledger_balance,
         in_review = excluded.in_review, difference = excluded.difference, note = excluded.note,
         reconciled_by = excluded.reconciled_by, reconciled_by_label = excluded.reconciled_by_label, created_at = now()
       returning id`,
      [ctx.companyId, account.id, date, input.statementBalance, b.ledger, b.inReview, difference, note, ctx.userId ?? null, ctx.actor.label],
    );
    await audit(
      ctx,
      'reconciliation.saved',
      'account',
      account.id,
      { account: account.name, statementDate: date, statementBalance: input.statementBalance, ledgerBalance: b.ledger, inReview: b.inReview, difference, note, replaced: !!existing },
      tx,
    );
    return row!.id;
  });
  const [r] = await ctx.db.query<Record<string, any>>(`${SELECT} where r.company_id = $1 and r.id = $2`, [ctx.companyId, id]);
  return toReconciliation(r!, await closedThrough(ctx));
}

/** Take back a sign-off, while its month is open. */
export async function deleteReconciliation(ctx: Ctx, id: string): Promise<void> {
  requireHumanAdmin(ctx);
  await ctx.db.tx(async (tx) => {
    const [r] = await tx.query<{ id: string; account_id: string; statement_date: string }>(
      `select id, account_id, statement_date::text as statement_date from reconciliations where company_id = $1 and id = $2 for update`,
      [ctx.companyId, id],
    );
    if (!r) fail('not_found', 'No such reconciliation.');
    await assertReplaceable(ctx, r!.statement_date, tx);
    await tx.query(`delete from reconciliations where company_id = $1 and id = $2`, [ctx.companyId, id]);
    await audit(ctx, 'reconciliation.removed', 'account', r!.account_id, { statementDate: r!.statement_date }, tx);
  });
}

async function assertReplaceable(ctx: Ctx, date: string, db: Db): Promise<void> {
  const through = await closedThrough(ctx, db);
  if (through && date <= through) {
    fail(
      'period_locked',
      `${monthName(date)} is closed, so its sign-off is final: the books are final through ${longDate(through)}. Reopen the month to redo it.`,
    );
  }
}

/** A bank or card account a month's close looks at. */
interface GapAccount {
  id: string;
  code: string;
  name: string;
}

/**
 * For the close checklist: the bank and card accounts with activity through a month's end (`needed`), those
 * with no sign-off dated in that month or later, and those whose sign-off has since drifted.
 */

export async function reconcileGaps(
  ctx: Ctx,
  month: string,
): Promise<{ accounts: number; needed: string[]; missing: GapAccount[]; drifted: GapAccount[]; apart: GapAccount[] }> {
  const start = `${month}-01`;
  const end = endOfMonth(start);
  const [accounts, all] = await Promise.all([
    ctx.db.query<GapAccount>(
      `select a.id, a.code, a.name from accounts a
        where a.company_id = $1 and a.is_active and ${RECONCILABLE}
          and exists (select 1 from entry_lines l join journal_entries e on e.id = l.entry_id
                       where l.company_id = a.company_id and l.account_id = a.id and e.entry_date <= $2::date)
        order by a.code`,
      [ctx.companyId, end],
    ),
    listReconciliations(ctx),
  ]);
  const missing: GapAccount[] = [];
  const drifted: GapAccount[] = [];
  const apart: GapAccount[] = [];
  for (const a of accounts) {
    const covering = all.filter((r) => r.accountId === a.id && r.statementDate >= start).at(-1);
    if (!covering) missing.push(a);
    else if (covering.changedSince !== 0) drifted.push(a);
    else if (covering.difference !== 0) apart.push(a);
  }
  return { accounts: accounts.length, needed: accounts.map((a) => a.id), missing, drifted, apart };
}
