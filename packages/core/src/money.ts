import { fail } from './ctx';

/** Parse a decimal string such as "1,234.50" or "-12" into integer minor units. */
export function parseMoney(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) fail('validation', `Invalid amount: ${input}`);
    return Math.round(input * 100);
  }
  const cleaned = input.trim().replace(/[$,\s]/g, '');
  const negative = /^\(.*\)$/.test(cleaned) || cleaned.startsWith('-');
  const digits = cleaned.replace(/[()\-+]/g, '');
  if (!/^\d*(\.\d{0,2})?$/.test(digits) || digits === '' || digits === '.') {
    fail('validation', `Invalid amount: "${input}". Use a decimal string such as "1234.56".`);
  }
  const [whole = '0', frac = ''] = digits.split('.');
  const minor = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -minor : minor;
}

/** 123456 -> "1234.56". Plain decimal string, for tools and exports. */
export function toDecimal(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** 123456 -> "$1,234.56". For messages a person reads. */
export function formatMoney(minor: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);
}

export function isoDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

export function assertDate(value: string, field = 'date'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    fail('validation', `${field} must be a date in YYYY-MM-DD form.`);
  }
  return value;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}

export function startOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export function endOfMonth(date: string): string {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return isoDate(d);
}

export function addMonths(date: string, months: number): string {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return isoDate(d);
}
