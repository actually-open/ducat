/**
 * Standard 5-field cron parser and timezone-aware next-run calculator.
 * Format: `minute hour day-of-month month day-of-week`
 * Also accepts `@hourly`, `@daily`, `@weekly`, `@monthly`.
 */

export interface CronSchedule {
  raw: string;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

const MACROS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function parseAtom(token: string, min: number, max: number, names?: Record<string, number>): number {
  const lower = token.toLowerCase();
  if (names && lower in names) return names[lower]!;
  if (!/^\d+$/.test(token)) throw new Error(`Invalid cron value "${token}".`);
  const value = Number(token);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Cron value "${token}" is out of range (${min}-${max}).`);
  }
  return value;
}

function parseField(field: string, min: number, max: number, names?: Record<string, number>, wrapSeven = false): Set<number> {
  const out = new Set<number>();
  const parseMax = wrapSeven ? 7 : max;
  const add = (v: number) => out.add(wrapSeven ? v % 7 : v);
  for (const part of field.split(',')) {
    if (!part) throw new Error(`Empty cron list item in "${field}".`);
    const [rangePart, stepPart, ...extra] = part.split('/');
    if (extra.length > 0) throw new Error(`Invalid cron step "${part}".`);
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron step "${stepPart}" in "${part}".`);

    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart!.includes('-')) {
      const [a, b, ...rest] = rangePart!.split('-');
      if (rest.length > 0 || !a || !b) throw new Error(`Invalid cron range "${rangePart}".`);
      start = parseAtom(a, min, parseMax, names);
      end = parseAtom(b, min, parseMax, names);
      // Support wrap-around ranges like FRI-MON (5-1) or FRI-MON/2 on day-of-week while preserving step
      if (wrapSeven && start > end) {
        for (let v = start; v <= end + 7; v += step) add(v);
        continue;
      }
      if (start > end) throw new Error(`Cron range start exceeds end in "${rangePart}".`);
    } else {
      start = parseAtom(rangePart!, min, parseMax, names);
      if (wrapSeven && start === 7) start = 0;
      end = stepPart === undefined ? start : max;
    }
    for (let v = start; v <= end; v += step) add(v);
  }
  if (out.size === 0) throw new Error(`Cron field "${field}" matched no values.`);
  return out;
}

export function parseCron(expression: string): CronSchedule {
  const trimmed = expression.trim();
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error('Cron expression must have 5 fields: minute hour day-of-month month day-of-week (e.g. "0 9 * * 1-5").');
  }
  const [minF, hourF, domF, monthF, dowF] = parts as [string, string, string, string, string];
  return {
    raw: expanded,
    minutes: parseField(minF, 0, 59),
    hours: parseField(hourF, 0, 23),
    daysOfMonth: parseField(domF, 1, 31),
    months: parseField(monthF, 1, 12, MONTH_NAMES),
    daysOfWeek: parseField(dowF, 0, 6, DOW_NAMES, true),
    domWildcard: domF === '*',
    dowWildcard: dowF === '*',
  };
}

export function validateCron(expression: string): string {
  return parseCron(expression).raw;
}

/** How often due schedules are looked for: every quarter hour, on the quarter hour. */
export const SCHEDULE_TICK_MINUTES = 15;

/** True when every minute the expression fires on is one the dispatcher looks at (0, 15, 30, 45). */
export function cronOnScheduleTick(expression: string): boolean {
  for (const m of parseCron(expression).minutes) if (m % SCHEDULE_TICK_MINUTES !== 0) return false;
  return true;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dow: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function partsInZone(date: Date, fmt: Intl.DateTimeFormat): LocalParts {
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let dow = 0;
  for (const p of fmt.formatToParts(date)) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'weekday') dow = WEEKDAY_MAP[p.value] ?? 0;
  }
  return { year, month, day, hour, minute, dow };
}

function dayMatches(cron: CronSchedule, dom: number, dow: number): boolean {
  const domOk = cron.daysOfMonth.has(dom);
  const dowOk = cron.daysOfWeek.has(dow);
  if (cron.domWildcard && cron.dowWildcard) return true;
  if (cron.domWildcard) return dowOk;
  if (cron.dowWildcard) return domOk;
  // Standard POSIX cron: when both DOM and DOW are restricted, either match fires.
  return domOk || dowOk;
}

/**
 * Compute the next UTC Date strictly after `after` when `expression` fires in `timeZone`.
 * Searches up to 5 years ahead (handles leap years like Feb 29); returns null if impossible (e.g. Feb 31).
 */
export function nextCronRun(expression: string, timeZone: string, after: Date = new Date()): Date | null {
  const cron = parseCron(expression);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  });

  // Start at the next whole minute strictly after `after`.
  let ms = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  const limit = ms + 5 * 366 * 24 * 60 * 60_000;

  while (ms <= limit) {
    const p = partsInZone(new Date(ms), fmt);
    if (!cron.months.has(p.month) || !dayMatches(cron, p.day, p.dow)) {
      // Leave at least a 2-hour margin before local midnight so DST spring-forward never skips 00:00 of the next day.
      const stepMinutes = p.hour < 22 ? (22 - p.hour) * 60 - p.minute : Math.min(30, Math.max(1, 60 - p.minute));
      ms += Math.max(1, stepMinutes) * 60_000;
      continue;
    }
    if (!cron.hours.has(p.hour)) {
      const stepMinutes = Math.min(30, Math.max(1, 60 - p.minute));
      ms += stepMinutes * 60_000;
      continue;
    }
    if (!cron.minutes.has(p.minute)) {
      ms += 60_000;
      continue;
    }
    return new Date(ms);
  }
  return null;
}
