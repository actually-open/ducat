import { createHash, createHmac, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { IncomingTransaction, SyncResult } from '@florin/core';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deps } from '../src/http';
import { brexProvider } from '../src/providers/brex';
import { coinbaseJwt, coinbaseKey, coinbaseProvider } from '../src/providers/coinbase';
import { ProviderError, requestJson, retryDelayMs, toMinor } from '../src/providers/http';
import { meowProvider } from '../src/providers/meow';
import { mercuryProvider } from '../src/providers/mercury';
import { createLinkToken, plaidProvider } from '../src/providers/plaid';
import { rampProvider } from '../src/providers/ramp';
import { rhoProvider } from '../src/providers/rho';
import { shopHost, shopifyProvider } from '../src/providers/shopify';
import { slashProvider } from '../src/providers/slash';
import { stripeProvider } from '../src/providers/stripe';
import { stripeTreasuryProvider } from '../src/providers/stripe-treasury';
import { providerWebhooks, verifyPlaidWebhook, verifySignatureHeader } from '../src/providers/webhooks';
import { whopProvider } from '../src/providers/whop';

/**
 * No network: every adapter is driven by fixtures shaped like the provider's
 * documented responses. These show the mapping is what we intend; they cannot
 * show that the providers really answer this way.
 */

const NOW = new Date('2026-12-08T12:00:00Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const realFetch = globalThis.fetch;

interface Call {
  url: URL;
  path: string;
  method: string;
  headers: Headers;
  body: any;
}
interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** A JSON body as an object, and a form body (an OAuth token request) as its fields. */
const parseBody = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
  }
};

/** Replace fetch with a function of the request; returns the list of calls made. */
function stubFetch(handler: (call: Call, index: number) => Reply): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      const url = new URL(String(input));
      const call: Call = {
        url,
        path: url.pathname,
        method: init.method ?? 'GET',
        headers: new Headers(init.headers),
        body: init.body ? parseBody(init.body) : undefined,
      };
      calls.push(call);
      const reply = handler(call, calls.length - 1);
      return new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status ?? 200,
        headers: { 'content-type': 'application/json', ...reply.headers },
      });
    }),
  );
  return calls;
}

const byId = (result: SyncResult): Map<string, IncomingTransaction & { account: string }> =>
  new Map(result.transactions.map((t) => [t.transaction.externalId, { ...t.transaction, account: t.accountExternalId }]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------- shared http

describe('provider http helper', () => {
  it('waits as long as Retry-After says on a 429, then succeeds', async () => {
    const calls = stubFetch((_call, i) =>
      i === 0 ? { status: 429, headers: { 'retry-after': '0' }, body: { message: 'slow down' } } : { body: { ok: true } },
    );
    await expect(requestJson('Mercury', 'https://api.example.test/x')).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(retryDelayMs('2', 1)).toBe(2000);
    expect(retryDelayMs(new Date(NOW.getTime() + 3000).toUTCString(), 1, NOW.getTime())).toBe(3000);
    expect(retryDelayMs(null, 3)).toBe(2000);
  });

  it('gives up on a 429 that never clears, with a rate-limit error', async () => {
    const calls = stubFetch(() => ({ status: 429, headers: { 'retry-after': '0' } }));
    const err = (await requestJson('Stripe', 'https://api.example.test/x').catch((e) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('rate_limited');
    expect(calls).toHaveLength(4);
  });

  it('turns a failure into a short message that never contains the credential', async () => {
    stubFetch(() => ({ status: 400, body: { message: 'bad token secret-abc-123 in request ' + 'x'.repeat(500) } }));
    const err = (await requestJson('Brex', 'https://api.example.test/x', { secrets: ['secret-abc-123'] }).catch((e) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/^Brex returned an error \(HTTP 400\): bad token \[hidden\]/);
    expect(err.message).not.toContain('secret-abc-123');
    expect(err.message.length).toBeLessThan(220);

    // a bare "Bad request" says which request it was and what else the provider sent, credentials hidden
    stubFetch(() => ({ status: 400, body: { message: 'Bad request', errors: [{ field: 'posted_at_start', reason: 'too far in the past' }] } }));
    const bare = (await requestJson('Brex', 'https://api.example.test/v2/transactions/card/primary', {
      query: { posted_at_start: '2000-01-01T00:00:00Z', cursor: null, api_key: 'secret-abc-123' },
      secrets: ['secret-abc-123'],
    }).catch((e) => e)) as ProviderError;
    expect(bare.message).toContain('Brex returned an error (HTTP 400): Bad request {');
    expect(bare.message).toContain('too far in the past');
    expect(bare.message).toContain('(GET /v2/transactions/card/primary?posted_at_start=2000-01-01T00:00:00Z)');
    expect(bare.message).not.toContain('secret-abc-123');
    expect(bare.message).not.toContain('api_key');

    stubFetch(() => ({ status: 401, body: { message: 'nope' } }));
    await expect(requestJson('Brex', 'https://api.example.test/x')).rejects.toThrow('Brex did not accept these credentials.');
    stubFetch(() => ({ status: 502 }));
    await expect(requestJson('Brex', 'https://api.example.test/x')).rejects.toThrow(/having trouble \(HTTP 502\)/);
  });

  it('converts decimal amounts to minor units by currency', () => {
    expect(toMinor(19.99)).toBe(1999);
    expect(toMinor(-0.07)).toBe(-7);
    expect(toMinor(1500, 'JPY')).toBe(1500);
    expect(toMinor(1.234, 'KWD')).toBe(1234);
  });
});

// ---------------------------------------------------------------- Mercury

describe('mercury', () => {
  const CHECKING = 'acc-checking';
  const SAVINGS = 'acc-savings';
  const TREASURY = 'acc-treasury';
  const accounts = {
    accounts: [
      {
        id: CHECKING,
        name: 'Mercury Checking ••4410',
        nickname: 'Operating',
        accountNumber: '202212344410',
        status: 'active',
        type: 'mercury',
        kind: 'checking',
        currentBalance: 12345.67,
        availableBalance: 12000,
        legalBusinessName: 'Acme Robotics Inc',
      },
      {
        id: SAVINGS,
        name: 'Mercury Savings ••9027',
        nickname: null,
        accountNumber: '202298769027',
        status: 'active',
        type: 'mercury',
        kind: 'savings',
        currentBalance: 50000,
        availableBalance: 50000,
        legalBusinessName: 'Acme Robotics Inc',
      },
      { id: 'acc-recipient', name: 'Vendor', accountNumber: '1', status: 'active', type: 'recipient', kind: 'checking', currentBalance: 0 },
    ],
    page: {},
  };
  const txn = (id: string, amount: number, status: string, extra: Record<string, unknown> = {}) => ({
    id,
    accountId: CHECKING,
    amount,
    status,
    kind: 'externalTransfer',
    createdAt: '2026-12-01T15:00:00Z',
    postedAt: status === 'sent' ? '2026-12-02T09:00:00Z' : null,
    counterpartyName: 'Gusto',
    bankDescription: 'GUSTO PAYROLL',
    externalMemo: null,
    ...extra,
  });
  // a full first page, so the adapter has to ask for a second one
  const filler = Array.from({ length: 500 }, (_, i) => txn(`fill-${i}`, -1 - i / 100, 'sent'));
  const interesting = (pendingStatus: string) => [
    txn('t-debit', -45.1, 'sent'),
    txn('t-credit', 1000, 'sent', { counterpartyName: 'Acme Corp', bankDescription: 'INCOMING WIRE ACME' }),
    txn('t-pending', -20, pendingStatus, { createdAt: '2026-11-20T10:00:00Z', postedAt: pendingStatus === 'sent' ? '2026-12-08T08:00:00Z' : null }),
    txn('t-failed', -999, 'failed'),
    txn('t-cancelled', -888, 'cancelled'),
    txn('t-reversed', -777, 'reversed'),
    txn('t-savings', 5000, 'sent', { accountId: SAVINGS }),
    txn('t-card', -12, 'sent', { accountId: 'acc-credit-card' }),
  ];
  const treasuryTxns = [
    { id: 'tr-interest', type: 'interestPosted', amount: 41.5, canonicalDay: '2026-11-30', description: 'Interest' },
    { id: 'tr-withdrawal', type: 'withdrawalPosted', amount: 2500, canonicalDay: '2026-11-15', description: 'Withdrawal' },
    { id: 'tr-failed', type: 'depositFailed', amount: 100, canonicalDay: '2026-11-10', description: 'Deposit failed' },
    { id: 'tr-trade', type: 'mutualFundTradePosted', amount: 100, canonicalDay: '2026-11-09', description: 'Trade' },
    { id: 'tr-ancient', type: 'interestPosted', amount: 1, canonicalDay: '2020-01-01', description: 'Too old' },
  ];

  function stubMercury(pendingStatus: string): Call[] {
    return stubFetch((call) => {
      const q = call.url.searchParams;
      if (call.path === '/api/v1/accounts') return { body: accounts };
      if (call.path === '/api/v1/treasury') {
        return { body: { accounts: [{ id: TREASURY, status: 'active', currentBalance: 250000.25, availableBalance: 250000.25 }], page: {} } };
      }
      if (call.path === '/api/v1/transactions') {
        if (!q.get('start_after')) return { body: { transactions: filler, page: { nextPage: 'ignored' } } };
        if (q.get('start_after') === 'fill-499') return { body: { transactions: interesting(pendingStatus), page: {} } };
      }
      if (call.path === `/api/v1/treasury/${TREASURY}/transactions`) return { body: { transactions: treasuryTxns, cursor: 5 } };
      return { status: 404, body: { message: `unexpected ${call.url}` } };
    });
  }

  it('describes the connection from the business name and sends the token as a bearer', async () => {
    const calls = stubMercury('pending');
    await expect(mercuryProvider.connect({ apiToken: 'mercury_production_abc' })).resolves.toEqual({
      displayName: 'Mercury (Acme Robotics Inc)',
    });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer secret-token:mercury_production_abc');
    expect(calls[0]!.url.search).not.toContain('mercury_production_abc');
  });

  it('maps accounts, signs amounts, paginates, skips money that never moved, and advances the cursor', async () => {
    const calls = stubMercury('pending');
    const result = await mercuryProvider.sync({ apiToken: 'secret-token:mercury_production_abc' }, null);

    expect(result.accounts).toEqual([
      { externalId: CHECKING, name: 'Operating', mask: '4410', kind: 'checking', currency: 'USD', balance: 1234567 },
      { externalId: SAVINGS, name: 'Mercury Savings ••9027', mask: '9027', kind: 'savings', currency: 'USD', balance: 5000000 },
      { externalId: TREASURY, name: 'Mercury Treasury', mask: null, kind: 'other', currency: 'USD', balance: 25000025 },
    ]);

    const pages = calls.filter((c) => c.path === '/api/v1/transactions');
    expect(pages).toHaveLength(2);
    expect(pages[0]!.url.searchParams.get('start')).toBe('2025-12-08'); // twelve months back
    expect(pages[0]!.url.searchParams.get('order')).toBe('asc');
    expect(pages[1]!.url.searchParams.get('start_after')).toBe('fill-499');

    const txns = byId(result);
    expect(txns.size).toBe(500 + 4 + 2);
    expect(txns.get('t-debit')).toMatchObject({ account: CHECKING, amount: -4510, postedDate: '2026-12-02', pending: false, description: 'GUSTO PAYROLL', merchantName: 'Gusto' });
    expect(txns.get('t-credit')).toMatchObject({ amount: 100000, merchantName: 'Acme Corp' });
    expect(txns.get('t-pending')).toMatchObject({ amount: -2000, pending: true, postedDate: '2026-11-20' });
    expect(txns.get('t-savings')).toMatchObject({ account: SAVINGS, amount: 500000 });
    for (const skipped of ['t-failed', 't-cancelled', 't-reversed', 't-card']) expect(txns.has(skipped)).toBe(false);

    // treasury: interest in, a withdrawal out whatever sign Mercury gives it, nothing failed or internal
    expect(txns.get('tr-interest')).toMatchObject({ account: TREASURY, amount: 4150, postedDate: '2026-11-30' });
    expect(txns.get('tr-withdrawal')).toMatchObject({ amount: -250000 });
    for (const skipped of ['tr-failed', 'tr-trade', 'tr-ancient']) expect(txns.has(skipped)).toBe(false);
    // the page that reached past the start date was the last one asked for
    expect(calls.filter((c) => c.path.endsWith(`${TREASURY}/transactions`))).toHaveLength(1);

    // the next sync reaches back to the payment that is still pending
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: '2026-11-20' });
  });

  it('keeps the same id when a pending payment settles, and resumes from the cursor', async () => {
    stubMercury('pending');
    const first = await mercuryProvider.sync({ apiToken: 'secret-token:x' }, null);
    const calls = stubMercury('sent');
    const second = await mercuryProvider.sync({ apiToken: 'secret-token:x' }, first.cursor!);

    expect(calls.find((c) => c.path === '/api/v1/transactions')!.url.searchParams.get('start')).toBe('2026-11-20');
    expect(byId(first).get('t-pending')).toMatchObject({ externalId: 't-pending', pending: true });
    expect(byId(second).get('t-pending')).toMatchObject({ externalId: 't-pending', pending: false, amount: -2000, postedDate: '2026-12-08' });
    // nothing pending any more: back to the usual one-week overlap
    expect(JSON.parse(second.cursor!)).toEqual({ v: 1, from: '2026-12-01' });
    // same input, same output
    const third = await mercuryProvider.sync({ apiToken: 'secret-token:x' }, first.cursor!);
    expect(third.transactions.map((t) => t.transaction.externalId)).toEqual(second.transactions.map((t) => t.transaction.externalId));
  });

  it('reports a rejected token without repeating it', async () => {
    stubFetch(() => ({ status: 401, body: { message: 'invalid token secret-token:mercury_production_abc' } }));
    const err = await mercuryProvider.sync({ apiToken: 'mercury_production_abc' }, null).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('Mercury did not accept these credentials.');
  });
});

// ---------------------------------------------------------------- Brex

describe('brex', () => {
  const usd = (amount: number) => ({ amount, currency: 'USD' });
  const cardPage1 = {
    next_cursor: 'card-2',
    items: [
      { id: 'c-purchase', description: 'Amazon Web Services', amount: usd(129900), initiated_at_date: '2026-11-30', posted_at_date: '2026-12-01', type: 'PURCHASE', merchant: { raw_descriptor: 'AWS EMEA aws.amazon.co', mcc: '7372', country: 'USA' } },
      { id: 'c-refund', description: 'Delta Air Lines', amount: usd(-45000), initiated_at_date: '2026-12-02', posted_at_date: '2026-12-03', type: 'REFUND', merchant: { raw_descriptor: 'DELTA AIR 0062', mcc: '3058', country: 'USA' } },
    ],
  };
  const cardPage2 = {
    next_cursor: null,
    items: [
      { id: 'c-payment', description: 'Payment to Brex', amount: usd(-500000), initiated_at_date: '2026-12-04', posted_at_date: '2026-12-05', type: 'COLLECTION', merchant: null },
    ],
  };
  const cashPage = {
    items: [
      { id: 'k-deposit', description: 'Wire from Acme Corp', amount: usd(2500000), initiated_at_date: '2026-12-01', posted_at_date: '2026-12-01', type: 'PAYMENT' },
      { id: 'k-card-payment', description: 'Brex Card payment', amount: usd(-500000), initiated_at_date: '2026-12-05', posted_at_date: '2026-12-05', type: 'CARD_COLLECTION' },
      { id: 'k-no-amount', description: 'Informational', amount: null, initiated_at_date: '2026-12-05', posted_at_date: '2026-12-05', type: 'ADJUSTMENT' },
    ],
  };

  function stubBrex(opts: { cashForbidden?: boolean; cardTxnsForbidden?: boolean; onlyZ?: boolean } = {}): Call[] {
    return stubFetch((call) => {
      const q = call.url.searchParams;
      const start = q.get('posted_at_start');
      if (opts.onlyZ && start && !start.endsWith('Z')) return { status: 400, body: { type: 'BAD_REQUEST', message: 'Bad request' } };
      if (opts.cardTxnsForbidden && call.path === '/v2/transactions/card/primary') return { status: 403, body: { message: 'Forbidden' } };
      if (call.path === '/v2/accounts/card') {
        return { body: [{ id: 'card-acct', status: 'ACTIVE', current_balance: usd(734900), available_balance: usd(9000000), account_limit: usd(10000000) }] };
      }
      if (call.path === '/v2/accounts/cash') {
        if (opts.cashForbidden) return { status: 403, body: { message: 'Forbidden' } };
        return { body: { items: [{ id: 'cash-1', name: 'Primary', status: 'ACTIVE', current_balance: usd(8200000), available_balance: usd(8200000), account_number: '998877665544', routing_number: '121145349', primary: true }] } };
      }
      if (call.path === '/v2/transactions/card/primary') return { body: q.get('cursor') === 'card-2' ? cardPage2 : cardPage1 };
      if (call.path === '/v2/transactions/cash/cash-1') return { body: cashPage };
      return { status: 404, body: { message: `unexpected ${call.url}` } };
    });
  }

  it('maps card and cash accounts and flips the card sign: purchase out, refund and payment in', async () => {
    const calls = stubBrex();
    const result = await brexProvider.sync({ apiToken: 'bxt_token' }, null);

    expect(result.accounts).toEqual([
      // owed on the card, as a positive number
      { externalId: 'card', name: 'Brex Card', mask: null, kind: 'credit_card', currency: 'USD', balance: 734900 },
      { externalId: 'cash-1', name: 'Primary', mask: '5544', kind: 'checking', currency: 'USD', balance: 8200000 },
    ]);
    const txns = byId(result);
    expect(txns.get('c-purchase')).toMatchObject({ account: 'card', amount: -129900, postedDate: '2026-12-01', pending: false, description: 'AWS EMEA aws.amazon.co', merchantName: 'Amazon Web Services' });
    expect(txns.get('c-refund')).toMatchObject({ account: 'card', amount: 45000 });
    expect(txns.get('c-payment')).toMatchObject({ account: 'card', amount: 500000, merchantName: null, description: 'Payment to Brex' });
    expect(txns.get('k-deposit')).toMatchObject({ account: 'cash-1', amount: 2500000 });
    expect(txns.get('k-card-payment')).toMatchObject({ account: 'cash-1', amount: -500000 });
    expect(txns.has('k-no-amount')).toBe(false);

    const cardCalls = calls.filter((c) => c.path === '/v2/transactions/card/primary');
    expect(cardCalls).toHaveLength(2);
    // Brex's own example form, with no offset
    expect(cardCalls[0]!.url.searchParams.get('posted_at_start')).toBe('2025-12-08T00:00:00.000');
    expect(cardCalls[1]!.url.searchParams.get('cursor')).toBe('card-2');
    expect(calls.every((c) => c.headers.get('authorization') === 'Bearer bxt_token')).toBe(true);
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, since: '2026-12-08' });
  });

  it('overlaps the previous sync by a few days and returns the same ids', async () => {
    stubBrex();
    const first = await brexProvider.sync({ apiToken: 'bxt_token' }, null);
    const calls = stubBrex();
    const second = await brexProvider.sync({ apiToken: 'bxt_token' }, first.cursor!);
    expect(calls.find((c) => c.path === '/v2/transactions/cash/cash-1')!.url.searchParams.get('posted_at_start')).toBe('2026-12-03T00:00:00.000');
    expect([...byId(second).keys()]).toEqual([...byId(first).keys()]);
  });

  it('connects only a token with every permission, and names the ones missing', async () => {
    stubBrex();
    await expect(brexProvider.connect({ apiToken: 'bxt_token' })).resolves.toEqual({ displayName: 'Brex' });

    stubBrex({ cashForbidden: true, cardTxnsForbidden: true });
    const err = (await brexProvider.connect({ apiToken: 'bxt_token' }).catch((e) => e)) as ProviderError;
    expect(err.message).toBe(
      'This Brex token is missing 2 permissions Ducat needs: View business accounts data (accounts.cash.readonly); View card transaction data (transactions.card.readonly). Create a new token with all four and paste it here.',
    );

    stubFetch(() => ({ status: 401, body: { message: 'Unauthorized' } }));
    await expect(brexProvider.connect({ apiToken: 'bxt_token' })).rejects.toThrow(/did not accept this token/);

    // a token already saved that lost cash access still syncs its cards
    stubBrex({ cashForbidden: true });
    const result = await brexProvider.sync({ apiToken: 'bxt_token' }, null);
    expect(result.accounts.map((a) => a.externalId)).toEqual(['card']);
  });

  it('asks again with a Z on the start date when Brex calls the first form a bad request', async () => {
    const calls = stubBrex({ onlyZ: true });
    const result = await brexProvider.sync({ apiToken: 'bxt_token' }, null);
    expect(byId(result).has('c-purchase')).toBe(true);
    const starts = calls.filter((c) => c.path === '/v2/transactions/card/primary').map((c) => c.url.searchParams.get('posted_at_start'));
    expect(starts.slice(0, 2)).toEqual(['2025-12-08T00:00:00.000', '2025-12-08T00:00:00Z']);
  });
});

// ---------------------------------------------------------------- Stripe

describe('stripe', () => {
  const T0 = NOW_SECONDS - 86400;
  const bt = (id: string, type: string, amount: number, fee: number, created: number, extra: Record<string, unknown> = {}) => ({
    id,
    object: 'balance_transaction',
    amount,
    fee,
    net: amount - fee,
    currency: 'usd',
    created,
    available_on: created + 172800,
    status: 'available',
    type,
    reporting_category: type,
    description: null,
    source: `src_${id}`,
    fee_details: fee ? [{ amount: fee, currency: 'usd', type: 'stripe_fee', description: 'Stripe processing fees' }] : [],
    ...extra,
  });
  // newest first, as Stripe lists them
  const page1 = [
    bt('txn_payout', 'payout', -70000, 0, T0 + 500, { description: 'STRIPE PAYOUT', source: 'po_1' }),
    bt('txn_dispute', 'adjustment', -5000, 1500, T0 + 400, { reporting_category: 'dispute', source: 'dp_1', fee_details: [{ amount: 1500, type: 'stripe_fee', description: 'Dispute fee' }] }),
  ];
  const page2 = [
    bt('txn_refund', 'refund', -2000, 0, T0 + 300, { source: 're_1' }),
    bt('txn_charge', 'charge', 10000, 320, T0 + 200, { status: 'pending', description: 'Invoice 1042', source: 'ch_1' }),
    bt('txn_issuing', 'issuing_transaction', -900, 0, T0 + 100, { balance_type: 'issuing' }),
  ];

  function stubStripe(): Call[] {
    return stubFetch((call) => {
      const q = call.url.searchParams;
      if (call.path === '/v1/balance') {
        return { body: { object: 'balance', available: [{ amount: 10000, currency: 'usd' }], pending: [{ amount: 2500, currency: 'usd' }], livemode: true } };
      }
      if (call.path === '/v1/account') return { body: { id: 'acct_123', settings: { dashboard: { display_name: 'Acme Robotics' } } } };
      if (call.path === '/v1/balance_transactions') {
        const since = Number(q.get('created[gte]'));
        const all = [...page1, ...page2].filter((t) => t.created >= since);
        if (q.get('starting_after') === 'txn_dispute') return { body: { object: 'list', has_more: false, data: all.slice(2) } };
        return { body: { object: 'list', has_more: all.length > 2, data: all.slice(0, 2) } };
      }
      return { status: 404, body: { error: { message: `unexpected ${call.url}` } } };
    });
  }

  it('connects with a restricted key and names the account', async () => {
    const calls = stubStripe();
    await expect(stripeProvider.connect({ apiKey: 'rk_live_abc' })).resolves.toEqual({ displayName: 'Stripe (Acme Robotics)', externalId: 'acct_123' });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer rk_live_abc');
    await expect(stripeProvider.connect({ apiKey: 'pk_live_abc' })).rejects.toThrow(/publishable key/);
  });

  it('still connects when the key may read the balance but not the account', async () => {
    stubFetch((call) => (call.path === '/v1/balance' ? { body: { available: [], pending: [] } } : { status: 403, body: { error: { message: 'no' } } }));
    await expect(stripeProvider.connect({ apiKey: 'rk_live_abc' })).resolves.toEqual({ displayName: 'Stripe', externalId: null });
  });

  it('reports available plus pending, and gives charges, fees, refunds, disputes and payouts their own signed lines', async () => {
    const calls = stubStripe();
    const result = await stripeProvider.sync({ apiKey: 'rk_live_abc' }, null);

    expect(result.accounts).toEqual([
      { externalId: 'balance:usd', name: 'Stripe balance (USD)', mask: null, kind: 'processor', currency: 'USD', balance: 12500 },
    ]);
    const txns = byId(result);
    expect([...txns.keys()].sort()).toEqual(['txn_charge', 'txn_charge:fee', 'txn_dispute', 'txn_dispute:fee', 'txn_payout', 'txn_refund']);
    // the charge is the gross amount; its fee is a separate negative line; together they are the net
    expect(txns.get('txn_charge')).toMatchObject({ account: 'balance:usd', amount: 10000, pending: false, description: 'Stripe charge: Invoice 1042' });
    expect(txns.get('txn_charge:fee')).toMatchObject({ amount: -320, merchantName: 'Stripe', description: 'Stripe processing fees on charge ch_1' });
    expect(txns.get('txn_charge')!.amount + txns.get('txn_charge:fee')!.amount).toBe(10000 - 320);
    expect(txns.get('txn_refund')).toMatchObject({ amount: -2000 });
    expect(txns.get('txn_dispute')).toMatchObject({ amount: -5000, description: 'Stripe dispute dp_1' });
    expect(txns.get('txn_dispute:fee')).toMatchObject({ amount: -1500 });
    expect(txns.get('txn_payout')).toMatchObject({ amount: -70000 });
    expect(txns.get('txn_payout')!.postedDate).toBe(new Date((T0 + 500) * 1000).toISOString().slice(0, 10));

    const lists = calls.filter((c) => c.path === '/v1/balance_transactions');
    expect(lists).toHaveLength(2);
    expect(lists[0]!.url.searchParams.get('created[gte]')).toBe(String(NOW_SECONDS - 365 * 86400));
    expect(lists[0]!.url.searchParams.get('limit')).toBe('100');
    expect(lists[1]!.url.searchParams.get('starting_after')).toBe('txn_dispute');
    // history is complete: the position of the newest transaction, and how far back has been read
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, newest: T0 + 500, covered: { floor: NOW_SECONDS - 365 * 86400, oldest: 'txn_issuing' } });
    expect(result.historyPending).toBe(false);
  });

  it('marks payouts as moves to the bank, so they are matched rather than categorized', async () => {
    stubStripe();
    const txns = byId(await stripeProvider.sync({ apiKey: 'rk_live_abc' }, null));
    expect(txns.get('txn_payout')).toMatchObject({ ownTransfer: true });
    expect(txns.get('txn_charge')!.ownTransfer).toBeUndefined();
    expect(txns.get('txn_charge:fee')!.ownTransfer).toBeUndefined();
  });

  it('leaves an unfinished backfill alone when the daily sync re-reads the last few days', async () => {
    const floor = T0 - 30 * 86400;
    const cursor = JSON.stringify({ v: 1, newest: T0 + 500, backfill: { floor, after: 'txn_dispute' } });
    const calls = stubStripe();
    const recent = new Date((T0 - 7 * 86400) * 1000).toISOString().slice(0, 10);
    const result = await stripeProvider.sync({ apiKey: 'rk_live_abc' }, cursor, { from: recent });
    const lists = calls.filter((c) => c.path === '/v1/balance_transactions');
    // the re-read window, from the top
    expect(lists[0]!.url.searchParams.get('created[gte]')).toBe(String(Date.parse(`${recent}T00:00:00Z`) / 1000));
    expect(lists[0]!.url.searchParams.get('starting_after')).toBeNull();
    // and the backfill carries on from where it stopped, down to its own floor
    const backfill = lists.filter((c) => c.url.searchParams.get('created[gte]') === String(floor));
    expect(backfill.map((c) => c.url.searchParams.get('starting_after'))).toEqual(['txn_dispute']);
    expect(JSON.parse(result.cursor!).covered).toEqual({ floor, oldest: 'txn_issuing' });
  });

  it('reads older history from where the first year stopped, not from the top again', async () => {
    const cursor = JSON.stringify({ v: 1, newest: T0 + 500, covered: { floor: T0 + 350, oldest: 'txn_dispute' } });
    const calls = stubStripe();
    await stripeProvider.sync({ apiKey: 'rk_live_abc' }, cursor, { from: '2010-01-01' });
    const deep = String(Date.parse('2010-01-01T00:00:00Z') / 1000);
    const backfill = calls.filter((c) => c.path === '/v1/balance_transactions' && c.url.searchParams.get('created[gte]') === deep);
    // one page, after the oldest already read: nothing newer is read twice
    expect(backfill.map((c) => c.url.searchParams.get('starting_after'))).toEqual(['txn_dispute']);
  });

  it('says when older history is still to come, past what one sync reads', async () => {
    let n = 0;
    stubFetch((call) => {
      if (call.path === '/v1/balance') return { body: { available: [{ amount: 0, currency: 'usd' }], pending: [] } };
      if (call.path === '/v1/balance_transactions') {
        const data = Array.from({ length: 100 }, () => bt(`txn_${n}`, 'charge', 100, 0, T0 - n++));
        return { body: { object: 'list', has_more: true, data } };
      }
      return { status: 404, body: {} };
    });
    const result = await stripeProvider.sync({ apiKey: 'rk_live_abc' }, null);
    expect(result.historyPending).toBe(true);
    expect(JSON.parse(result.cursor!).backfill.after).toBe(`txn_${n - 1}`);
  });

  it('asks only for what is new on the next sync, and repeats nothing under a different id', async () => {
    stubStripe();
    const first = await stripeProvider.sync({ apiKey: 'rk_live_abc' }, null);
    const calls = stubStripe();
    const second = await stripeProvider.sync({ apiKey: 'rk_live_abc' }, first.cursor!);
    const lists = calls.filter((c) => c.path === '/v1/balance_transactions');
    expect(lists[0]!.url.searchParams.get('created[gte]')).toBe(String(T0 + 500 - 3600));
    const before = byId(first);
    for (const [id, t] of byId(second)) expect(before.get(id)).toMatchObject({ amount: t.amount });
    expect(JSON.parse(second.cursor!)).toMatchObject({ v: 1, newest: T0 + 500 });
  });
});

// ---------------------------------------------------------------- Plaid

describe('stripe minimum balance', () => {
  it('leaves out a payout\'s minimum balance hold and its release, which cancel out inside the balance', async () => {
    const T = NOW_SECONDS - 3600;
    const bt = (id: string, type: string, amount: number) => ({ id, amount, fee: 0, net: amount, currency: 'usd', created: T, type, reporting_category: type, balance_type: 'payments' });
    stubFetch((call) => {
      if (call.path === '/v1/balance') return { body: { available: [{ amount: 0, currency: 'usd' }], pending: [] } };
      return {
        body: {
          has_more: false,
          data: [bt('txn_hold', 'payout_minimum_balance_hold', -50000), bt('txn_release', 'payout_minimum_balance_release', 50000), bt('txn_ch', 'charge', 1000)],
        },
      };
    });
    const result = await stripeProvider.sync({ apiKey: 'rk_live_x' }, null);
    expect(result.transactions.map((t) => t.transaction.externalId)).toEqual(['txn_ch']);
  });
});

describe('shopify', () => {
  const money = (amount: string) => ({ amount, currencyCode: 'USD' });
  const node = (id: string, type: string, amount: string, fee: string, net: string, date: string, extra: Record<string, unknown> = {}) => ({
    id: `gid://shopify/ShopifyPaymentsBalanceTransaction/${id}`,
    type,
    test: false,
    transactionDate: date,
    sourceType: type === 'TRANSFER' ? 'TRANSFER' : 'CHARGE',
    sourceId: 9000 + Number(id),
    adjustmentReason: null,
    amount: money(amount),
    fee: money(fee),
    net: money(net),
    ...extra,
  });
  const nodes = [
    node('1', 'CHARGE', '120.00', '3.78', '116.22', '2026-12-05T10:00:00Z'),
    node('2', 'REFUND', '-20.00', '0.00', '-20.00', '2026-12-06T10:00:00Z'),
    node('3', 'TRANSFER', '-96.22', '0.00', '-96.22', '2026-12-07T10:00:00Z'),
    node('4', 'CHARGE', '50.00', '1.75', '48.25', '2026-12-07T11:00:00Z', { test: true }),
  ];

  function stubShopify(opts: { payments?: boolean; pages?: number } = {}): Call[] {
    return stubFetch((call) => {
      if (call.path === '/admin/oauth/access_token') return { body: { access_token: 'tok_shop', scope: 'read_shopify_payments_payouts', expires_in: 86399 } };
      const q: string = call.body.query;
      if (q.includes('balanceTransactions')) {
        const after = call.body.variables.after as string | null;
        const index = after ? Number(after.slice(1)) : 0;
        // only a read from far back is long; the recent window is one page
        const start = /processed_at:>='([^']+)'/.exec(call.body.variables.query)![1]!;
        const long = opts.pages && Date.parse(start) < NOW.getTime() - 30 * 86_400_000;
        const last = long ? index + 1 >= opts.pages! : true;
        return {
          body: {
            data: {
              shopifyPaymentsAccount: {
                balanceTransactions: { pageInfo: { hasNextPage: !last, endCursor: `c${index + 1}` }, nodes: index === 0 ? nodes : [] },
              },
            },
          },
        };
      }
      return { body: { data: { shop: { name: 'Acme Goods' }, shopifyPaymentsAccount: opts.payments === false ? null : { balance: [money('0.00')] } } } };
    });
  }

  it('reads the store address however it is pasted, and refuses anything else', () => {
    expect(shopHost('acme')).toBe('acme.myshopify.com');
    expect(shopHost('https://Acme.myshopify.com/admin/orders')).toBe('acme.myshopify.com');
    expect(() => shopHost('evil.example.com')).toThrow(/myshopify\.com/);
  });

  it('trades the client ID and secret for a token and names the store', async () => {
    const calls = stubShopify();
    const out = await shopifyProvider.connect({ shop: 'acme', clientId: 'cid', clientSecret: 'secret' });
    expect(out).toEqual({ displayName: 'Shopify (Acme Goods)', externalId: 'acme.myshopify.com' });
    expect(calls[0]!.url.host).toBe('acme.myshopify.com');
    expect(calls[0]!.body).toEqual({ grant_type: 'client_credentials', client_id: 'cid', client_secret: 'secret' });
    expect(calls[1]!.path).toBe('/admin/api/2026-10/graphql.json');
    expect(calls[1]!.headers.get('x-shopify-access-token')).toBe('tok_shop');
  });

  it('refuses a store without Shopify Payments', async () => {
    stubShopify({ payments: false });
    await expect(shopifyProvider.connect({ shop: 'acme', clientId: 'cid', clientSecret: 'secret' })).rejects.toThrow(/does not use Shopify Payments/);
  });

  it('splits each charge from its fee, marks payouts as own transfers and skips test orders', async () => {
    stubShopify();
    const result = await shopifyProvider.sync({ shop: 'acme', clientId: 'cid', clientSecret: 'secret' }, null);
    const lines = byId(result);
    const charge = lines.get('gid://shopify/ShopifyPaymentsBalanceTransaction/1')!;
    expect(charge.amount).toBe(12000);
    expect(charge.account).toBe('balance:usd');
    expect(lines.get('gid://shopify/ShopifyPaymentsBalanceTransaction/1:fee')!.amount).toBe(-378);
    expect(lines.get('gid://shopify/ShopifyPaymentsBalanceTransaction/1:fee')!.merchantName).toBe('Shopify');
    expect(lines.get('gid://shopify/ShopifyPaymentsBalanceTransaction/2')!.amount).toBe(-2000);
    const payout = lines.get('gid://shopify/ShopifyPaymentsBalanceTransaction/3')!;
    expect(payout.ownTransfer).toBe(true);
    expect(payout.amount).toBe(-9622);
    expect(charge.ownTransfer).toBeUndefined();
    expect(lines.has('gid://shopify/ShopifyPaymentsBalanceTransaction/4')).toBe(false);
    // the lines add up to the change in the balance: 120 - 3.78 - 20 - 96.22 = 0
    expect(result.transactions.reduce((sum, t) => sum + t.transaction.amount, 0)).toBe(0);
    expect(result.accounts).toEqual([
      { externalId: 'balance:usd', name: 'Shopify Payments balance (USD)', mask: null, kind: 'processor', currency: 'USD', balance: 0 },
    ]);
    expect(result.historyPending).toBe(false);
  });

  it('carries a long history read over to the next sync', async () => {
    const calls = stubShopify({ pages: 250 });
    const first = await shopifyProvider.sync({ shop: 'acme', clientId: 'cid', clientSecret: 'secret' }, null);
    expect(first.historyPending).toBe(true);
    const cursor = JSON.parse(first.cursor!);
    expect(cursor.run.after).toBe('c200');
    calls.length = 0;
    const second = await shopifyProvider.sync({ shop: 'acme', clientId: 'cid', clientSecret: 'secret' }, first.cursor ?? null);
    expect(second.historyPending).toBe(false);
    const reads = calls.filter((c) => c.body?.query?.includes('balanceTransactions'));
    // the recent read starts from the first page; the run carries on from where it stopped
    expect(reads.some((c) => c.body.variables.after === 'c200')).toBe(true);
    expect(JSON.parse(second.cursor!).run).toBeUndefined();
  });
});

describe('whop', () => {
  const row = (id: string, line_type: string, dollars: number, posted_at: string, extra: Record<string, unknown> = {}) => ({
    object: 'ledger_activity',
    id,
    line_type,
    amount: String(Math.round(dollars * 100_000_000)),
    currency: { code: 'usd', precision: '100000000' },
    usd_amount: String(dollars),
    posted_at,
    available_at: null,
    resource: null,
    source: null,
    ...extra,
  });
  const rows = [
    row('line_1', 'payment_gross', 48, '2026-12-05T10:00:00Z', { product_name: 'Pro Trading Group', user_name: 'sam' }),
    row('line_2', 'payment_processing_percentage_fee', -1.39, '2026-12-05T10:00:00Z'),
    row('line_3', 'payment_processing_fixed_fee', -0.3, '2026-12-05T10:00:00Z'),
    row('line_4', 'withdrawal', -46.31, '2026-12-07T10:00:00Z'),
  ];

  function stubWhop(): Call[] {
    return stubFetch((call) => {
      if (call.path === '/api/v1/accounts/me') return { body: { id: 'biz_abc', title: 'Mythical Trading' } };
      if (call.path === '/api/v1/financial_activity') {
        const limit = Number(call.url.searchParams.get('limit'));
        return { body: { data: rows.slice(0, limit), page_info: { has_next_page: false, end_cursor: null, has_previous_page: false, start_cursor: null } } };
      }
      return { status: 404, body: { error: { type: 'not_found', message: 'Not found' } } };
    });
  }

  it('finds the company the key belongs to and keeps its ID', async () => {
    const calls = stubWhop();
    const out = await whopProvider.connect({ apiKey: 'whop_key' });
    expect(out).toEqual({ displayName: 'Whop (Mythical Trading)', externalId: 'biz_abc', credentials: { apiKey: 'whop_key', accountId: 'biz_abc' } });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer whop_key');
    expect(calls[1]!.url.searchParams.get('account_id')).toBe('biz_abc');
  });

  it('reads each sale, fee and withdrawal as its own line, in cents', async () => {
    stubWhop();
    const result = await whopProvider.sync({ apiKey: 'whop_key', accountId: 'biz_abc' }, null);
    const lines = byId(result);
    expect(lines.get('line_1')).toMatchObject({ amount: 4800, description: 'Whop sale: Pro Trading Group, sam', merchantName: null, account: 'balance:usd' });
    expect(lines.get('line_2')).toMatchObject({ amount: -139, merchantName: 'Whop' });
    expect(lines.get('line_3')!.amount).toBe(-30);
    expect(lines.get('line_4')).toMatchObject({ amount: -4631, ownTransfer: true });
    expect(lines.get('line_1')!.ownTransfer).toBeUndefined();
    expect(result.accounts).toEqual([{ externalId: 'balance:usd', name: 'Whop balance (USD)', mask: null, kind: 'processor', currency: 'USD', balance: null }]);
    expect(JSON.parse(result.cursor!)).toMatchObject({ account: 'biz_abc', newest: '2026-12-07T10:00:00Z' });
  });

  it('refuses a company ID that is not one', async () => {
    stubWhop();
    await expect(whopProvider.connect({ apiKey: 'whop_key', accountId: 'acme' })).rejects.toThrow(/starts with biz_/);
  });
});

describe('coinbase', () => {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const PEM = pair.privateKey.export({ type: 'sec1', format: 'pem' }) as string;
  const KEY = 'organizations/org-1/apiKeys/key-1';
  const decode = (token: string) => token.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));

  const account = (id: string, code: string, type: string, amount: string) => ({ id, name: `${code} Wallet`, type, currency: { code, type: type === 'fiat' ? 'fiat' : 'crypto' }, balance: { amount, currency: code } });
  const listed = [account('acc-usd', 'USD', 'fiat', '900.00'), account('acc-usdc', 'USDC', 'wallet', '350.5'), account('acc-btc', 'BTC', 'wallet', '0.01'), account('DOGE', 'DOGE', 'wallet', '0')];
  const tx = (id: string, type: string, amount: string, currency: string, created_at: string, extra: Record<string, unknown> = {}) => ({
    id,
    type,
    status: 'completed',
    amount: { amount, currency },
    native_amount: { amount, currency: 'USD' },
    description: null,
    created_at,
    ...extra,
  });
  const HASH = `0x${'ab'.repeat(32)}`;
  const history: Record<string, ReturnType<typeof tx>[]> = {
    'acc-usd': [
      tx('u3', 'fiat_withdrawal', '-50.00', 'USD', '2026-12-07T10:00:00Z', { status: 'pending' }),
      tx('u2', 'sell', '100.00', 'USD', '2026-12-06T10:00:00Z'),
      tx('u1', 'fiat_deposit', '800.00', 'USD', '2026-12-01T10:00:00Z'),
      tx('u0', 'fiat_deposit', '5.00', 'USD', '2024-01-01T10:00:00Z'),
    ],
    'acc-usdc': [
      tx('c2', 'sell', '-100', 'USDC', '2026-12-06T10:00:00Z', { native_amount: { amount: '-99.98', currency: 'USD' } }),
      tx('c1', 'send', '450.5', 'USDC', '2026-12-05T22:00:00-07:00', {
        description: 'Invoice 12',
        from: { address: '0x1234567890123456789012345678901234567890' },
        network: { hash: HASH, network_name: 'base' },
      }),
    ],
    'acc-btc': [
      tx('b2', 'send', '-0.001', 'BTC', '2026-12-04T10:00:00Z', { native_amount: { amount: '-85', currency: 'EUR' }, to: { email: 'pat@example.com' } }),
      tx('b1', 'receive', '0.011', 'BTC', '2026-12-03T10:00:00Z', { native_amount: { amount: '990.00', currency: 'USD' } }),
    ],
    DOGE: [],
  };

  const VIEW_ONLY: Reply = { body: { can_view: true, can_trade: false, can_transfer: false, portfolio_uuid: 'port-1' } };
  function stubCoinbase(permissions: Reply = VIEW_ONLY): Call[] {
    return stubFetch((call) => {
      if (call.path === '/api/v3/brokerage/key_permissions') return permissions;
      if (call.path === '/v2/accounts') return { body: { pagination: { next_uri: null }, data: listed } };
      if (call.path === '/v2/exchange-rates') return { body: { data: { currency: 'USD', rates: { BTC: '0.00001' } } } };
      if (call.path === '/v2/prices/BTC-USD/spot') return { body: { data: { amount: '90000', currency: 'USD' } } };
      const id = /^\/v2\/accounts\/([^/]+)\/transactions$/.exec(call.path)?.[1];
      const rows = id ? history[id] : undefined;
      if (!rows) return { status: 404, body: { errors: [{ id: 'not_found', message: 'Not found' }] } };
      // two to a page, so reading on is exercised
      const after = call.url.searchParams.get('starting_after');
      const start = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
      const more = start + 2 < rows.length;
      return { body: { pagination: { next_uri: more ? `${call.path}?starting_after=${rows[start + 1]!.id}` : null }, data: rows.slice(start, start + 2) } };
    });
  }
  const credentials = { keyName: KEY, privateKey: PEM, owner: 'port-1' };

  it('signs each request with its own short-lived token, which leaves the query out', async () => {
    const calls = stubCoinbase();
    await coinbaseProvider.sync(credentials, null);
    const signed = calls.filter((c) => c.headers.has('authorization')).map((c) => ({ path: c.path, token: c.headers.get('authorization')!.replace('Bearer ', '') }));
    expect(signed.length).toBeGreaterThan(3);
    expect(new Set(signed.map((t) => t.token)).size).toBe(signed.length);
    for (const { path, token } of signed) {
      const [header, claims] = decode(token);
      expect(header).toMatchObject({ alg: 'ES256', typ: 'JWT', kid: KEY });
      expect(claims).toEqual({ iss: 'cdp', sub: KEY, nbf: NOW_SECONDS, exp: NOW_SECONDS + 120, uri: `GET api.coinbase.com${path}` });
      const [h, p, s] = token.split('.');
      expect(verify('sha256', Buffer.from(`${h}.${p}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url'))).toBe(true);
    }
    // prices are public: the key is not sent where it is not needed
    expect(calls.find((c) => c.path === '/v2/exchange-rates')!.headers.has('authorization')).toBe(false);
  });

  it('reads a private key however it was pasted', () => {
    const publicOf = (k: ReturnType<typeof coinbaseKey>) => createPublicKey(k.export({ type: 'pkcs8', format: 'pem' })).export({ type: 'spki', format: 'pem' });
    const want = pair.publicKey.export({ type: 'spki', format: 'pem' });
    const pkcs8 = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    for (const pasted of [PEM, PEM.replace(/\n/g, ''), PEM.replace(/\n/g, ' '), `"${PEM.replace(/\n/g, '\\n')}"`, pkcs8]) {
      expect(publicOf(coinbaseKey(pasted))).toBe(want);
    }

    const ed = generateKeyPairSync('ed25519');
    const jwk = ed.privateKey.export({ format: 'jwk' });
    const secret = Buffer.concat([Buffer.from(jwk.d!, 'base64url'), Buffer.from(jwk.x!, 'base64url')]).toString('base64');
    const token = coinbaseJwt('k', coinbaseKey(secret), 'GET', '/v2/accounts');
    const [h, p, s] = token.split('.');
    expect(decode(token)[0].alg).toBe('EdDSA');
    expect(verify(null, Buffer.from(`${h}.${p}`), ed.publicKey, Buffer.from(s!, 'base64url'))).toBe(true);

    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'sec1', format: 'pem' }) as string;
    for (const bad of ['not a key', PEM.slice(0, 60), p384]) expect(() => coinbaseKey(bad)).toThrow(/not a Coinbase private key/);
  });

  it('connects under the portfolio the key is for, and refuses a key that can move money', async () => {
    const given = { keyName: ` ${KEY} `, privateKey: PEM };
    stubCoinbase();
    expect(await coinbaseProvider.connect(given)).toEqual({
      displayName: 'Coinbase',
      externalId: 'port-1',
      credentials: { keyName: KEY, privateKey: PEM.trim(), owner: 'port-1' },
    });
    stubCoinbase({ body: { can_view: true, can_trade: false, can_transfer: true, portfolio_uuid: 'port-1' } });
    await expect(coinbaseProvider.connect(given)).rejects.toThrow(/only the View permission/);
    // a key Coinbase will not describe goes by its organization
    stubCoinbase({ status: 404, body: {} });
    expect((await coinbaseProvider.connect(given)).externalId).toBe('org-1');
    stubCoinbase({ status: 401, body: {} });
    await expect(coinbaseProvider.connect(given)).rejects.toThrow(/did not accept this key.*ECDSA/);
  });

  it('keeps cash and each coin as accounts of their own, in dollars', async () => {
    stubCoinbase();
    const result = await coinbaseProvider.sync(credentials, null);
    expect(result.accounts).toEqual([
      { externalId: 'port-1/acc-usd', name: 'Coinbase USD', mask: null, kind: 'other', currency: 'USD', balance: 90_000 },
      { externalId: 'port-1/acc-usdc', name: 'Coinbase USDC', mask: null, kind: 'wallet', currency: 'USD', balance: 35_050, holdings: [{ token: 'native', symbol: 'USDC', amount: 350.5, value: 35_050 }] },
      { externalId: 'port-1/acc-btc', name: 'Coinbase BTC', mask: null, kind: 'wallet', currency: 'USD', balance: 100_000, holdings: [{ token: 'native', symbol: 'BTC', amount: 0.01, value: 100_000 }] },
    ]);
    const lines = byId(result);
    // not the withdrawal still pending, nor the deposit from before the first year
    expect([...lines.keys()].sort()).toEqual(['b1', 'b2', 'c1', 'c2', 'u1', 'u2']);
    expect(lines.get('u1')).toMatchObject({ amount: 80_000, ownTransfer: true, description: 'Deposit from bank: 800 USD' });
    // a sale's two sides are equal and opposite, so they are matched with each other
    expect(lines.get('u2')).toMatchObject({ amount: 10_000, ownTransfer: true });
    expect(lines.get('c2')).toMatchObject({ amount: -10_000, ownTransfer: true });
    expect(lines.get('c1')).toMatchObject({ amount: 45_050, postedDate: '2026-12-06', description: 'Received 450.5 USDC from 0x1234…7890: Invoice 12', network: 'base', txHash: HASH });
    expect(lines.get('c1')!.ownTransfer).toBeUndefined();
    expect(lines.get('b1')!.amount).toBe(99_000);
    // no dollar value from Coinbase: that day's price
    expect(lines.get('b2')).toMatchObject({ amount: -9_000, description: 'Sent 0.001 BTC to pat@example.com' });
  });

  it('goes back two weeks for what has cleared since, and to the start when asked', async () => {
    const calls = stubCoinbase();
    const cursor = JSON.stringify({ v: 1, owner: 'port-1', read: '2026-12-18T00:00:00Z', accounts: ['acc-usd', 'DOGE'] });
    const recent = await coinbaseProvider.sync(credentials, cursor);
    expect([...byId(recent).keys()].sort()).toEqual(['b2', 'c1', 'c2', 'u2']);
    // one that was emptied still has its balance read, so the books see it reach zero
    expect(calls.some((c) => c.path === '/v2/accounts/DOGE/transactions')).toBe(true);
    expect(recent.accounts.find((a) => a.name === 'Coinbase DOGE')).toMatchObject({ balance: 0, holdings: [] });
    const all = await coinbaseProvider.sync(credentials, cursor, { from: '2010-01-01' });
    expect(byId(all).has('u0')).toBe(true);
  });
});

describe('slash', () => {
  const ACCOUNT = 'sa_group_1';
  const usd = (amount: number) => ({ amount, currency: 'USD' });
  const listed = [
    { id: ACCOUNT, name: 'Slash Platinum', type: 'secured_charge_card', status: 'open', currency: 'USD', accountNumber: '123456789' },
    { id: 'sa_group_2', name: 'Global USD', type: 'global_usd', status: 'open', currency: 'USD' },
    { id: 'sa_group_3', name: 'Old', type: 'checking', status: 'closed', currency: 'USD' },
  ];
  const parts: Record<string, unknown[]> = {
    [ACCOUNT]: [
      { type: 'transactional', available: usd(25_000), posted: usd(20_000) },
      { type: 'collateral', balance: usd(100_000) },
      { type: 'credit', creditLimit: usd(100_000), availableToSpend: usd(75_000), pendingBalance: usd(5_000), settledBalance: usd(20_000) },
    ],
    sa_group_2: [{ type: 'global_usd', available: usd(700), posted: usd(500) }],
  };
  const tx = (id: string, amountCents: number, extra: Record<string, unknown> = {}) => ({
    id,
    date: '2026-12-05T07:53:34.848Z',
    description: 'VENDOR PAYMENT',
    amountCents,
    status: 'posted',
    detailedStatus: 'settled',
    accountId: ACCOUNT,
    accountSubtype: 'cash',
    category: 'ach',
    ...extra,
  });
  const rows = [
    tx('card', -4_250, { accountSubtype: 'credit', category: 'card', description: 'ACME SUPPLY SF', details: { merchant: { description: 'Acme Supply' }, authorizedAt: '2026-12-03T21:17:47.867Z' } }),
    tx('wait', -900, { accountSubtype: 'credit', category: 'card', status: 'pending', detailedStatus: 'pending' }),
    tx('ach', -1_250, { memo: 'Invoice 1042' }),
    tx('declined', -777, { status: 'failed', detailedStatus: 'declined', category: 'card' }),
    tx('reversed', -888, { detailedStatus: 'reversed' }),
    // between two virtual accounts of the same account: nothing changed
    tx('v1', -300, { category: 'book', transferId: 't1' }),
    tx('v2', 300, { category: 'book', transferId: 't1' }),
    // from checking to Global USD: an account each
    tx('g1', -500, { category: 'book', transferId: 't2' }),
    tx('g2', 500, { category: 'book', transferId: 't2', accountId: 'sa_group_2' }),
  ];
  function stubSlash(entities = [{ id: 'le_1', name: 'Acme Inc.' }]): Call[] {
    return stubFetch((call) => {
      if (call.path === '/v2/legal-entities') return { body: { items: entities, metadata: { count: entities.length } } };
      if (!call.headers.get('x-legal-entity')) return { status: 400, body: { code: 'invalid_request', message: 'x-legal-entity is required' } };
      if (call.path === '/v2/accounts') return { body: { items: listed, metadata: { count: listed.length } } };
      const id = /^\/v2\/accounts\/(.+)$/.exec(call.path)?.[1];
      if (id) return { body: { ...listed.find((a) => a.id === id), balanceComponents: parts[id] } };
      if (call.path === '/v2/transactions') {
        // an empty page may still have another after it
        const cursor = call.url.searchParams.get('cursor');
        if (!cursor) return { body: { items: rows.slice(0, 4), metadata: { count: 4, nextCursor: 'p2' } } };
        if (cursor === 'p2') return { body: { items: [], metadata: { count: 0, nextCursor: 'p3' } } };
        return { body: { items: rows.slice(4), metadata: { count: 5 } } };
      }
      return { status: 404, body: { code: 'not_found', message: 'Not found' } };
    });
  }

  it('finds the company the key belongs to, and asks which when there are several', async () => {
    const calls = stubSlash();
    expect(await slashProvider.connect({ apiKey: ' key_1234 ', legalEntity: '' })).toEqual({
      displayName: 'Slash (Acme Inc.)',
      externalId: 'le_1',
      credentials: { apiKey: 'key_1234', legalEntity: 'le_1' },
    });
    expect(calls[0]!.headers.get('x-api-key')).toBe('key_1234');
    const two = [{ id: 'le_1', name: 'Acme Inc.' }, { id: 'le_2', name: 'Beta LLC' }];
    stubSlash(two);
    await expect(slashProvider.connect({ apiKey: 'key_1234' })).rejects.toThrow(/several companies.*Beta LLC \(le_2\)/);
    expect((await slashProvider.connect({ apiKey: 'key_1234', legalEntity: 'le_2' })).externalId).toBe('le_2');
    await expect(slashProvider.connect({ apiKey: 'key_1234', legalEntity: 'le_9' })).rejects.toThrow(/cannot see le_9/);
  });

  it('keeps the cash and the card balance of a charge card account apart', async () => {
    const calls = stubSlash();
    const result = await slashProvider.sync({ apiKey: 'key_1234', legalEntity: 'le_1' }, null);
    expect(result.accounts).toEqual([
      { externalId: ACCOUNT, name: 'Slash Platinum', mask: '6789', kind: 'checking', currency: 'USD', balance: 20_000 },
      { externalId: `${ACCOUNT}:credit`, name: 'Slash Platinum card balance', mask: null, kind: 'credit_card', currency: 'USD', balance: 20_000 },
      { externalId: 'sa_group_2', name: 'Global USD', mask: null, kind: 'other', currency: 'USD', balance: 500 },
    ]);
    const lines = byId(result);
    expect([...lines.keys()].sort()).toEqual(['ach', 'card', 'g1', 'g2', 'wait']);
    expect(lines.get('card')).toMatchObject({ amount: -4_250, account: `${ACCOUNT}:credit`, merchantName: 'Acme Supply', description: 'ACME SUPPLY SF', pending: false });
    expect(lines.get('wait')!.pending).toBe(true);
    expect(lines.get('ach')).toMatchObject({ amount: -1_250, account: ACCOUNT, description: 'VENDOR PAYMENT: Invoice 1042' });
    expect(lines.get('g1')).toMatchObject({ account: ACCOUNT, ownTransfer: true });
    expect(lines.get('g2')).toMatchObject({ account: 'sa_group_2', ownTransfer: true });
    // a later page is asked for by its cursor alone
    const later = calls.filter((c) => c.path === '/v2/transactions').slice(1);
    expect(later.map((c) => c.url.search)).toEqual(['?cursor=p2', '?cursor=p3']);
  });
});

describe('rho', () => {
  const account = (id: string, account_type: string, amount: number, extra: Record<string, unknown> = {}) => ({ id, account_type, account_name: `${account_type} account`, balance: { amount, currency: 'USD' }, ...extra });
  const listed = [
    account('chk', 'checking', 876_138, { account_name: 'Operating Checking', account_number_last_4: '0915' }),
    account('crd', 'credit', -5_000),
    account('crd2', 'credit', 0),
    account('sav', 'savings', 0),
    account('rwd', 'rewards', 1_200),
  ];
  const tx = (id: string, account_id: string, transaction_type: string, amount: number, extra: Record<string, unknown> = {}) => ({
    id,
    account_id,
    account_type: listed.find((a) => a.id === account_id)!.account_type,
    transaction_type,
    status: 'settled',
    amount: { amount, currency: 'USD' },
    initiated_at: '2026-12-04T10:00:00Z',
    posted_at: '2026-12-05T10:00:00Z',
    counterparty_name: 'Lyft',
    ...extra,
  });
  const rows = [
    tx('c1', 'crd', 'card_debit', -1_539, { bank_description: 'LYFT *RIDE' }),
    tx('c2', 'crd', 'card_debit', -2_000, { status: 'pending', posted_at: null, initiated_at: '2026-11-20T10:00:00Z' }),
    tx('r1', 'crd', 'credit_repayment', 9_000, { counterparty_name: 'Operating Checking' }),
    tx('r2', 'chk', 'credit_repayment', -9_000, { counterparty_name: 'Credit Account' }),
    tx('a1', 'chk', 'ach_credit', 12_550, { counterparty_name: '' }),
    tx('f1', 'chk', 'wire_out', -8_100, { status: 'failed' }),
    tx('h1', 'chk', 'ach_debit', -1_250, { status: 'awaiting_approval', posted_at: null }),
    tx('w1', 'rwd', 'rewards_accrual', 1_200),
  ];
  function stubRho(refused: string[] = []): Call[] {
    return stubFetch((call) => {
      const path = call.path.replace('/api/v1', '');
      if (refused.includes(path)) return { status: 403, body: { title: 'Forbidden', status: 403 } };
      if (path === '/business') return { body: { id: 'biz-1', legal_name: 'Acme Corporation', dba: 'Acme Labs' } };
      if (path === '/accounts') return { body: { accounts: listed, page: { next_page_token: null } } };
      const second = call.url.searchParams.get('page_token') === 'p2';
      return { body: { transactions: second ? rows.slice(4) : rows.slice(0, 4), page: { next_page_token: second ? null : 'p2' } } };
    });
  }

  it('checks each scope, and needs no scope for the company name', async () => {
    const calls = stubRho();
    expect(await rhoProvider.connect({ apiToken: 'rhobat_1234' })).toEqual({ displayName: 'Rho (Acme Labs)', externalId: 'biz-1' });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer rhobat_1234');
    stubRho(['/business']);
    expect(await rhoProvider.connect({ apiToken: 'rhobat_1234' })).toEqual({ displayName: 'Rho', externalId: null });
    stubRho(['/transactions']);
    await expect(rhoProvider.connect({ apiToken: 'rhobat_1234' })).rejects.toThrow(/View transactions \(transactions:read\)/);
  });

  it('reads cash and cards, marks card payments as transfers, and leaves out what moved nothing', async () => {
    stubRho();
    const result = await rhoProvider.sync({ apiToken: 'rhobat_1234' }, null);
    // not the card and savings accounts never used, nor the rewards not yet paid out
    expect(result.accounts).toEqual([
      { externalId: 'chk', name: 'Operating Checking', mask: '0915', kind: 'checking', currency: 'USD', balance: 876_138 },
      { externalId: 'crd', name: 'Rho Card', mask: null, kind: 'credit_card', currency: 'USD', balance: 5_000 },
    ]);
    const lines = byId(result);
    expect([...lines.keys()].sort()).toEqual(['a1', 'c1', 'c2', 'r1', 'r2']);
    expect(lines.get('c1')).toMatchObject({ amount: -1_539, postedDate: '2026-12-05', merchantName: 'Lyft', description: 'Lyft: LYFT *RIDE', pending: false });
    expect(lines.get('c2')).toMatchObject({ pending: true, postedDate: '2026-11-20' });
    expect(lines.get('r1')).toMatchObject({ amount: 9_000, ownTransfer: true, merchantName: null, description: 'Credit repayment: Operating Checking' });
    expect(lines.get('r2')).toMatchObject({ amount: -9_000, ownTransfer: true });
    expect(lines.get('a1')).toMatchObject({ description: 'ACH credit', merchantName: null });
    // the next sync goes back to the oldest one still pending
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: '2026-11-20', accounts: ['chk', 'crd'] });
  });
});

describe('stripe treasury', () => {
  const T0 = NOW_SECONDS - 86400;
  const fa = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    object: 'treasury.financial_account',
    status: 'open',
    nickname: null,
    supported_currencies: ['usd'],
    balance: { cash: { usd: 500000 }, inbound_pending: { usd: 7000 }, outbound_pending: { usd: 2500 } },
    financial_addresses: [{ type: 'aba', aba: { account_number_last4: '6789', bank_name: 'Evolve Bank & Trust' } }],
    ...extra,
  });
  const trxn = (id: string, amount: number, status: string, flow_type: string, created: number, extra: Record<string, unknown> = {}) => ({
    id,
    object: 'treasury.transaction',
    amount,
    currency: 'usd',
    description: null,
    financial_account: 'fa_1',
    flow_type,
    status,
    created,
    status_transitions: { posted_at: status === 'posted' ? created + 3600 : null, void_at: status === 'void' ? created + 60 : null },
    ...extra,
  });
  // newest first, as Stripe lists them
  const list = [
    trxn('trxn_open', -2500, 'open', 'outbound_payment', T0 + 400, { description: 'Payment to Acme Supply' }),
    trxn('trxn_void', -900, 'void', 'outbound_transfer', T0 + 300),
    trxn('trxn_in', 120000, 'posted', 'received_credit', T0 + 200),
    trxn('trxn_card', -4200, 'posted', 'issuing_authorization', T0 + 100, { description: 'AWS' }),
  ];

  function stubTreasury(accounts = [fa('fa_1')]): Call[] {
    return stubFetch((call) => {
      const q = call.url.searchParams;
      if (call.path === '/v1/treasury/financial_accounts') return { body: { object: 'list', has_more: false, data: accounts } };
      if (call.path === '/v1/treasury/transactions') {
        const rows = list.filter((t) => t.created >= Number(q.get('created[gte]')) && q.get('financial_account') === 'fa_1');
        if (q.get('starting_after') === 'trxn_void') return { body: { object: 'list', has_more: false, data: rows.slice(2) } };
        return { body: { object: 'list', has_more: rows.length > 2, data: rows.slice(0, 2) } };
      }
      return { status: 404, body: { error: { message: `unexpected ${call.url}` } } };
    });
  }

  it('connects, and sends the connected account as Stripe-Account only when one is given', async () => {
    let calls = stubTreasury();
    await expect(stripeTreasuryProvider.connect({ apiKey: 'rk_live_abc' })).resolves.toEqual({ displayName: 'Stripe Treasury', externalId: null });
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer rk_live_abc');
    expect(calls[0]!.headers.get('stripe-account')).toBeNull();
    calls = stubTreasury();
    await stripeTreasuryProvider.connect({ apiKey: 'rk_live_abc', account: 'acct_9' });
    expect(calls[0]!.headers.get('stripe-account')).toBe('acct_9');
    await expect(stripeTreasuryProvider.connect({ apiKey: 'rk_live_abc', account: 'nope' })).rejects.toThrow(/acct_/);
    stubTreasury([]);
    await expect(stripeTreasuryProvider.connect({ apiKey: 'rk_live_abc' })).rejects.toThrow(/no open financial accounts/);
  });

  it('reads each financial account with its posted balance, open lines as pending, and no voided ones', async () => {
    const calls = stubTreasury();
    const result = await stripeTreasuryProvider.sync({ apiKey: 'rk_live_abc' }, null);
    expect(result.accounts).toEqual([
      // cash plus what is held for payments that have not posted; money on its way in is not counted
      { externalId: 'fa_1', name: 'Stripe Treasury', mask: '6789', kind: 'checking', currency: 'USD', balance: 502500 },
    ]);
    const txns = byId(result);
    expect([...txns.keys()].sort()).toEqual(['trxn_card', 'trxn_in', 'trxn_open']);
    expect(txns.get('trxn_open')).toMatchObject({ amount: -2500, pending: true, description: 'Payment to Acme Supply' });
    expect(txns.get('trxn_in')).toMatchObject({ amount: 120000, pending: false, description: 'Money received' });
    expect(txns.get('trxn_card')).toMatchObject({ amount: -4200, description: 'AWS' });
    const lists = calls.filter((c) => c.path === '/v1/treasury/transactions');
    expect(lists).toHaveLength(2);
    expect(lists[0]!.url.searchParams.get('created[gte]')).toBe(String(NOW_SECONDS - 365 * 86400));
    expect(lists[1]!.url.searchParams.get('starting_after')).toBe('trxn_void');
    // the open payment is a day old, so the three days read again cover it
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: NOW_SECONDS - 3 * 86400 });
  });

  it('reaches back to an open payment older than the overlap, so it is seen when it posts', async () => {
    const old = NOW_SECONDS - 20 * 86400;
    list.push(trxn('trxn_old_open', -100, 'open', 'outbound_payment', old));
    try {
      stubTreasury();
      const result = await stripeTreasuryProvider.sync({ apiKey: 'rk_live_abc' }, null);
      expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: old });
    } finally {
      list.pop();
    }
  });
});

describe('meow', () => {
  const deposit = {
    depositAccount: {
      accountId: 'cash_account_1',
      accountType: 'CHECKING',
      accountNumberDisplay: '5820',
      productName: 'Business Checking',
      nickname: 'Main Checking',
      status: 'OPEN',
      currency: { currencyCode: 'USD' },
    },
  };
  const treasury = {
    investmentAccount: {
      accountId: 'brokerage_account_1',
      accountType: 'TAXABLE',
      accountNumberDisplay: '8200',
      productName: 'Treasury',
      nickname: null,
      status: 'OPEN',
      currency: { currencyCode: 'USD' },
    },
  };
  const dt = (transactionId: string, amount: number, debitCreditMemo: string, status = 'POSTED', extra: Record<string, unknown> = {}) => ({
    depositTransaction: {
      transactionId,
      postedTimestamp: status === 'POSTED' ? '2026-12-05T15:00:00Z' : null,
      transactionTimestamp: '2026-12-04T10:00:00Z',
      description: `Meow ${transactionId}`,
      debitCreditMemo,
      status,
      amount,
      currency: { currencyCode: 'USD' },
      ...extra,
    },
  });
  const it_ = (transactionId: string, amount: number, debitCreditMemo: string, transactionType: string) => ({
    investmentTransaction: {
      transactionId,
      postedTimestamp: '2026-12-01T00:00:00Z',
      transactionTimestamp: '2026-12-01T00:00:00Z',
      description: transactionType,
      debitCreditMemo,
      status: 'POSTED',
      amount,
      currency: { currencyCode: 'USD' },
      transactionType,
    },
  });

  function stubMeow(): Call[] {
    return stubFetch((call) => {
      const q = call.url.searchParams;
      if (call.path === '/v1/accounts') return { body: { accounts: [deposit, treasury] } };
      if (call.path === '/v1/accounts/cash_account_1') return { body: { depositAccount: { ...deposit.depositAccount, currentBalance: 12345.67, availableBalance: 12000 } } };
      if (call.path === '/v1/accounts/brokerage_account_1') return { body: { investmentAccount: { ...treasury.investmentAccount, currentValue: 250100.5 } } };
      if (call.path === '/v1/accounts/cash_account_1/transactions') {
        if (q.get('offset') === 'next1') return { body: { transactions: [dt('tx_card', 42.5, 'DEBIT', 'POSTED', { card_id: 'card_1', payee: 'AWS' }), dt('tx_memo', 1, 'MEMO')], page: { nextOffset: null } } };
        return { body: { transactions: [dt('tx_in', 5000, 'CREDIT', 'POSTED', { payee: 'Acme Inc' }), dt('tx_pending', 99, 'DEBIT', 'PENDING')], page: { nextOffset: 'next1' } } };
      }
      if (call.path === '/v1/accounts/brokerage_account_1/transactions') {
        return {
          body: {
            transactions: [it_('inv_in', 100000, 'CREDIT', 'TRANSFER'), it_('inv_buy', 99000, 'DEBIT', 'PURCHASED'), it_('inv_int', 412.33, 'CREDIT', 'INTEREST'), it_('inv_fee', 3, 'DEBIT', 'FEE')],
          },
        };
      }
      return { status: 404, body: { code: 701, message: `unexpected ${call.url}`, debug_message: '' } };
    });
  }

  it('connects with the key in x-api-key, and an entity in x-entity-id when given', async () => {
    let calls = stubMeow();
    await expect(meowProvider.connect({ apiKey: 'mk_live' })).resolves.toEqual({ displayName: 'Meow', externalId: null });
    expect(calls[0]!.headers.get('x-api-key')).toBe('mk_live');
    expect(calls[0]!.headers.get('x-entity-id')).toBeNull();
    calls = stubMeow();
    await meowProvider.connect({ apiKey: 'mk_live', entityId: 'ent-1' });
    expect(calls[0]!.headers.get('x-entity-id')).toBe('ent-1');
  });

  it('maps checking and treasury, signs by debit or credit, reads posted lines only, and leaves trades out', async () => {
    const calls = stubMeow();
    const result = await meowProvider.sync({ apiKey: 'mk_live' }, null);
    expect(result.accounts).toEqual([
      { externalId: 'cash_account_1', name: 'Main Checking', mask: '5820', kind: 'checking', currency: 'USD', balance: 1234567 },
      { externalId: 'brokerage_account_1', name: 'Meow Treasury', mask: '8200', kind: 'other', currency: 'USD', balance: 25010050 },
    ]);
    const txns = byId(result);
    expect([...txns.keys()].sort()).toEqual(['inv_fee', 'inv_in', 'inv_int', 'tx_card', 'tx_in']);
    expect(txns.get('tx_in')).toMatchObject({ account: 'cash_account_1', amount: 500000, merchantName: 'Acme Inc', postedDate: '2026-12-05', pending: false });
    expect(txns.get('tx_card')).toMatchObject({ amount: -4250, merchantName: 'AWS' });
    expect(txns.get('inv_int')).toMatchObject({ account: 'brokerage_account_1', amount: 41233 });
    expect(txns.get('inv_fee')).toMatchObject({ amount: -300 });
    const pages = calls.filter((c) => c.path === '/v1/accounts/cash_account_1/transactions');
    expect(pages).toHaveLength(2);
    expect(pages[0]!.url.searchParams.get('start_time')).toBe('2025-12-08T00:00:00Z');
    expect(pages[1]!.url.searchParams.get('offset')).toBe('next1');
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: '2026-12-01' });
  });

  it('still syncs without the balances scope, with no balance', async () => {
    stubFetch((call) => {
      if (call.path === '/v1/accounts') return { body: { accounts: [deposit] } };
      if (call.path === '/v1/accounts/cash_account_1') return { status: 403, body: { code: 403, message: 'Missing scope accounts:balances', debug_message: '' } };
      return { body: { transactions: [] } };
    });
    const result = await meowProvider.sync({ apiKey: 'mk_live' }, null);
    expect(result.accounts[0]).toMatchObject({ externalId: 'cash_account_1', balance: null });
  });
});

describe('ramp', () => {
  const card = (id: string, value: number, state: string, extra: Record<string, unknown> = {}) => ({
    id,
    entity_amount: { currency: 'USD', value },
    amount: value / 100,
    state,
    user_transaction_time: '2026-12-03T18:00:00+00:00',
    settlement_date: state === 'PENDING' ? null : '2026-12-04T00:00:00+00:00',
    merchant_name: 'Vanta',
    merchant_descriptor: 'VANTA *SUBSCRIPTION',
    memo: null,
    ...extra,
  });

  function stubRamp(opts: { scopes?: string; refuseExtra?: boolean } = {}): Call[] {
    return stubFetch((call) => {
      if (call.path === '/developer/v1/token') {
        if (opts.refuseExtra && String(call.body?.scope).includes('transfers:read')) return { status: 400, body: { error: 'invalid_scope', error_description: 'Scope not allowed' } };
        return { body: { access_token: 'ramp_business_tok_x', expires_in: 864000, scope: opts.scopes ?? call.body?.scope, token_type: 'Bearer' } };
      }
      if (call.path === '/developer/v1/business/balance') {
        return { body: { card_balance_excluding_pending_amount: { amount: 812345, currency_code: 'USD' }, card_balance_including_pending_amount: { amount: 830000, currency_code: 'USD' } } };
      }
      if (call.path === '/developer/v1/transactions') {
        if (call.url.searchParams.get('start') === 'p2') return { body: { data: [card('t_refund', -1500, 'CLEARED'), card('t_declined', 9999, 'DECLINED')], page: { next: null } } };
        return { body: { data: [card('t_buy', 9000, 'CLEARED'), card('t_pending', 2500, 'PENDING')], page: { next: 'https://api.ramp.com/developer/v1/transactions?start=p2&page_size=100' } } };
      }
      if (call.path === '/developer/v1/transfers') {
        return { body: { data: [{ id: 'tr_1', amount: { amount: 500000, currency_code: 'USD' }, status: 'COMPLETED', created_at: '2026-12-01T12:00:00+00:00' }, { id: 'tr_2', amount: { amount: 100, currency_code: 'USD' }, status: 'CANCELED', created_at: '2026-12-02T12:00:00+00:00' }], page: { next: null } } };
      }
      if (call.path === '/developer/v1/cashbacks') return { body: { data: [{ id: 'cb_1', amount: { amount: 1234, currency_code: 'USD' }, created_at: '2026-12-02T00:00:00+00:00' }], page: { next: null } } };
      return { status: 404, body: { error: 'not_found' } };
    });
  }

  it('signs in with the client credentials and names a connection that cannot see payments', async () => {
    let calls = stubRamp();
    await expect(rampProvider.connect({ clientId: 'cid', clientSecret: 'csecret' })).resolves.toEqual({ displayName: 'Ramp' });
    const tokenCall = calls[0]!;
    expect(tokenCall.method).toBe('POST');
    expect(tokenCall.headers.get('authorization')).toBe(`Basic ${Buffer.from('cid:csecret').toString('base64')}`);
    expect(tokenCall.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(tokenCall.body).toEqual({ grant_type: 'client_credentials', scope: 'transactions:read business:read transfers:read cashbacks:read' });
    expect(calls[1]!.headers.get('authorization')).toBe('Bearer ramp_business_tok_x');

    calls = stubRamp({ refuseExtra: true });
    await expect(rampProvider.connect({ clientId: 'cid', clientSecret: 'csecret' })).resolves.toEqual({ displayName: 'Ramp (card spending only)' });
    expect(calls.filter((c) => c.path === '/developer/v1/token').map((c) => c.body.scope)).toEqual([
      'transactions:read business:read transfers:read cashbacks:read',
      'transactions:read business:read',
    ]);
  });

  it('flips the card sign, follows page.next, keeps pending in place, and adds payments and cash back', async () => {
    const calls = stubRamp();
    const result = await rampProvider.sync({ clientId: 'cid', clientSecret: 'csecret' }, null);
    expect(result.accounts).toEqual([{ externalId: 'card', name: 'Ramp Card', mask: null, kind: 'credit_card', currency: 'USD', balance: 812345 }]);
    const txns = byId(result);
    expect([...txns.keys()].sort()).toEqual(['cashback:cb_1', 't_buy', 't_pending', 't_refund', 'transfer:tr_1']);
    expect(txns.get('t_buy')).toMatchObject({ amount: -9000, postedDate: '2026-12-04', merchantName: 'Vanta', description: 'VANTA *SUBSCRIPTION', pending: false });
    expect(txns.get('t_pending')).toMatchObject({ amount: -2500, postedDate: '2026-12-03', pending: true });
    expect(txns.get('t_refund')).toMatchObject({ amount: 1500 });
    expect(txns.get('transfer:tr_1')).toMatchObject({ amount: 500000, description: 'Payment to Ramp' });
    expect(txns.get('cashback:cb_1')).toMatchObject({ amount: 1234 });
    const pages = calls.filter((c) => c.path === '/developer/v1/transactions');
    expect(pages[0]!.url.searchParams.get('from_date')).toBe('2025-12-08T00:00:00Z');
    expect(pages[1]!.url.toString()).toBe('https://api.ramp.com/developer/v1/transactions?start=p2&page_size=100');
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, from: '2026-11-28' });
  });

  it('reads only card spending when the app may not read payments, and never follows a page to another host', async () => {
    const calls = stubRamp({ scopes: 'transactions:read business:read' });
    const result = await rampProvider.sync({ clientId: 'cid', clientSecret: 'csecret' }, null);
    expect(calls.some((c) => c.path === '/developer/v1/transfers' || c.path === '/developer/v1/cashbacks')).toBe(false);
    expect([...byId(result).keys()].sort()).toEqual(['t_buy', 't_pending', 't_refund']);

    stubFetch((call) =>
      call.path === '/developer/v1/token'
        ? { body: { access_token: 'tok', scope: 'transactions:read business:read' } }
        : call.path === '/developer/v1/business/balance'
          ? { body: {} }
          : { body: { data: [], page: { next: 'https://evil.example/steal' } } },
    );
    await expect(rampProvider.sync({ clientId: 'cid', clientSecret: 'csecret' }, null)).rejects.toThrow(/another host/);
  });
});

describe('plaid', () => {
  const CHECKING = 'plaid-checking';
  const CARD = 'plaid-card';
  const accounts = [
    { account_id: CHECKING, name: 'Business Checking', official_name: 'Chase Business Complete', mask: '0001', type: 'depository', subtype: 'checking', balances: { current: 1000.5, available: 900, iso_currency_code: 'USD' } },
    { account_id: CARD, name: 'Ink Card', mask: '4242', type: 'credit', subtype: 'credit card', balances: { current: 250.25, limit: 10000, iso_currency_code: 'USD' } },
    { account_id: 'plaid-loan', name: 'Term Loan', mask: '7777', type: 'loan', subtype: 'business', balances: { current: 90000, iso_currency_code: 'USD' } },
  ];
  const ptxn = (id: string, account: string, amount: number, extra: Record<string, unknown> = {}) => ({
    transaction_id: id,
    pending_transaction_id: null,
    account_id: account,
    amount,
    iso_currency_code: 'USD',
    unofficial_currency_code: null,
    date: '2026-12-01',
    authorized_date: '2026-11-30',
    name: `NAME ${id}`,
    merchant_name: null,
    original_description: null,
    pending: false,
    ...extra,
  });

  beforeEach(() => {
    vi.stubEnv('PLAID_CLIENT_ID', 'client-id');
    vi.stubEnv('PLAID_SECRET', 'plaid-secret');
    vi.stubEnv('PLAID_ENV', 'sandbox');
  });

  /** Pages keyed by the cursor they are requested with ('' for none). */
  function stubPlaid(pages: Record<string, Reply>): Call[] {
    return stubFetch((call) => {
      if (call.path === '/transactions/sync') return pages[call.body.cursor ?? ''] ?? { status: 400, body: { error_code: 'INVALID_FIELD', error_message: 'unknown cursor' } };
      if (call.path === '/accounts/get') return { body: { accounts } };
      if (call.path === '/item/public_token/exchange') return { body: { access_token: 'access-sandbox-1', item_id: 'item-1' } };
      if (call.path === '/item/get') return { body: { item: { item_id: 'item-1', institution_name: 'Chase' } } };
      if (call.path === '/link/token/create') return { body: { link_token: 'link-sandbox-1', expiration: '2026-12-08T16:00:00Z' } };
      return { status: 404, body: { error_message: `unexpected ${call.url}` } };
    });
  }

  const firstPull: Record<string, Reply> = {
    '': {
      body: {
        added: [
          ptxn('d-debit', CHECKING, 12.5, { name: 'ACH GUSTO', merchant_name: 'Gusto', original_description: 'GUSTO PAY 123456' }),
          ptxn('d-credit', CHECKING, -500, { name: 'STRIPE TRANSFER' }),
          ptxn('p1', CARD, 30, { pending: true, name: 'UBER *TRIP', merchant_name: 'Uber' }),
          ptxn('gone', CHECKING, 9.99),
        ],
        modified: [],
        removed: [],
        next_cursor: 'c1',
        has_more: true,
      },
    },
    c1: {
      body: {
        added: [ptxn('card-payment', CARD, -200, { name: 'PAYMENT THANK YOU' }), ptxn('loan-payment', 'plaid-loan', -75)],
        modified: [ptxn('d-credit', CHECKING, -500, { name: 'STRIPE TRANSFER', merchant_name: 'Stripe' })],
        removed: [{ transaction_id: 'gone', account_id: CHECKING }],
        next_cursor: 'c2',
        has_more: false,
      },
    },
  };

  it('exchanges the public token and stores the access token instead', async () => {
    const calls = stubPlaid({});
    await expect(plaidProvider.connect({ publicToken: 'public-sandbox-1' })).resolves.toEqual({
      displayName: 'Chase',
      externalId: 'item-1',
      credentials: { accessToken: 'access-sandbox-1', itemId: 'item-1' },
    });
    expect(calls[0]!.url.origin).toBe('https://sandbox.plaid.com');
    expect(calls[0]!.body).toEqual({ public_token: 'public-sandbox-1' });
    expect(calls[0]!.headers.get('plaid-client-id')).toBe('client-id');
    expect(calls[0]!.headers.get('plaid-secret')).toBe('plaid-secret');
  });

  it('asks for a link token with a year of history, and a webhook only at a public https address', async () => {
    vi.stubEnv('PUBLIC_API_URL', 'https://api.florin.example/');
    const calls = stubPlaid({});
    await expect(createLinkToken('user-1')).resolves.toBe('link-sandbox-1');
    expect(calls[0]!.body).toMatchObject({
      user: { client_user_id: 'user-1' },
      products: ['transactions'],
      transactions: { days_requested: 730 },
      webhook: 'https://api.florin.example/webhooks/plaid',
    });
    vi.stubEnv('PUBLIC_API_URL', 'http://localhost:4000');
    const local = stubPlaid({});
    await createLinkToken('user-1');
    expect(local[0]!.body.webhook).toBeUndefined();
  });

  it('reverses Plaid signs, follows has_more, applies modified and removed, and returns the cursor', async () => {
    const calls = stubPlaid(firstPull);
    const result = await plaidProvider.sync({ accessToken: 'access-sandbox-1', itemId: 'item-1' }, null);

    expect(result.accounts).toEqual([
      { externalId: CHECKING, name: 'Business Checking', mask: '0001', kind: 'checking', currency: 'USD', balance: 100050 },
      // owed on the card, as a positive number
      { externalId: CARD, name: 'Ink Card', mask: '4242', kind: 'credit_card', currency: 'USD', balance: 25025 },
    ]);
    const txns = byId(result);
    expect([...txns.keys()].sort()).toEqual(['card-payment', 'd-credit', 'd-debit', 'p1']);
    // depository: Plaid positive is money out, ours negative
    expect(txns.get('d-debit')).toMatchObject({ account: CHECKING, amount: -1250, postedDate: '2026-12-01', pending: false, description: 'GUSTO PAY 123456', merchantName: 'Gusto' });
    expect(txns.get('d-credit')).toMatchObject({ account: CHECKING, amount: 50000, merchantName: 'Stripe' });
    // card: a purchase is negative, a payment positive
    expect(txns.get('p1')).toMatchObject({ account: CARD, amount: -3000, pending: true, merchantName: 'Uber' });
    expect(txns.get('card-payment')).toMatchObject({ account: CARD, amount: 20000 });

    const syncs = calls.filter((c) => c.path === '/transactions/sync');
    expect(syncs).toHaveLength(2);
    expect(syncs[0]!.body).toMatchObject({ access_token: 'access-sandbox-1', count: 500, options: { days_requested: 730 } });
    expect(syncs[0]!.body.cursor).toBeUndefined();
    expect(syncs[1]!.body.cursor).toBe('c1');
    expect(result.cursor).toBe('c2');
  });

  it('keeps the pending id when the posted transaction replaces it', async () => {
    stubPlaid(firstPull);
    const first = await plaidProvider.sync({ accessToken: 'access-sandbox-1' }, null);
    const calls = stubPlaid({
      c2: {
        body: {
          added: [ptxn('x1', CARD, 31.5, { pending_transaction_id: 'p1', name: 'UBER TRIP HELP.UBER.COM', merchant_name: 'Uber', date: '2026-12-03' })],
          modified: [],
          removed: [{ transaction_id: 'p1', account_id: CARD }],
          next_cursor: 'c3',
          has_more: false,
        },
      },
    });
    const second = await plaidProvider.sync({ accessToken: 'access-sandbox-1' }, first.cursor!);

    expect(calls[0]!.body.cursor).toBe('c2');
    expect(calls[0]!.body.options.days_requested).toBeUndefined();
    expect(byId(first).get('p1')).toMatchObject({ pending: true, amount: -3000 });
    expect(second.transactions).toHaveLength(1);
    expect(second.transactions[0]!.transaction).toMatchObject({ externalId: 'p1', pending: false, amount: -3150, postedDate: '2026-12-03' });
    expect(second.cursor).toBe('c3');
  });

  it('starts the whole pull again when Plaid says the data changed mid-pagination', async () => {
    let failed = false;
    const calls = stubFetch((call) => {
      if (call.path === '/accounts/get') return { body: { accounts } };
      if (call.body.cursor === 'c1' && !failed) {
        failed = true;
        return { status: 400, body: { error_type: 'TRANSACTIONS_ERROR', error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION', error_message: 'restart' } };
      }
      return firstPull[call.body.cursor ?? '']!;
    });
    const result = await plaidProvider.sync({ accessToken: 'access-sandbox-1' }, null);
    expect(calls.filter((c) => c.path === '/transactions/sync').map((c) => c.body.cursor ?? '')).toEqual(['', 'c1', '', 'c1']);
    expect(byId(result).size).toBe(4);
    expect(result.cursor).toBe('c2');
  });

  it('keeps the old position while Plaid has nothing ready, and explains a broken login', async () => {
    stubPlaid({ '': { body: { added: [], modified: [], removed: [], next_cursor: '', has_more: false } } });
    const result = await plaidProvider.sync({ accessToken: 'access-sandbox-1' }, null);
    expect(result.cursor).toBeNull();
    expect(result.transactions).toEqual([]);

    stubFetch(() => ({ status: 400, body: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'the login details of this item have changed for access-sandbox-1' } }));
    const err = await plaidProvider.sync({ accessToken: 'access-sandbox-1' }, 'c2').catch((e) => e);
    expect(err.message).toMatch(/needs you to sign in again/);
    expect(err.message).not.toContain('access-sandbox-1');
  });
});

// ---------------------------------------------------------------- webhook signatures

describe('webhook signatures', () => {
  const secret = 'whsec_test_secret';
  const payload = JSON.stringify({ id: 'evt_1', type: 'payout.paid', data: { object: { id: 'po_1' } } });
  const signed = (body: string, t: number, key = secret) => createHmac('sha256', key).update(`${t}.${body}`).digest('hex');

  it('accepts a valid Stripe signature', () => {
    const header = `t=${NOW_SECONDS},v1=${signed(payload, NOW_SECONDS)},v0=${'0'.repeat(64)}`;
    expect(verifySignatureHeader(header, Buffer.from(payload), secret)).toEqual({ ok: true, timestamp: NOW_SECONDS });
    // extra entries, a rolled secret's second signature, and the body as a string
    const rolled = `t=${NOW_SECONDS},v1=${signed(payload, NOW_SECONDS, 'whsec_old')},v1=${signed(payload, NOW_SECONDS)},destination=we_1,payload=a25aefc6`;
    expect(verifySignatureHeader(rolled, payload, secret).ok).toBe(true);
    expect(verifySignatureHeader(rolled, payload, ['whsec_other', secret]).ok).toBe(true);
  });

  it('rejects a tampered body, a tampered timestamp, the wrong secret and a v0-only header', () => {
    const header = `t=${NOW_SECONDS},v1=${signed(payload, NOW_SECONDS)}`;
    expect(verifySignatureHeader(header, payload.replace('po_1', 'po_2'), secret)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignatureHeader(header.replace(`t=${NOW_SECONDS}`, `t=${NOW_SECONDS + 1}`), payload, secret)).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignatureHeader(header, payload, 'whsec_wrong')).toEqual({ ok: false, reason: 'mismatch' });
    expect(verifySignatureHeader(`t=${NOW_SECONDS},v0=${signed(payload, NOW_SECONDS)}`, payload, secret)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifySignatureHeader(undefined, payload, secret)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifySignatureHeader(`t=${NOW_SECONDS},v1=nothex`, payload, secret)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a correctly signed but stale delivery', () => {
    const old = NOW_SECONDS - 301;
    expect(verifySignatureHeader(`t=${old},v1=${signed(payload, old)}`, payload, secret)).toEqual({ ok: false, reason: 'stale' });
    const recent = NOW_SECONDS - 299;
    expect(verifySignatureHeader(`t=${recent},v1=${signed(payload, recent)}`, payload, secret).ok).toBe(true);
  });

  describe('plaid', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = { ...publicKey.export({ format: 'jwk' }), alg: 'ES256', kid: 'key-1', use: 'sig', created_at: 1, expired_at: null };
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = Buffer.from('{\n  "webhook_type": "TRANSACTIONS",\n  "webhook_code": "SYNC_UPDATES_AVAILABLE",\n  "item_id": "item-1"\n}');
    function jwt(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'ES256', kid: 'key-1', typ: 'JWT' }): string {
      const input = `${b64(header)}.${b64(claims)}`;
      const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return `${input}.${signature}`;
    }
    const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    const keyFor = async (kid: string) => (kid === 'key-1' ? jwk : null);

    it('accepts a token signed by the named key over this exact body', async () => {
      await expect(verifyPlaidWebhook(jwt({ iat: NOW_SECONDS, request_body_sha256: sha(body) }), body, keyFor)).resolves.toBe(true);
    });

    it('rejects a different body, an old token, an unknown or expired key, another algorithm and a forged signature', async () => {
      const good = jwt({ iat: NOW_SECONDS, request_body_sha256: sha(body) });
      await expect(verifyPlaidWebhook(good, Buffer.from('{"item_id":"item-2"}'), keyFor)).resolves.toBe(false);
      await expect(verifyPlaidWebhook(jwt({ iat: NOW_SECONDS - 600, request_body_sha256: sha(body) }), body, keyFor)).resolves.toBe(false);
      await expect(verifyPlaidWebhook(good, body, async () => null)).resolves.toBe(false);
      await expect(verifyPlaidWebhook(good, body, async () => ({ ...jwk, expired_at: 5 }))).resolves.toBe(false);
      await expect(verifyPlaidWebhook(jwt({ iat: NOW_SECONDS, request_body_sha256: sha(body) }, { alg: 'none', kid: 'key-1' }), body, keyFor)).resolves.toBe(false);
      const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
      await expect(verifyPlaidWebhook(good, body, async () => ({ ...other, expired_at: null }))).resolves.toBe(false);
      await expect(verifyPlaidWebhook(undefined, body, keyFor)).resolves.toBe(false);
    });
  });
});

// ---------------------------------------------------------------- webhook routes

describe('webhook routes', () => {
  const secret = 'whsec_route_secret';
  const queries: string[] = [];
  let fresh = true;
  const db = {
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      return sql.includes('webhook_deliveries') && fresh ? [{ seen: 1 }] : [];
    }),
  };

  async function post(path: string, body: string, headers: Record<string, string>): Promise<{ status: number }> {
    const app = express();
    app.use(
      express.json({
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf;
        },
      }),
    );
    app.use(providerWebhooks({ db, model: null } as unknown as Deps));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await realFetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      });
      return { status: res.status };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const event = JSON.stringify({ id: 'evt_route_1', type: 'charge.succeeded', data: { object: {} } });
  const stripeHeader = (body: string, key = secret) =>
    `t=${NOW_SECONDS},v1=${createHmac('sha256', key).update(`${NOW_SECONDS}.${body}`).digest('hex')}`;

  beforeEach(() => {
    queries.length = 0;
    fresh = true;
  });

  it('refuses every webhook while its secret is not configured', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
    vi.stubEnv('MERCURY_WEBHOOK_SECRET', '');
    vi.stubEnv('PLAID_CLIENT_ID', '');
    vi.stubEnv('PLAID_SECRET', '');
    expect((await post('/webhooks/stripe', event, { 'stripe-signature': stripeHeader(event) })).status).toBe(503);
    expect((await post('/webhooks/mercury', event, { 'mercury-signature': stripeHeader(event) })).status).toBe(503);
    expect((await post('/webhooks/plaid', event, {})).status).toBe(503);
    expect(queries).toEqual([]);
  });

  it('answers 400 to a bad signature and touches nothing', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    vi.stubEnv('MERCURY_WEBHOOK_SECRET', secret);
    vi.stubEnv('PLAID_CLIENT_ID', 'client-id');
    vi.stubEnv('PLAID_SECRET', 'plaid-secret');
    expect((await post('/webhooks/stripe', event, { 'stripe-signature': stripeHeader(event, 'whsec_wrong') })).status).toBe(400);
    expect((await post('/webhooks/stripe', event, {})).status).toBe(400);
    expect((await post('/webhooks/mercury', event, { 'mercury-signature': stripeHeader(event.replace('evt', 'EVT')) })).status).toBe(400);
    expect((await post('/webhooks/plaid', event, { 'plaid-verification': 'not.a.jwt' })).status).toBe(400);
    expect(queries).toEqual([]);
  });

  it('acknowledges a signed Stripe event, records the delivery, and looks for the connection to sync', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
    expect((await post('/webhooks/stripe', event, { 'stripe-signature': stripeHeader(event) })).status).toBe(200);
    await vi.waitFor(() => expect(queries).toHaveLength(2));
    expect(queries[0]).toContain('webhook_deliveries');
    expect(queries[1]).toContain('from connections');

    // the same event again is acknowledged and goes no further
    queries.length = 0;
    fresh = false;
    expect((await post('/webhooks/stripe', event, { 'stripe-signature': stripeHeader(event) })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(queries).toHaveLength(1);
  });

  it('acknowledges a signed Mercury event and finds the connection by account', async () => {
    vi.stubEnv('MERCURY_WEBHOOK_SECRET', secret);
    const body = JSON.stringify({ id: 'mev_1', resourceType: 'transaction', resourceId: 'txn-1', operationType: 'update', mergePatch: { status: 'sent', accountId: 'acc-1' } });
    expect((await post('/webhooks/mercury', body, { 'mercury-signature': stripeHeader(body) })).status).toBe(200);
    await vi.waitFor(() => expect(queries).toHaveLength(3));
    expect(queries[1]).toContain('source_accounts');
    expect(queries[2]).toContain('from connections');
  });
});
