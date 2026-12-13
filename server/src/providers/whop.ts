import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, ProviderError, readCursor, requestJson, toMinor } from './http';

/**
 * Whop: the company's Whop balance as a processor account, fed from Whop's financial activity, the one stream of
 * every movement of money in or out: each sale's gross amount, every fee, refunds, disputes and withdrawals.
 *
 * Checked against docs.whop.com on 2026-12-13 (api-reference/ledgers/list-financial-activity, ledger-activity,
 * accounts/retrieve-account, developer/api/getting-started):
 *   Base https://api.whop.com/api/v1, "Authorization: Bearer <company API key>" (Dashboard, Developer, Account
 *   API Keys). Api-Version-Date pins the response shapes.
 *   GET /accounts/me -> { id: "biz_…", title? … } for an account key (scope company:basic:read).
 *   GET /financial_activity ?account_id &limit (≤100) &cursor &posted_after (ISO 8601) &exclude_internal_movements
 *     -> { data: [{ id, line_type, amount, currency: { code, precision }, usd_amount, posted_at, available_at,
 *          product_name, plan_name, user_name, payment_id }], page_info: { has_next_page, end_cursor } }
 *     amount is a signed string in the currency's smallest units: amount / currency.precision is the value
 *     ("4800000000" at precision "100000000" is $48.00). Scope company:balance:read.
 * Not confirmed: the order rows come back in (so every page of a window is read), and the field that names the
 * company on /accounts/me (title or name; a missing one connects as "Whop").
 *
 * Choices:
 *   - One account per currency. Whop reports no plain cash balance (the account's balances are a wallet view),
 *     so the balance is left unknown and the history is read back to the start instead.
 *   - Each activity row is one line; fees are rows of their own already. Movements between the account's own
 *     balances (reservations) are left out with exclude_internal_movements.
 *   - Withdrawals to the bank, their reversals and top-ups are marked ownTransfer, so they are matched to the
 *     bank side instead of given a category.
 */

const BASE = 'https://api.whop.com/api/v1';
const NAME = 'Whop';
const API_VERSION = '2026-12-09-3';
const PAGE = 100;
/** Pages one sync reads of a long run (20,000 rows); the rest continues next time. */
const RUN_PAGES = 200;
const BACKFILL_DAYS = 365;
const OVERLAP_MS = 24 * 60 * 60 * 1000;
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;

interface Cursor {
  v: 1;
  account: string;
  newest: string | null;
  floor: string;
  run?: { start: string; after: string | null };
}

export interface WhopActivity {
  id: string;
  line_type: string;
  amount: string;
  currency: { code: string; precision: string | number } | string;
  usd_amount?: string | null;
  posted_at: string;
  product_name?: string | null;
  plan_name?: string | null;
  user_name?: string | null;
  payment_id?: string | null;
}

const OWN_TRANSFER_TYPES = new Set(['withdrawal', 'withdrawal_reversal', 'topup']);
const FEE = /fee$/;

const LABELS: Record<string, string> = {
  payment_gross: 'Whop sale',
  platform_balance_payment: 'Whop sale (paid from Whop balance)',
  payment_refund: 'Whop refund',
  payment_refund_reversal: 'Whop refund reversed',
  payment_dispute: 'Whop dispute',
  payment_dispute_reversal: 'Whop dispute won',
  withdrawal: 'Whop withdrawal',
  withdrawal_reversal: 'Whop withdrawal returned',
  topup: 'Whop top-up',
  payment_referral: 'Whop affiliate payout',
};

const label = (row: WhopActivity): string => LABELS[row.line_type] ?? `Whop ${row.line_type.replace(/_/g, ' ')}`;

/** The row's currency code and its value in minor units, or null when it cannot be read. */
function valueOf(row: WhopActivity): { currency: string; amount: number } | null {
  const code = currencyCode(typeof row.currency === 'string' ? row.currency : row.currency?.code);
  const precision = typeof row.currency === 'object' ? Number(row.currency.precision) : NaN;
  const raw = Number(row.amount);
  if (code && Number.isFinite(raw) && precision > 0) return { currency: code, amount: toMinor(raw / precision, code) };
  const usd = Number(row.usd_amount);
  if (row.usd_amount != null && Number.isFinite(usd)) return { currency: 'USD', amount: toMinor(usd, 'USD') };
  return null;
}

export function whopLine(row: WhopActivity): { currency: string; transaction: IncomingTransaction } | null {
  const value = valueOf(row);
  if (!value || value.amount === 0) return null;
  const what = label(row);
  const about = [row.product_name, row.plan_name && row.plan_name !== row.product_name ? row.plan_name : null, row.user_name]
    .filter(Boolean)
    .join(', ');
  return {
    currency: value.currency,
    transaction: {
      externalId: row.id,
      postedDate: row.posted_at.slice(0, 10),
      occurredAt: row.posted_at,
      amount: value.amount,
      currency: value.currency,
      description: about ? `${what}: ${about}` : what,
      merchantName: FEE.test(row.line_type) ? 'Whop' : null,
      pending: false,
      raw: row,
      ...(OWN_TRANSFER_TYPES.has(row.line_type) ? { ownTransfer: true } : {}),
    },
  };
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const key = credential(credentials, 'apiKey', 'The Whop API key');
  return (path, query) =>
    requestJson(NAME, `${BASE}${path}`, {
      query,
      headers: { authorization: `Bearer ${key}`, 'api-version-date': API_VERSION },
      secrets: [key],
    });
}

async function accountOf(get: Get, credentials: Record<string, string>): Promise<{ id: string; name: string | null }> {
  const given = credentials.accountId?.trim();
  if (given) {
    if (!/^biz_[A-Za-z0-9]+$/.test(given)) throw new ProviderError('The company ID starts with biz_ (in Whop: Settings, then Developer).');
    return { id: given, name: null };
  }
  const me = await get<Record<string, any>>('/accounts/me');
  const id = typeof me?.id === 'string' ? me.id : null;
  if (!id) throw new ProviderError('Whop did not say which company this key belongs to. Paste the company ID (biz_…) as well.');
  return { id, name: me.title || me.name || null };
}

export const whopProvider: Provider = {
  id: 'whop',

  async connect(credentials) {
    const get = client(credentials);
    const account = await accountOf(get, credentials);
    // proves the key may read the money, which is all Ducat asks of it
    await get('/financial_activity', { account_id: account.id, limit: 1 });
    return {
      displayName: account.name ? `Whop (${account.name})` : 'Whop',
      externalId: account.id,
      credentials: { ...credentials, accountId: account.id },
    };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const now = Date.now();
    const firstFloor = new Date(now - BACKFILL_DAYS * 86_400_000).toISOString();
    const saved = readCursor<Cursor>(cursor, 1);
    const account = saved?.account ?? (await accountOf(get, credentials)).id;
    const state: Cursor = saved ?? { v: 1, account, newest: null, floor: firstFloor, run: { start: firstFloor, after: null } };

    let reread: string | null = null;
    if (opts?.from) {
      const from = `${opts.from}T00:00:00.000Z`;
      if (from < (state.run?.start ?? state.floor)) state.run = { start: from, after: null };
      else if (!state.run || from > state.run.start) reread = from;
    }

    const seen = new Map<string, WhopActivity>();
    const read = async (start: string, after: string | null, maxPages: number): Promise<string | null> => {
      for (let n = 0; n < maxPages; n++) {
        const page = await get<{ data?: WhopActivity[]; page_info?: { has_next_page?: boolean; end_cursor?: string | null } }>(
          '/financial_activity',
          { account_id: account, limit: PAGE, cursor: after, posted_after: start, exclude_internal_movements: 'true', include_resource: 'false' },
        );
        for (const row of page.data ?? []) seen.set(row.id, row);
        const end = page.page_info?.end_cursor;
        if (!page.page_info?.has_next_page || !end || !(page.data ?? []).length) return null;
        after = end;
      }
      return after;
    };

    if (state.newest) {
      const after = state.run ? Math.max(Date.parse(state.newest), now - RECENT_MS) : Date.parse(state.newest);
      let since = new Date(after - OVERLAP_MS).toISOString();
      if (reread && reread < since) since = reread;
      if (await read(since, null, RUN_PAGES)) throw new ProviderError('Whop returned more pages than we can read in one sync.');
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

    const currencies = new Set<string>();
    const transactions: SyncResult['transactions'] = [];
    let newest = state.newest;
    for (const row of seen.values()) {
      if (!newest || row.posted_at > newest) newest = row.posted_at;
      const line = whopLine(row);
      if (!line) continue;
      currencies.add(line.currency);
      transactions.push({ accountExternalId: `balance:${line.currency.toLowerCase()}`, transaction: line.transaction });
    }
    // the account exists from the first sync, even before anything has been sold
    if (!currencies.size && !state.newest) currencies.add('USD');

    const accounts: ProviderAccount[] = [...currencies].map((currency) => ({
      externalId: `balance:${currency.toLowerCase()}`,
      name: `Whop balance (${currency})`,
      mask: null,
      kind: 'processor',
      currency,
      balance: null,
    }));

    const next: Cursor = { v: 1, account, newest, floor };
    if (run) next.run = run;
    return { accounts, transactions, cursor: JSON.stringify(next), historyPending: !!run };
  },
};
