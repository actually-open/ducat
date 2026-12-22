import { isBalanceSheet, isDebitNormal, type AccountType } from './accounts';
import { type Ctx, fail, requireRead } from './ctx';
import { addDays, addMonths, assertDate, endOfMonth, isoDate, startOfMonth } from './money';

/** Every figure in a report is a sum of entry lines; nothing is stored separately. */

export interface ReportRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  /** Signed in the account's normal direction. */
  amount: number;
  /** One amount per column when the report is split by month. */
  columns?: number[];
}

export interface ReportSection {
  key: string;
  title: string;
  rows: ReportRow[];
  total: number;
  columns?: number[];
}

interface Sums {
  account_id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  debit: number;
  credit: number;
}

/**
 * Which lines a report counts, by class and department: an id for that one, 'none' for lines without one, and
 * nothing for every line.
 */
export interface TrackingFilter {
  classId?: string | null;
  departmentId?: string | null;
}

/** The SQL condition on entry_lines alias l for a filter, with its parameters numbered from `next`. */
function trackingWhere(filter: TrackingFilter | undefined, next: number): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of [
    ['class_id', filter?.classId],
    ['department_id', filter?.departmentId],
  ] as const) {
    if (!value) continue;
    if (value === 'none') parts.push(`l.${column} is null`);
    else {
      params.push(value);
      parts.push(`l.${column} = $${next + params.length - 1}::uuid`);
    }
  }
  return { sql: parts.map((p) => ` and ${p}`).join(''), params };
}

// ------------------------------------------------------------------ days in the company's time zone
//
// Every date in the books is a UTC day, and stays one. A report asked for a day means that day where the
// company is, so the range asked for is turned into the stretch of UTC time it covers there (December 20 in
// Los Angeles is 08:00 UTC that day to 08:00 UTC the next) and an entry is placed by the exact moment of the
// transaction it was booked from. An entry with no such moment (a journal entry, a bank's own posting date) is
// placed by its date as before, and so is everything when the company has no time zone.

/** The company's time zone, in a query whose $1 is the company. */
const ZONE_SQL = `(select co.settings->>'timeZone' from companies co where co.id = $1)`;

/** Joined after journal_entries `e`: `m.at` is the moment of the transaction the entry came from, `m.zone` the company's zone. */
const MOMENT_JOIN = `
       left join lateral (
         select min(st.occurred_at) as at, ${ZONE_SQL} as zone
           from source_transactions st
          where st.company_id = e.company_id and st.entry_id = e.id and st.occurred_at is not null and ${ZONE_SQL} is not null
       ) m on true`;

/**
 * True when the entry's date is only the UTC day of its moment. A date the bank chose itself can differ from
 * it, and some feeds give a day dressed as midnight: neither says when in the day it happened.
 */
const TIMED = `(m.at is not null and (m.at at time zone 'UTC')::date = e.entry_date and (m.at at time zone 'UTC')::time <> time '00:00:00')`;

/** Entry `e` falls on or after the day in parameter `p`, as the company's clock has it. */
const since = (p: string) => `(case when ${TIMED} then m.at >= (${p}::date::timestamp at time zone m.zone) else e.entry_date >= ${p}::date end)`;
/** Entry `e` falls before the day in parameter `p`. */
const before = (p: string) => `(case when ${TIMED} then m.at < (${p}::date::timestamp at time zone m.zone) else e.entry_date < ${p}::date end)`;
/** Entry `e` falls on or before the day in parameter `p`. */
const until = (p: string) => `(case when ${TIMED} then m.at < ((${p}::date + 1)::timestamp at time zone m.zone) else e.entry_date <= ${p}::date end)`;
/** The day entry `e` falls on where the company is, for grouping. */
const LOCAL_DAY = `(case when ${TIMED} then (m.at at time zone m.zone)::date else e.entry_date end)`;

async function sums(ctx: Ctx, from: string | null, to: string, filter?: TrackingFilter): Promise<Sums[]> {
  const where = trackingWhere(filter, 4);
  return ctx.db.query<Sums>(
    `select a.id as account_id, a.code, a.name, a.type, a.subtype,
            coalesce(sum(l.debit), 0) as debit, coalesce(sum(l.credit), 0) as credit
       from accounts a
       join entry_lines l on l.company_id = a.company_id and l.account_id = a.id
       join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
      where a.company_id = $1
        and ($2::date is null or ${since('$2')})
        and ${until('$3')}${where.sql}
      group by a.id
      order by a.code`,
    [ctx.companyId, from, to, ...where.params],
  );
}

const signed = (s: Sums): number => (isDebitNormal(s.type) ? s.debit - s.credit : s.credit - s.debit);

const row = (s: Sums): ReportRow => ({
  accountId: s.account_id,
  code: s.code,
  name: s.name,
  type: s.type,
  subtype: s.subtype,
  amount: signed(s),
});

const total = (rows: ReportRow[]): number => rows.reduce((sum, r) => sum + r.amount, 0);

// ------------------------------------------------------------------ trial balance

export interface TrialBalance {
  asOf: string;
  rows: { accountId: string; code: string; name: string; type: AccountType; debit: number; credit: number }[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

export async function trialBalance(ctx: Ctx, opts: { asOf?: string } = {}): Promise<TrialBalance> {
  requireRead(ctx);
  const asOf = assertDate(opts.asOf ?? isoDate(), 'asOf');
  const rows = (await sums(ctx, null, asOf))
    .map((s) => {
      const net = s.debit - s.credit;
      return {
        accountId: s.account_id,
        code: s.code,
        name: s.name,
        type: s.type,
        debit: net > 0 ? net : 0,
        credit: net < 0 ? -net : 0,
      };
    })
    .filter((r) => r.debit !== 0 || r.credit !== 0);
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { asOf, rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

// ------------------------------------------------------------------ profit and loss

export interface ProfitAndLoss {
  from: string;
  to: string;
  basis: 'accrual';
  /** Column labels (YYYY-MM) when grouped by month. */
  months?: string[];
  /**
   * The columns when split by class or department instead: one per class with activity, then one for lines with
   * none (id null). Each row's and section's `columns` follow this order.
   */
  segments?: { id: string | null; name: string }[];
  netIncomeBySegment?: number[];
  /** The class or department filter the figures were read with, as given. */
  filter?: TrackingFilter;
  sections: ReportSection[];
  grossProfit: number;
  operatingIncome: number;
  netIncome: number;
  netIncomeByMonth?: number[];
  comparison?: { from: string; to: string; netIncome: number; income: number; expenses: number };
}

const PL_SECTIONS: { key: string; title: string; types: AccountType[] }[] = [
  { key: 'income', title: 'Income', types: ['income'] },
  { key: 'cogs', title: 'Cost of goods sold', types: ['cogs'] },
  { key: 'expense', title: 'Operating expenses', types: ['expense'] },
  { key: 'other_income', title: 'Other income', types: ['other_income'] },
  { key: 'other_expense', title: 'Other expenses', types: ['other_expense'] },
];

function plTotals(sections: ReportSection[], pick: (s: ReportSection) => number) {
  const get = (key: string) => pick(sections.find((s) => s.key === key)!);
  const grossProfit = get('income') - get('cogs');
  const operatingIncome = grossProfit - get('expense');
  const netIncome = operatingIncome + get('other_income') - get('other_expense');
  return { grossProfit, operatingIncome, netIncome };
}

export async function profitAndLoss(
  ctx: Ctx,
  opts: {
    from: string;
    to: string;
    byMonth?: boolean;
    /** Split the columns by class or by department. Not with byMonth. */
    by?: 'class' | 'department' | null;
    compare?: 'previous_period' | 'previous_year' | null;
  } & TrackingFilter,
): Promise<ProfitAndLoss> {
  requireRead(ctx);
  const from = assertDate(opts.from, 'from');
  const to = assertDate(opts.to, 'to');
  if (from > to) fail('validation', 'from must be on or before to.');
  if (opts.byMonth && opts.by) fail('validation', 'Split by month or by class, not both.');
  const filter: TrackingFilter = { classId: opts.classId || null, departmentId: opts.departmentId || null };
  for (const v of [filter.classId, filter.departmentId]) {
    if (v && v !== 'none' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
      fail('validation', 'classId and departmentId are an id or none.');
    }
  }
  const filtered = !!(filter.classId || filter.departmentId);

  const all = (await sums(ctx, from, to, filter)).filter((s) => !isBalanceSheet(s.type));
  const sections: ReportSection[] = PL_SECTIONS.map((def) => {
    const rows = all
      .filter((s) => def.types.includes(s.type))
      .map(row)
      .filter((r) => r.amount !== 0);
    return { key: def.key, title: def.title, rows, total: total(rows) };
  });
  const report: ProfitAndLoss = { from, to, basis: 'accrual', sections, ...plTotals(sections, (s) => s.total) };
  if (filtered) report.filter = filter;

  if (opts.byMonth) {
    const months: string[] = [];
    for (let m = startOfMonth(from); m <= to; m = addMonths(m, 1)) months.push(m.slice(0, 7));
    if (months.length > 36) fail('validation', 'A monthly report can span at most 36 months.');
    const where = trackingWhere(filter, 4);
    const monthly = await ctx.db.query<Record<string, any>>(
      `select l.account_id, to_char(${LOCAL_DAY}, 'YYYY-MM') as month,
              sum(l.debit) as debit, sum(l.credit) as credit
         from entry_lines l join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
        where l.company_id = $1 and ${since('$2')} and ${until('$3')}${where.sql}
        group by l.account_id, month`,
      [ctx.companyId, from, to, ...where.params],
    );
    const lookup = new Map<string, { debit: number; credit: number }>();
    for (const m of monthly) lookup.set(`${m.account_id}|${m.month}`, { debit: m.debit, credit: m.credit });
    for (const section of sections) {
      for (const r of section.rows) {
        r.columns = months.map((month) => {
          const v = lookup.get(`${r.accountId}|${month}`);
          if (!v) return 0;
          return isDebitNormal(r.type) ? v.debit - v.credit : v.credit - v.debit;
        });
      }
      section.columns = months.map((_, i) => section.rows.reduce((s, r) => s + (r.columns?.[i] ?? 0), 0));
    }
    report.months = months;
    report.netIncomeByMonth = months.map((_, i) => plTotals(sections, (s) => s.columns?.[i] ?? 0).netIncome);
  }

  if (opts.by) {
    const column = opts.by === 'class' ? 'class_id' : 'department_id';
    const where = trackingWhere(filter, 4);
    const split = await ctx.db.query<Record<string, any>>(
      `select l.account_id, l.${column} as segment, t.name as segment_name, sum(l.debit) as debit, sum(l.credit) as credit
         from entry_lines l
         join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
         left join tracking_categories t on t.id = l.${column}
        where l.company_id = $1 and ${since('$2')} and ${until('$3')}${where.sql}
        group by l.account_id, l.${column}, t.name`,
      [ctx.companyId, from, to, ...where.params],
    );
    const rowIds = new Set(sections.flatMap((s) => s.rows.map((r) => r.accountId)));
    const named = new Map<string, string>();
    let untagged = false;
    for (const r of split) {
      if (!rowIds.has(r.account_id)) continue;
      if (r.segment) named.set(r.segment, r.segment_name);
      else untagged = true;
    }
    const segments: { id: string | null; name: string }[] = [...named]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (untagged || segments.length === 0) segments.push({ id: null, name: opts.by === 'class' ? 'No class' : 'No department' });
    const lookup = new Map<string, { debit: number; credit: number }>();
    for (const r of split) lookup.set(`${r.account_id}|${r.segment ?? ''}`, { debit: Number(r.debit), credit: Number(r.credit) });
    for (const section of sections) {
      for (const r of section.rows) {
        r.columns = segments.map((seg) => {
          const v = lookup.get(`${r.accountId}|${seg.id ?? ''}`);
          if (!v) return 0;
          return isDebitNormal(r.type) ? v.debit - v.credit : v.credit - v.debit;
        });
      }
      section.columns = segments.map((_, i) => section.rows.reduce((s, r) => s + (r.columns?.[i] ?? 0), 0));
    }
    report.segments = segments;
    report.netIncomeBySegment = segments.map((_, i) => plTotals(sections, (s) => s.columns?.[i] ?? 0).netIncome);
  }

  if (opts.compare) {
    let cFrom: string;
    let cTo: string;
    if (opts.compare === 'previous_year') {
      cFrom = `${Number(from.slice(0, 4)) - 1}${from.slice(4)}`;
      cTo = `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`;
    } else {
      const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
      const end = new Date(Date.parse(from) - 86400000);
      cTo = isoDate(end);
      cFrom = isoDate(new Date(end.getTime() - (days - 1) * 86400000));
    }
    const prior = await profitAndLoss(ctx, { from: cFrom, to: cTo, ...filter });
    const sec = (key: string) => prior.sections.find((s) => s.key === key)!.total;
    report.comparison = {
      from: cFrom,
      to: cTo,
      netIncome: prior.netIncome,
      income: sec('income') + sec('other_income'),
      expenses: sec('cogs') + sec('expense') + sec('other_expense'),
    };
  }
  return report;
}

// ------------------------------------------------------------------ balance sheet

export interface BalanceSheet {
  asOf: string;
  sections: ReportSection[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  /** Assets minus liabilities minus equity; zero when the books balance. */
  difference: number;
}

export async function balanceSheet(ctx: Ctx, opts: { asOf?: string } = {}): Promise<BalanceSheet> {
  requireRead(ctx);
  const asOf = assertDate(opts.asOf ?? isoDate(), 'asOf');
  const [all, [company]] = await Promise.all([
    sums(ctx, null, asOf),
    ctx.db.query<{ fiscal_year_start_month: number }>(`select fiscal_year_start_month from companies where id = $1`, [
      ctx.companyId,
    ]),
  ]);
  const section = (key: string, title: string, type: AccountType): ReportSection => {
    const rows = all
      .filter((s) => s.type === type)
      .map(row)
      .filter((r) => r.amount !== 0);
    return { key, title, rows, total: total(rows) };
  };
  const assets = section('assets', 'Assets', 'asset');
  const liabilities = section('liabilities', 'Liabilities', 'liability');
  const equity = section('equity', 'Equity', 'equity');

  // Income and expense accounts are never closed by an entry. Their balance to
  // date is earnings: prior fiscal years roll into retained earnings, the
  // current year shows as net income.
  const startMonth = company?.fiscal_year_start_month ?? 1;
  const year = Number(asOf.slice(0, 4));
  const month = Number(asOf.slice(5, 7));
  const fyYear = month >= startMonth ? year : year - 1;
  const fyStart = `${fyYear}-${String(startMonth).padStart(2, '0')}-01`;

  const earnings = (rows: Sums[]) =>
    rows.filter((s) => !isBalanceSheet(s.type)).reduce((sum, s) => sum + (s.credit - s.debit), 0);
  const lifetime = earnings(all);
  const currentYear = earnings(await sums(ctx, fyStart, asOf));
  const priorYears = lifetime - currentYear;

  const computed = (code: string, name: string, amount: number): ReportRow => ({
    accountId: '',
    code,
    name,
    type: 'equity',
    subtype: 'computed',
    amount,
  });
  if (priorYears !== 0) equity.rows.push(computed('', 'Retained earnings from prior years', priorYears));
  if (currentYear !== 0) equity.rows.push(computed('', 'Net income this fiscal year', currentYear));
  equity.total = total(equity.rows);

  return {
    asOf,
    sections: [assets, liabilities, equity],
    totalAssets: assets.total,
    totalLiabilities: liabilities.total,
    totalEquity: equity.total,
    difference: assets.total - liabilities.total - equity.total,
  };
}

// ------------------------------------------------------------------ general ledger

export interface LedgerLine {
  entryId: string;
  entryNumber: number;
  date: string;
  memo: string;
  lineMemo: string | null;
  contactName: string | null;
  debit: number;
  credit: number;
  /** Running balance in the account's normal direction. */
  balance: number;
}

export interface LedgerAccount {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  openingBalance: number;
  closingBalance: number;
  totalDebit: number;
  totalCredit: number;
  lines: LedgerLine[];
}

export async function generalLedger(
  ctx: Ctx,
  opts: { from: string; to: string; accountId?: string; limitPerAccount?: number },
): Promise<{ from: string; to: string; accounts: LedgerAccount[] }> {
  requireRead(ctx);
  const from = assertDate(opts.from, 'from');
  const to = assertDate(opts.to, 'to');
  const accounts = await ctx.db.query<Record<string, any>>(
    `select a.id, a.code, a.name, a.type,
            coalesce((select sum(l.debit) - sum(l.credit)
                        from entry_lines l join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
                       where l.company_id = a.company_id and l.account_id = a.id and ${before('$2')}), 0) as opening
       from accounts a
      where a.company_id = $1 and ($3::uuid is null or a.id = $3::uuid)
      order by a.code`,
    [ctx.companyId, from, opts.accountId ?? null],
  );
  const lines = await ctx.db.query<Record<string, any>>(
    `select l.account_id, l.debit, l.credit, l.memo as line_memo, e.id as entry_id, e.entry_number,
            e.entry_date, e.memo, c.name as contact_name
       from entry_lines l
       join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
       left join contacts c0 on c0.id = l.contact_id
       left join contacts c on c.id = coalesce(c0.merged_into, c0.id)
      where l.company_id = $1 and ${since('$2')} and ${until('$3')}
        and ($4::uuid is null or l.account_id = $4::uuid)
      order by e.entry_date, e.entry_number, l.line_no`,
    [ctx.companyId, from, to, opts.accountId ?? null],
  );
  const byAccount = new Map<string, Record<string, any>[]>();
  for (const l of lines) {
    const list = byAccount.get(l.account_id) ?? [];
    list.push(l);
    byAccount.set(l.account_id, list);
  }
  const result: LedgerAccount[] = [];
  for (const a of accounts) {
    const debitNormal = isDebitNormal(a.type);
    const opening = debitNormal ? a.opening : -a.opening;
    const mine = byAccount.get(a.id) ?? [];
    if (mine.length === 0 && opening === 0 && !opts.accountId) continue;
    let balance = opening;
    let totalDebit = 0;
    let totalCredit = 0;
    const out: LedgerLine[] = mine.map((l) => {
      balance += debitNormal ? l.debit - l.credit : l.credit - l.debit;
      totalDebit += l.debit;
      totalCredit += l.credit;
      return {
        entryId: l.entry_id,
        entryNumber: l.entry_number,
        date: l.entry_date,
        memo: l.memo,
        lineMemo: l.line_memo,
        contactName: l.contact_name,
        debit: l.debit,
        credit: l.credit,
        balance,
      };
    });
    const cap = opts.limitPerAccount;
    result.push({
      accountId: a.id,
      code: a.code,
      name: a.name,
      type: a.type,
      openingBalance: opening,
      closingBalance: balance,
      totalDebit,
      totalCredit,
      lines: cap ? out.slice(-cap) : out,
    });
  }
  return { from, to, accounts: result };
}

// ------------------------------------------------------------------ cash

export interface CashSummary {
  asOf: string;
  /**
   * Cash across bank accounts as the bank would report it: what the ledger holds plus
   * bank activity that has arrived but is still waiting in review.
   */
  totalCash: number;
  /** The part of totalCash that is still in review, so not in the ledger yet (net; can be negative). */
  cashNotYetPosted: number;
  /** How many bank transactions that is. */
  cashTransactionsInReview: number;
  accounts: { accountId: string; code: string; name: string; balance: number; notYetPosted: number }[];
  /** Owed across credit cards: the ledger balance plus card activity received but not yet posted. */
  creditCardsOwed: number;
  /** The part of creditCardsOwed that is still waiting in review, so not in the ledger yet. */
  cardsNotYetPosted: number;
  /**
   * What the company's connected crypto is worth: the sum of each wallet's balance in dollars when it was last read,
   * never what the books say went in. A wallet that has not been read is left out. For an earlier day, which nobody
   * can read now, it is what the books say.
   */
  investments: {
    total: number;
    accounts: { accountId: string; code: string; name: string; balance: number }[];
  };
  thisMonth: { moneyIn: number; moneyOut: number; net: number };
  /**
   * Average monthly net cash change over the last three full months, leaving
   * out money raised or borrowed; negative is burn.
   */
  averageMonthlyNet: number;
  /** Months of cash left at the average burn, or null when cash is not falling. */
  runwayMonths: number | null;
  /** Total cash on each day back to the first bank movement (at least 90 days, at most five years), oldest first. */
  trend: { date: string; cash: number }[];
}

/** How far back the cash trend goes at most: five years of days. */
const TREND_MAX_DAYS = 5 * 366;

export async function cashSummary(ctx: Ctx, opts: { asOf?: string } = {}): Promise<CashSummary> {
  requireRead(ctx);
  const asOf = assertDate(opts.asOf ?? isoDate(), 'asOf');
  const cashAccountsP = ctx.db.query<Record<string, any>>(
    `select a.id, a.code, a.name, a.subtype,
            exists (select 1 from accounts c where c.parent_id = a.id) as is_parent,
            coalesce(sum(l.debit) filter (where e.entry_date <= $2::date), 0)
          - coalesce(sum(l.credit) filter (where e.entry_date <= $2::date), 0) as balance
       from accounts a
       left join entry_lines l on l.company_id = a.company_id and l.account_id = a.id
       left join journal_entries e on e.id = l.entry_id
      where a.company_id = $1 and a.subtype in ('bank', 'credit_card') and a.is_active
      group by a.id order by a.code`,
    [ctx.companyId, asOf],
  );
  // Bank activity that has arrived but nobody has categorized yet. The money has moved all the
  // same, so it counts toward cash here; leaving it out makes a new company look overdrawn until
  // every deposit is reviewed.
  const waitingBankP = ctx.db.query<Record<string, any>>(
    `select t.posted_date as day, sa.ledger_account_id as account_id,
            -- the other half is in one of our own bank accounts: a movement, not money in or out
            coalesce(t.suggestion->>'method' = 'transfer' and exists (
              select 1 from source_transactions o
                join source_accounts osa on osa.id = o.source_account_id
                join accounts oa on oa.id = osa.ledger_account_id
               where o.id = (case when t.suggestion->>'counterpartTransactionId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (t.suggestion->>'counterpartTransactionId')::uuid end) and oa.subtype = 'bank'), false) as internal,
            -- suggested as money raised or borrowed: it is cash, but it is not what the company earns
            coalesce((select fa.type = 'equity' or fa.subtype = 'long_term_liability' from accounts fa
                       where fa.id = (case when t.suggestion->>'accountId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (t.suggestion->>'accountId')::uuid end)), false) as financing,
            coalesce(sum(t.amount) filter (where t.amount > 0), 0) as money_in,
            coalesce(-sum(t.amount) filter (where t.amount < 0), 0) as money_out,
            count(*) as n
       from source_transactions t
       join source_accounts sa on sa.id = t.source_account_id
       join accounts a on a.id = sa.ledger_account_id
      where t.company_id = $1 and a.subtype = 'bank'
        and t.status in ('needs_review', 'proposed') and t.posted_date <= $2::date
      group by 1, 2, 3, 4`,
    [ctx.companyId, asOf],
  );
  // card charges that have arrived but are still in review are owed all the same
  const waitingP = ctx.db.query<{ amount: number }>(
    `select coalesce(sum(t.amount), 0) as amount
       from source_transactions t
       join source_accounts sa on sa.id = t.source_account_id
      where t.company_id = $1 and sa.kind = 'credit_card'
        and t.status in ('needs_review', 'proposed') and t.posted_date <= $2::date`,
    [ctx.companyId, asOf],
  );
  // the three reads above go at once: in turn they cost three round trips
  // the first bank movement, for how far back the trend goes
  const firstP = ctx.db.query<{ first: string | null }>(
    `select min(e.entry_date)::text as first
       from entry_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a on a.id = l.account_id
      where l.company_id = $1 and a.subtype = 'bank' and e.entry_date <= $2::date`,
    [ctx.companyId, asOf],
  );
  // what a wallet is worth is only known as of now
  const today = asOf >= isoDate();
  const investmentsP = ctx.db.query<Record<string, any>>(
    `select a.id, a.code, a.name,
            case when $3::boolean then sum(sa.reported_balance)
                 else coalesce((select sum(l.debit - l.credit) from entry_lines l join journal_entries e on e.id = l.entry_id
                                 where l.company_id = a.company_id and l.account_id = a.id and e.entry_date <= $2::date), 0) end as balance
       from source_accounts sa
       join connections c on c.company_id = sa.company_id and c.id = sa.connection_id
       join accounts a on a.company_id = sa.company_id and a.id = sa.ledger_account_id
      where sa.company_id = $1 and sa.kind = 'wallet' and c.status <> 'disconnected' and sa.reported_balance is not null
      group by a.id order by a.code`,
    [ctx.companyId, asOf, today],
  );
  const [cashAccounts, waitingBank, waiting, [firstRow], held] = await Promise.all([cashAccountsP, waitingBankP, waitingP, firstP, investmentsP]);
  const investments = held
    .map((a) => ({ accountId: a.id as string, code: a.code as string, name: a.name as string, balance: Number(a.balance) }))
    // the most valuable first
    .sort((a, b) => b.balance - a.balance);
  const waitingByAccount = new Map<string, number>();
  let cashNotYetPosted = 0;
  let cashTransactionsInReview = 0;
  for (const w of waitingBank) {
    const net = Number(w.money_in) - Number(w.money_out);
    waitingByAccount.set(w.account_id, (waitingByAccount.get(w.account_id) ?? 0) + net);
    cashNotYetPosted += net;
    cashTransactionsInReview += Number(w.n);
  }

  const banks = cashAccounts
    .filter((a) => a.subtype === 'bank')
    .map((a) => ({
      id: a.id as string,
      code: a.code as string,
      name: a.name as string,
      is_parent: !!a.is_parent,
      balance: Number(a.balance),
      notYetPosted: waitingByAccount.get(a.id) ?? 0,
    }))
    // the "Cash and Bank" parent only shows if something was posted to it directly
    .filter((a) => !(a.is_parent && a.balance === 0 && a.notYetPosted === 0));
  const cards = cashAccounts.filter((a) => a.subtype === 'credit_card');
  const totalCash = banks.reduce((s, a) => s + a.balance + a.notYetPosted, 0);

  // signed from the card's point of view, so spending is negative
  const cardsNotYetPosted = -Number(waiting[0]?.amount ?? 0);

  // the trend goes back to the first bank movement, at least 90 days and at most five years
  const firstWaiting = waitingBank.reduce<string | null>((min, w) => (min === null || w.day < min ? w.day : min), null);
  const earliest = [firstRow?.first ?? null, firstWaiting].filter((d): d is string => !!d).sort()[0];
  const spanDays = earliest ? Math.round((Date.parse(asOf) - Date.parse(earliest)) / 86400000) + 1 : 0;
  const trendDays = Math.min(Math.max(spanDays, 90), TREND_MAX_DAYS);

  // daily net movement across bank accounts, for the trend and the monthly figures
  const start = isoDate(new Date(Date.parse(asOf) - (trendDays - 1) * 86400000));
  const flowStart = addMonths(startOfMonth(asOf), -3);
  const daily = await ctx.db.query<{ day: string; money_in: number; money_out: number; financing: number; opening: number }>(
    `select e.entry_date as day,
            coalesce(sum(l.debit) filter (where e.source_type <> 'opening'), 0) as money_in,
            coalesce(sum(l.credit) filter (where e.source_type <> 'opening'), 0) as money_out,
            -- what an account already held when it was connected: cash, but nobody was paid or paid us
            coalesce(sum(l.debit - l.credit) filter (where e.source_type = 'opening'), 0) as opening,
            -- money raised or borrowed (and repaid): the other side is equity or a loan
            coalesce(sum(l.debit - l.credit) filter (where e.source_type <> 'opening' and exists (
              select 1 from entry_lines f join accounts fa on fa.id = f.account_id
               where f.entry_id = l.entry_id and (fa.type = 'equity' or fa.subtype = 'long_term_liability'))), 0) as financing
       from entry_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a on a.id = l.account_id
      where l.company_id = $1 and a.subtype = 'bank'
        and e.entry_date between $2::date and $3::date
        -- movements between two bank accounts are not money in or out
        and not exists (
          select 1 from entry_lines o join accounts oa on oa.id = o.account_id
           where o.entry_id = l.entry_id and o.id <> l.id and oa.subtype = 'bank'
             and (select count(*) from entry_lines x where x.entry_id = l.entry_id) = 2)
      group by e.entry_date order by e.entry_date`,
    [ctx.companyId, flowStart < start ? flowStart : start, asOf],
  );
  const windowStart = flowStart < start ? flowStart : start;
  /** Each day's cash movement, posted or still in review. */
  const days = new Map<string, { moneyIn: number; moneyOut: number; financing: number; net: number }>();
  const onDay = (day: string) => {
    let d = days.get(day);
    if (!d) days.set(day, (d = { moneyIn: 0, moneyOut: 0, financing: 0, net: 0 }));
    return d;
  };
  for (const d of daily) {
    const on = onDay(d.day);
    on.moneyIn += Number(d.money_in);
    on.moneyOut += Number(d.money_out);
    on.financing += Number(d.financing);
    on.net += Number(d.money_in) - Number(d.money_out) + Number(d.opening);
  }
  for (const w of waitingBank) {
    if (w.day < windowStart) continue;
    const on = onDay(w.day);
    on.net += Number(w.money_in) - Number(w.money_out);
    if (w.internal) continue;
    on.moneyIn += Number(w.money_in);
    on.moneyOut += Number(w.money_out);
    if (w.financing) on.financing += Number(w.money_in) - Number(w.money_out);
  }

  const trend: { date: string; cash: number }[] = [];
  let running = totalCash;
  for (let i = 0; i < trendDays; i++) {
    const day = isoDate(new Date(Date.parse(asOf) - i * 86400000));
    trend.push({ date: day, cash: running });
    running -= days.get(day)?.net ?? 0;
  }
  trend.reverse();

  const monthStart = startOfMonth(asOf);
  const flows = [...days.entries()].map(([day, d]) => ({ day, ...d }));
  const inMonth = flows.filter((d) => d.day >= monthStart);
  const moneyIn = inMonth.reduce((s, d) => s + d.moneyIn, 0);
  const moneyOut = inMonth.reduce((s, d) => s + d.moneyOut, 0);

  const priorMonths = [1, 2, 3].map((n) => addMonths(monthStart, -n));
  const monthNet = priorMonths.map((m) =>
    flows
      .filter((d) => d.day >= m && d.day <= endOfMonth(m))
      .reduce((s, d) => s + d.moneyIn - d.moneyOut - d.financing, 0),
  );
  const active = monthNet.filter((_, i) => flows.some((d) => d.day >= priorMonths[i]! && d.day <= endOfMonth(priorMonths[i]!)));
  const averageMonthlyNet = active.length ? Math.round(active.reduce((s, n) => s + n, 0) / active.length) : 0;
  const runwayMonths =
    averageMonthlyNet < 0 && totalCash > 0 ? Math.round((totalCash / -averageMonthlyNet) * 10) / 10 : null;

  return {
    asOf,
    totalCash,
    cashNotYetPosted,
    cashTransactionsInReview,
    accounts: banks.map((a) => ({
      accountId: a.id,
      code: a.code,
      name: a.name,
      balance: a.balance + a.notYetPosted,
      notYetPosted: a.notYetPosted,
    })),
    creditCardsOwed: cards.reduce((s, a) => s - a.balance, 0) + cardsNotYetPosted,
    cardsNotYetPosted,
    investments: {
      total: investments.reduce((s, a) => s + a.balance, 0),
      accounts: investments,
    },
    thisMonth: { moneyIn, moneyOut, net: moneyIn - moneyOut },
    averageMonthlyNet,
    runwayMonths,
    trend,
  };
}

// ------------------------------------------------------------------ spend by vendor

export async function spendByVendor(
  ctx: Ctx,
  opts: { from: string; to: string; limit?: number },
): Promise<{ contactId: string; name: string; total: number; count: number }[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select c.id, c.name, sum(l.debit) - sum(l.credit) as total, count(distinct l.entry_id) as n
       from entry_lines l
       join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
       join accounts a on a.id = l.account_id
       join contacts c0 on c0.id = l.contact_id
       join contacts c on c.id = coalesce(c0.merged_into, c0.id)
      where l.company_id = $1 and a.type in ('expense', 'cogs', 'other_expense')
        and ${since('$2')} and ${until('$3')}
      group by c.id
      order by total desc
      limit $4`,
    [ctx.companyId, assertDate(opts.from, 'from'), assertDate(opts.to, 'to'), Math.min(opts.limit ?? 25, 200)],
  );
  return rows.map((r) => ({ contactId: r.id, name: r.name, total: r.total, count: r.n }));
}

// ------------------------------------------------------------------ revenue by day

export interface RevenueAccount {
  accountId: string;
  code: string;
  name: string;
  /** Total across the report's range, in minor units. */
  total: number;
}

export interface RevenueDay {
  /** YYYY-MM-DD */
  date: string;
  /** Total revenue on this day, in minor units. */
  total: number;
  /** One amount per account in `accounts`, in the same order (minor units). */
  byAccount: number[];
}

export interface DailyRevenue {
  from: string;
  to: string;
  /** Revenue sub-accounts with activity in this range, largest total first. */
  accounts: RevenueAccount[];
  /** Every calendar day from `from` through `to`, oldest first. */
  days: RevenueDay[];
  /** Sum of revenue across the range, in minor units. */
  total: number;
}

/** Daily revenue broken down by each revenue sub-account, placed in the company's time zone. */
export async function revenueByDay(ctx: Ctx, opts: { from: string; to: string }): Promise<DailyRevenue> {
  requireRead(ctx);
  const from = assertDate(opts.from, 'from');
  const to = assertDate(opts.to, 'to');
  if (from > to) fail('validation', 'from must be on or before to.');
  const spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (spanDays > 732) fail('validation', 'A daily revenue report can span at most 2 years.');

  const rows = await ctx.db.query<{ account_id: string; code: string; name: string; day: string; amount: number }>(
    `select a.id as account_id, a.code, a.name,
            to_char(${LOCAL_DAY}, 'YYYY-MM-DD') as day,
            coalesce(sum(l.credit) - sum(l.debit), 0) as amount
       from entry_lines l
       join journal_entries e on e.id = l.entry_id${MOMENT_JOIN}
       join accounts a on a.id = l.account_id
      where l.company_id = $1
        and a.type in ('income', 'other_income')
        and ${since('$2')}
        and ${until('$3')}
      group by a.id, a.code, a.name, day`,
    [ctx.companyId, from, to],
  );

  const byAccount = new Map<string, { accountId: string; code: string; name: string; total: number; nonZero: boolean }>();
  const cells = new Map<string, number>();
  for (const r of rows) {
    const amount = Number(r.amount);
    if (amount === 0) continue;
    let acc = byAccount.get(r.account_id);
    if (!acc) {
      acc = { accountId: r.account_id, code: r.code, name: r.name, total: 0, nonZero: false };
      byAccount.set(r.account_id, acc);
    }
    acc.total += amount;
    acc.nonZero = true;
    cells.set(`${r.account_id}|${r.day}`, (cells.get(`${r.account_id}|${r.day}`) ?? 0) + amount);
  }

  const accounts: RevenueAccount[] = [...byAccount.values()]
    .filter((a) => a.nonZero)
    .sort((a, b) => b.total - a.total || a.code.localeCompare(b.code))
    .map(({ accountId, code, name, total }) => ({ accountId, code, name, total }));

  const days: RevenueDay[] = [];
  let grandTotal = 0;
  for (let i = 0; i < spanDays; i++) {
    const date = addDays(from, i);
    const values = accounts.map((a) => cells.get(`${a.accountId}|${date}`) ?? 0);
    const dayTotal = values.reduce((s, v) => s + v, 0);
    grandTotal += dayTotal;
    days.push({ date, total: dayTotal, byAccount: values });
  }

  return { from, to, accounts, days, total: grandTotal };
}
