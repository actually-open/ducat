import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerInfo } from '../src/providers';
import { tokenLogo, walletProvider } from '../src/providers/wallet';

/**
 * No network: Awaken's embedded API is stood in for by answers shaped like its partner endpoints
 * (GET /users/{ref}/accounts, /transactions, /holdings and the rest). These show how Awaken's transactions
 * turn into rows; they cannot show Awaken answers so.
 */

const ME = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const COMPANY = '00000000-0000-4000-8000-000000000001';
const REF = `ducat-${COMPANY}`;
const CONTEXT = { companyId: COMPANY };
const NOW = Date.parse('2026-12-16T12:00:00Z');

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: any;
}

type Handler = (call: Call) => { status?: number; body?: unknown } | undefined;

function stubAwaken(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      const url = new URL(String(input));
      const call = { method: init.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: new Headers(init.headers), body: init.body ? JSON.parse(init.body) : null };
      calls.push(call);
      const reply = handler(call) ?? { status: 404, body: { message: 'Not found' } };
      const body = (reply.status ?? 200) < 400 ? { type: 'success', message: 'ok', data: reply.body ?? null } : reply.body;
      return new Response(JSON.stringify(body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

const asset = (symbol: string) => ({ id: null, identifier: symbol.toLowerCase(), symbol, name: symbol, iconImageUrl: null });
const xfer = (over: Record<string, unknown>) => ({
  id: 'x', direction: 'sent', fromAccountId: null, toAccountId: null, asset: asset('USDC'), amount: '0',
  fiatAmountCents: 0, proceedsCents: null, basisCents: null, gainCents: null, incomeCents: null, ...over,
});
const txn = (n: number, over: Record<string, unknown>) => ({
  id: `t${n}`, key: `base:idp:${n}`, provider: 'base', hash: `0xhash${n}`, timestamp: '2026-11-02T10:00:00.000Z',
  addedAt: '2026-11-02T10:05:00.000Z', cursor: `c${n}`, label: null, title: null, isSpam: false, isHidden: false,
  valued: true, transfers: [], fees: [], ...over,
});

const CHART = [
  { id: 'l-eth', name: 'ETH', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
  { id: 'l-usdc', name: 'USDC', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
  { id: 'l-sales', name: 'Sale of Assets', classification: 'revenue', type: 'income', subType: 'sales' },
  { id: 'l-cogs', name: 'Cost of Goods Sold', classification: 'expense', type: 'cost_of_goods_sold', subType: null },
];
const entry = (direction: 'debit' | 'credit', ledgerAccountId: string, cents: number, accountId: string | null = 'a-base') => ({
  id: `e-${ledgerAccountId}-${direction}`, direction, accountId, ledgerAccountId, ledgerAccount: null, assetId: null, amount: '1',
  fiatAmountCents: cents, transferId: null, feeId: null, lots: [],
});
/** Awaken's lines for the swap: $99.90 of ETH in for $100 of USDC that cost $100. */
const SWAP_ENTRIES = [entry('debit', 'l-eth', 9_990), entry('credit', 'l-sales', 9_990), entry('debit', 'l-cogs', 10_000), entry('credit', 'l-usdc', 10_000)];

/** A Base wallet (Awaken account a-base) that paid a vendor, swapped, earned staking, sent to the company's other wallet and got spam. */
const HISTORY = [
  txn(1, {
    transfers: [xfer({ fromAccountId: 'a-base', asset: asset('USDC'), amount: '1000', fiatAmountCents: 100_000 })],
    fees: [{ accountId: 'a-base', asset: asset('ETH'), amount: '0.0001', fiatAmountCents: 30 }],
  }),
  txn(2, {
    ledgerVersion: 'v1',
    entries: SWAP_ENTRIES,
    transfers: [
      xfer({ fromAccountId: 'a-base', asset: asset('USDC'), amount: '100', fiatAmountCents: 10_000, gainCents: 0 }),
      xfer({ direction: 'received', toAccountId: 'a-base', asset: asset('ETH'), amount: '0.0333', fiatAmountCents: 9_990 }),
    ],
  }),
  txn(3, { hash: null, transfers: [xfer({ direction: 'received', toAccountId: 'a-base', asset: asset('ETH'), amount: '0.01', fiatAmountCents: 3_000, incomeCents: 3_000 })] }),
  txn(4, { transfers: [xfer({ direction: 'internal', fromAccountId: 'a-base', toAccountId: 'a-eth', asset: asset('USDC'), amount: '50', fiatAmountCents: 5_000 })] }),
  txn(5, { isSpam: true, transfers: [xfer({ direction: 'received', toAccountId: 'a-base', asset: asset('SCAM'), amount: '5000', fiatAmountCents: 1 })] }),
  txn(6, { transfers: [xfer({ direction: 'received', toAccountId: 'a-base', asset: asset('JUNK'), amount: '5', fiatAmountCents: null })] }),
];

const HOLDINGS = {
  currency: 'USD',
  accounts: [
    {
      accountId: 'a-base', totalFiatAmountCents: 280_000,
      holdings: [
        { assetId: null, symbol: 'USDC', name: 'USD Coin', contractAddress: '0xusdc', iconImageUrl: 'https://coin-images.coingecko.com/usdc.png', amount: '1000', priceCents: 100, fiatAmountCents: 100_000 },
        { assetId: null, symbol: 'ETH', name: 'Ether', contractAddress: null, iconImageUrl: 'https://tokenmaker.example/eth.png', amount: '0.6', priceCents: 300_000, fiatAmountCents: 180_000 },
      ],
    },
  ],
};

/** Awaken with a user that already has this Base wallet, and the history above. */
function awakenWithBase(opts: { history?: unknown[]; accounts?: unknown[]; versions?: unknown[]; listed?: unknown[]; holdings?: unknown } = {}): Call[] {
  const history = opts.history ?? HISTORY;
  return stubAwaken((c) => {
    if (c.path === `/api/users/${REF}/user`) return { body: { id: 'client' } };
    if (c.path === `/api/users/${REF}/accounts` && c.method === 'GET') {
      return { body: opts.accounts ?? [{ id: 'a-base', provider: 'base', walletAddress: ME }, { id: 'a-eth', provider: 'ethereum', walletAddress: OTHER }] };
    }
    if (c.path === `/api/users/${REF}/accounts` && c.method === 'POST') {
      const w = c.body.wallets[0];
      return { status: 201, body: { accounts: [{ id: `new-${w.chain}`, provider: w.chain, walletAddress: w.address }], count: 1 } };
    }
    if (c.path === `/api/users/${REF}/account_syncs`) return { status: 202, body: { syncId: 's1' } };
    if (c.path === `/api/users/${REF}/transactions`) {
      const after = c.query.get('cursor');
      const start = after ? history.findIndex((t: any) => t.cursor === after) + 1 : 0;
      const page = history.slice(start, start + 500);
      return { body: { currency: 'USD', transactions: page, nextCursor: (page.at(-1) as any)?.cursor ?? after, hasMore: false } };
    }
    if (c.path === `/api/users/${REF}/holdings`) return { body: opts.holdings ?? HOLDINGS };
    if (c.path === `/api/users/${REF}/ledger_accounts`) return { body: { accounts: CHART } };
    if (c.path === `/api/users/${REF}/ledger_versions`) {
      // every transaction's key and version, spam included; `listed` is what a list read while Awaken changed shows
      return { body: { versions: (opts.listed ?? opts.versions ?? history).map((t: any) => ({ id: t.id, key: t.key, version: t.ledgerVersion ?? 'v1' })), nextCursor: null, hasMore: false } };
    }
    if (c.path === `/api/users/${REF}/ledger_sync` && c.method === 'POST') {
      // Awaken compares the versions Ducat sends: what changed comes back whole, what it no longer has by key
      const now = new Map((opts.versions ?? history).map((t: any) => [t.key, t]));
      const asked = c.body.transactions as { key: string; version: string }[];
      return {
        body: {
          currency: 'USD',
          transactions: asked.filter((a) => now.has(a.key) && (now.get(a.key) as any).ledgerVersion !== a.version).map((a) => now.get(a.key)),
          removed: asked.filter((a) => !now.has(a.key)).map((a) => a.key),
          unchanged: 0,
        },
      };
    }
    return undefined;
  });
}

beforeEach(() => {
  vi.stubEnv('AWAKEN_CLIENT_ID', 'client-id');
  vi.stubEnv('AWAKEN_SECRET_KEY', 'psk_fixture_secret');
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('connecting a wallet', () => {
  it('checks the network and the address before asking Awaken anything, and keeps EVM addresses lowercased', async () => {
    const calls = awakenWithBase();
    await expect(walletProvider.connect({ network: 'dogecoin', address: ME }, CONTEXT)).rejects.toThrow(/Ethereum, Base, Arbitrum, Polygon, BNB Chain, Optimism, Hyperliquid, Avalanche, Tempo or Solana/);
    await expect(walletProvider.connect({ network: 'base', address: 'nope' }, CONTEXT)).rejects.toThrow(/not a Base address/);
    expect(calls).toHaveLength(0);
    const made = await walletProvider.connect({ network: 'base', address: ME.toUpperCase().replace('0X', '0x') }, CONTEXT);
    expect(made).toMatchObject({ externalId: `base:${ME}`, credentials: { network: 'base', address: ME } });
  });

  it('adds the wallet to the company\'s Awaken user, with the partner key, so Awaken starts reading it', async () => {
    const calls = stubAwaken((c) => {
      if (c.path === `/api/users/${REF}/user`) return { status: 404, body: { message: 'Client not found' } };
      if (c.path === '/api/users') return { status: 201, body: { id: 'client' } };
      if (c.path === `/api/users/${REF}/accounts` && c.method === 'GET') return { body: [] };
      if (c.path === `/api/users/${REF}/accounts`) return { status: 201, body: { accounts: [{ id: 'a-ava', provider: 'avalanche', walletAddress: ME }] } };
      return undefined;
    });
    await walletProvider.connect({ network: 'avalanche', address: ME }, CONTEXT);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /api/users/${REF}/user`, 'POST /api/users', `GET /api/users/${REF}/accounts`, `POST /api/users/${REF}/accounts`,
    ]);
    expect(calls[1]!.body).toEqual({ userId: REF });
    expect(calls[3]!.body).toEqual({ wallets: [{ address: ME, chain: 'avalanche', name: 'Avalanche wallet 0x1111…1111' }] });
    expect(calls.every((c) => c.headers.get('x-client-id') === 'client-id' && c.headers.get('x-api-secret') === 'psk_fixture_secret')).toBe(true);
  });

  it('offers every chain it reads, and says what the server needs without Awaken\'s keys', async () => {
    vi.stubEnv('AWAKEN_SECRET_KEY', '');
    const wallet = providerInfo().find((p) => p.id === 'wallet')!;
    expect(wallet.networks!.map((n) => n.id)).toEqual(['ethereum', 'base', 'arbitrum', 'polygon', 'bsc', 'optimism', 'hyperevm', 'avalanche', 'tempo', 'solana']);
    expect(wallet).toMatchObject({ available: false, note: 'Needs AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY on the server.' });
    await expect(walletProvider.connect({ network: 'tempo', address: ME }, CONTEXT)).rejects.toThrow(/AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY/);
  });
});

describe('syncing a wallet from Awaken', () => {
  it('turns each transaction into its net dollar change, keyed so it never comes in twice', async () => {
    awakenWithBase();
    const result = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    const rows = result.transactions.map((t) => t.transaction);
    expect(result.transactions.every((t) => t.accountExternalId === `base:${ME}`)).toBe(true);
    expect(rows.map((r) => [r.externalId, r.amount, r.description, r.merchantName ?? null, r.ownTransfer ?? false])).toEqual([
      ['base:0xhash1', -100_000, 'Sent 1,000 USDC', null, false],
      ['base:0xhash1:fee', -30, 'Base network fee: 0.0001 ETH', 'Base network fee', false],
      ['base:0xhash2', -10, 'Swapped 100 USDC for 0.0333 ETH', null, false],
      // no hash: Awaken's own key, which survives a re-import
      ['awaken:base:idp:3', 3_000, 'Crypto income: received 0.01 ETH', 'Crypto income', false],
      // to the company's own Ethereum wallet: a transfer, never a category
      ['base:0xhash4', -5_000, 'Sent 50 USDC', null, true],
    ]);
    expect(rows[0]).toMatchObject({ postedDate: '2026-11-02', network: 'base', txHash: '0xhash1', currency: 'USD' });
    expect(rows[2]!.raw).toMatchObject({ awaken: { key: 'base:idp:2' }, legs: [{ symbol: 'USDC', usd: -100, gain: 0 }, { symbol: 'ETH', usd: 99.9 }] });
  });

  it('takes the balance and tokens from Awaken, with logos only from image servers it trusts', async () => {
    awakenWithBase();
    const result = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(result.accounts).toEqual([{
      externalId: `base:${ME}`, name: 'Base wallet', mask: '1111', kind: 'wallet', currency: 'USD', balance: 280_000,
      holdings: [
        { token: 'native', symbol: 'ETH', amount: 0.6, value: 180_000 },
        { token: '0xusdc', symbol: 'USDC', amount: 1000, value: 100_000, logo: 'https://coin-images.coingecko.com/usdc.png' },
      ],
    }]);
    expect(tokenLogo('http://coin-images.coingecko.com/x.png')).toBeUndefined();
  });

  it('starts the next sync after the last transaction it read, and asks Awaken for new history at most hourly', async () => {
    const calls = awakenWithBase();
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(JSON.parse(first.cursor!)).toMatchObject({ v: 2, awaken: 'c6', accounts: { [`base:${ME}`]: 'a-base' } });
    expect(calls.filter((c) => c.path.endsWith('/account_syncs'))).toHaveLength(1);
    expect(calls.find((c) => c.path.endsWith('/account_syncs'))!.body).toEqual({ account_ids: ['a-base'] });

    calls.length = 0;
    const again = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, CONTEXT);
    expect(again.transactions).toEqual([]);
    expect(calls.find((c) => c.path.endsWith('/transactions'))!.query.get('cursor')).toBe('c6');
    expect(calls.some((c) => c.path.endsWith('/account_syncs'))).toBe(false);
  });

  it('stops before a transaction Awaken is still valuing, and takes it once two days have passed', async () => {
    const pending = txn(7, { valued: false, addedAt: '2026-12-16T11:00:00.000Z', transfers: [xfer({ fromAccountId: 'a-base', amount: '1', fiatAmountCents: 100 })] });
    awakenWithBase({ history: [...HISTORY, pending] });
    const result = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(JSON.parse(result.cursor!).awaken).toBe('c6');
    expect(result.transactions.some((t) => t.transaction.externalId === 'base:0xhash7')).toBe(false);

    vi.setSystemTime(NOW + 3 * 24 * 3_600_000);
    const later = await walletProvider.sync({ network: 'base', address: ME }, result.cursor!, CONTEXT);
    expect(later.transactions.map((t) => t.transaction.externalId)).toEqual(['base:0xhash7']);
  });

  it('says more is coming when it has asked for new history or a value is outstanding, and takes what there is once Awaken is done', async () => {
    const pending = txn(7, { valued: false, addedAt: '2026-12-16T11:00:00.000Z', transfers: [xfer({ fromAccountId: 'a-base', amount: '1', fiatAmountCents: 100 })] });
    awakenWithBase();
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(first.arriving).toBe(true);
    // asked moments ago and nothing outstanding: that is all of it
    expect((await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, CONTEXT)).arriving).toBeUndefined();
    let calls = awakenWithBase({ history: [...HISTORY, pending] });
    expect(await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, CONTEXT)).toMatchObject({ arriving: true, transactions: [] });

    // the sync that follows never asks again, however long ago the last time was, so it cannot go round forever
    vi.setSystemTime(NOW + 5 * 3_600_000);
    calls = awakenWithBase({ history: [...HISTORY, pending] });
    const done = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, recalculated: true });
    expect(calls.some((c) => c.path.endsWith('/account_syncs'))).toBe(false);
    expect(done.arriving).toBeUndefined();
    expect(done.transactions.map((t) => t.transaction.externalId)).toEqual(['base:0xhash7']);
  });

  it('a cross-chain swap merged into one transaction: the hidden half holds nothing up, and each wallet gets its row and its own hash', async () => {
    const accounts = [{ id: 'a-base', provider: 'base', walletAddress: ME }, { id: 'a-sol', provider: 'solana', walletAddress: SOL }];
    const half = txn(8, { key: 'solana:idp:8', provider: 'solana', hash: 'solsig', isHidden: true, valued: false, addedAt: '2026-12-16T11:00:00.000Z', transfers: [xfer({ fromAccountId: 'a-sol', amount: '5', fiatAmountCents: 500 })] });
    const merged = txn(9, {
      transfers: [xfer({ fromAccountId: 'a-sol', amount: '5', fiatAmountCents: 500 }), xfer({ direction: 'received', toAccountId: 'a-base', amount: '4.94', fiatAmountCents: 500 })],
      mergedFrom: [{ id: 't8', provider: 'solana', hash: 'solsig' }],
    });
    const solana = { network: 'solana', address: SOL };
    awakenWithBase({ accounts, history: [half, txn(10, {})] });
    const before = await walletProvider.sync(solana, null, CONTEXT);
    expect(JSON.parse(before.cursor!).awaken).toBe('c10');
    expect(before.transactions).toEqual([]);
    expect(before.crypto!.transactions).toMatchObject([{ awakenKey: 'solana:idp:8', excluded: true, rows: [] }]);

    awakenWithBase({ accounts, history: [half, txn(10, {}), merged] });
    const onBase = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(onBase.transactions.map((t) => [t.transaction.description, t.transaction.amount, t.transaction.txHash])).toEqual([['Received 4.94 USDC', 500, '0xhash9']]);

    // Base brought it in first; with no version held for it, the Solana wallet reads it again and adds its side
    const cursor = JSON.stringify({ ...JSON.parse(before.cursor!), awaken: 'c9' });
    const known = new Map([['solana:idp:8', 'v1'], ['base:idp:10', 'v1'], ['base:idp:9', '']]);
    const side = await walletProvider.sync(solana, cursor, { ...CONTEXT, cryptoVersions: async () => known, recalculated: true });
    expect(side.transactions).toMatchObject([
      { accountExternalId: `solana:${SOL}`, transaction: { externalId: 'solana:0xhash9', description: 'Sent 5 USDC', amount: -500, network: 'solana', txHash: 'solsig' } },
    ]);
    // told of no other hash, it gives none rather than Base's
    awakenWithBase({ accounts, history: [{ ...merged, mergedFrom: undefined }] });
    expect((await walletProvider.sync(solana, null, CONTEXT)).transactions[0]!.transaction.txHash).toBeNull();
  });

  it('starts a wallet read before Awaken from the beginning, with the keys its rows already have', async () => {
    awakenWithBase();
    const before = JSON.stringify({ v: 1, block: 123, tokens: {} });
    const result = await walletProvider.sync({ network: 'base', address: ME }, before, CONTEXT);
    // the same `<chain>:<hash>` as the rows read from Etherscan, so Ducat keeps the ones it has
    expect(result.transactions[0]!.transaction.externalId).toBe('base:0xhash1');
  });

  it('passes on what Awaken says is wrong, without the secret', async () => {
    stubAwaken((c) => (c.path.endsWith('/user') ? { status: 403, body: { message: 'Full API access is not enabled for this partner.' } } : undefined));
    const failed = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT).catch((e: Error) => e);
    expect(String(failed)).toMatch(/Full API access is not enabled/);
    expect(String(failed)).not.toContain('psk_fixture_secret');
  });
});

describe('balances between syncs', () => {
  it('reads every wallet the company has at Awaken in one call, only the ones a sync has found', async () => {
    const calls = awakenWithBase();
    const synced = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    calls.length = 0;
    const balances = await walletProvider.balances!({ network: 'base', address: ME }, synced.cursor!, CONTEXT);
    expect(balances).toEqual([expect.objectContaining({ externalId: `base:${ME}`, balance: 280_000 })]);
    expect(calls.map((c) => c.path)).toEqual([`/api/users/${REF}/holdings`]);
    expect(await walletProvider.balances!({ network: 'base', address: ME }, null, CONTEXT)).toEqual([]);
  });

  it('keeps a balance Awaken could not read as unknown, never zero', async () => {
    awakenWithBase();
    const synced = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    const unreadable = {
      currency: 'USD',
      accounts: [{ accountId: 'a-base', balanceStatus: 'unavailable', unavailableReason: 'provider_error', totalFiatAmountCents: null, holdings: null }],
    };
    awakenWithBase({ holdings: unreadable });
    // the hourly read leaves it out, so the balance it had stays
    expect(await walletProvider.balances!({ network: 'base', address: ME }, synced.cursor!, CONTEXT)).toEqual([]);
    // and a sync says it does not know
    const again = await walletProvider.sync({ network: 'base', address: ME }, synced.cursor!, CONTEXT);
    expect(again.accounts[0]).toMatchObject({ externalId: `base:${ME}`, balance: null, holdings: null });
  });
});

describe('a portfolio', () => {
  it('reads an EVM address on every EVM chain and a Solana address on Solana, and holds only the chains used', async () => {
    const calls = awakenWithBase({ accounts: [{ id: 'a-base', provider: 'base', walletAddress: ME }] });
    const credentials = { addresses: `${ME}\n${SOL}` };
    const result = await walletProvider.sync(credentials, null, CONTEXT);
    const added = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/accounts')).map((c) => c.body.wallets[0].chain);
    expect(added).toEqual(['ethereum', 'arbitrum', 'polygon', 'bsc', 'optimism', 'hyper_evm', 'avalanche', 'tempo', 'solana']);
    // only Base has history or money; the rest wait until they do
    expect(result.accounts.map((a) => a.externalId)).toEqual([`base:${ME}`]);
  });

  it('refuses what is not an address', async () => {
    awakenWithBase();
    await expect(walletProvider.connect({ addresses: `${ME} hello` }, CONTEXT)).rejects.toThrow(/hello is not an address/);
  });
});

describe("Awaken's ledger for the books", () => {
  it('hands over what moved, the lines Awaken booked and its chart, each line tied to the wallet', async () => {
    awakenWithBase();
    const result = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    expect(result.crypto!.ledgerAccounts.map((a) => a.awakenId)).toEqual(['l-eth', 'l-usdc', 'l-sales', 'l-cogs']);
    const swap = result.crypto!.transactions.find((t) => t.awakenKey === 'base:idp:2')!;
    expect(swap).toMatchObject({ chain: 'base', txHash: '0xhash2', ledgerVersion: 'v1', rows: [{ accountExternalId: `base:${ME}`, externalId: 'base:0xhash2' }] });
    expect(swap.lines).toEqual([
      expect.objectContaining({ awakenLedgerAccountId: 'l-eth', wallet: `base:${ME}`, debit: 9_990, credit: 0 }),
      expect.objectContaining({ awakenLedgerAccountId: 'l-sales', credit: 9_990 }),
      expect.objectContaining({ awakenLedgerAccountId: 'l-cogs', debit: 10_000 }),
      expect.objectContaining({ awakenLedgerAccountId: 'l-usdc', credit: 10_000 }),
    ]);
    expect(swap.transfers[0]).toMatchObject({ kind: 'transfer', fromWallet: `base:${ME}`, assetSymbol: 'USDC', value: 10_000, gain: 0 });
    // the transfer to the company's Ethereum wallet names it, whichever connection holds it
    expect(result.crypto!.transactions.find((t) => t.awakenKey === 'base:idp:4')!.transfers[0]).toMatchObject({ toWallet: `ethereum:${OTHER}` });
    // spam never becomes a row; it is kept, excluded, so the daily check knows it
    expect(result.transactions.some((r) => r.transaction.externalId.includes('hash5'))).toBe(false);
    expect(result.crypto!.transactions.find((t) => t.awakenKey === 'base:idp:5')).toMatchObject({ excluded: true, rows: [] });
  });

  it('once a day finds what Awaken recalculated or removed, and reads just those again', async () => {
    awakenWithBase();
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    // a day later Awaken has recalculated the swap (its cost moved) and removed the income
    vi.setSystemTime(NOW + 24 * 3_600_000);
    const recalculated = HISTORY.filter((t: any) => t.id !== 't3').map((t: any) =>
      t.id === 't2' ? { ...t, ledgerVersion: 'v2', entries: [entry('debit', 'l-eth', 9_990), entry('credit', 'l-sales', 9_990), entry('debit', 'l-cogs', 9_000), entry('credit', 'l-usdc', 9_000)] } : t,
    );
    const calls = awakenWithBase({ versions: recalculated });
    const known = new Map(HISTORY.map((t: any) => [t.key, t.ledgerVersion ?? 'v1']));
    const next = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    // Awaken's whole list is compared here; only the swap is read again, and the missing income is asked about
    expect(calls.filter((c) => c.path.endsWith('/ledger_versions'))).toHaveLength(1);
    const compared = calls.filter((c) => c.path.endsWith('/ledger_sync'));
    expect(compared).toHaveLength(1);
    expect(compared[0]!.body.transactions).toEqual([{ key: 'base:idp:2', version: '' }, { key: 'base:idp:3', version: 'v1' }]);
    const swap = next.crypto!.transactions.find((t) => t.awakenKey === 'base:idp:2')!;
    expect(swap.ledgerVersion).toBe('v2');
    expect(swap.lines.find((l) => l.awakenLedgerAccountId === 'l-cogs')!.debit).toBe(9_000);
    expect(next.crypto!.removedKeys).toEqual(['base:idp:3']);
    // not again the same day
    calls.length = 0;
    await walletProvider.sync({ network: 'base', address: ME }, next.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    expect(calls.some((c) => c.path.endsWith('/ledger_sync'))).toBe(false);
  });

  it('finds a transaction imported behind the paging cursor, with its rows, and leaves other chains alone', async () => {
    awakenWithBase();
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    vi.setSystemTime(NOW + 24 * 3_600_000);
    // a re-import brought in an older Base transaction the cursor has passed, and one on Solana (another connection's)
    const backfilled = { ...(HISTORY as any[])[0], id: 't-old', key: 'base:idp:old', hash: '0xold', timestamp: '2025-01-01T00:00:00.000Z' };
    const elsewhere = { ...(HISTORY as any[])[0], id: 't-sol', key: 'solana:idp:sol', hash: 'solsig' };
    const now = [...HISTORY, backfilled, elsewhere];
    const calls = awakenWithBase({ history: HISTORY, versions: now });
    const known = new Map(HISTORY.map((t: any) => [t.key, t.ledgerVersion ?? 'v1']));
    const next = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    expect(calls.find((c) => c.path.endsWith('/ledger_sync'))!.body.transactions).toEqual([{ key: 'base:idp:old', version: '' }]);
    expect(next.crypto!.transactions.map((t) => t.awakenKey)).toContain('base:idp:old');
    expect(next.transactions.some((r) => r.transaction.externalId === 'base:0xold')).toBe(true);
    expect(next.crypto!.removedKeys).toEqual([]);
  });

  it('removes nothing that Awaken still has, though its list missed it', async () => {
    awakenWithBase();
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    vi.setSystemTime(NOW + 24 * 3_600_000);
    // re-imported while the pages were read: the swap is on none of them, but Awaken has it
    const calls = awakenWithBase({ listed: HISTORY.filter((t: any) => t.id !== 't2') });
    const known = new Map(HISTORY.map((t: any) => [t.key, t.ledgerVersion ?? 'v1']));
    const next = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    expect(calls.find((c) => c.path.endsWith('/ledger_sync'))!.body.transactions).toEqual([{ key: 'base:idp:2', version: 'v1' }]);
    expect(next.crypto!.removedKeys).toEqual([]);
  });

  it('Sync ledger reads every transaction again, 200 to a call, whatever its version, and asks Awaken to read the wallets', async () => {
    const history = Array.from({ length: 450 }, (_, n) => ({ ...(HISTORY as any[])[1], id: `t${n}`, key: `base:idp:${n}`, ledgerVersion: 'v1' }));
    awakenWithBase({ history });
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    const calls = awakenWithBase({ history });
    const known = new Map(history.map((t) => [t.key, 'v1']));
    const again = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, cryptoVersions: async () => known, resyncLedger: true });
    const batches = calls.filter((c) => c.path.endsWith('/ledger_sync')).map((c) => c.body.transactions);
    expect(batches.map((b) => b.length)).toEqual([200, 200, 50]);
    expect(batches.flat().every((b: { version: string }) => b.version === '')).toBe(true);
    expect(again.crypto!.refresh).toBe(true);
    expect(new Set(again.crypto!.transactions.map((t) => t.awakenKey)).size).toBe(450);
    expect(calls.some((c) => c.path.endsWith('/account_syncs'))).toBe(true);
  });
});

describe('linking two transactions', () => {
  const LINKS = `/api/users/${REF}/transaction_links`;
  /** Awaken with the history above, answering its link endpoints with `reply`. */
  let importing = 'synced';
  const withLinks = (reply: Handler): Call[] => {
    awakenWithBase();
    const base = globalThis.fetch;
    const calls = stubAwaken((c) => (c.path.startsWith(LINKS) || c.path.endsWith('/active-recalculate-job') ? reply(c) : c.path.endsWith('/account_syncs') ? { body: { accounts: [{ account_id: 'a-base', account_status: importing }] } } : undefined));
    const links = globalThis.fetch;
    vi.stubGlobal('fetch', (input: unknown, init: never) =>
      (/transaction_links|active-recalculate-job|account_syncs/.test(String(input)) ? links : base)(input as never, init));
    return calls;
  };

  it('links by the ids Awaken has now, and takes a link apart', async () => {
    const calls = withLinks((c) => (c.method === 'POST' ? { status: 201, body: { link: { id: 'bdg_1', type: 'bridge' }, jobId: 'j' } } : { body: { transactionIds: ['t1', 't2'], jobId: 'j' } }));
    expect(await walletProvider.link!({ type: 'bridge', keys: ['base:idp:2', 'base:idp:1'] }, CONTEXT)).toEqual({ id: 'bdg_1', type: 'bridge' });
    expect(calls[0]).toMatchObject({ method: 'POST', body: { type: 'bridge', transactionIds: ['t2', 't1'] } });
    await walletProvider.unlink!('base:idp:1', CONTEXT);
    expect(calls[1]).toMatchObject({ method: 'DELETE', path: `${LINKS}/t1` });
    await expect(walletProvider.unlink!('base:idp:99', CONTEXT)).rejects.toThrow('no longer on record');
  });

  it('says why a link is refused in plain words, and that an older Awaken cannot link', async () => {
    const link = () => walletProvider.link!({ type: 'bridge', keys: ['base:idp:2', 'base:idp:1'] }, CONTEXT);
    withLinks(() => ({ status: 400, body: { message: 'Both selected transactions send funds out of your accounts.' } }));
    await expect(link()).rejects.toThrow(/^Both selected transactions send funds out of your accounts\.$/);
    withLinks(() => undefined);
    await expect(link()).rejects.toThrow('not available yet');
  });

  it('knows whether a recalculation is running, and then looks at the ledger before the daily check', async () => {
    withLinks(() => ({ body: { status: 'in_progress' } }));
    expect(await walletProvider.recalculating!(CONTEXT)).toBe(true);
    withLinks(() => ({ body: null }));
    expect(await walletProvider.recalculating!(CONTEXT)).toBe(false);
    // nothing recalculates yet, but a wallet is still being read
    importing = 'syncing';
    expect(await walletProvider.recalculating!(CONTEXT)).toBe(true);
    importing = 'synced';

    awakenWithBase();
    const known = new Map(HISTORY.map((t: any) => [t.key, t.ledgerVersion ?? 'v1']));
    const first = await walletProvider.sync({ network: 'base', address: ME }, null, CONTEXT);
    const second = await walletProvider.sync({ network: 'base', address: ME }, first.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    const looked = (calls: Call[]) => calls.some((c) => c.path.endsWith('/ledger_versions'));
    let calls = awakenWithBase();
    await walletProvider.sync({ network: 'base', address: ME }, second.cursor!, { ...CONTEXT, cryptoVersions: async () => known });
    expect(looked(calls)).toBe(false);
    calls = awakenWithBase();
    await walletProvider.sync({ network: 'base', address: ME }, second.cursor!, { ...CONTEXT, cryptoVersions: async () => known, recalculated: true });
    expect(looked(calls)).toBe(true);
  });
});
