import { FlorinError } from '@florin/core';

/**
 * Shared HTTP plumbing for the provider adapters: a timeout on every call, one
 * place that turns a non-2xx answer into a short message a person can read,
 * and a retry when the provider says to slow down.
 */

/**
 * A provider call that failed. It is a FlorinError so the message reaches the
 * person connecting an account instead of becoming a generic 500; core has no
 * "upstream failed" code, so everything but rate limiting maps to validation.
 */
export class ProviderError extends FlorinError {
  /** The provider's HTTP status, or 0 when no response arrived. */
  readonly upstreamStatus: number;
  /** The parsed error body, when there was one. */
  readonly body: unknown;
  /**
   * True when trying again later should work: no answer in time, the provider is
   * down or busy, or it asked us to slow down. Core reads this to keep a passing
   * failure from marking a connection broken and texting someone to reconnect.
   */
  readonly retryable: boolean;
  constructor(message: string, upstreamStatus = 0, body: unknown = null, retryable = false) {
    super(upstreamStatus === 429 ? 'rate_limited' : 'validation', message);
    this.name = 'ProviderError';
    this.upstreamStatus = upstreamStatus;
    this.body = body;
    this.retryable = retryable || upstreamStatus === 429 || upstreamStatus >= 500;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  /** Appended to the URL. Never put a credential here. */
  query?: Record<string, string | number | string[] | null | undefined>;
  /** Sent as a JSON body. */
  json?: unknown;
  /** Sent as an application/x-www-form-urlencoded body, as OAuth token endpoints want. */
  form?: Record<string, string>;
  timeoutMs?: number;
  /** Tries in all when the provider says to slow down. Default four. */
  attempts?: number;
  /** Values that must never appear in an error message. */
  secrets?: (string | null | undefined)[];
}

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 4;
/** Longest we are willing to wait for one retry; beyond this the sync fails and runs again later. */
const MAX_RETRY_WAIT_MS = 30_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a 429 or 503 asks us to wait: Retry-After in seconds or as a date, else a backoff. */
export function retryDelayMs(retryAfter: string | null, attempt: number, now = Date.now()): number {
  if (retryAfter != null && retryAfter.trim() !== '') {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }
  return 500 * 2 ** (attempt - 1);
}

function scrub(text: string, secrets: (string | null | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[hidden]');
  }
  return out;
}

/** The most useful sentence in a provider's error body, whatever shape it has. */
function detailOf(body: unknown): string | null {
  if (typeof body === 'string') return body.trim() || null;
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, any>;
  const candidates = [
    b.display_message, // Plaid, written for end users
    b.error?.message, // Stripe
    b.error_message, // Plaid
    b.message, // Mercury, Brex
    b.errors?.[0]?.message,
    b.error_description, // OAuth token endpoints (Ramp)
    typeof b.error === 'string' ? b.error : null,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim();
  }
  return null;
}

/** A provider's own message that says nothing about what was wrong. */
const GENERIC = /^(bad request|invalid request|error|an error occurred|unprocessable entity|not found)\.?$/i;

/**
 * Which request failed, for a person who has to work out why: the method, the path and the query,
 * with every credential taken out.
 */
function requestOf(method: string, target: URL, secrets: (string | null | undefined)[]): string {
  const query = [...target.searchParams]
    .filter(([key]) => !/token|secret|key|password|signature/i.test(key))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  return scrub(`${method} ${target.pathname}${query ? `?${query}` : ''}`, secrets);
}

function failure(
  provider: string,
  status: number,
  body: unknown,
  secrets: (string | null | undefined)[],
  request?: string,
): ProviderError {
  const raw = detailOf(body);
  let detail = raw ? scrub(raw.replace(/\s+/g, ' '), secrets).slice(0, 160) : null;
  // "Bad request" alone tells nobody anything: show the rest of what the provider said
  if ((!detail || GENERIC.test(detail)) && body != null && typeof body === 'object') {
    const rest = scrub(JSON.stringify(body), secrets).slice(0, 300);
    if (rest !== '{}' && rest !== '[]') detail = detail ? `${detail} ${rest}` : rest;
  }
  const where = request && status >= 400 && status < 500 && status !== 401 && status !== 429 ? ` (${request})` : '';
  const tail = detail ? `: ${detail}${where}` : `${where}.`;
  let message: string;
  if (status === 401) message = `${provider} did not accept these credentials.`;
  else if (status === 403) message = `${provider} refused access (check what this token is allowed to read)${tail}`;
  else if (status === 429) message = `${provider} is limiting how often we can ask. Try again in a few minutes.`;
  else if (status >= 500) message = `${provider} is having trouble (HTTP ${status}). Try again later.`;
  else message = `${provider} returned an error (HTTP ${status})${tail}`;
  return new ProviderError(message, status, body);
}

/**
 * One JSON request. Resolves with the parsed body of a 2xx answer; anything
 * else throws a ProviderError whose message is safe to show.
 */
export async function requestJson<T>(provider: string, url: string, opts: RequestOptions = {}): Promise<T> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(opts.query ?? {})) {
    if (value == null) continue;
    if (Array.isArray(value)) for (const item of value) target.searchParams.append(key, item);
    else target.searchParams.set(key, String(value));
  }
  const secrets = opts.secrets ?? [];
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers };
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  if (opts.form) headers['content-type'] = 'application/x-www-form-urlencoded';
  const sent = opts.json !== undefined ? JSON.stringify(opts.json) : opts.form ? new URLSearchParams(opts.form).toString() : undefined;

  for (let attempt = 1; ; attempt++) {
    let res: Response;
    let text: string;
    try {
      res = await fetch(target, {
        method: opts.method ?? (sent !== undefined ? 'POST' : 'GET'),
        headers,
        body: sent,
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      // the timeout covers reading the body too
      text = await res.text();
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      throw new ProviderError(
        name === 'TimeoutError' || name === 'AbortError'
          ? `${provider} did not answer in time. Try again later.`
          : `Could not reach ${provider}. Try again later.`,
        0,
        null,
        true,
      );
    }

    let parsed: unknown = null;
    if (text !== '') {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = res.ok ? undefined : null;
      }
    }
    if (res.ok) {
      if (parsed === undefined) throw new ProviderError(`${provider} sent an answer we could not read.`, res.status);
      return parsed as T;
    }
    if ((res.status === 429 || res.status === 503) && attempt < (opts.attempts ?? MAX_ATTEMPTS)) {
      const wait = retryDelayMs(res.headers.get('retry-after'), attempt);
      if (wait <= MAX_RETRY_WAIT_MS) {
        await sleep(wait);
        continue;
      }
    }
    // a body that is not JSON is still the provider's explanation
    throw failure(provider, res.status, parsed ?? (text || null), secrets, requestOf(opts.method ?? (sent !== undefined ? 'POST' : 'GET'), target, secrets));
  }
}

/**
 * Follow a cursor until the provider says there is no more. The page function
 * returns the items and the cursor for the next page (null or undefined ends
 * it). A provider that keeps handing back pages forever is an error, not a hang.
 */
export async function paginate<T, C>(
  provider: string,
  first: C,
  page: (cursor: C) => Promise<{ items: T[]; next: C | null | undefined }>,
  maxPages = 1000,
): Promise<T[]> {
  const out: T[] = [];
  let cursor = first;
  for (let n = 0; n < maxPages; n++) {
    const { items, next } = await page(cursor);
    out.push(...items);
    if (next == null || next === cursor) return out;
    cursor = next;
  }
  throw new ProviderError(`${provider} returned more pages than we can read in one sync.`);
}

// ---------------------------------------------------------------- money and dates

const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE_DECIMAL = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);

/** A decimal amount in major units (12.34) as integer minor units (1234). */
export function toMinor(amount: number, currency = 'USD'): number {
  const code = currency.toUpperCase();
  const factor = ZERO_DECIMAL.has(code) ? 1 : THREE_DECIMAL.has(code) ? 1000 : 100;
  return Math.round(amount * factor);
}

/** An ISO 4217 code in upper case, or null when the value is not one (the column is char(3)). */
export function currencyCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z]{3}$/.test(value) ? value.toUpperCase() : null;
}

/** The YYYY-MM-DD part of a date or timestamp string, or null when there is none. */
export function dateOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return m && !Number.isNaN(Date.parse(m[1]!)) ? m[1]! : null;
}

/** Today (UTC) moved by a number of days, as YYYY-MM-DD. */
export function daysFromToday(days: number, now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return d.toISOString().slice(0, 10);
}

/** A required credential field, trimmed. */
export function credential(credentials: Record<string, string>, key: string, label: string): string {
  const value = credentials[key]?.trim();
  if (!value) throw new ProviderError(`${label} is missing.`);
  return value;
}

/** A stored JSON cursor, or null when there is none or it is unreadable (which means: start over). */
export function readCursor<T extends { v: number }>(cursor: string | null, version: number): T | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(cursor) as T;
    return parsed && typeof parsed === 'object' && parsed.v === version ? parsed : null;
  } catch {
    return null;
  }
}
