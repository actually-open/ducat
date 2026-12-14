import { randomBytes } from 'node:crypto';
import { type Ctx, fail, requireRead, systemCtx } from './ctx';
import type { Db } from './db';
import { assertDate, isoDate, startOfMonth } from './money';
import { balanceSheet, cashSummary, profitAndLoss } from './reports';
import type { ChartSpec } from './charts';

/**
 * Links the assistant hands out: a short address that opens a page of the app with its filters set
 * ("Stripe, every month this year" opens the transactions page searching for Stripe), and that a
 * messaging app can unfurl into a preview with a picture, the chart when there is one.
 *
 * The link itself carries no access. Opening it lands on the app, which asks the person to sign in
 * and shows them only a company they belong to. What anyone holding the address can see is its
 * title, its description and its picture: that is what a link preview is made of. So those stay
 * public only while a preview is likely to be fetched, PREVIEW_DAYS, and the address is a random
 * 128-bit token, not a guessable id.
 */

export const LINK_PAGES = [
  'transactions',
  'profit_and_loss',
  'balance_sheet',
  'cash',
  'account',
  'bank_accounts',
  'proposals',
  'close',
  'entry',
  'home',
] as const;
export type LinkPage = (typeof LINK_PAGES)[number];

export const TRANSACTION_TABS = ['review', 'proposed', 'posted', 'excluded', 'all'] as const;

export interface PageLinkInput {
  page: LinkPage;
  /** What the preview says: a short title, and a line under it. */
  title: string;
  description?: string;
  /** A chart made with build_chart, to be the preview's picture. */
  chartId?: string;
  // transactions
  tab?: (typeof TRANSACTION_TABS)[number];
  text?: string;
  sourceAccountId?: string;
  /** In whole currency units. */
  minAmount?: number;
  transactionId?: string;
  // periods
  from?: string;
  to?: string;
  asOf?: string;
  byMonth?: boolean;
  /** YYYY-MM, for close. */
  month?: string;
  // single objects
  accountId?: string;
  proposalId?: string;
  entryId?: string;
}

/** How long a link's title, description and picture can be fetched without signing in. */
export const PREVIEW_DAYS = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | undefined, what: string): string => {
  if (!value || !UUID.test(value)) fail('validation', `${what} must be an id from another tool.`);
  return value.toLowerCase();
};

/** The app path a link opens, from the page and its filters. Only what the page reads is kept. */
export function linkPath(companyId: string, input: PageLinkInput): string {
  const q = new URLSearchParams();
  const set = (key: string, value: string | undefined | null) => {
    if (value) q.set(key, value);
  };
  const day = (value: string | undefined, what: string) => (value ? assertDate(value, what) : undefined);
  let sub: string;
  switch (input.page) {
    case 'transactions':
      sub = 'transactions';
      // a search reads best across every status; the review queue is the page's own default
      set('tab', input.tab && input.tab !== 'review' ? input.tab : input.tab === 'review' ? null : 'all');
      set('q', input.text?.trim().slice(0, 100));
      set('from', day(input.from, 'from'));
      set('to', day(input.to, 'to'));
      if (input.sourceAccountId) set('account', uuid(input.sourceAccountId, 'source_account_id'));
      if (input.minAmount && input.minAmount > 0) set('min', String(Math.round(input.minAmount * 100) / 100));
      if (input.transactionId) set('txn', uuid(input.transactionId, 'transaction_id'));
      break;
    case 'profit_and_loss':
      sub = 'reports/profit-and-loss';
      set('from', day(input.from, 'from'));
      set('to', day(input.to, 'to'));
      if (input.byMonth) set('byMonth', '1');
      break;
    case 'balance_sheet':
      sub = 'reports/balance-sheet';
      set('asOf', day(input.asOf ?? input.to, 'as_of'));
      break;
    case 'cash':
      sub = 'reports/cash';
      set('asOf', day(input.asOf ?? input.to, 'as_of'));
      break;
    case 'account':
      sub = `chart/${uuid(input.accountId, 'account_id')}`;
      set('from', day(input.from, 'from'));
      set('to', day(input.to, 'to'));
      break;
    case 'bank_accounts':
      sub = 'accounts';
      break;
    case 'proposals':
      sub = input.proposalId ? `proposals/${uuid(input.proposalId, 'proposal_id')}` : 'proposals';
      break;
    case 'close':
      if (input.month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) fail('validation', 'month must be YYYY-MM.');
      sub = input.month ? `close/${input.month}` : 'close';
      break;
    case 'entry':
      sub = `ledger/${uuid(input.entryId, 'entry_id')}`;
      break;
    case 'home':
      sub = '';
      break;
    default:
      fail('validation', `Unknown page ${String(input.page)}.`);
  }
  const query = q.toString();
  return `/c/${companyId}${sub ? `/${sub}` : ''}${query ? `?${query}` : ''}`;
}

export interface PageLink {
  token: string;
  /** The app path it opens, such as /c/<id>/transactions?q=stripe. */
  path: string;
  title: string;
  description: string;
  chartId: string | null;
}

/** Make a link to a page of the app, with the preview it unfurls into. */
export async function createPageLink(ctx: Ctx, input: PageLinkInput): Promise<PageLink> {
  requireRead(ctx);
  const title = input.title.trim().slice(0, 80);
  if (!title) fail('validation', 'A link needs a title.');
  const path = linkPath(ctx.companyId, input);
  let chartId: string | null = null;
  if (input.chartId) {
    chartId = uuid(input.chartId, 'chart_id');
    const [chart] = await ctx.db.query(`select 1 from charts where id = $1 and company_id = $2`, [chartId, ctx.companyId]);
    if (!chart) fail('not_found', 'No such chart. Make it with build_chart first.');
  }
  return insertPageLink(ctx, { path, title, description: input.description, chartId });
}

/** Store a link to a path already checked to be one of the app's pages. */
export async function insertPageLink(
  ctx: Ctx,
  input: { path: string; title: string; description?: string; chartId?: string | null },
): Promise<PageLink> {
  const token = randomBytes(16).toString('base64url');
  const title = input.title.trim().slice(0, 80);
  const description = (input.description ?? '').trim().slice(0, 160);
  const chartId = input.chartId ?? null;
  await ctx.db.query(
    `insert into page_links (token, company_id, path, title, description, chart_id, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
    [token, ctx.companyId, input.path, title, description, chartId, ctx.actor.label],
  );
  return { token, path: input.path, title, description, chartId };
}

/** The app's own pages, as a link may open them; anything else is not a page. */
const APP_PAGES: [RegExp, string][] = [
  [/^$/, 'Overview'],
  [/^\/transactions$/, 'Transactions'],
  [/^\/reports\/profit-and-loss$/, 'Profit and loss'],
  [/^\/reports\/balance-sheet$/, 'Balance sheet'],
  [/^\/reports\/trial-balance$/, 'Trial balance'],
  [/^\/reports\/cash$/, 'Cash'],
  [/^\/chart$/, 'Chart of accounts'],
  [/^\/chart\/[0-9a-f-]{36}$/i, 'Account'],
  [/^\/accounts$/, 'Bank accounts'],
  [/^\/ledger$/, 'Ledger'],
  [/^\/ledger\/[0-9a-f-]{36}$/i, 'Journal entry'],
  [/^\/proposals$/, 'Proposals'],
  [/^\/proposals\/[0-9a-f-]{36}$/i, 'Proposal'],
  [/^\/close(\/\d{4}-\d{2})?$/, 'Close'],
  [/^\/rules$/, 'Rules'],
  [/^\/v\/[0-9a-f-]{36}$/i, 'View'],
];

const shortDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * A title for an app page given only its address, such as "Profit and loss, Nov 1, 2026 to Nov 30, 2026".
 * Null when the address is not one of the app's pages for this company.
 */
export function titleForPath(companyId: string, path: string): string | null {
  const prefix = `/c/${companyId}`;
  if (!path.startsWith(prefix)) return null;
  const [sub, query = ''] = path.slice(prefix.length).split('?', 2) as [string, string?];
  const page = APP_PAGES.find(([pattern]) => pattern.test(sub.replace(/\/$/, '')));
  if (!page) return null;
  const q = new URLSearchParams(query);
  const day = (key: string) => (/^\d{4}-\d{2}-\d{2}$/.test(q.get(key) ?? '') ? shortDay(q.get(key)!) : null);
  const parts = [page[1]];
  if (q.get('q')) parts[0] += ` matching “${q.get('q')!.slice(0, 40)}”`;
  const from = day('from');
  const to = day('to');
  if (from && to) parts.push(`${from} to ${to}`);
  else if (from) parts.push(`since ${from}`);
  else if (to) parts.push(`to ${to}`);
  else if (day('asOf')) parts.push(`as of ${day('asOf')}`);
  return parts.join(', ').slice(0, 80);
}

/** A link to an app page already written out as an address: checked to be one of the app's pages first. */
export async function createPageLinkForPath(ctx: Ctx, path: string): Promise<PageLink | null> {
  requireRead(ctx);
  const title = titleForPath(ctx.companyId, path);
  if (!title) return null;
  const token = randomBytes(16).toString('base64url');
  await ctx.db.query(
    `insert into page_links (token, company_id, path, title, description, chart_id, created_by) values ($1, $2, $3, $4, '', null, $5)`,
    [token, ctx.companyId, path, title, ctx.actor.label],
  );
  return { token, path, title, description: '', chartId: null };
}

export interface PublicPageLink extends PageLink {
  /** False once the preview is no longer served: the link still opens the page. */
  previewable: boolean;
  chart: ChartSpec | null;
  companyId: string;
  companyName: string;
  /** The company's currency, for figures drawn on the preview. */
  currency: string;
}

/** A link by its token, for anyone holding it. Null when there is no such link. */
export async function findPageLink(db: Db, token: string): Promise<PublicPageLink | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const [row] = await db.query<Record<string, any>>(
    `select l.*, c.spec, co.name as company_name, co.base_currency,
            l.created_at > now() - ($2::int * interval '1 day') as previewable
       from page_links l
       join companies co on co.id = l.company_id
       left join charts c on c.id = l.chart_id
      where l.token = $1`,
    [token, PREVIEW_DAYS],
  );
  if (!row) return null;
  return {
    token: row.token,
    path: row.path,
    title: row.title,
    description: row.description,
    chartId: row.chart_id ?? null,
    previewable: !!row.previewable,
    chart: row.spec ?? null,
    companyId: row.company_id,
    companyName: row.company_name,
    currency: row.base_currency ?? 'USD',
  };
}

/** A figure drawn on a report link's preview: money in the company's currency, coloured when it is a result. */
export interface LinkStat {
  label: string;
  /** In whole units of the currency, such as 1234.56 dollars, as a chart's figures are; the ledger keeps cents. */
  value: number;
  tone?: 'pos' | 'neg';
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const toneOf = (v: number): LinkStat['tone'] => (v > 0 ? 'pos' : v < 0 ? 'neg' : undefined);
/** The reports give cents; the picture is drawn in whole units. */
const whole = (stats: LinkStat[]): LinkStat[] => stats.map((st) => ({ ...st, value: st.value / 100 }));

/**
 * The headline figures of the report a link opens, for its preview picture: income, expenses and net
 * income for a profit and loss, and the like for the balance sheet and cash. Read as the books stand
 * now, for the period the link names. Null for any other page.
 */
export async function pageLinkStats(db: Db, link: Pick<PublicPageLink, 'companyId' | 'path'>): Promise<LinkStat[] | null> {
  const prefix = `/c/${link.companyId}/`;
  if (!link.path.startsWith(prefix)) return null;
  const [sub, query = ''] = link.path.slice(prefix.length).split('?', 2) as [string, string?];
  const q = new URLSearchParams(query);
  const day = (key: string) => (DAY_RE.test(q.get(key) ?? '') ? q.get(key)! : undefined);
  const ctx = systemCtx(db, link.companyId, 'Link preview');
  const today = isoDate();
  switch (sub.replace(/\/$/, '')) {
    case 'reports/profit-and-loss': {
      const to = day('to') ?? today;
      const from = day('from') ?? startOfMonth(to);
      if (from > to) return null;
      const pl = await profitAndLoss(ctx, { from, to });
      const total = (key: string) => pl.sections.find((s) => s.key === key)?.total ?? 0;
      const income = total('income') + total('other_income');
      return whole([
        { label: 'Income', value: income },
        { label: 'Expenses', value: income - pl.netIncome },
        { label: 'Net income', value: pl.netIncome, tone: toneOf(pl.netIncome) },
      ]);
    }
    case 'reports/balance-sheet': {
      const bs = await balanceSheet(ctx, { asOf: day('asOf') ?? today });
      return whole([
        { label: 'Assets', value: bs.totalAssets },
        { label: 'Liabilities', value: bs.totalLiabilities },
        { label: 'Equity', value: bs.totalEquity },
      ]);
    }
    case 'reports/cash': {
      const cash = await cashSummary(ctx, { asOf: day('asOf') ?? today });
      return whole([
        { label: 'Cash', value: cash.totalCash },
        { label: 'Cards owed', value: cash.creditCardsOwed },
        { label: 'Net this month', value: cash.thisMonth.net, tone: toneOf(cash.thisMonth.net) },
      ]);
    }
    default:
      return null;
  }
}
