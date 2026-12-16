import type { IncomingTransaction, Provider, ProviderAccount, SourceKind, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson } from './http';

/**
 * Rho: checking, savings, treasury and corporate cards.
 *
 * Checked against docs.rho.co on 2026-12-16 (auth, accounts, transactions, pagination, rate-limits and the OpenAPI
 * reference) and against the answers of Rho's public sandbox:
 *   Base https://rhoapi.rho.co/api/v1, "Authorization: Bearer rhobat_…".
 *   GET /business -> { id, legal_name, dba }, scope businesses:read.
 *   GET /accounts ?page_size (≤100) &page_token -> { accounts: [{ id, account_type: checking|savings|credit|
 *     investment|rewards, account_name, account_number_last_4, balance: { amount, currency } }], page: { next_page_token } }
 *   GET /transactions ?initiated_after (inclusive) -> { transactions: [{ id, account_id, account_type, initiated_at,
 *     posted_at, transaction_type, status: pending|settled|failed|awaiting_approval, amount: { amount, currency },
 *     counterparty_name, memo, note }], page }. Amounts are in minor units, signed from the account's side: a card
 *     purchase is negative on the credit account. An id stays the same as it settles, and its amount may change.
 *   About 60 requests a minute for one token.
 * NOT verified: the sign of a credit account's balance (the docs do not say, and the sandbox's are all zero), so it is
 * read as what is owed whichever way it is written.
 *
 * Choices:
 *   - A card payment and a transfer between accounts have a line on each side; both are marked ownTransfer.
 *   - The rewards account is left out: it counts cash back not yet paid, which is booked when it reaches checking.
 *   - A treasury sale or maturity turns one holding into another inside the account, so it is left out as well.
 */

const BASE = 'https://rhoapi.rho.co/api/v1';
const NAME = 'Rho';
const PAGE = 100;
const BACKFILL_DAYS = 365;
const OVERLAP_DAYS = 7;
/** A payment still pending after this long is no longer waited for. */
const MAX_PENDING_DAYS = 90;
/** Pages read at full speed; after that, one a second, to stay under the limit on a long history. */
const FAST_PAGES = 40;

/** What a Rho token has to allow, as Rho names each, and the call that proves it. */
export const RHO_PERMISSIONS = [
  { scope: 'accounts:read', label: 'View accounts and balances', path: '/accounts' },
  { scope: 'transactions:read', label: 'View transactions', path: '/transactions' },
] as const;

interface Cursor {
  v: 1;
  /** Earliest day the next sync asks for, by when a transaction began. */
  from: string;
  /** Accounts already in the books, so one that empties still has its balance read. */
  accounts: string[];
}

interface Money {
  amount: number;
  currency: string;
}

interface RhoAccount {
  id: string;
  account_type: string;
  account_name?: string | null;
  account_number_last_4?: string | null;
  balance?: Money | null;
}

export interface RhoTransaction {
  id: string;
  account_id: string;
  account_type: string;
  initiated_at: string;
  posted_at?: string | null;
  transaction_type: string;
  status: string;
  amount: Money;
  counterparty_name?: string | null;
  memo?: string | null;
  note?: string | null;
  bank_description?: string | null;
}

const KINDS: Record<string, SourceKind> = { checking: 'checking', savings: 'savings', credit: 'credit_card', investment: 'other' };

const OWN_TRANSFERS = new Set([
  'internal_transfer',
  'credit_repayment',
  'credit_repayment_refund',
  'savings_deposit',
  'savings_withdrawal',
  'treasury_deposit',
  'treasury_withdrawal',
]);
const WITHIN_TREASURY = new Set(['treasury_sale', 'treasury_maturity']);

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const token = credential(credentials, 'apiToken', 'The Rho access token');
  return (path, query) => requestJson(NAME, `${BASE}${path}`, { query, headers: { authorization: `Bearer ${token}` }, secrets: [token] });
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function pages<T>(get: Get, path: string, key: string, query: Record<string, string> = {}): Promise<T[]> {
  let read = 0;
  return paginate<T, string | null>(NAME, null, async (token) => {
    if (++read > FAST_PAGES) await sleep(1000);
    const page = await get<Record<string, any>>(path, { ...query, page_size: PAGE, page_token: token });
    return { items: (page[key] as T[] | undefined) ?? [], next: page.page?.next_page_token || null };
  });
}

export function rhoLine(t: RhoTransaction): IncomingTransaction | null {
  const pending = t.status === 'pending';
  // one that failed or waits for approval has moved nothing
  if ((!pending && t.status !== 'settled') || WITHIN_TREASURY.has(t.transaction_type)) return null;
  const postedDate = dateOf(t.posted_at) ?? dateOf(t.initiated_at);
  if (!postedDate || !Number.isInteger(t.amount?.amount) || t.amount.amount === 0) return null;
  const own = OWN_TRANSFERS.has(t.transaction_type);
  const who = t.counterparty_name?.trim() || null;
  const type = t.transaction_type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/^Ach\b/, 'ACH');
  const detail = t.bank_description?.trim() || t.memo?.trim() || t.note?.trim() || null;
  return {
    externalId: t.id,
    postedDate,
    occurredAt: t.initiated_at,
    amount: t.amount.amount,
    currency: currencyCode(t.amount.currency) ?? 'USD',
    description: own ? [type, who].filter(Boolean).join(': ') : who && detail && !detail.includes(who) ? `${who}: ${detail}` : (detail ?? who ?? type),
    // the other side of an own transfer is an account, not a business
    merchantName: own ? null : who,
    pending,
    raw: t,
    ...(own ? { ownTransfer: true } : {}),
  };
}

export const rhoProvider: Provider = {
  id: 'rho',

  async connect(credentials) {
    const get = client(credentials);
    const missing: string[] = [];
    for (const p of RHO_PERMISSIONS) {
      try {
        await get(p.path, { page_size: 1 });
      } catch (err) {
        if (!(err instanceof ProviderError) || err.upstreamStatus !== 403) throw err;
        missing.push(`${p.label} (${p.scope})`);
      }
    }
    if (missing.length) {
      throw new ProviderError(`Rho refused this token for: ${missing.join('; ')}. Create one with those scopes, and if it is limited to some IP addresses, include Ducat's.`, 403);
    }
    // the company's name is worth having, but not worth asking for another scope
    const business = await get<{ id?: string; legal_name?: string | null; dba?: string | null }>('/business').catch((err: unknown) => {
      if (err instanceof ProviderError && !err.retryable) return null;
      throw err;
    });
    const name = business?.dba?.trim() || business?.legal_name?.trim();
    return { displayName: name ? `Rho (${name})` : 'Rho', externalId: business?.id ?? null };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const saved = readCursor<Cursor>(cursor, 1);
    const from = opts?.from ?? saved?.from ?? daysFromToday(-BACKFILL_DAYS);
    const known = new Set(saved?.accounts);

    const listed = (await pages<RhoAccount>(get, '/accounts', 'accounts')).filter((a) => KINDS[a.account_type]);
    const ours = new Set(listed.map((a) => a.id));
    const rows = await pages<RhoTransaction>(get, '/transactions', 'transactions', { initiated_after: `${from}T00:00:00Z` });

    const transactions: SyncResult['transactions'] = [];
    const active = new Set<string>();
    let next = daysFromToday(-OVERLAP_DAYS);
    for (const t of rows) {
      if (!ours.has(t.account_id)) continue;
      // one that has not settled is asked for again until it does, held for approval included
      const begun = dateOf(t.initiated_at);
      if ((t.status === 'pending' || t.status === 'awaiting_approval') && begun && begun < next) next = begun;
      const transaction = rhoLine(t);
      if (!transaction) continue;
      active.add(t.account_id);
      transactions.push({ accountExternalId: t.account_id, transaction });
    }
    const floor = daysFromToday(-MAX_PENDING_DAYS);
    if (next < floor) next = floor;

    let cards = 0;
    const accounts = listed
      // Rho opens credit and savings accounts a business may never use
      .filter((a) => a.account_type === 'checking' || active.has(a.id) || known.has(a.id) || !!a.balance?.amount)
      .map((a): ProviderAccount => {
        const amount = Number.isInteger(a.balance?.amount) ? a.balance!.amount : null;
        const credit = a.account_type === 'credit';
        return {
          externalId: a.id,
          // Rho calls every one of them "Credit Account"
          name: credit ? (++cards > 1 ? `Rho Card ${cards}` : 'Rho Card') : a.account_name || 'Rho account',
          mask: a.account_number_last_4 || null,
          kind: KINDS[a.account_type]!,
          currency: currencyCode(a.balance?.currency) ?? 'USD',
          balance: amount != null && credit ? Math.abs(amount) : amount,
        };
      });
    return { accounts, transactions, cursor: JSON.stringify({ v: 1, from: next, accounts: accounts.map((a) => a.externalId) } satisfies Cursor) };
  },
};
