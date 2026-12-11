import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson, toMinor } from './http';

/**
 * Mercury: checking, savings and treasury accounts.
 *
 * Checked against docs.mercury.com on 2026-12-08 (reference pages getaccounts,
 * listtransactions, gettreasury, gettreasurytransactions, webhooks,
 * createwebhook, and the getting-started guide):
 *   GET https://api.mercury.com/api/v1/accounts
 *       ?limit (1-1000) &order &start_after (exclusive id)
 *       -> { accounts: [{ id, name, nickname, accountNumber, status, type, kind,
 *            currentBalance, availableBalance, legalBusinessName, ... }], page }
 *   GET /api/v1/transactions
 *       ?start (earliest createdAt) &order=asc &limit (1-1000) &start_after
 *       -> { transactions: [{ id, accountId, amount, status, kind, createdAt,
 *            postedAt, counterpartyName, bankDescription, externalMemo, ... }], page }
 *       status is one of pending, sent, cancelled, failed, reversed, blocked.
 *   GET /api/v1/treasury -> { accounts: [{ id, status, currentBalance, availableBalance }], page }
 *   GET /api/v1/treasury/{id}/transactions ?order=desc &limit &cursor (integer)
 *       -> { transactions: [{ id, type, amount, canonicalDay, description, ... }], cursor }
 *   Auth: "Authorization: Bearer secret-token:<token>". Amounts are decimal dollars.
 *
 * NOT verified, because the reference does not say and there is no account to try it on:
 *   - the sign of a transaction's `amount`. Written as negative = money out, which
 *     is how the API has behaved and matches the documented merchant amount
 *     ("for debits this is negative, for credits positive").
 *   - what each status means. Assumed: sent = settled, pending = in flight,
 *     cancelled / failed / blocked = the money never moved, reversed = it moved
 *     and came back (nets to nothing). Only sent and pending are ingested.
 *   - whether page.nextPage is the last id of this page or the first of the next.
 *     It is not used: the next page starts after the last id we received.
 *   - the sign of treasury amounts and the exact meaning of each treasury type.
 *     See TREASURY_SIGN; this is the least certain part of the adapter.
 *   - rate limits (the docs only publish them for the Books API).
 */

const BASE = 'https://api.mercury.com/api/v1';
const NAME = 'Mercury';
const PAGE = 500;
const BACKFILL_DAYS = 365;
/** Re-read this many days on every sync, so late changes are seen. */
const OVERLAP_DAYS = 7;
/** A payment still pending after this long is no longer waited for. */
const MAX_PENDING_DAYS = 90;

interface Cursor {
  v: 1;
  /** Earliest createdAt day the next sync asks for. */
  from: string;
}

interface Api {
  get<T>(path: string, query?: Record<string, string | number | null | undefined>): Promise<T>;
}

function api(credentials: Record<string, string>): Api {
  const raw = credential(credentials, 'apiToken', 'The Mercury API token');
  // Mercury shows tokens with this prefix; accept one pasted without it
  const token = raw.startsWith('secret-token:') ? raw : `secret-token:${raw}`;
  return {
    get: (path, query) =>
      requestJson(NAME, `${BASE}${path}`, {
        query,
        headers: { authorization: `Bearer ${token}` },
        secrets: [raw, token],
      }),
  };
}

/** Listing a product this token cannot see is not a failure of the whole sync. */
async function optional<T>(call: Promise<T>, fallback: T): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof ProviderError && (err.upstreamStatus === 403 || err.upstreamStatus === 404)) return fallback;
    throw err;
  }
}

/** Page through a list that is cursored by the id of its last item. */
function listById<T extends { id: string }>(
  client: Api,
  path: string,
  key: string,
  query: Record<string, string | number> = {},
): Promise<T[]> {
  return paginate<T, string | null>(NAME, null, async (after) => {
    const page = await client.get<Record<string, T[] | undefined>>(path, {
      ...query,
      order: 'asc',
      limit: PAGE,
      start_after: after,
    });
    const items = page[key] ?? [];
    return { items, next: items.length < PAGE ? null : items[items.length - 1]!.id };
  });
}

const depositAccounts = async (client: Api): Promise<Record<string, any>[]> =>
  (await listById<Record<string, any> & { id: string }>(client, '/accounts', 'accounts')).filter(
    (a) => (a.type ?? 'mercury') === 'mercury' && (a.status === 'active' || a.status === 'archived'),
  );

const humanize = (kind: unknown): string =>
  typeof kind === 'string' && kind !== ''
    ? kind.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ (\w)/g, (m) => m.toLowerCase())
    : 'Mercury transaction';

function bankTransaction(t: Record<string, any>): IncomingTransaction | null {
  const pending = t.status === 'pending';
  // cancelled, failed and blocked never moved money; reversed went out and came back
  if (!pending && t.status !== 'sent') return null;
  if (typeof t.id !== 'string' || typeof t.amount !== 'number') return null;
  const postedDate = dateOf(t.postedAt) ?? dateOf(t.createdAt) ?? daysFromToday(0);
  return {
    externalId: t.id,
    postedDate,
    occurredAt: typeof t.createdAt === 'string' ? t.createdAt : null,
    amount: toMinor(t.amount),
    currency: 'USD',
    description: t.bankDescription || t.externalMemo || t.counterpartyName || humanize(t.kind),
    merchantName: t.counterpartyNickname || t.counterpartyName || null,
    pending,
    raw: t,
  };
}

/**
 * Treasury activity that changes what the account is worth, and which way.
 * +1 / -1 force the sign from the meaning of the type; 0 trusts Mercury's sign.
 * Anything not listed is skipped: failed, cancelled and rejected movements, and
 * trades, sweeps, reinvestments and maturities, which move value around inside
 * the account without changing its total.
 */
const TREASURY_SIGN: Record<string, 1 | -1 | 0> = {
  depositComplete: 1,
  depositReturned: -1,
  withdrawalPosted: -1,
  withdrawalReturned: 1,
  mercuryFeePosted: -1,
  mercuryFeeRefunded: 1,
  mercuryCreditPosted: 1,
  interestPosted: 1,
  dividendPosted: 1,
  couponPosted: 1,
  valuationChangePosted: 0,
  manualAmendmentPosted: 0,
  revertTxn: 0,
};

function treasuryTransaction(t: Record<string, any>): IncomingTransaction | null {
  const sign = TREASURY_SIGN[t.type];
  const postedDate = dateOf(t.canonicalDay);
  if (sign === undefined || !postedDate || typeof t.id !== 'string' || typeof t.amount !== 'number') return null;
  const minor = toMinor(t.amount);
  return {
    externalId: t.id,
    postedDate,
    amount: sign === 0 ? minor : sign * Math.abs(minor),
    currency: 'USD',
    description: t.description || humanize(t.type),
    merchantName: null,
    pending: false,
    raw: t,
  };
}

/** Newest first, so stop at the first page that reaches back past the day we want. */
function treasuryTransactions(client: Api, treasuryId: string, from: string): Promise<Record<string, any>[]> {
  return paginate<Record<string, any>, number | null>(NAME, null, async (cursor) => {
    const page = await client.get<{ transactions?: Record<string, any>[]; cursor?: number | null }>(
      `/treasury/${encodeURIComponent(treasuryId)}/transactions`,
      { order: 'desc', limit: PAGE, cursor },
    );
    const all = page.transactions ?? [];
    const items = all.filter((t) => (dateOf(t.canonicalDay) ?? '') >= from);
    const done = all.length === 0 || items.length < all.length;
    return { items, next: done ? null : page.cursor };
  });
}

export const mercuryProvider: Provider = {
  id: 'mercury',

  async connect(credentials) {
    const accounts = await depositAccounts(api(credentials));
    const business = accounts.find((a) => typeof a.legalBusinessName === 'string' && a.legalBusinessName !== '');
    return { displayName: business ? `Mercury (${business.legalBusinessName})` : 'Mercury' };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const client = api(credentials);
    const from = opts?.from ?? readCursor<Cursor>(cursor, 1)?.from ?? daysFromToday(-BACKFILL_DAYS);

    const deposits = await depositAccounts(client);
    const treasuries = (
      await optional(listById<Record<string, any> & { id: string }>(client, '/treasury', 'accounts'), [])
    ).filter((a) => a.status === 'active' || a.status === 'archived');

    const accounts: ProviderAccount[] = [
      ...deposits.map((a): ProviderAccount => ({
        externalId: a.id,
        name: a.nickname || a.name || 'Mercury account',
        mask: typeof a.accountNumber === 'string' ? a.accountNumber.slice(-4) : null,
        kind: /saving/i.test(String(a.kind)) ? 'savings' : 'checking',
        currency: 'USD',
        // the settled balance; pending items are not in it and not in the ledger either
        balance: typeof a.currentBalance === 'number' ? toMinor(a.currentBalance) : null,
      })),
      ...treasuries.map((a, i): ProviderAccount => ({
        externalId: a.id,
        name: treasuries.length > 1 ? `Mercury Treasury ${i + 1}` : 'Mercury Treasury',
        mask: null,
        // core has no investment kind; "other" is an asset that the low-balance alert ignores
        kind: 'other',
        currency: 'USD',
        balance: typeof a.currentBalance === 'number' ? toMinor(a.currentBalance) : null,
      })),
    ];

    const transactions: SyncResult['transactions'] = [];
    const known = new Set(deposits.map((a) => a.id));
    let oldestPending: string | null = null;
    // one call covers every account; card activity on a credit account is not ours to book
    const bank = await listById<Record<string, any> & { id: string }>(client, '/transactions', 'transactions', {
      start: from,
    });
    for (const t of bank) {
      if (!known.has(t.accountId)) continue;
      const transaction = bankTransaction(t);
      if (!transaction) continue;
      transactions.push({ accountExternalId: t.accountId, transaction });
      if (transaction.pending) {
        const created = dateOf(t.createdAt);
        if (created && (!oldestPending || created < oldestPending)) oldestPending = created;
      }
    }
    for (const treasury of treasuries) {
      for (const t of await treasuryTransactions(client, treasury.id, from)) {
        const transaction = treasuryTransaction(t);
        if (transaction) transactions.push({ accountExternalId: treasury.id, transaction });
      }
    }

    // Next time, look again at the last week and at anything still pending, so
    // a payment that settles later is seen with the same id and pending false.
    let next = daysFromToday(-OVERLAP_DAYS);
    if (oldestPending && oldestPending < next) next = oldestPending;
    const floor = daysFromToday(-MAX_PENDING_DAYS);
    if (next < floor) next = floor;
    return { accounts, transactions, cursor: JSON.stringify({ v: 1, from: next } satisfies Cursor) };
  },
};
