import { requestJson } from './providers/http';

/**
 * Ducat's own Stripe account, the one customers pay. Nothing to do with providers/stripe.ts, which reads the
 * Stripe accounts customers connect to their books.
 */

const BASE = 'https://api.stripe.com';
/** Pinned, so a change to the account's default version cannot change what comes back. */
const VERSION = '2024-06-20';

export type Params = { [key: string]: string | number | boolean | null | undefined | Params | (string | number | Params)[] };

/** Stripe's form encoding: { a: { b: 1 }, c: ['x'] } is a[b]=1&c[0]=x. */
export function formOf(params: Params): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, value: unknown): void => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((v, i) => put(`${key}[${i}]`, v));
    else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) put(`${key}[${k}]`, v);
    else out[key] = String(value);
  };
  for (const [k, v] of Object.entries(params)) put(k, v);
  return out;
}

export interface StripeApi {
  get<T>(path: string, query?: Params): Promise<T>;
  post<T>(path: string, params?: Params, idempotencyKey?: string): Promise<T>;
  del<T>(path: string): Promise<T>;
}

export function stripeApi(secretKey: string): StripeApi {
  const headers = { authorization: `Bearer ${secretKey}`, 'stripe-version': VERSION };
  const secrets = [secretKey];
  return {
    get: (path, query) => requestJson('Stripe', `${BASE}${path}`, { query: formOf(query ?? {}), headers, secrets }),
    post: (path, params, key) =>
      requestJson('Stripe', `${BASE}${path}`, { form: formOf(params ?? {}), headers: { ...headers, ...(key ? { 'idempotency-key': key } : {}) }, secrets }),
    del: (path) => requestJson('Stripe', `${BASE}${path}`, { method: 'DELETE', headers, secrets }),
  };
}

export interface StripeList<T> {
  data: T[];
  has_more: boolean;
}

/** How `pnpm stripe:setup` marks what it makes, and how the server finds it again. */
export const PRICE_LOOKUP = { pro: 'ducat_pro_monthly', verified: 'ducat_verified_monthly' } as const;
/** On each price: the plan it buys. Kept on old prices too, so a price change does not strand who is on them. */
export const PLAN_KEY = 'ducat_plan';
/** On the customer portal configuration, the coupon and the webhook endpoint. */
export const MADE_BY = 'ducat_setup';
