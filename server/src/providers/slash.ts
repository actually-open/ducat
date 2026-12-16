import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson } from './http';

/**
 * Slash: business checking, charge cards and Global USD.
 *
 * Checked against docs.slash.com on 2026-12-16 (API v2: authentication, pagination, errors, accounts, transactions):
 *   Base https://api.slash.com, "X-API-Key: <user API key>", and "x-legal-entity: le_…" on everything but
 *   GET /v2/legal-entities -> { items: [{ id, name }], metadata }, the companies the key's owner can see.
 *   GET /v2/accounts ?includeClosed -> { items: [{ id: "sa_group_…", name, type, status, currency, accountNumber }] }
 *   GET /v2/accounts/:id -> the same with balanceComponents: transactional and global_usd { available, posted },
 *     credit { creditLimit, availableToSpend, pendingBalance, settledBalance }, collateral { balance }; left out when
 *     the key's owner may not see balances. Money is { amount, currency } in minor units.
 *   GET /v2/transactions ?from (RFC 3339, on `date`) &limit (≤100) -> { items: [{ id, date, description, memo,
 *     amountCents, status: pending|posted|failed, detailedStatus, accountId, accountSubtype: cash|credit, category,
 *     transferId, details }], metadata: { nextCursor } }, newest first. amountCents is signed: a debit is negative.
 *     `date` is the posting date, or the creation date while pending. A later page is asked for by its cursor alone.
 * NOT verified against a live account: that a pending transaction keeps its id when it posts (its update webhook
 * suggests so), that settledBalance is what is owed as a positive number (the documented example adds up that way),
 * and how a charge card's collateral moves, so collateral is in no balance here.
 *
 * Choices:
 *   - A charge card account holds cash and owes a card balance. Each is an account in the books: the cash under the
 *     Slash account's own id, the card under "<id>:credit". accountSubtype says which one a transaction is on.
 *   - Virtual accounts divide one Slash account's money, so moving it between two of them changes nothing and is left
 *     out. Any other movement between Slash balances is marked ownTransfer, to be matched with its other side.
 */

const BASE = 'https://api.slash.com';
const NAME = 'Slash';
const PAGE = 100;
const BACKFILL_DAYS = 365;
const OVERLAP_DAYS = 7;

interface Cursor {
  v: 1;
  /** The day of the last sync; the next one starts a few days before it. */
  since: string;
}

interface Page<T> {
  items?: T[];
  metadata?: { nextCursor?: string | null };
}

interface Money {
  amount: number;
  currency: string;
}

interface SlashAccount {
  id: string;
  name: string;
  type: string;
  status: string;
  currency: string;
  accountNumber?: string | null;
  balanceComponents?: { type: string; posted?: Money; settledBalance?: Money }[];
}

export interface SlashTransaction {
  id: string;
  date: string;
  description: string;
  memo?: string | null;
  amountCents: number;
  status: string;
  detailedStatus?: string;
  accountId: string;
  accountSubtype?: string;
  category?: string;
  transferId?: string | null;
  details?: { merchant?: { description?: string | null } | null; authorizedAt?: string | null; txHash?: string | null } | null;
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>, entity?: string): Get {
  const key = credential(credentials, 'apiKey', 'The Slash API key');
  return (path, query) =>
    requestJson(NAME, `${BASE}${path}`, { query, headers: { 'x-api-key': key, ...(entity ? { 'x-legal-entity': entity } : {}) }, secrets: [key] });
}

const pages = <T>(get: Get, path: string, query: Record<string, string | number> = {}): Promise<T[]> =>
  paginate<T, string | null>(NAME, null, async (cursor) => {
    const page = await get<Page<T>>(path, cursor ? { cursor } : { ...query, limit: PAGE });
    return { items: page.items ?? [], next: page.metadata?.nextCursor || null };
  });

/** The company to read: the one the key can see, or the one named when it can see several. */
async function entityOf(credentials: Record<string, string>): Promise<{ id: string; name: string | null }> {
  const all = await pages<{ id: string; name?: string | null }>(client(credentials), '/v2/legal-entities');
  const given = credentials.legalEntity?.trim();
  const found = given ? all.find((e) => e.id === given) : all.length === 1 ? all[0] : undefined;
  if (found) return { id: found.id, name: found.name?.trim() || null };
  if (all.length === 0) throw new ProviderError('This Slash key cannot see any company.');
  const list = all.slice(0, 10).map((e) => `${e.name} (${e.id})`).join(', ');
  throw new ProviderError(given ? `This Slash key cannot see ${given}. It can see ${list}.` : `This Slash key can see several companies. Paste the ID of the one to connect: ${list}.`);
}

/** What never moved money, or was taken back as if it had not. A return is a transaction of its own and stays. */
const UNDONE = new Set(['failed', 'declined', 'canceled', 'reversed']);

const accountOf = (t: SlashTransaction): string => (t.accountSubtype === 'credit' ? `${t.accountId}:credit` : t.accountId);

export function slashLine(t: SlashTransaction): IncomingTransaction | null {
  if ((t.status !== 'posted' && t.status !== 'pending') || UNDONE.has(t.detailedStatus ?? '')) return null;
  const postedDate = dateOf(t.date);
  if (!postedDate || !Number.isInteger(t.amountCents) || t.amountCents === 0) return null;
  const merchant = t.details?.merchant?.description?.trim() || null;
  const memo = t.memo?.trim();
  const what = t.description?.trim() || merchant || 'Slash transaction';
  return {
    externalId: t.id,
    postedDate,
    occurredAt: t.details?.authorizedAt ?? t.date,
    amount: t.amountCents,
    currency: 'USD',
    description: memo && !what.includes(memo) ? `${what}: ${memo}` : what,
    merchantName: merchant,
    pending: t.status === 'pending',
    raw: t,
    ...(t.details?.txHash ? { txHash: t.details.txHash } : {}),
    ...(t.category === 'book' ? { ownTransfer: true } : {}),
  };
}

/** The ids of movements between virtual accounts of one Slash account: both sides there, adding up to nothing. */
function internalMoves(rows: SlashTransaction[]): Set<string> {
  const byTransfer = new Map<string, SlashTransaction[]>();
  for (const t of rows) {
    if (t.category !== 'book' || !t.transferId) continue;
    const key = `${t.transferId}|${accountOf(t)}`;
    byTransfer.set(key, [...(byTransfer.get(key) ?? []), t]);
  }
  const ids = new Set<string>();
  for (const sides of byTransfer.values()) {
    if (sides.length > 1 && sides.reduce((sum, t) => sum + t.amountCents, 0) === 0) for (const t of sides) ids.add(t.id);
  }
  return ids;
}

export const slashProvider: Provider = {
  id: 'slash',

  async connect(credentials) {
    const entity = await entityOf(credentials);
    const get = client(credentials, entity.id);
    // proves the key may read both
    await Promise.all([get('/v2/accounts', { limit: 1 }), get('/v2/transactions', { limit: 1 })]);
    return {
      displayName: entity.name ? `Slash (${entity.name})` : 'Slash',
      externalId: entity.id,
      credentials: { apiKey: credentials.apiKey!.trim(), legalEntity: entity.id },
    };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials, credentials.legalEntity || (await entityOf(credentials)).id);
    const last = readCursor<Cursor>(cursor, 1)?.since;
    const from = opts?.from ?? (last ? daysFromToday(-OVERLAP_DAYS, new Date(`${last}T00:00:00Z`)) : daysFromToday(-BACKFILL_DAYS));

    const [listed, rows] = await Promise.all([
      pages<SlashAccount>(get, '/v2/accounts', { includeClosed: 'true' }),
      pages<SlashTransaction>(get, '/v2/transactions', { from: `${from}T00:00:00Z` }),
    ]);

    const internal = internalMoves(rows);
    const transactions: SyncResult['transactions'] = [];
    for (const t of rows) {
      // a movement between balances is only whole once it is done: until then one side may be missing
      if (internal.has(t.id) || (t.category === 'book' && t.status === 'pending')) continue;
      const transaction = slashLine(t);
      if (transaction) transactions.push({ accountExternalId: accountOf(t), transaction });
    }
    const active = new Set(transactions.map((t) => t.accountExternalId));

    const accounts: ProviderAccount[] = [];
    for (const a of listed) {
      const credit = `${a.id}:credit`;
      // a closed account matters only for what went through it
      if (a.status === 'closed' && !active.has(a.id) && !active.has(credit)) continue;
      const parts = (await get<SlashAccount>(`/v2/accounts/${encodeURIComponent(a.id)}`)).balanceComponents ?? [];
      const cash = parts.find((p) => p.type === 'transactional' || p.type === 'global_usd');
      const owed = parts.find((p) => p.type === 'credit');
      const currency = currencyCode(a.currency) ?? 'USD';
      const mask = a.accountNumber ? a.accountNumber.slice(-4) : null;
      if (cash || active.has(a.id) || !owed) {
        accounts.push({
          externalId: a.id,
          name: a.name || 'Slash account',
          mask,
          // "other" is cash that the low-balance alert leaves alone
          kind: a.type === 'global_usd' ? 'other' : 'checking',
          currency,
          balance: cash?.posted?.amount ?? null,
        });
      }
      if (owed || active.has(credit)) {
        accounts.push({ externalId: credit, name: `${a.name || 'Slash'} card balance`, mask: null, kind: 'credit_card', currency, balance: owed?.settledBalance?.amount ?? null });
      }
    }
    return { accounts, transactions, cursor: JSON.stringify({ v: 1, since: daysFromToday(0) } satisfies Cursor) };
  },
};
