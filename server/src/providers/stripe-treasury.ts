import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, paginate, ProviderError, readCursor, requestJson } from './http';

/**
 * Stripe Treasury: the financial accounts Stripe holds as bank accounts, with
 * their own routing and account numbers. Separate from the Stripe balance (the
 * `stripe` provider), which is money from payments.
 *
 * Checked against docs.stripe.com on 2026-12-11 (api/treasury/financial_accounts,
 * api/treasury/transactions, keys/permissions-reference, and the guide to
 * financial accounts for platforms):
 *   GET https://api.stripe.com/v1/treasury/financial_accounts ?status &limit (1-100) &starting_after
 *       -> { data: [{ id: "fa_...", status: open | closed, nickname, supported_currencies,
 *            balance: { cash: { usd }, inbound_pending: { usd }, outbound_pending: { usd } },
 *            financial_addresses: [{ type: "aba", aba: { account_number_last4, bank_name } }] }], has_more }
 *   GET /v1/treasury/transactions ?financial_account (required) &created[gte] &limit &starting_after
 *       -> { data: [{ id: "trxn_...", amount (signed, minor units; money out is negative),
 *            currency, description, status: open | posted | void, flow_type, created,
 *            status_transitions: { posted_at, void_at } }], has_more }, newest first.
 *       open: "the current balance is not affected until the Transaction posts" (so: pending);
 *       void: "never impacted the balance" (skipped).
 *   Financial accounts live on connected accounts; reaching one means the
 *   Stripe-Account header. A platform's own financial account needs no header.
 *   Restricted key permissions: Treasury financial accounts read and Treasury
 *   transactions read.
 *
 * Stripe calls this v1 API the legacy integration and has a v2 money management
 * API in preview. v1 is what is generally available, so v1 is what this reads.
 *
 * NOT verified, because there is no account to try it on:
 *   - that cash + outbound_pending is the posted balance. Stripe moves money
 *     from cash to outbound_pending when an outbound payment starts, before it
 *     posts; that money is still in the books until it posts, so it is added
 *     back. inbound_pending is not: it has not arrived.
 */

const BASE = 'https://api.stripe.com';
const NAME = 'Stripe Treasury';
const PAGE = 100;
const DAY = 24 * 60 * 60;
const BACKFILL_SECONDS = 365 * DAY;
/** Re-read the last three days on every sync; lines are de-duplicated by id. */
const OVERLAP_SECONDS = 3 * DAY;
/** An open transaction is looked at again for this long, so it is seen when it posts. */
const MAX_PENDING_SECONDS = 90 * DAY;

interface Cursor {
  v: 1;
  /** `created` the next sync reads from. */
  from: number;
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const key = credential(credentials, 'apiKey', 'The Stripe API key');
  if (key.startsWith('pk_')) {
    throw new ProviderError('That is a publishable key. Use a restricted key (rk_...) with read access to Treasury.');
  }
  const account = credentials.account?.trim() || null;
  if (account && !/^acct_[A-Za-z0-9]+$/.test(account)) {
    throw new ProviderError('The connected account ID starts with acct_. Leave it empty for your own financial account.');
  }
  const headers: Record<string, string> = { authorization: `Bearer ${key}` };
  if (account) headers['stripe-account'] = account;
  return (path, query) => requestJson(NAME, `${BASE}${path}`, { query, headers, secrets: [key] });
}

const list = <T extends { id: string }>(get: Get, path: string, query: Record<string, string | number> = {}) =>
  paginate<T, string | null>(NAME, null, async (after) => {
    const page = await get<{ data?: T[]; has_more?: boolean }>(path, { ...query, limit: PAGE, starting_after: after });
    const data = page.data ?? [];
    return { items: data, next: page.has_more && data.length ? data[data.length - 1]!.id : null };
  });

const financialAccounts = (get: Get) => list<Record<string, any> & { id: string }>(get, '/v1/treasury/financial_accounts');

const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

const LABELS: Record<string, string> = {
  inbound_transfer: 'Transfer in',
  outbound_transfer: 'Transfer out',
  outbound_payment: 'Payment',
  received_credit: 'Money received',
  received_debit: 'Debit',
  issuing_authorization: 'Card payment',
  credit_reversal: 'Credit reversed',
  debit_reversal: 'Debit reversed',
};

export function treasuryTransaction(t: Record<string, any>): IncomingTransaction | null {
  if (t.status !== 'open' && t.status !== 'posted') return null;
  if (typeof t.id !== 'string' || !Number.isInteger(t.amount) || t.amount === 0 || typeof t.created !== 'number') return null;
  const posted = t.status_transitions?.posted_at;
  const at = typeof posted === 'number' ? posted : t.created;
  const what = LABELS[t.flow_type] ?? 'Stripe Treasury transaction';
  return {
    externalId: t.id,
    postedDate: day(at),
    occurredAt: new Date(t.created * 1000).toISOString(),
    amount: t.amount,
    currency: currencyCode(t.currency) ?? 'USD',
    description: t.description ? String(t.description) : what,
    merchantName: null,
    pending: t.status === 'open',
    raw: t,
  };
}

function account(fa: Record<string, any>, index: number, count: number): ProviderAccount {
  const currency = (fa.supported_currencies?.[0] as string | undefined) ?? 'usd';
  const sub = (k: string): number | null => {
    const v = fa.balance?.[k]?.[currency];
    return Number.isInteger(v) ? v : null;
  };
  const cash = sub('cash');
  const aba = (fa.financial_addresses ?? []).find((a: any) => a?.type === 'aba')?.aba;
  const mask = typeof aba?.account_number_last4 === 'string' ? aba.account_number_last4 : null;
  return {
    externalId: fa.id,
    name: fa.nickname || (count > 1 ? `Stripe Treasury ${mask ?? index + 1}` : 'Stripe Treasury'),
    mask,
    kind: 'checking',
    currency: currencyCode(currency) ?? 'USD',
    balance: cash == null ? null : cash + (sub('outbound_pending') ?? 0),
  };
}

export const stripeTreasuryProvider: Provider = {
  id: 'stripe_treasury',

  async connect(credentials) {
    const accounts = (await financialAccounts(client(credentials))).filter((fa) => fa.status === 'open');
    if (!accounts.length) {
      throw new ProviderError(
        credentials.account?.trim()
          ? 'That connected account has no open financial accounts.'
          : 'This key sees no open financial accounts. If they belong to a connected account, add its ID (acct_...).',
      );
    }
    return { displayName: 'Stripe Treasury', externalId: credentials.account?.trim() || null };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const now = Math.floor(Date.now() / 1000);
    const from = opts?.from ? Date.parse(`${opts.from}T00:00:00Z`) / 1000 : (readCursor<Cursor>(cursor, 1)?.from ?? now - BACKFILL_SECONDS);
    // a closed account keeps its history; it stays so its lines still have a home
    const all = await financialAccounts(get);
    const accounts = all.map((fa, i) => account(fa, i, all.length));

    const transactions: SyncResult['transactions'] = [];
    let oldestOpen: number | null = null;
    for (const fa of all) {
      for (const t of await list<Record<string, any> & { id: string }>(get, '/v1/treasury/transactions', {
        financial_account: fa.id,
        'created[gte]': from,
      })) {
        const transaction = treasuryTransaction(t);
        if (!transaction) continue;
        transactions.push({ accountExternalId: fa.id, transaction });
        if (transaction.pending && (oldestOpen == null || t.created < oldestOpen)) oldestOpen = t.created;
      }
    }

    let next = now - OVERLAP_SECONDS;
    if (oldestOpen != null && oldestOpen < next) next = Math.max(oldestOpen, now - MAX_PENDING_SECONDS);
    return { accounts, transactions, cursor: JSON.stringify({ v: 1, from: next } satisfies Cursor) };
  },
};
