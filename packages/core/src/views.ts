import { audit } from './audit';
import { type Ctx, fail, requirePropose, requireRead } from './ctx';
import { type ChartSource, type ChartSpec, CHART_SOURCES, chartFromSource, createChart } from './charts';
import { insertPageLink, linkPath, LINK_PAGES, type LinkPage, type PageLink, type PageLinkInput, TRANSACTION_TABS } from './links';
import { assertDate } from './money';

/**
 * A view: a short page the assistant writes for one answer, opened from a link in a message. It is
 * written in a small markup, markdown with a few components on lines of their own:
 *
 *   # Stripe this fall
 *   Payouts are down **11%** on last year.
 *   <Stat label="Paid out" value="$162,449" note="Oct 16 to Dec 11" />
 *   <Chart source="merchant_by_month" text="stripe" from="2026-01-01" />
 *   <Transactions text="stripe" from="2026-10-16" limit="8" title="Latest payouts" />
 *   <Link page="profit_and_loss" from="2026-10-01" to="2026-11-30">Open the P&L</Link>
 *
 * Nothing in it runs. The markup is read here into blocks, each checked: a chart is drawn from the
 * ledger when the view is made, a transactions block is a search that is run again each time the view
 * is opened (so it shows only what the person may see, as it is now), and a link must be one of the
 * app's pages. Anything else is refused with the line it is on, so the assistant can correct it.
 */

export type ViewBlock =
  | { type: 'text'; text: string }
  | { type: 'stat'; label: string; value: string; note?: string; tone?: 'up' | 'down' }
  | { type: 'chart'; chartId: string }
  | {
      type: 'transactions';
      title?: string;
      text?: string;
      from?: string;
      to?: string;
      sourceAccountId?: string;
      /** In whole currency units. */
      minAmount?: number;
      tab: 'review' | 'proposed' | 'posted' | 'excluded' | 'all';
      limit: number;
      /** The transactions page with the same filters. */
      path: string;
    }
  | { type: 'link'; label: string; path: string };

/** A chart's figures as the app draws them: money values are in whole currency units. */
export interface ChartData {
  kind: 'line' | 'area' | 'column' | 'bar' | 'revenue';
  title: string;
  subtitle?: string;
  unit: 'money' | 'number' | 'percent';
  currency?: string;
  series: { name: string; points: { x: string; y: number }[] }[];
  source: string;
}
// a stored chart is always something the app can draw
const _drawable = (spec: ChartSpec): ChartData => spec;

/** A block as the app is sent it: a chart with its figures. */
export type ViewBlockOut = Exclude<ViewBlock, { type: 'chart' }> | { type: 'chart'; chartId: string; spec: ChartData };

export interface View {
  id: string;
  title: string;
  description: string;
  blocks: ViewBlockOut[];
  createdBy: string;
  createdAt: string;
}

export const VIEW_LIMITS = { markup: 12_000, blocks: 30, charts: 4, transactions: 3, textBlock: 4_000 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The components, and the attributes each takes. */
const COMPONENTS: Record<string, readonly string[]> = {
  Stat: ['label', 'value', 'note', 'tone'],
  Chart: ['id', 'source', 'text', 'from', 'to', 'top', 'title'],
  Transactions: ['title', 'text', 'from', 'to', 'account', 'min', 'tab', 'limit'],
  Link: ['page', 'text', 'from', 'to', 'as_of', 'account', 'min', 'tab', 'month', 'account_id', 'proposal_id', 'entry_id', 'by_month', 'txn'],
};

const TAG = /^<([A-Z][A-Za-z]*)((?:\s+[a-z_]+="[^"]*")*)\s*(?:\/>|>([^<]*)<\/\1>)$/;
const ATTR = /([a-z_]+)="([^"]*)"/g;

/** A chart the markup asks for: one made with build_chart, or one to draw from a source. */
type ChartRequest = { id: string } | { source: ChartSource; text?: string; from?: string; to?: string; top?: number; title?: string };

export interface ParsedView {
  /** Blocks with each chart still a request: made into charts when the view is saved. */
  blocks: (Exclude<ViewBlock, { type: 'chart' }> | { type: 'chart'; request: ChartRequest })[];
}

/** Read the markup into blocks. Throws a validation error naming the line that is wrong. */
export function parseViewMarkup(companyId: string, markup: string): ParsedView {
  if (markup.length > VIEW_LIMITS.markup) fail('validation', `A view is at most ${VIEW_LIMITS.markup} characters.`);
  const blocks: ParsedView['blocks'] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join('\n').trim();
    text = [];
    if (!joined) return;
    // a view links only into Ducat: an address in its text could send someone anywhere, and a transaction's
    // description that the assistant read could have put it there
    if (/https?:\/\/|www\.|\]\((?!\/c\/)/i.test(joined)) {
      fail('validation', 'A view links only to pages of Ducat: use <Link page="..."> instead of an address in the text.');
    }
    if (joined.length > VIEW_LIMITS.textBlock) fail('validation', `Text between components is at most ${VIEW_LIMITS.textBlock} characters.`);
    blocks.push({ type: 'text', text: joined });
  };
  const lines = markup.replace(/\r\n?/g, '\n').split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const at = `Line ${index + 1}`;
    if (!/^<[A-Za-z/]/.test(line)) {
      text.push(raw);
      continue;
    }
    const m = TAG.exec(line);
    if (!m) {
      fail(
        'validation',
        `${at}: write a component on a line of its own as <Name attr="value" />, or <Link ...>label</Link>. Plain HTML is not allowed.`,
      );
    }
    const [, name, attrText = '', inner] = m!;
    const allowed = COMPONENTS[name!];
    if (!allowed) fail('validation', `${at}: there is no <${name}>. Use ${Object.keys(COMPONENTS).map((n) => `<${n}>`).join(', ')}.`);
    const attrs: Record<string, string> = {};
    for (const [, key, value] of attrText.matchAll(ATTR)) {
      if (!allowed!.includes(key!)) fail('validation', `${at}: <${name}> takes ${allowed!.join(', ')}, not ${key}.`);
      attrs[key!] = value!.trim();
    }
    flush();
    blocks.push(component(companyId, name!, attrs, inner?.trim() ?? '', at));
  }
  flush();
  if (blocks.length === 0) fail('validation', 'The view is empty.');
  if (blocks.length > VIEW_LIMITS.blocks) fail('validation', `A view has at most ${VIEW_LIMITS.blocks} blocks.`);
  if (blocks.filter((b) => b.type === 'chart').length > VIEW_LIMITS.charts) fail('validation', `A view has at most ${VIEW_LIMITS.charts} charts.`);
  if (blocks.filter((b) => b.type === 'transactions').length > VIEW_LIMITS.transactions) {
    fail('validation', `A view has at most ${VIEW_LIMITS.transactions} transaction lists.`);
  }
  return { blocks };
}

function component(companyId: string, name: string, a: Record<string, string>, inner: string, at: string): ParsedView['blocks'][number] {
  const day = (key: string) => {
    if (!a[key]) return undefined;
    try {
      return assertDate(a[key]!, key);
    } catch {
      return fail('validation', `${at}: ${key} must be a day, YYYY-MM-DD.`);
    }
  };
  const id = (key: string) => {
    if (!a[key]) return undefined;
    if (!UUID.test(a[key]!)) fail('validation', `${at}: ${key} must be an id from another tool.`);
    return a[key]!.toLowerCase();
  };
  const amount = (key: string) => {
    if (!a[key]) return undefined;
    const n = Number(a[key]!.replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n <= 0) fail('validation', `${at}: ${key} must be a positive amount in whole currency units.`);
    return n;
  };
  const tab = (): (typeof TRANSACTION_TABS)[number] | undefined => {
    if (!a.tab) return undefined;
    if (!(TRANSACTION_TABS as readonly string[]).includes(a.tab)) fail('validation', `${at}: tab is one of ${TRANSACTION_TABS.join(', ')}.`);
    return a.tab as (typeof TRANSACTION_TABS)[number];
  };
  switch (name) {
    case 'Stat': {
      if (!a.label || !a.value) fail('validation', `${at}: <Stat> needs a label and a value.`);
      if (a.tone && a.tone !== 'up' && a.tone !== 'down') fail('validation', `${at}: tone is up or down.`);
      return {
        type: 'stat',
        label: a.label!.slice(0, 60),
        value: a.value!.slice(0, 40),
        ...(a.note ? { note: a.note.slice(0, 80) } : {}),
        ...(a.tone ? { tone: a.tone as 'up' | 'down' } : {}),
      };
    }
    case 'Chart': {
      if (a.id) return { type: 'chart', request: { id: id('id')! } };
      if (!a.source || !(CHART_SOURCES as readonly string[]).includes(a.source)) {
        fail('validation', `${at}: <Chart> needs id="<chart_id from build_chart>" or source, one of ${CHART_SOURCES.join(', ')}.`);
      }
      const top = a.top ? Number(a.top) : undefined;
      if (top != null && (!Number.isInteger(top) || top < 1 || top > 15)) fail('validation', `${at}: top is a whole number from 1 to 15.`);
      return {
        type: 'chart',
        request: { source: a.source as ChartSource, text: a.text, from: day('from'), to: day('to'), top, title: a.title?.slice(0, 80) },
      };
    }
    case 'Transactions': {
      const limit = a.limit ? Number(a.limit) : 10;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail('validation', `${at}: limit is a whole number from 1 to 50.`);
      const filters = {
        text: a.text?.slice(0, 100) || undefined,
        from: day('from'),
        to: day('to'),
        sourceAccountId: id('account'),
        minAmount: amount('min'),
        tab: tab() ?? 'all',
      };
      return {
        type: 'transactions',
        ...(a.title ? { title: a.title.slice(0, 80) } : {}),
        ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined)),
        tab: filters.tab,
        limit,
        path: linkPath(companyId, { page: 'transactions', title: 'x', ...filters }),
      } as Extract<ViewBlock, { type: 'transactions' }>;
    }
    case 'Link': {
      if (!a.page || !(LINK_PAGES as readonly string[]).includes(a.page)) fail('validation', `${at}: <Link> needs page, one of ${LINK_PAGES.join(', ')}.`);
      if (!inner) fail('validation', `${at}: write the label between <Link ...> and </Link>.`);
      const input: PageLinkInput = {
        page: a.page as LinkPage,
        title: inner,
        text: a.text,
        from: day('from'),
        to: day('to'),
        asOf: day('as_of'),
        sourceAccountId: id('account'),
        minAmount: amount('min'),
        tab: tab(),
        month: a.month,
        accountId: id('account_id'),
        proposalId: id('proposal_id'),
        entryId: id('entry_id'),
        transactionId: id('txn'),
        byMonth: a.by_month === 'true' || a.by_month === '1',
      };
      try {
        return { type: 'link', label: inner.slice(0, 60), path: linkPath(companyId, input) };
      } catch (err) {
        return fail('validation', `${at}: ${(err as Error).message}`);
      }
    }
  }
  return fail('validation', `${at}: there is no <${name}>.`);
}

/** The title is already the page's heading: a first line that says it again is dropped. */
function dropRepeatedTitle(blocks: { type: string; text?: string }[], title: string): void {
  const first = blocks[0];
  if (first?.type !== 'text' || typeof first.text !== 'string') return;
  const [line, ...rest] = first.text.split('\n');
  if (line!.replace(/^#+\s*/, '').trim().toLowerCase() !== title.trim().toLowerCase()) return;
  const left = rest.join('\n').trim();
  if (left) first.text = left;
  else blocks.shift();
}

/** Make a view from markup, and the link that opens it. Its preview is its first chart, or a card. */
export async function createView(
  ctx: Ctx,
  input: { title: string; description?: string; markup: string },
): Promise<{ view: View; link: PageLink }> {
  requireRead(ctx);
  const title = input.title.trim().slice(0, 80);
  if (!title) fail('validation', 'A view needs a title.');
  const description = (input.description ?? '').trim().slice(0, 160);
  const parsed = parseViewMarkup(ctx.companyId, input.markup);
  dropRepeatedTitle(parsed.blocks, title);
  if (parsed.blocks.length === 0) fail('validation', 'The view has nothing in it but its title.');
  const blocks: ViewBlock[] = [];
  for (const b of parsed.blocks) {
    if (b.type !== 'chart') {
      blocks.push(b);
      continue;
    }
    if ('id' in b.request) {
      const [chart] = await ctx.db.query(`select 1 from charts where company_id = $1 and id = $2`, [ctx.companyId, b.request.id]);
      if (!chart) fail('not_found', `No chart ${b.request.id}. Make it with build_chart, or give <Chart> a source.`);
      blocks.push({ type: 'chart', chartId: b.request.id });
    } else {
      const spec = await chartFromSource(ctx, b.request);
      blocks.push({ type: 'chart', chartId: (await createChart(ctx, spec)).id });
    }
  }
  const [row] = await ctx.db.query<{ id: string }>(
    `insert into views (company_id, title, description, markup, blocks, created_by) values ($1, $2, $3, $4, $5::jsonb, $6) returning id`,
    [ctx.companyId, title, description, input.markup, JSON.stringify(blocks), ctx.actor.label],
  );
  const firstChart = blocks.find((b): b is Extract<ViewBlock, { type: 'chart' }> => b.type === 'chart');
  const link = await insertPageLink(ctx, {
    path: `/c/${ctx.companyId}/v/${row!.id}`,
    title,
    description,
    chartId: firstChart?.chartId ?? null,
  });
  return { view: await getView(ctx, row!.id), link };
}

/** A view with its charts' figures. The transactions in it are fetched by the app, as a search. */
export async function getView(ctx: Ctx, id: string): Promise<View> {
  requireRead(ctx);
  if (!UUID.test(id)) fail('not_found', 'No such view.');
  const [row] = await ctx.db.query<Record<string, any>>(
    `select id, title, description, blocks, created_by, created_at from views where company_id = $1 and id = $2`,
    [ctx.companyId, id],
  );
  if (!row) fail('not_found', 'No such view.');
  const blocks = (row!.blocks as ViewBlock[]).map((b) => ({ ...b }));
  // views made before this was checked on the way in
  dropRepeatedTitle(blocks, row!.title);
  const chartIds = blocks.flatMap((b) => (b.type === 'chart' ? [b.chartId] : []));
  const specs = new Map<string, ChartData>();
  if (chartIds.length) {
    const charts = await ctx.db.query<{ id: string; spec: ChartData }>(
      `select id, spec from charts where company_id = $1 and id = any($2::uuid[])`,
      [ctx.companyId, chartIds],
    );
    for (const c of charts) specs.set(c.id, _drawable(c.spec as ChartSpec));
  }
  return {
    id: row!.id,
    title: row!.title,
    description: row!.description,
    // a chart deleted since is left out rather than drawn empty
    blocks: blocks.flatMap((b): ViewBlockOut[] => (b.type !== 'chart' ? [b] : specs.has(b.chartId) ? [{ ...b, spec: specs.get(b.chartId)! }] : [])),
    createdBy: row!.created_by,
    createdAt: new Date(row!.created_at).toISOString(),
  };
}

/** A view as the list of views shows it. */
export interface ViewSummary {
  id: string;
  title: string;
  description: string;
  createdBy: string;
  createdAt: string;
  /** Its first chart, for a thumbnail. */
  chartId: string | null;
  charts: number;
  transactionLists: number;
}

/** Every view made for this company, newest first. */
export async function listViews(ctx: Ctx, opts: { limit?: number } = {}): Promise<ViewSummary[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select id, title, description, blocks, created_by, created_at from views where company_id = $1 order by created_at desc limit $2`,
    [ctx.companyId, Math.min(Math.max(opts.limit ?? 200, 1), 500)],
  );
  return rows.map((r) => {
    const blocks = r.blocks as ViewBlock[];
    const charts = blocks.flatMap((b) => (b.type === 'chart' ? [b.chartId] : []));
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
      chartId: charts[0] ?? null,
      charts: charts.length,
      transactionLists: blocks.filter((b) => b.type === 'transactions').length,
    };
  });
}

/** Delete a view and every link to it, so its preview is no longer served to anyone. */
export async function deleteView(ctx: Ctx, id: string): Promise<void> {
  requirePropose(ctx);
  if (!UUID.test(id)) fail('not_found', 'No such view.');
  await ctx.db.tx(async (tx) => {
    const [row] = await tx.query<{ title: string }>(`delete from views where company_id = $1 and id = $2 returning title`, [ctx.companyId, id]);
    if (!row) fail('not_found', 'No such view.');
    await tx.query(`delete from page_links where company_id = $1 and path = $2`, [ctx.companyId, `/c/${ctx.companyId}/v/${id}`]);
    await audit({ ...ctx, db: tx }, 'view.deleted', 'view', id, { title: row!.title });
  });
}
