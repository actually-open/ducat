import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, ProviderError, readCursor, requestJson } from './http';

/**
 * Stripe: the Stripe balance as a processor account, fed from balance
 * transactions so charges, fees, refunds, disputes and payouts are each their
 * own line.
 *
 * Checked against docs.stripe.com on 2026-12-08 (api/balance_transactions/object,
 * api/balance_transactions/list, api/balance/balance_object):
 *   GET https://api.stripe.com/v1/balance
 *       -> { available: [{ amount, currency }], pending: [{ amount, currency }], ... }
 *   GET /v1/balance_transactions ?created[gte] &limit (1-100) &starting_after
 *       -> { object: "list", data: [...], has_more }, most recent first.
 *       Each: { id, amount, fee, net, currency, created, available_on, status,
 *       type, reporting_category, description, source, fee_details, balance_type }.
 *       amount is the gross amount in the smallest currency unit, positive for
 *       money coming in and negative for money going out; fee is positive when
 *       charged; net = amount - fee.
 *   Auth: "Authorization: Bearer <key>". No Stripe-Version header is sent, so the
 *   account's default API version applies; these fields are long-standing.
 *
 * From memory, not confirmed: the path GET /v1/account (no id) for "the account
 * this key belongs to". The reference page only shows /v1/accounts/{id}; the
 * fields read from it (id, settings.dashboard.display_name, business_profile.name)
 * are confirmed. It is used only for the display name and account id, and a
 * failure there (a restricted key, or a wrong path) still connects as "Stripe".
 *
 * Choices:
 *   - One account per balance currency ("balance:usd"), balance = available + pending.
 *   - Every balance transaction becomes a line with externalId = its id and
 *     amount = its gross amount. A non-zero fee becomes a second line,
 *     externalId "<id>:fee", amount = -fee, so the two add up to net and the
 *     fee is never hidden inside the charge.
 *   - A balance transaction with status "pending" is money that has arrived in
 *     the pending balance, not a transaction that might not happen, and the
 *     balance we report includes pending funds. So nothing is marked pending.
 *   - Only the payments balance is covered: transactions whose balance_type is
 *     issuing, risk_reserved or refund_and_dispute_prefunding are skipped,
 *     because /v1/balance reports those elsewhere.
 *   - A payout's minimum balance hold and its release cancel out inside the balance: neither is imported.
 *   - Payouts, their cancellations and failures, and top-ups are money moving
 *     between the Stripe balance and the company's bank: marked ownTransfer, so
 *     they are matched to the bank side instead of being given a category, and
 *     a deposit already booked as revenue is rebooked as that transfer.
 *   - History is read newest first, at most BACKFILL_PAGES a sync. A sync asked
 *     for an older `from` than has been read lowers the floor and carries on
 *     where it left off; a recent `from` (the daily re-read) only re-reads that
 *     window and leaves an unfinished backfill alone. historyPending says older
 *     pages are still to come.
 */

const BASE = 'https://api.stripe.com';
const NAME = 'Stripe';
const PAGE = 100;
const BACKFILL_SECONDS = 365 * 24 * 60 * 60;
/** Re-read the last hour on every sync; lines are de-duplicated by id. */
const OVERLAP_SECONDS = 60 * 60;
/** The most history one sync reads (20,000 balance transactions); the rest continues next time. */
const BACKFILL_PAGES = 200;

interface Cursor {
  v: 1;
  /** `created` of the newest balance transaction seen. */
  newest: number | null;
  /** Present while older history is still being read, newest first. */
  backfill?: { floor: number; after: string | null };
  /** Once a backfill finishes: how far back everything has been read, and the oldest id read. */
  covered?: { floor: number; oldest: string | null };
}

/** Balance transaction types that move money between the Stripe balance and the company's own bank. */
const OWN_TRANSFER_TYPES = new Set(['payout', 'payout_cancel', 'payout_failure', 'topup', 'topup_reversal']);
/**
 * Part of a payout Stripe keeps back to leave a minimum in the balance, and lets go again: both within the Stripe
 * balance, a pair that cancels out. Not money the company made, spent or moved, so not imported.
 */
const SKIPPED_TYPES = new Set(['payout_minimum_balance_hold', 'payout_minimum_balance_release']);

interface BalanceTransaction {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  created: number;
  type: string;
  status?: string;
  description?: string | null;
  source?: string | { id?: string } | null;
  reporting_category?: string;
  balance_type?: string | null;
  fee_details?: { amount: number; type: string; description?: string | null }[];
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const key = credential(credentials, 'apiKey', 'The Stripe API key');
  if (key.startsWith('pk_')) {
    throw new ProviderError('That is a publishable key. Use a restricted key (rk_...) with read access to Balance.');
  }
  return (path, query) =>
    requestJson(NAME, `${BASE}${path}`, { query, headers: { authorization: `Bearer ${key}` }, secrets: [key] });
}

const LABELS: Record<string, string> = {
  charge: 'Stripe charge',
  payment: 'Stripe payment',
  refund: 'Stripe refund',
  payment_refund: 'Stripe refund',
  payout: 'Stripe payout',
  payout_cancel: 'Stripe payout cancelled',
  payout_failure: 'Stripe payout failed',
  adjustment: 'Stripe adjustment',
  stripe_fee: 'Stripe fee',
  stripe_fx_fee: 'Stripe currency conversion fee',
  application_fee: 'Stripe application fee',
  application_fee_refund: 'Stripe application fee refund',
  transfer: 'Stripe transfer',
  topup: 'Stripe top-up',
};

function label(bt: BalanceTransaction): string {
  if (bt.reporting_category === 'dispute') return 'Stripe dispute';
  if (bt.reporting_category === 'dispute_reversal') return 'Stripe dispute won';
  return LABELS[bt.type] ?? `Stripe ${bt.type.replace(/_/g, ' ')}`;
}

/** The lines one balance transaction becomes: the gross amount, then the fee if there is one. */
export function stripeLines(bt: BalanceTransaction): IncomingTransaction[] {
  const postedDate = new Date(bt.created * 1000).toISOString().slice(0, 10);
  const occurredAt = new Date(bt.created * 1000).toISOString();
  const currency = currencyCode(bt.currency) ?? 'USD';
  const source = typeof bt.source === 'string' ? bt.source : (bt.source?.id ?? null);
  const what = label(bt);
  const lines: IncomingTransaction[] = [];
  if (Number.isInteger(bt.amount) && bt.amount !== 0) {
    lines.push({
      externalId: bt.id,
      postedDate,
      occurredAt,
      amount: bt.amount,
      currency,
      description: bt.description ? `${what}: ${bt.description}` : source ? `${what} ${source}` : what,
      merchantName: null,
      pending: false,
      raw: bt,
      ...(OWN_TRANSFER_TYPES.has(bt.type) ? { ownTransfer: true } : {}),
    });
  }
  if (Number.isInteger(bt.fee) && bt.fee !== 0) {
    const kinds = [...new Set((bt.fee_details ?? []).map((d) => d.description).filter(Boolean))].join(', ');
    lines.push({
      externalId: `${bt.id}:fee`,
      postedDate,
      occurredAt,
      // a fee is positive when charged, so it leaves the balance; a negative fee is one given back
      amount: -bt.fee,
      currency,
      description: `${kinds || 'Stripe fee'} on ${what.replace(/^Stripe /, '')}${source ? ` ${source}` : ''}`,
      merchantName: 'Stripe',
      pending: false,
      raw: { balance_transaction: bt.id, fee: bt.fee, fee_details: bt.fee_details ?? [], source },
    });
  }
  return lines;
}

const accountId = (currency: string): string => `balance:${currency.toLowerCase()}`;

export const stripeProvider: Provider = {
  id: 'stripe',

  async connect(credentials) {
    const get = client(credentials);
    await get('/v1/balance');
    // the name is a nicety; a key restricted to Balance cannot read the account
    const account = await get<Record<string, any>>('/v1/account').catch(() => null);
    const name = account?.settings?.dashboard?.display_name || account?.business_profile?.name || null;
    return { displayName: name ? `Stripe (${name})` : 'Stripe', externalId: account?.id ?? null };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const now = Math.floor(Date.now() / 1000);
    const state: Cursor = readCursor<Cursor>(cursor, 1) ?? {
      v: 1,
      newest: null,
      backfill: { floor: now - BACKFILL_SECONDS, after: null },
    };
    // how far back has been read, or is being read: an asked-for `from` older than that extends the backfill
    const reached = state.backfill?.floor ?? state.covered?.floor ?? now - BACKFILL_SECONDS;
    let reread: number | null = null;
    if (opts?.from) {
      const from = Math.floor(Date.parse(`${opts.from}T00:00:00Z`) / 1000);
      if (from <= reached) {
        // carry on from where the last backfill stopped, down to the new floor (asked again while one runs: the same)
        state.backfill = state.backfill
          ? { floor: from, after: state.backfill.after }
          : { floor: from, after: state.covered?.oldest ?? null };
      } else {
        // a recent window to read again, for anything a cursor missed; an unfinished backfill is left as it is
        reread = from;
      }
    }

    const balance = await get<{
      available?: { amount: number; currency: string }[];
      pending?: { amount: number; currency: string }[];
    }>('/v1/balance');

    const seen = new Map<string, BalanceTransaction>();
    /** Read newest first from `after` down to `since`: the id to carry on from, or null at the end, and the oldest id read. */
    const list = async (since: number, after: string | null, maxPages: number): Promise<{ next: string | null; oldest: string | null }> => {
      let oldest: string | null = after;
      for (let n = 0; n < maxPages; n++) {
        const page = await get<{ data?: BalanceTransaction[]; has_more?: boolean }>('/v1/balance_transactions', {
          'created[gte]': since,
          limit: PAGE,
          starting_after: after,
        });
        const data = page.data ?? [];
        for (const bt of data) seen.set(bt.id, bt);
        if (data.length) oldest = data[data.length - 1]!.id;
        if (!page.has_more || data.length === 0) return { next: null, oldest };
        after = data[data.length - 1]!.id;
      }
      return { next: after, oldest };
    };

    // what is new since the last sync
    if (state.newest != null) {
      const since = Math.min(state.newest - OVERLAP_SECONDS, reread ?? Infinity);
      const left = await list(since, null, 10_000);
      if (left.next) throw new ProviderError('Stripe returned more pages than we can read in one sync.');
    }
    // older history, a bounded amount per sync so a busy account cannot stall it
    let backfill = state.backfill;
    let covered = state.covered;
    if (backfill) {
      const read = await list(backfill.floor, backfill.after, BACKFILL_PAGES);
      if (read.next) backfill = { floor: backfill.floor, after: read.next };
      else {
        covered = { floor: backfill.floor, oldest: read.oldest };
        backfill = undefined;
      }
    }

    const totals = new Map<string, number | null>();
    for (const entry of [...(balance.available ?? []), ...(balance.pending ?? [])]) {
      const currency = currencyCode(entry.currency);
      if (currency) totals.set(currency, (totals.get(currency) ?? 0) + entry.amount);
    }

    const transactions: SyncResult['transactions'] = [];
    let newest = state.newest;
    for (const bt of seen.values()) {
      if (newest == null || bt.created > newest) newest = bt.created;
      if (bt.balance_type && bt.balance_type !== 'payments') continue;
      if (SKIPPED_TYPES.has(bt.type)) continue;
      const currency = currencyCode(bt.currency);
      if (!currency) continue;
      // a currency with activity but no balance entry still needs its account
      if (!totals.has(currency)) totals.set(currency, null);
      for (const transaction of stripeLines(bt)) {
        transactions.push({ accountExternalId: accountId(currency), transaction });
      }
    }

    const accounts: ProviderAccount[] = [...totals].map(([currency, balance]) => ({
      externalId: accountId(currency),
      name: `Stripe balance (${currency})`,
      mask: null,
      kind: 'processor',
      currency,
      balance,
    }));

    const next: Cursor = { v: 1, newest: newest ?? state.backfill?.floor ?? now - BACKFILL_SECONDS };
    if (backfill) next.backfill = backfill;
    if (covered) next.covered = covered;
    return { accounts, transactions, cursor: JSON.stringify(next), historyPending: !!backfill };
  },
};
