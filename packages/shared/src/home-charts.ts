/**
 * The figures behind Home's profit and spending charts, worked out from the month-by-month profit and loss
 * report, so the web and the phone show the same ones. Amounts are minor units.
 */
import type { CashSummary, DailyRevenue, ProfitAndLoss, ReportSection, RevenueDay } from './types';

export interface MonthProfit {
  /** YYYY-MM */
  month: string;
  revenue: number;
  /** Cost of goods sold, operating and other expenses. */
  expenses: number;
  profit: number;
}

/** The report both charts read: this month and the eleven before it. */
export function yearOfMonths(today: string): { from: string; to: string; byMonth: true } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  // twelve months back, this one included
  const first = new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 10);
  return { from: first, to: today, byMonth: true };
}

const INCOME = new Set(['income', 'other_income']);
const EXPENSE = new Set(['cogs', 'expense', 'other_expense']);

const column = (sections: ReportSection[], keys: Set<string>, i: number) =>
  sections.reduce((sum, s) => sum + (keys.has(s.key) ? (s.columns?.[i] ?? 0) : 0), 0);

/** Revenue, expenses and profit for each month, oldest first, from the first month with anything in it. */
export function monthlyProfit(report: ProfitAndLoss): MonthProfit[] {
  const all = (report.months ?? []).map((month, i) => {
    const revenue = column(report.sections, INCOME, i);
    const expenses = column(report.sections, EXPENSE, i);
    return { month, revenue, expenses, profit: revenue - expenses };
  });
  const start = all.findIndex((m) => m.revenue !== 0 || m.expenses !== 0);
  return start < 0 ? [] : all.slice(start);
}

/** How many months the profit and spending charts can cover. The report is by the month, so 1M is this month so far. */
export const MONTH_RANGES = [
  { key: '1M', months: 1, label: 'This month' },
  { key: '3M', months: 3, label: 'Last 3 months' },
  { key: '6M', months: 6, label: 'Last 6 months' },
  { key: '1Y', months: 12, label: 'Last 12 months' },
] as const;
export type MonthRange = (typeof MONTH_RANGES)[number];

/** The ranges worth offering for this many months of books, and the one to show. One month is for spending only: it would leave profit a single pair of bars. */
export function monthRanges(view: 'profit' | 'spending', months: number, picked: MonthRange['key']): { offered: MonthRange[]; span: MonthRange } {
  const all = MONTH_RANGES.filter((m) => view === 'spending' || m.months > 1);
  // a longer one only once there is more than the one before it covers
  const offered = all.filter((_, i) => i === 0 || months > all[i - 1]!.months);
  const span = offered.find((m) => m.key === picked) ?? (picked === '1M' ? offered[0]! : offered[offered.length - 1]!);
  return { offered, span };
}

export interface Spending {
  /** null for the rest, added up. */
  accountId: string | null;
  name: string;
  amount: number;
}

/** Where the money went over the last `months` months: the largest expense accounts, then everything else as one. */
export function spendingByCategory(report: ProfitAndLoss, months: number, limit = 6): { rows: Spending[]; total: number } {
  const from = Math.max(0, (report.months?.length ?? 0) - months);
  const all = report.sections
    .filter((s) => EXPENSE.has(s.key))
    .flatMap((s) => s.rows)
    .map((r) => ({ accountId: r.accountId, name: r.name, amount: (r.columns ?? []).slice(from).reduce((sum, v) => sum + v, 0) }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => b.amount - a.amount);
  const total = all.reduce((sum, r) => sum + r.amount, 0);
  const shown = all.filter((r) => r.amount > 0);
  // one left over is named rather than called the rest
  const top = shown.slice(0, shown.length === limit + 1 ? limit + 1 : limit);
  const rest = total - top.reduce((sum, r) => sum + r.amount, 0);
  return { rows: rest > 0 ? [...top, { accountId: null, name: 'Everything else', amount: rest }] : top, total };
}

/** What the company has and owes, for the balances under the chart. Cards are negative: they are owed. */
export function balances(cash: CashSummary): { cash: number; investments: number | null; cards: number; net: number } {
  // a server from before investments were reported does not say
  const held = cash.investments;
  const investments = held && held.accounts.length > 0 ? held.total : null;
  const cards = cash.creditCardsOwed === 0 ? 0 : -cash.creditCardsOwed;
  return { cash: cash.totalCash, investments, cards, net: cash.totalCash + (investments ?? 0) + cards };
}

/**
 * Distinct shades of green for breaking down revenue sub-accounts, ordered from deepest forest to pale mint
 * so the largest sub-account anchors the bottom of each stacked bar.
 */
export const REVENUE_GREENS_LIGHT = ['#0A6628', '#0A9C35', '#26B84C', '#52CC6E', '#86DF98', '#B8EFC2'] as const;
export const REVENUE_GREENS_DARK = ['#0E7A30', '#1FD236', '#4CE063', '#7CEB8E', '#A9F3B5', '#D2F9D8'] as const;

export function revenueShade(index: number, dark = false): string {
  const palette = dark ? REVENUE_GREENS_DARK : REVENUE_GREENS_LIGHT;
  return palette[index % palette.length]!;
}

/** A full year of calendar days ending on `today`, for Home's daily revenue chart. */
export function yearOfDays(today: string): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1, d - 364)).toISOString().slice(0, 10);
  return { from: first, to: today };
}

export const REVENUE_RANGES = [
  { key: '1W', days: 7, label: 'Past week' },
  { key: '1M', days: 30, label: 'Past month' },
  { key: '3M', days: 90, label: 'Past 3 months' },
  { key: '6M', days: 182, label: 'Past 6 months' },
  { key: '1Y', days: 365, label: 'Past year' },
] as const;
export type RevenueRange = (typeof REVENUE_RANGES)[number];

/** The spans worth offering for the company's revenue history, and the active one. */
export function revenueRanges(days: RevenueDay[], picked: RevenueRange['key']): { offered: RevenueRange[]; span: RevenueRange } {
  const first = days.findIndex((d) => d.total !== 0 || d.byAccount.some((v) => v !== 0));
  const history = first < 0 ? 0 : days.length - first;
  // always offer 1W and 1M; add longer spans once revenue reaches past the prior span
  const offered = REVENUE_RANGES.filter((_, i) => i <= 1 || history > REVENUE_RANGES[i - 1]!.days);
  const span = offered.find((r) => r.key === picked) ?? offered[offered.length - 1]!;
  return { offered, span };
}

export interface RevenueSeriesAccount {
  /** null for the grouped tail ("Everything else"). */
  accountId: string | null;
  name: string;
  total: number;
}

export interface RevenueSeriesDay {
  date: string;
  total: number;
  /** Amounts in minor units, matching the order of `accounts`. */
  values: number[];
}

/**
 * Slice a daily revenue report to its last `days` calendar days and group sub-accounts into at most
 * `limit` green-shaded series (largest first, with any overflow folded into "Everything else").
 */
export function revenueSlice(
  report: DailyRevenue,
  days: number,
  limit = 6,
): { accounts: RevenueSeriesAccount[]; days: RevenueSeriesDay[]; total: number } {
  const windowDays = report.days.slice(-days);
  const indexed = report.accounts
    .map((acc, idx) => {
      let sum = 0;
      let active = false;
      for (const d of windowDays) {
        const v = d.byAccount[idx] ?? 0;
        sum += v;
        if (v !== 0) active = true;
      }
      return { idx, accountId: acc.accountId, name: acc.name, total: sum, active };
    })
    .filter((a) => a.active)
    .sort((a, b) => b.total - a.total);

  const keep = indexed.length > limit ? limit - 1 : indexed.length;
  const top = indexed.slice(0, keep);
  const rest = indexed.slice(keep);

  const accounts: RevenueSeriesAccount[] = top.map((a) => ({ accountId: a.accountId, name: a.name, total: a.total }));
  if (rest.length > 0) {
    accounts.push({ accountId: null, name: 'Everything else', total: rest.reduce((s, a) => s + a.total, 0) });
  }

  const outDays: RevenueSeriesDay[] = windowDays.map((d) => {
    const values = top.map((a) => d.byAccount[a.idx] ?? 0);
    if (rest.length > 0) values.push(rest.reduce((s, a) => s + (d.byAccount[a.idx] ?? 0), 0));
    return { date: d.date, total: values.reduce((s, v) => s + v, 0), values };
  });

  const total = outDays.reduce((s, d) => s + d.total, 0);
  return { accounts, days: outDays, total };
}
