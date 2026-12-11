import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson } from './http';

/**
 * Brex: the card account and cash accounts.
 *
 * Checked against developer.brex.com on 2026-12-08 (Transactions API reference
 * and its OpenAPI description, /_bundle/openapi/transactions_api.yaml):
 *   GET https://api.brex.com/v2/accounts/card
 *       -> [{ id, status, current_balance, available_balance, account_limit }]
 *   GET /v2/accounts/cash
 *       -> { items: [{ id, name, status, current_balance, available_balance,
 *            account_number, routing_number, primary }], next_cursor }
 *   GET /v2/transactions/card/primary ?posted_at_start &cursor &limit
 *       -> { items: [{ id, description, amount, initiated_at_date, posted_at_date,
 *            type, merchant: { raw_descriptor, mcc, country }, card_id }], next_cursor }
 *       "lists all settled transactions for all card accounts"; type is PURCHASE,
 *       REFUND, CHARGEBACK, REWARDS_CREDIT, COLLECTION or BNPL_FEE.
 *   GET /v2/transactions/cash/{id} ?posted_at_start &cursor &limit
 *       -> { items: [{ id, description, amount (nullable), initiated_at_date,
 *            posted_at_date, type, transfer_id }], next_cursor }
 *   Auth: "Authorization: Bearer <user token>". Scopes: accounts.card.readonly,
 *   accounts.cash.readonly, transactions.card.readonly, transactions.cash.readonly.
 *   Money is { amount, currency } with amount a signed integer in the smallest
 *   unit. Brex asks for a lookback of a few days when polling and de-duplication
 *   by transaction id, which is what the cursor does.
 *
 * NOT verified, because the reference does not say and there is no account to try it on:
 *   - the sign of card amounts. Written as Brex's statement view: a purchase is
 *     positive (it adds to what is owed), a refund or a COLLECTION (a payment
 *     to Brex) is negative. We flip it, so a purchase is negative for us.
 *   - the sign of cash amounts. Written as positive = money into the account.
 *   - that a card account's current_balance is the amount owed as a positive number.
 *   - the largest `limit` (the spec gives no bound; 100 is used) and whether
 *     /v2/accounts/cash takes a cursor (its response has next_cursor, so it is followed).
 *
 * Both endpoints return settled activity only, so nothing is ever pending here.
 * Card transactions do not say which card account they belong to, so every card
 * rolls up into one "Brex Card" account whose balance is the sum of the card accounts.
 */

const BASE = 'https://api.brex.com';
const NAME = 'Brex';
const PAGE = 100;
const BACKFILL_DAYS = 365;
/** Brex: "we recommend overlapping by a few days". */
const OVERLAP_DAYS = 5;
const CARD_ACCOUNT = 'card';

interface Cursor {
  v: 1;
  /** The day of the last sync; the next one starts a few days before it. */
  since: string;
}

interface Money {
  amount: number;
  currency?: string | null;
}

interface Page<T> {
  items?: T[];
  next_cursor?: string | null;
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const token = credential(credentials, 'apiToken', 'The Brex user token');
  return (path, query) =>
    requestJson(NAME, `${BASE}${path}`, { query, headers: { authorization: `Bearer ${token}` }, secrets: [token] });
}

/** A token may cover only cards or only cash; null means "not allowed to see this". */
async function ifAllowed<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof ProviderError && (err.upstreamStatus === 403 || err.upstreamStatus === 404)) return null;
    throw err;
  }
}

const pages = <T>(get: Get, path: string, query: Record<string, string | number> = {}): Promise<T[]> =>
  paginate<T, string | null>(NAME, null, async (cursor) => {
    const page = await get<Page<T>>(path, { ...query, limit: PAGE, cursor });
    return { items: page.items ?? [], next: page.next_cursor || null };
  });

const cashAccounts = (get: Get) => ifAllowed(pages<Record<string, any>>(get, '/v2/accounts/cash'));
const cardAccounts = (get: Get) => ifAllowed(get<Record<string, any>[]>('/v2/accounts/card'));

const NO_ACCESS = 'This Brex token cannot read accounts. Create one with read access to accounts and transactions.';

function minor(money: Money | null | undefined): number | null {
  return money && Number.isInteger(money.amount) ? money.amount : null;
}

function cardTransaction(t: Record<string, any>): IncomingTransaction | null {
  const amount = minor(t.amount);
  const postedDate = dateOf(t.posted_at_date);
  if (typeof t.id !== 'string' || amount == null || !postedDate) return null;
  const initiated = dateOf(t.initiated_at_date);
  return {
    externalId: t.id,
    postedDate,
    occurredAt: initiated ? `${initiated}T00:00:00Z` : null,
    // Brex counts what is owed; we count from the account's side
    amount: -amount,
    currency: currencyCode(t.amount.currency) ?? 'USD',
    description: t.merchant?.raw_descriptor || t.description || String(t.type ?? 'Brex card transaction'),
    // for card activity Brex's own description is the tidied merchant name
    merchantName: t.merchant && t.description ? t.description : null,
    pending: false,
    raw: t,
  };
}

function cashTransaction(t: Record<string, any>): IncomingTransaction | null {
  const amount = minor(t.amount);
  const postedDate = dateOf(t.posted_at_date);
  if (typeof t.id !== 'string' || amount == null || !postedDate) return null;
  const initiated = dateOf(t.initiated_at_date);
  return {
    externalId: t.id,
    postedDate,
    occurredAt: initiated ? `${initiated}T00:00:00Z` : null,
    amount,
    currency: currencyCode(t.amount.currency) ?? 'USD',
    description: t.description || String(t.type ?? 'Brex cash transaction'),
    merchantName: null,
    pending: false,
    raw: t,
  };
}

export const brexProvider: Provider = {
  id: 'brex',

  async connect(credentials) {
    const get = client(credentials);
    const [cash, cards] = await Promise.all([cashAccounts(get), cardAccounts(get)]);
    if (cash === null && cards === null) throw new ProviderError(NO_ACCESS, 403);
    return { displayName: 'Brex' };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const last = readCursor<Cursor>(cursor, 1)?.since;
    const from = opts?.from ?? (last ? shift(last, -OVERLAP_DAYS) : daysFromToday(-BACKFILL_DAYS));
    const query = { posted_at_start: `${from}T00:00:00Z` };

    const [cash, cards] = await Promise.all([cashAccounts(get), cardAccounts(get)]);
    if (cash === null && cards === null) throw new ProviderError(NO_ACCESS, 403);

    const accounts: ProviderAccount[] = [];
    const transactions: SyncResult['transactions'] = [];

    if (cards !== null) {
      const items = (await ifAllowed(pages<Record<string, any>>(get, '/v2/transactions/card/primary', query))) ?? [];
      if (cards.length > 0 || items.length > 0) {
        const currency = currencyCode(cards[0]?.current_balance?.currency) ?? 'USD';
        const balances = cards
          .filter((c) => (currencyCode(c.current_balance?.currency) ?? 'USD') === currency)
          .map((c) => minor(c.current_balance))
          .filter((b): b is number => b != null);
        accounts.push({
          externalId: CARD_ACCOUNT,
          name: 'Brex Card',
          mask: null,
          kind: 'credit_card',
          currency,
          balance: balances.length > 0 ? balances.reduce((sum, b) => sum + b, 0) : null,
        });
        for (const t of items) {
          const transaction = cardTransaction(t);
          if (transaction) transactions.push({ accountExternalId: CARD_ACCOUNT, transaction });
        }
      }
    }

    for (const account of cash ?? []) {
      accounts.push({
        externalId: account.id,
        name: account.name || 'Brex Cash',
        mask: typeof account.account_number === 'string' ? account.account_number.slice(-4) : null,
        kind: 'checking',
        currency: currencyCode(account.current_balance?.currency) ?? 'USD',
        balance: minor(account.current_balance),
      });
      const path = `/v2/transactions/cash/${encodeURIComponent(account.id)}`;
      for (const t of (await ifAllowed(pages<Record<string, any>>(get, path, query))) ?? []) {
        const transaction = cashTransaction(t);
        if (transaction) transactions.push({ accountExternalId: account.id, transaction });
      }
    }

    return { accounts, transactions, cursor: JSON.stringify({ v: 1, since: daysFromToday(0) } satisfies Cursor) };
  },
};

function shift(day: string, days: number): string {
  return daysFromToday(days, new Date(`${day}T00:00:00Z`));
}
