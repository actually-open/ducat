import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, ProviderError, readCursor, requestJson, toMinor } from './http';

/**
 * Shopify Payments: the store's Shopify Payments balance as a processor account, fed from its balance
 * transactions, so each order's charge, its processing fee, refunds, chargebacks and payouts are lines of their own.
 *
 * Checked against shopify.dev on 2026-12-13:
 *   Token (apps/build/authentication-authorization/client-credentials-grant): an app made in the Dev Dashboard
 *   and installed on a store in the same organization gets a token with
 *     POST https://{shop}.myshopify.com/admin/oauth/access_token
 *       (application/x-www-form-urlencoded: grant_type=client_credentials, client_id, client_secret)
 *     -> { access_token, scope, expires_in: 86399 }. No refresh token: ask again.
 *   A legacy admin-created custom app has an Admin API access token that does not expire; it is accepted instead.
 *   Admin GraphQL, version 2026-10: POST https://{shop}.myshopify.com/admin/api/2026-10/graphql.json with
 *   X-Shopify-Access-Token. shopifyPaymentsAccount { balance: [MoneyV2], balanceTransactions(first, after,
 *   sortKey: PROCESSED_AT, query: "processed_at:>=…") }. ShopifyPaymentsBalanceTransaction { id, type, test,
 *   amount, fee, net (MoneyV2 { amount: decimal string, currencyCode }), transactionDate, sourceType, sourceId,
 *   adjustmentReason }. Pages are at most 250; a throttled query answers with an error whose extensions.code is
 *   THROTTLED (that code is not on the pages read, so any "throttled" error is retried).
 *
 * Choices, as for Stripe:
 *   - One account per balance currency, balance = shopifyPaymentsAccount.balance.
 *   - A balance transaction is a line for its amount, and a second line "<id>:fee" for its fee when it has one,
 *     so the two add up to net. The fee's sign is taken from amount - fee = net, whichever way it holds.
 *   - Test transactions are skipped.
 *   - TRANSFER (a payout to the bank, or money taken from it; the sign says which) and its cancellations and
 *     failures are marked ownTransfer, so they are matched to the bank deposit instead of given a category.
 *   - Read oldest first from a start date, at most RUN_PAGES pages a sync; an unfinished read carries on next
 *     time from its GraphQL cursor, and historyPending says so.
 */

const NAME = 'Shopify';
const VERSION = '2026-10';
const PAGE = 250;
/** Pages one sync reads of a long run (50,000 balance transactions); the rest continues next time. */
const RUN_PAGES = 200;
const BACKFILL_DAYS = 365;
/** Re-read the last day on every sync; lines are de-duplicated by id. */
const OVERLAP_MS = 24 * 60 * 60 * 1000;
/** While history is still being read, how far back a sync reads new activity. */
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;

interface Cursor {
  v: 1;
  /** transactionDate of the newest balance transaction seen. */
  newest: string | null;
  /** How far back everything has been read. */
  floor: string;
  /** A read that has not finished: where it started, and the GraphQL cursor to carry on from. */
  run?: { start: string; after: string | null };
}

interface Money {
  amount: string;
  currencyCode: string;
}

export interface ShopifyBalanceTransaction {
  id: string;
  type: string;
  test?: boolean;
  amount: Money;
  fee: Money;
  net: Money;
  transactionDate: string;
  sourceType?: string | null;
  sourceId?: string | number | null;
  adjustmentReason?: string | null;
}

const OWN_TRANSFER_TYPES = new Set(['TRANSFER', 'TRANSFER_CANCEL', 'TRANSFER_FAILURE']);

const LABELS: Record<string, string> = {
  CHARGE: 'Shopify Payments charge',
  REFUND: 'Shopify Payments refund',
  REFUND_FAILURE: 'Shopify Payments refund failed',
  DISPUTE_WITHDRAWAL: 'Shopify Payments chargeback',
  DISPUTE_REVERSAL: 'Shopify Payments chargeback won',
  CHARGEBACK_FEE: 'Shopify Payments chargeback fee',
  ADJUSTMENT: 'Shopify Payments adjustment',
  TRANSFER: 'Shopify Payments payout',
  TRANSFER_CANCEL: 'Shopify Payments payout cancelled',
  TRANSFER_FAILURE: 'Shopify Payments payout failed',
  RESERVED_FUNDS: 'Shopify Payments reserve',
  RESERVED_FUNDS_REVERSAL: 'Shopify Payments reserve released',
};

const label = (t: ShopifyBalanceTransaction): string =>
  LABELS[t.type] ?? `Shopify Payments ${t.type.toLowerCase().replace(/_/g, ' ')}`;

/** The store's myshopify.com host from whatever was pasted: "acme", "acme.myshopify.com" or an admin URL. */
export function shopHost(value: string): string {
  let v = value.trim().toLowerCase().replace(/^https?:\/\//, '');
  v = v.split('/')[0]!;
  if (!v.includes('.')) v = `${v}.myshopify.com`;
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(v)) {
    throw new ProviderError('Enter the store\'s myshopify.com address, like acme.myshopify.com (in Shopify: Settings, then Domains).');
  }
  return v;
}

const minor = (m: Money): number => toMinor(Number(m.amount), m.currencyCode);

/** The lines one balance transaction becomes: its amount, then its fee if it has one. */
export function shopifyLines(t: ShopifyBalanceTransaction): IncomingTransaction[] {
  const currency = currencyCode(t.amount.currencyCode) ?? 'USD';
  const postedDate = t.transactionDate.slice(0, 10);
  const what = label(t);
  const source = t.sourceId != null ? ` ${t.sourceType ? `${t.sourceType.toLowerCase()} ` : ''}${t.sourceId}` : '';
  const amount = minor(t.amount);
  const fee = minor(t.fee);
  const net = minor(t.net);
  const lines: IncomingTransaction[] = [];
  if (amount !== 0) {
    lines.push({
      externalId: t.id,
      postedDate,
      occurredAt: t.transactionDate,
      amount,
      currency,
      description: t.adjustmentReason ? `${what}: ${t.adjustmentReason}` : `${what}${source}`,
      merchantName: null,
      pending: false,
      raw: t,
      ...(OWN_TRANSFER_TYPES.has(t.type) ? { ownTransfer: true } : {}),
    });
  }
  if (fee !== 0) {
    // a fee is positive when charged (amount - fee = net); trust net if it says the other way round
    const feeLine = amount + fee === net && amount - fee !== net ? fee : -fee;
    lines.push({
      externalId: `${t.id}:fee`,
      postedDate,
      occurredAt: t.transactionDate,
      amount: feeLine,
      currency,
      description: `Shopify Payments fee on ${what.replace(/^Shopify Payments /, '')}${source}`,
      merchantName: 'Shopify',
      pending: false,
      raw: { balance_transaction: t.id, fee: t.fee, net: t.net },
    });
  }
  return lines;
}

type Query = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function accessToken(host: string, credentials: Record<string, string>): Promise<{ token: string; secrets: string[] }> {
  const legacy = credentials.accessToken?.trim();
  if (legacy) return { token: legacy, secrets: [legacy] };
  const clientId = credential(credentials, 'clientId', 'The client ID');
  const clientSecret = credential(credentials, 'clientSecret', 'The client secret');
  const answer = await requestJson<{ access_token?: string }>(NAME, `https://${host}/admin/oauth/access_token`, {
    method: 'POST',
    form: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret },
    secrets: [clientSecret],
  });
  if (!answer.access_token) throw new ProviderError('Shopify did not return an access token. Check that the app is installed on this store.');
  return { token: answer.access_token, secrets: [clientSecret, answer.access_token] };
}

async function client(credentials: Record<string, string>): Promise<{ host: string; query: Query }> {
  const host = shopHost(credential(credentials, 'shop', 'The store address'));
  const { token, secrets } = await accessToken(host, credentials);
  const query: Query = async <T>(q: string, variables?: Record<string, unknown>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      const answer = await requestJson<{ data?: T; errors?: { message?: string; extensions?: { code?: string } }[] }>(
        NAME,
        `https://${host}/admin/api/${VERSION}/graphql.json`,
        { method: 'POST', json: { query: q, variables }, headers: { 'x-shopify-access-token': token }, secrets },
      );
      const errors = answer.errors ?? [];
      if (!errors.length && answer.data) return answer.data;
      const throttled = errors.some((e) => e.extensions?.code === 'THROTTLED' || /throttl/i.test(e.message ?? ''));
      if (throttled && attempt < 5) {
        await sleep(1000 * attempt);
        continue;
      }
      if (throttled) throw new ProviderError(`${NAME} is limiting how often we can ask. Try again in a few minutes.`, 429);
      const access = errors.find((e) => e.extensions?.code === 'ACCESS_DENIED' || /access denied|scope/i.test(e.message ?? ''));
      if (access) {
        throw new ProviderError('Shopify refused access to Shopify Payments. Give the app the read_shopify_payments_payouts and read_shopify_payments_accounts scopes, release that version and approve it on the store.', 403);
      }
      throw new ProviderError(`Shopify returned an error: ${(errors[0]?.message ?? 'no data').slice(0, 160)}`);
    }
  };
  return { host, query };
}

const ACCOUNT = `query { shop { name } shopifyPaymentsAccount { balance { amount currencyCode } } }`;

const TRANSACTIONS = `query($after: String, $query: String) {
  shopifyPaymentsAccount {
    balanceTransactions(first: ${PAGE}, after: $after, sortKey: PROCESSED_AT, query: $query) {
      pageInfo { hasNextPage endCursor }
      nodes { id type test transactionDate sourceType sourceId adjustmentReason
        amount { amount currencyCode } fee { amount currencyCode } net { amount currencyCode } }
    }
  }
}`;

interface AccountAnswer {
  shop?: { name?: string };
  shopifyPaymentsAccount?: { balance?: Money[] } | null;
}

interface TransactionsAnswer {
  shopifyPaymentsAccount?: {
    balanceTransactions?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyBalanceTransaction[] };
  } | null;
}

const NO_PAYMENTS = 'This store does not use Shopify Payments, so there is no Shopify balance to read. Payouts from another processor come through that processor.';

export const shopifyProvider: Provider = {
  id: 'shopify',

  async connect(credentials) {
    const { host, query } = await client(credentials);
    const answer = await query<AccountAnswer>(ACCOUNT);
    if (!answer.shopifyPaymentsAccount) throw new ProviderError(NO_PAYMENTS);
    const name = answer.shop?.name;
    return { displayName: name ? `Shopify (${name})` : 'Shopify', externalId: host };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const { query } = await client(credentials);
    const now = Date.now();
    const firstFloor = new Date(now - BACKFILL_DAYS * 86_400_000).toISOString();
    const state: Cursor = readCursor<Cursor>(cursor, 1) ?? { v: 1, newest: null, floor: firstFloor, run: { start: firstFloor, after: null } };

    let reread: string | null = null;
    if (opts?.from) {
      const from = `${opts.from}T00:00:00.000Z`;
      // older than anything read or being read: a new run from there (asked again while one runs: carry on)
      if (from < (state.run?.start ?? state.floor)) state.run = { start: from, after: null };
      else if (!state.run || from > state.run.start) reread = from;
    }

    const account = await query<AccountAnswer>(ACCOUNT);
    if (!account.shopifyPaymentsAccount) throw new ProviderError(NO_PAYMENTS);

    const seen = new Map<string, ShopifyBalanceTransaction>();
    /** Read oldest first from `start`; the GraphQL cursor to carry on from, or null once at the end. */
    const read = async (start: string, after: string | null, maxPages: number): Promise<string | null> => {
      for (let n = 0; n < maxPages; n++) {
        const answer = await query<TransactionsAnswer>(TRANSACTIONS, { after, query: `processed_at:>='${start}'` });
        const page = answer.shopifyPaymentsAccount?.balanceTransactions;
        if (!page) return null;
        for (const t of page.nodes) seen.set(t.id, t);
        if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return null;
        after = page.pageInfo.endCursor;
      }
      return after;
    };

    // what is new since the last sync
    if (state.newest) {
      // while a run is still reading forward through history it will reach today itself: only the last days here
      const after = state.run ? Math.max(Date.parse(state.newest), now - RECENT_MS) : Date.parse(state.newest);
      let since = new Date(after - OVERLAP_MS).toISOString();
      if (reread && reread < since) since = reread;
      if (await read(since, null, RUN_PAGES)) throw new ProviderError('Shopify returned more pages than we can read in one sync.');
    }
    let run = state.run;
    let floor = state.floor;
    if (run) {
      const next = await read(run.start, run.after, RUN_PAGES);
      if (next) run = { start: run.start, after: next };
      else {
        if (run.start < floor) floor = run.start;
        run = undefined;
      }
    }

    const balances = new Map<string, number | null>();
    for (const b of account.shopifyPaymentsAccount.balance ?? []) {
      const currency = currencyCode(b.currencyCode);
      if (currency) balances.set(currency, minor(b));
    }

    const transactions: SyncResult['transactions'] = [];
    let newest = state.newest;
    for (const t of seen.values()) {
      if (!newest || t.transactionDate > newest) newest = t.transactionDate;
      if (t.test) continue;
      const currency = currencyCode(t.amount.currencyCode);
      if (!currency) continue;
      if (!balances.has(currency)) balances.set(currency, null);
      for (const transaction of shopifyLines(t)) transactions.push({ accountExternalId: `balance:${currency.toLowerCase()}`, transaction });
    }

    const accounts: ProviderAccount[] = [...balances].map(([currency, balance]) => ({
      externalId: `balance:${currency.toLowerCase()}`,
      name: `Shopify Payments balance (${currency})`,
      mask: null,
      kind: 'processor',
      currency,
      balance,
    }));

    const next: Cursor = { v: 1, newest: newest ?? null, floor };
    if (run) next.run = run;
    return { accounts, transactions, cursor: JSON.stringify(next), historyPending: !!run };
  },
};
