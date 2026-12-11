import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson } from './http';

/**
 * Ramp: the corporate card, as one credit card account.
 *
 * Checked against docs.ramp.com on 2026-12-11 (the developer API OpenAPI
 * description at /openapi/developer-api.json, and the authorization,
 * pagination and rate limiting guides):
 *   POST https://api.ramp.com/developer/v1/token
 *       Authorization: Basic base64(client_id:client_secret),
 *       form body grant_type=client_credentials & scope=<space separated>
 *       -> { access_token, expires_in (ten days), scope, token_type: "Bearer" }
 *   GET /developer/v1/transactions ?from_date (ISO 8601, on user_transaction_time)
 *       &page_size (2-100) &start
 *       -> { data: [{ id, entity_amount: { currency, value }, state, user_transaction_time,
 *            settlement_date, merchant_name, merchant_descriptor, memo, card_holder }],
 *            page: { next } }. page.next is the whole URL of the next page.
 *       entity_amount is in minor units and signed: "refunds and credits can be negative",
 *       so a purchase is positive. state: CLEARED, COMPLETION, PENDING, DECLINED, ERROR,
 *       PENDING_INITIATION.
 *   GET /developer/v1/business/balance -> { card_balance_including_pending_amount,
 *       card_balance_excluding_pending_amount: { amount, currency_code }, ... }
 *   GET /developer/v1/transfers (payments to Ramp) ?from_date &page_size &start
 *       -> { data: [{ id, amount: { amount, currency_code }, status, created_at }], page }
 *   GET /developer/v1/cashbacks -> { data: [{ id, amount, created_at }], page }
 *   Scopes: transactions:read and business:read; transfers:read and cashbacks:read
 *   for payments and cash back. 200 requests per 10 seconds per IP.
 *
 * Choices:
 *   - Payments to Ramp and cash back lower what is owed, so they are lines on
 *     the card account too; without them its balance never matches Ramp's. They
 *     need their own scopes. An app without them still connects and syncs its
 *     card spending, and says so in the connection's name.
 *   - A pending card payment keeps its id when it clears, so it is read as
 *     pending and settles in place.
 *
 * NOT verified, because there is no account to try it on: that a transfer's
 * amount is positive for a payment made to Ramp, and that COMPLETED is the
 * only status of a payment whose money has moved.
 */

const BASE = 'https://api.ramp.com';
const NAME = 'Ramp';
const PAGE = 100;
const BACKFILL_DAYS = 365;
/** Re-read the last ten days, so a payment that clears late is seen settling. */
const OVERLAP_DAYS = 10;
const CARD = 'card';
const CORE_SCOPES = ['transactions:read', 'business:read'];
const EXTRA_SCOPES = ['transfers:read', 'cashbacks:read'];

interface Cursor {
  v: 1;
  /** Earliest day the next sync asks for. */
  from: string;
}

interface Session {
  get: <T>(pathOrUrl: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;
  scopes: Set<string>;
}

async function signIn(credentials: Record<string, string>): Promise<Session> {
  const id = credential(credentials, 'clientId', 'The Ramp client ID');
  const secret = credential(credentials, 'clientSecret', 'The Ramp client secret');
  const basic = Buffer.from(`${id}:${secret}`).toString('base64');
  const token = (scopes: string[]) =>
    requestJson<{ access_token?: string; scope?: string }>(NAME, `${BASE}/developer/v1/token`, {
      headers: { authorization: `Basic ${basic}` },
      form: { grant_type: 'client_credentials', scope: scopes.join(' ') },
      secrets: [id, secret, basic],
    });
  // ask for everything worth having; an app not allowed the extra scopes is refused, so ask again for what it must have
  let answer = await token([...CORE_SCOPES, ...EXTRA_SCOPES]).catch((err) => {
    if (err instanceof ProviderError && err.upstreamStatus === 400) return null;
    throw err;
  });
  answer ??= await token(CORE_SCOPES);
  const access = answer.access_token;
  if (!access) throw new ProviderError('Ramp did not give us an access token. Check the client ID and secret.');
  const scopes = new Set((answer.scope ?? CORE_SCOPES.join(' ')).split(/\s+/).filter(Boolean));
  return {
    scopes,
    get: (pathOrUrl, query) =>
      requestJson(NAME, pathOrUrl.startsWith('https://') ? pathOrUrl : `${BASE}${pathOrUrl}`, {
        query,
        headers: { authorization: `Bearer ${access}` },
        secrets: [access, id, secret],
      }),
  };
}

/** Follow page.next, a whole URL, until there is none. It must stay on Ramp's API. */
function pages<T>(session: Session, path: string, query: Record<string, string | number>): Promise<T[]> {
  return paginate<T, string>(NAME, '', async (next) => {
    if (next && new URL(next).origin !== BASE) throw new ProviderError('Ramp sent a next page on another host.');
    const page = await session.get<{ data?: T[]; page?: { next?: string | null } }>(next || path, next ? undefined : { ...query, page_size: PAGE });
    return { items: page.data ?? [], next: page.page?.next || null };
  });
}

const minor = (m: unknown): number | null => {
  const v = (m as { value?: unknown; amount?: unknown } | null)?.value ?? (m as { amount?: unknown } | null)?.amount;
  return Number.isInteger(v) ? (v as number) : null;
};

export function rampCardTransaction(t: Record<string, any>): IncomingTransaction | null {
  const pending = t.state === 'PENDING';
  if (!pending && t.state !== 'CLEARED' && t.state !== 'COMPLETION') return null;
  const amount = minor(t.entity_amount);
  if (typeof t.id !== 'string' || amount == null || amount === 0) return null;
  const postedDate = dateOf(t.settlement_date) ?? dateOf(t.user_transaction_time);
  if (!postedDate) return null;
  const merchant = t.merchant_name || null;
  return {
    externalId: t.id,
    postedDate,
    occurredAt: typeof t.user_transaction_time === 'string' ? t.user_transaction_time : null,
    // Ramp counts a purchase as positive, what is owed; from the card account's side it is money out
    amount: -amount,
    currency: currencyCode(t.entity_amount?.currency) ?? 'USD',
    description: t.merchant_descriptor || merchant || t.memo || 'Ramp card transaction',
    merchantName: merchant,
    pending,
    raw: t,
  };
}

export function rampPayment(t: Record<string, any>): IncomingTransaction | null {
  const amount = minor(t.amount);
  const postedDate = dateOf(t.created_at);
  if (t.status !== 'COMPLETED' || typeof t.id !== 'string' || amount == null || amount === 0 || !postedDate) return null;
  return {
    externalId: `transfer:${t.id}`,
    postedDate,
    occurredAt: t.created_at,
    amount: Math.abs(amount),
    currency: currencyCode(t.amount?.currency_code) ?? 'USD',
    description: 'Payment to Ramp',
    merchantName: 'Ramp',
    pending: false,
    raw: t,
  };
}

export function rampCashback(t: Record<string, any>): IncomingTransaction | null {
  const amount = minor(t.amount);
  const postedDate = dateOf(t.created_at);
  if (typeof t.id !== 'string' || amount == null || amount === 0 || !postedDate) return null;
  return {
    externalId: `cashback:${t.id}`,
    postedDate,
    occurredAt: t.created_at,
    amount: Math.abs(amount),
    currency: currencyCode(t.amount?.currency_code) ?? 'USD',
    description: 'Ramp cash back',
    merchantName: 'Ramp',
    pending: false,
    raw: t,
  };
}

export const rampProvider: Provider = {
  id: 'ramp',

  async connect(credentials) {
    const session = await signIn(credentials);
    await session.get('/developer/v1/business/balance');
    const partial = EXTRA_SCOPES.some((s) => !session.scopes.has(s));
    return { displayName: partial ? 'Ramp (card spending only)' : 'Ramp' };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const session = await signIn(credentials);
    const from = opts?.from ?? readCursor<Cursor>(cursor, 1)?.from ?? daysFromToday(-BACKFILL_DAYS);
    const since = { from_date: `${from}T00:00:00Z` };

    const balance = await session.get<Record<string, any>>('/developer/v1/business/balance');
    // settled only: pending payments are not in the ledger either
    const owed = minor(balance.card_balance_excluding_pending_amount);
    const accounts: ProviderAccount[] = [
      {
        externalId: CARD,
        name: 'Ramp Card',
        mask: null,
        kind: 'credit_card',
        currency: currencyCode(balance.card_balance_excluding_pending_amount?.currency_code) ?? 'USD',
        balance: owed,
      },
    ];

    const transactions: SyncResult['transactions'] = [];
    const add = (t: IncomingTransaction | null) => t && transactions.push({ accountExternalId: CARD, transaction: t });
    for (const t of await pages<Record<string, any>>(session, '/developer/v1/transactions', since)) add(rampCardTransaction(t));
    if (session.scopes.has('transfers:read')) {
      for (const t of await pages<Record<string, any>>(session, '/developer/v1/transfers', since)) add(rampPayment(t));
    }
    if (session.scopes.has('cashbacks:read')) {
      for (const t of await pages<Record<string, any>>(session, '/developer/v1/cashbacks', since)) add(rampCashback(t));
    }

    return { accounts, transactions, cursor: JSON.stringify({ v: 1, from: daysFromToday(-OVERLAP_DAYS) } satisfies Cursor) };
  },
};
