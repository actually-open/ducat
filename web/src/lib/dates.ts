/** Calendar-day helpers. Days are 'YYYY-MM-DD' strings throughout, as in the API. */

const pad = (n: number): string => String(n).padStart(2, '0');

export const toIso = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function parseIso(day: string): Date {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

export const isIsoDay = (value: string | null | undefined): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseIso(value).getTime());

export function addDays(day: string, n: number): string {
  const d = parseIso(day);
  d.setDate(d.getDate() + n);
  return toIso(d);
}

export function addMonths(day: string, n: number): string {
  const d = parseIso(day);
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return toIso(target);
}

export const startOfMonth = (day: string): string => `${day.slice(0, 7)}-01`;

export function endOfMonth(day: string): string {
  const d = parseIso(day);
  return toIso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

export interface RangePreset {
  key: string;
  label: string;
  from: string;
  to: string;
}

/** Start of the fiscal year containing `day`, for a year that starts in `startMonth` (1-12). */
export function startOfFiscalYear(day: string, startMonth: number): string {
  const d = parseIso(day);
  const year = d.getMonth() + 1 >= startMonth ? d.getFullYear() : d.getFullYear() - 1;
  return `${year}-${pad(startMonth)}-01`;
}

export function rangePresets(today: string, fiscalStartMonth = 1): RangePreset[] {
  const thisMonth = startOfMonth(today);
  const lastMonth = addMonths(thisMonth, -1);
  const d = parseIso(today);
  const quarterStart = toIso(new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1));
  const lastQuarterStart = addMonths(quarterStart, -3);
  const fy = startOfFiscalYear(today, fiscalStartMonth);
  const lastFy = addMonths(fy, -12);
  return [
    { key: 'this_month', label: 'This month', from: thisMonth, to: today },
    { key: 'last_month', label: 'Last month', from: lastMonth, to: endOfMonth(lastMonth) },
    { key: 'this_quarter', label: 'This quarter', from: quarterStart, to: today },
    { key: 'last_quarter', label: 'Last quarter', from: lastQuarterStart, to: endOfMonth(addMonths(lastQuarterStart, 2)) },
    { key: 'ytd', label: 'Year to date', from: fy, to: today },
    { key: 'last_year', label: 'Last year', from: lastFy, to: addDays(fy, -1) },
    { key: 'last_12', label: 'Last 12 months', from: addDays(addMonths(today, -12), 1), to: today },
  ];
}

/** The first and last day of a 'YYYY-MM' month, clipped to a range. */
export function monthWithin(month: string, from: string, to: string): { from: string; to: string } {
  const start = `${month}-01`;
  const end = endOfMonth(start);
  return { from: start < from ? from : start, to: end > to ? to : end };
}
