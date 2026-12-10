import { z } from 'zod';
import { getCompany } from './auth';
import { type Ctx, fail, requireRead } from './ctx';
import { addMonths, assertDate, isoDate, startOfMonth } from './money';
import { cashSummary, profitAndLoss, spendByVendor } from './reports';

/**
 * Charts made on request. A chart is a small description of what to draw (a
 * kind, a title, up to four series of labelled values) and nothing else: the
 * server draws it as an image, the web draws it with its own components, and
 * the assistant can make one in a text conversation and send the picture.
 *
 * The figures come from the ledger whenever they can. A named source reads the
 * books itself (cash over time, net income by month, spend by vendor), so a
 * chart the assistant makes cannot carry a number the books do not have. A
 * custom chart takes its figures from whoever made it, and says so.
 */

export const CHART_KINDS = ['line', 'area', 'column', 'bar'] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

export const chartPoint = z.object({
  /** A label: a day (YYYY-MM-DD), a month (YYYY-MM), or a name such as a vendor. */
  x: z.string().trim().min(1).max(48),
  y: z.number().finite(),
});
export const chartSeries = z.object({
  name: z.string().trim().min(1).max(60),
  points: z.array(chartPoint).min(1).max(400),
});
export const chartSpec = z
  .object({
    kind: z.enum(CHART_KINDS),
    title: z.string().trim().min(1).max(80),
    subtitle: z.string().trim().max(120).optional(),
    /** money values are in whole units of the currency, such as 1234.56 dollars. */
    unit: z.enum(['money', 'number', 'percent']).default('money'),
    currency: z.string().length(3).optional(),
    series: z.array(chartSeries).min(1).max(4),
    /** Where the figures came from: a named ledger source, or "custom". */
    source: z.string().max(40).default('custom'),
  })
  .superRefine((spec, issue) => {
    if (spec.kind === 'bar' && spec.series.length > 1) {
      issue.addIssue({ code: 'custom', message: 'A bar chart takes one series; use column for several side by side.', path: ['series'] });
    }
    if (spec.series.length > 1) {
      const labels = spec.series[0]!.points.map((p) => p.x).join('|');
      if (spec.series.some((s) => s.points.map((p) => p.x).join('|') !== labels)) {
        issue.addIssue({ code: 'custom', message: 'Every series needs the same labels, in the same order.', path: ['series'] });
      }
    }
  });
export type ChartSpec = z.infer<typeof chartSpec>;
export type ChartSpecInput = z.input<typeof chartSpec>;

export interface Chart {
  id: string;
  spec: ChartSpec;
  createdBy: string;
  channel: string | null;
  createdAt: string;
}

/** The ledger's own ready-made charts. */
export const CHART_SOURCES = ['cash_trend', 'net_income_by_month', 'income_and_expenses_by_month', 'spend_by_vendor', 'expenses_by_account'] as const;
export type ChartSource = (typeof CHART_SOURCES)[number];

export interface ChartSourceInput {
  source: ChartSource;
  /** For the monthly and spending sources; defaults to the start of the month five months back. */
  from?: string;
  /** Defaults to today. */
  to?: string;
  /** For the spending sources: how many to show, largest first. */
  top?: number;
  title?: string;
}

const major = (minor: number) => Math.round(minor) / 100;

const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

const span = (from: string, to: string) =>
  from.slice(0, 7) === to.slice(0, 7) ? monthName(from.slice(0, 7)) : `${monthName(from.slice(0, 7))} to ${monthName(to.slice(0, 7))}`;

/** Draw from the ledger: the figures are read here, never passed in. */
export async function chartFromSource(ctx: Ctx, input: ChartSourceInput): Promise<ChartSpec> {
  requireRead(ctx);
  const spec = await specFromSource(ctx, input);
  // a chart of nothing but zeros says less than a sentence would
  if (spec.series.every((s) => s.points.every((p) => p.y === 0))) {
    fail('not_found', `Nothing posted for ${spec.title.toLowerCase()}${spec.subtitle ? ` (${spec.subtitle})` : ''}.`);
  }
  return spec;
}

async function specFromSource(ctx: Ctx, input: ChartSourceInput): Promise<ChartSpec> {
  const company = await getCompany(ctx);
  const currency = company.baseCurrency;
  const to = assertDate(input.to ?? isoDate(), 'to');
  const from = assertDate(input.from ?? startOfMonth(addMonths(to, -5)), 'from');
  if (from > to) fail('validation', 'from must be on or before to.');
  const top = Math.max(1, Math.min(input.top ?? 8, 15));
  const base = { unit: 'money' as const, currency, source: input.source };

  switch (input.source) {
    case 'cash_trend': {
      const cash = await cashSummary(ctx, { asOf: to });
      return chartSpec.parse({
        ...base,
        kind: 'area',
        title: input.title ?? 'Cash',
        subtitle: `Every bank account, the 90 days to ${to}`,
        series: [{ name: 'Cash', points: cash.trend.map((p) => ({ x: p.date, y: major(p.cash) })) }],
      });
    }
    case 'net_income_by_month': {
      const r = await profitAndLoss(ctx, { from, to, byMonth: true });
      return chartSpec.parse({
        ...base,
        kind: 'column',
        title: input.title ?? 'Net income by month',
        subtitle: span(r.from, r.to),
        series: [{ name: 'Net income', points: (r.months ?? []).map((m, i) => ({ x: m, y: major(r.netIncomeByMonth?.[i] ?? 0) })) }],
      });
    }
    case 'income_and_expenses_by_month': {
      const r = await profitAndLoss(ctx, { from, to, byMonth: true });
      const col = (keys: string[], i: number) =>
        r.sections.filter((s) => keys.includes(s.key)).reduce((sum, s) => sum + (s.columns?.[i] ?? 0), 0);
      const months = r.months ?? [];
      return chartSpec.parse({
        ...base,
        kind: 'column',
        title: input.title ?? 'Income and expenses',
        subtitle: span(r.from, r.to),
        series: [
          { name: 'Income', points: months.map((m, i) => ({ x: m, y: major(col(['income', 'other_income'], i)) })) },
          { name: 'Expenses', points: months.map((m, i) => ({ x: m, y: major(col(['cogs', 'expense', 'other_expense'], i)) })) },
        ],
      });
    }
    case 'spend_by_vendor': {
      const rows = await spendByVendor(ctx, { from, to, limit: top });
      if (!rows.length) fail('not_found', `No spending with a vendor between ${from} and ${to}.`);
      return chartSpec.parse({
        ...base,
        kind: 'bar',
        title: input.title ?? 'Spend by vendor',
        subtitle: `Top ${rows.length}, ${span(from, to)}`,
        series: [{ name: 'Spend', points: rows.map((v) => ({ x: v.name.slice(0, 48), y: major(v.total) })) }],
      });
    }
    case 'expenses_by_account': {
      const r = await profitAndLoss(ctx, { from, to });
      const rows = r.sections
        .filter((s) => ['cogs', 'expense', 'other_expense'].includes(s.key))
        .flatMap((s) => s.rows)
        .filter((row) => row.amount > 0)
        .sort((a, b) => b.amount - a.amount)
        .slice(0, top);
      if (!rows.length) fail('not_found', `No expenses posted between ${from} and ${to}.`);
      return chartSpec.parse({
        ...base,
        kind: 'bar',
        title: input.title ?? 'Expenses by category',
        subtitle: `Top ${rows.length}, ${span(from, to)}`,
        series: [{ name: 'Expenses', points: rows.map((row) => ({ x: row.name.slice(0, 48), y: major(row.amount) })) }],
      });
    }
  }
}

const view = (r: Record<string, any>): Chart => ({
  id: r.id,
  spec: r.spec,
  createdBy: r.created_by,
  channel: r.channel ?? null,
  createdAt: new Date(r.created_at).toISOString(),
});

/** Keep a chart so it can be fetched again, as data or as an image. */
export async function createChart(ctx: Ctx, input: ChartSpecInput): Promise<Chart> {
  requireRead(ctx);
  const parsed = chartSpec.safeParse(input);
  if (!parsed.success) fail('validation', parsed.error.issues.map((i) => `${i.path.join('.') || 'chart'}: ${i.message}`).join('; '));
  const spec = parsed.data;
  if (spec.unit === 'money' && !spec.currency) spec.currency = (await getCompany(ctx)).baseCurrency;
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into charts (company_id, spec, created_by, channel) values ($1, $2::jsonb, $3, $4) returning *`,
    [ctx.companyId, JSON.stringify(spec), ctx.actor.label, ctx.actor.channel],
  );
  return view(row!);
}

export async function getChart(ctx: Ctx, id: string): Promise<Chart> {
  requireRead(ctx);
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail('not_found', 'No such chart.');
  const [row] = await ctx.db.query<Record<string, any>>(`select * from charts where id = $1 and company_id = $2`, [id, ctx.companyId]);
  if (!row) fail('not_found', 'No such chart.');
  return view(row);
}

/** A few figures per series, for an assistant to describe what it drew without reading every point. */
export function summarizeChart(spec: ChartSpec) {
  return spec.series.map((s) => {
    const ys = s.points.map((p) => p.y);
    const first = s.points[0]!;
    const last = s.points[s.points.length - 1]!;
    return {
      name: s.name,
      points: s.points.length <= 15 ? s.points : undefined,
      first: s.points.length > 15 ? first : undefined,
      last: s.points.length > 15 ? last : undefined,
      min: Math.min(...ys),
      max: Math.max(...ys),
    };
  });
}
