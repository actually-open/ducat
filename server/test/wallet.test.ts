import type { IncomingTransaction } from '@florin/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerInfo } from '../src/providers';
import { forgetPrices, walletProvider } from '../src/providers/wallet';

/**
 * No network: Etherscan, DeBank, Helius, Solscan and CoinGecko are stood in for by answers shaped like their documented
 * responses. These show how a wallet's history turns into rows; they cannot show the services answer so.
 */

const ME = '0x1111111111111111111111111111111111111111';
const VENDOR = '0x2222222222222222222222222222222222222222';
const ROUTER = '0x3333333333333333333333333333333333333333';
const USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const SPAM = '0x9999999999999999999999999999999999999999';
const DAY = 1_765_000_000; // seconds, 2025-12-06
const ETH_PRICE = 3000;

interface Call {
  url: URL;
  headers: Headers;
}

function stubFetch(handler: (url: URL) => { status?: number; body: unknown }): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init: { headers?: Record<string, string> } = {}) => {
      const url = new URL(String(input));
      calls.push({ url, headers: new Headers(init.headers) });
      const reply = handler(url);
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

const tx = (over: Record<string, string>) => ({ blockNumber: '100', timeStamp: String(DAY), hash: '0xaaa', from: ME, to: VENDOR, value: '0', isError: '0', gasUsed: '21000', gasPrice: '1000000000', ...over });

/** What baseWallet holds, the most valuable first: the spam token has no price, so it is not listed. */
const BASE_HOLDINGS = [
  { token: 'native', symbol: 'ETH', amount: 0.6, value: 180_000 },
  { token: USDC_BASE, symbol: 'USDC', amount: 1000, value: 100_000 },
];

/** A Base wallet that paid a vendor in USDC, received ETH, swapped USDC for ETH, and was sent a spam token. */
function baseWallet(url: URL) {
  if (url.hostname === 'api.etherscan.io') {
    const action = url.searchParams.get('action');
    // holds 0.6 ETH and 1,000 USDC today
    if (action === 'balance') return { body: { status: '1', message: 'OK', result: String(6n * 10n ** 17n) } };
    if (action === 'tokenbalance') {
      return { body: { status: '1', message: 'OK', result: url.searchParams.get('contractaddress') === USDC_BASE ? '1000000000' : '5000000000000000000000' } };
    }
    if (action === 'txlist') {
      return {
        body: {
          status: '1',
          message: 'OK',
          result: [
            // the USDC payment: a contract call from the wallet, so the wallet paid gas
            tx({ hash: '0xpay', to: USDC_BASE, blockNumber: '100' }),
            // 0.5 ETH in from someone else
            tx({ hash: '0xin', from: VENDOR, to: ME, value: String(5n * 10n ** 17n), blockNumber: '101', timeStamp: String(DAY + 60) }),
            // the swap, sent by the wallet
            tx({ hash: '0xswap', to: ROUTER, blockNumber: '102', timeStamp: String(DAY + 120), gasUsed: '200000', gasPrice: '50000000000' }),
            // a failed send: no money moved, but the gas was spent
            tx({ hash: '0xfail', to: VENDOR, value: String(10n ** 18n), isError: '1', blockNumber: '103', timeStamp: String(DAY + 180), gasUsed: '200000', gasPrice: '50000000000' }),
          ],
        },
      };
    }
    if (action === 'txlistinternal') {
      // the swap's ETH comes back to the wallet from the router
      return { body: { status: '1', message: 'OK', result: [{ blockNumber: '102', timeStamp: String(DAY + 120), hash: '0xswap', from: ROUTER, to: ME, value: String(10n ** 17n), isError: '0', traceId: '0_1' }] } };
    }
    return {
      body: {
        status: '1',
        message: 'OK',
        result: [
          { blockNumber: '100', timeStamp: String(DAY), hash: '0xpay', from: ME, to: VENDOR, value: '1250000000', contractAddress: USDC_BASE, tokenSymbol: 'USDC', tokenDecimal: '6', logIndex: '1' },
          { blockNumber: '102', timeStamp: String(DAY + 120), hash: '0xswap', from: ME, to: ROUTER, value: '301000000', contractAddress: USDC_BASE, tokenSymbol: 'USDC', tokenDecimal: '6', logIndex: '2' },
          { blockNumber: '104', timeStamp: String(DAY + 240), hash: '0xspam', from: SPAM, to: ME, value: '1000000000000000000000', contractAddress: SPAM, tokenSymbol: 'CLAIM-USDC.COM', tokenDecimal: '18', logIndex: '3' },
        ],
      },
    };
  }
  if (url.hostname === 'pro-api.coingecko.com') {
    if (url.pathname.endsWith('/simple/price')) return { body: { ethereum: { usd: ETH_PRICE } } };
    // CoinGecko prices no token here: the spam token is unknown, and USDC is never asked for
    if (url.pathname.includes('/simple/token_price/')) return { body: {} };
    if (url.pathname.endsWith('/coins/ethereum/market_chart/range')) return { body: { prices: [[(DAY - 3600) * 1000, ETH_PRICE]] } };
    // CoinGecko does not know the spam token
    return { status: 404, body: { error: 'coin not found' } };
  }
  throw new Error(`unexpected call to ${url}`);
}

const rows = (result: { transactions: { transaction: IncomingTransaction }[] }) => new Map(result.transactions.map((t) => [t.transaction.externalId, t.transaction]));

beforeEach(() => {
  forgetPrices();
  vi.stubEnv('ETHERSCAN_API_KEY', 'test-etherscan-key');
  vi.stubEnv('SOLSCAN_API_KEY', 'test-solscan-key');
  vi.stubEnv('COINGECKO_API_KEY', 'test-coingecko-key');
  // without these two the wallet is read the older way; the tests that use them set them
  vi.stubEnv('DEBANK_ACCESS_KEY', '');
  vi.stubEnv('HELIUS_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('connecting a wallet', () => {
  it('checks the network and the address, and keeps EVM addresses lowercased', async () => {
    const made = await walletProvider.connect({ network: 'base', address: ` ${ME.toUpperCase().replace('0X', '0x')} ` });
    expect(made).toEqual({ displayName: 'Base wallet 0x1111…1111', externalId: `base:${ME}`, credentials: { network: 'base', address: ME }, accounts: [`base:${ME}`] });
    await expect(walletProvider.connect({ network: 'base', address: 'not an address' })).rejects.toThrow(/not a Base address/);
    await expect(walletProvider.connect({ network: 'dogechain', address: ME })).rejects.toThrow(/Choose a network/);
    await expect(walletProvider.connect({ network: 'solana', address: ME })).rejects.toThrow(/not a Solana address/);
  });

  it('says which key a chain needs when the server has none', async () => {
    vi.stubEnv('ETHERSCAN_API_KEY', '');
    await expect(walletProvider.connect({ network: 'hyperevm', address: ME })).rejects.toThrow(/ETHERSCAN_API_KEY/);
    const info = providerInfo().find((p) => p.id === 'wallet')!;
    expect(info.networks!.map((n) => [n.id, n.available])).toEqual([
      ['ethereum', false],
      ['base', false],
      ['hyperevm', false],
      ['solana', true],
    ]);
    expect(info.available).toBe(true);
  });
});

describe('a Base wallet', () => {
  it('turns each transaction into its net dollar change, with the fee as a row of its own', async () => {
    const calls = stubFetch(baseWallet);
    const result = await walletProvider.sync({ network: 'base', address: ME }, null);
    const got = rows(result);

    // what it holds today: 0.6 ETH at $3,000 and 1,000 USDC; the spam token has no price and counts for nothing
    expect(result.accounts).toEqual([{ externalId: `base:${ME}`, name: 'Base wallet', mask: '1111', kind: 'wallet', currency: 'USD', balance: 280_000, holdings: BASE_HOLDINGS }]);
    // 1,250 USDC paid out, at a dollar each
    expect(got.get('base:0xpay')).toMatchObject({ amount: -125_000, description: 'Sent 1,250 USDC to 0x2222…2222', network: 'base', txHash: '0xpay', postedDate: '2025-12-06' });
    // 0.5 ETH in at $3,000
    expect(got.get('base:0xin')).toMatchObject({ amount: 150_000, description: 'Received 0.5 ETH from 0x2222…2222' });
    // 301 USDC out, 0.1 ETH ($300) back: the swap cost a dollar
    expect(got.get('base:0xswap')).toMatchObject({ amount: -100, description: 'Swapped 301 USDC for 0.1 ETH' });
    // gas: 200,000 × 50 gwei = 0.01 ETH = $30, paid on the swap and on the failed send
    expect(got.get('base:0xswap:fee')).toMatchObject({ amount: -3000, description: 'Base network fee: 0.01 ETH', merchantName: 'Base network fee' });
    expect(got.get('base:0xfail:fee')).toMatchObject({ amount: -3000 });
    // the failed send moved nothing
    expect(got.has('base:0xfail')).toBe(false);
    // 21,000 × 1 gwei = $0.063: six cents
    expect(got.get('base:0xpay:fee')).toMatchObject({ amount: -6 });
    // nobody sent the wallet the 0.5 ETH's fee
    expect(got.has('base:0xin:fee')).toBe(false);
    // the spam token has no price and is left out
    expect(got.has('base:0xspam')).toBe(false);
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, block: 104, tokens: { [USDC_BASE]: 6, [SPAM]: 18 }, symbols: expect.objectContaining({ [USDC_BASE]: 'USDC' }) });

    // the key went only where it had to; the stablecoin needed no price, and the unpriced token no balance call
    const etherscan = calls.filter((c) => c.url.hostname === 'api.etherscan.io');
    expect(etherscan.map((c) => c.url.searchParams.get('chainid'))).toEqual(['8453', '8453', '8453', '8453', '8453']);
    expect(etherscan.map((c) => c.url.searchParams.get('action'))).toEqual(['txlist', 'txlistinternal', 'tokentx', 'balance', 'tokenbalance']);
    expect(etherscan.at(-1)!.url.searchParams.get('contractaddress')).toBe(USDC_BASE);
    expect(etherscan.every((c) => c.url.searchParams.get('apikey') === 'test-etherscan-key')).toBe(true);
    const gecko = calls.filter((c) => c.url.hostname.includes('coingecko'));
    expect(gecko.every((c) => c.headers.get('x-cg-pro-api-key') === 'test-coingecko-key')).toBe(true);
    expect(gecko.some((c) => c.url.pathname.includes(USDC_BASE) || c.url.search.includes(USDC_BASE))).toBe(false);
  });

  it('takes what it holds from DeBank when there is a key, without what DeBank suspects', async () => {
    vi.stubEnv('DEBANK_ACCESS_KEY', 'test-debank-key');
    const calls = stubFetch((url) => {
      if (url.hostname !== 'pro-openapi.debank.com') return baseWallet(url);
      return {
        body: [
          { id: 'base', symbol: 'ETH', price: 3000, amount: 0.6 },
          { id: USDC_BASE, symbol: 'USDC', price: 0.9997, amount: 1000 },
          { id: SPAM, symbol: 'CLAIM-USDC.COM', price: 50, amount: 1000, is_suspicious: true },
          { id: ROUTER, symbol: 'DUST', price: 0, amount: 9 },
        ],
      };
    });
    const result = await walletProvider.sync({ network: 'base', address: ME }, null);
    expect(result.accounts[0]).toMatchObject({ balance: 280_000, holdings: BASE_HOLDINGS });
    const [debank] = calls.filter((c) => c.url.hostname === 'pro-openapi.debank.com');
    expect(Object.fromEntries(debank!.url.searchParams)).toEqual({ id: ME, chain_id: 'base', is_all: 'false' });
    expect(debank!.headers.get('AccessKey')).toBe('test-debank-key');
    expect(calls.some((c) => c.url.searchParams.get('action') === 'tokenbalance')).toBe(false);
  });

  it('falls back to Etherscan for what it holds when DeBank cannot say', async () => {
    vi.stubEnv('DEBANK_ACCESS_KEY', 'test-debank-key');
    stubFetch((url) => (url.hostname === 'pro-openapi.debank.com' ? { status: 403, body: { message: 'no units left' } } : baseWallet(url)));
    const result = await walletProvider.sync({ network: 'base', address: ME }, null);
    expect(result.accounts[0]).toMatchObject({ balance: 280_000, holdings: BASE_HOLDINGS });
  });

  it('starts the next sync at the last block it read', async () => {
    const calls = stubFetch(baseWallet);
    await walletProvider.sync({ network: 'base', address: ME }, JSON.stringify({ v: 1, block: 102, tokens: { [USDC_BASE]: 6 } }));
    const lists = calls.filter((c) => c.url.hostname === 'api.etherscan.io' && c.url.searchParams.get('startblock'));
    expect(lists).toHaveLength(3);
    expect(lists.every((c) => c.url.searchParams.get('startblock') === '102')).toBe(true);
  });

  it('learns which tokens a wallet synced before balances has held, once, from its whole token history', async () => {
    const calls = stubFetch(baseWallet);
    const result = await walletProvider.sync({ network: 'base', address: ME }, JSON.stringify({ v: 1, block: 105 }));
    const tokenLists = calls.filter((c) => c.url.searchParams.get('action') === 'tokentx').map((c) => c.url.searchParams.get('startblock'));
    expect(tokenLists).toEqual(['105', '0']);
    expect(JSON.parse(result.cursor!).tokens).toEqual({ [USDC_BASE]: 6, [SPAM]: 18 });
    expect(result.accounts[0]!.balance).toBe(280_000);
  });

  it('gives no balance when it cannot price the coin the wallet holds, rather than a wrong one', async () => {
    vi.stubEnv('COINGECKO_API_KEY', '');
    stubFetch(baseWallet);
    const result = await walletProvider.sync({ network: 'base', address: ME }, null);
    expect(result.accounts[0]!.balance).toBeNull();
    // the history still came in
    expect(result.transactions.length).toBeGreaterThan(0);
  });

  it('keeps only stablecoins when there is no price key', async () => {
    vi.stubEnv('COINGECKO_API_KEY', '');
    stubFetch(baseWallet);
    const got = rows(await walletProvider.sync({ network: 'base', address: ME }, null));
    expect(got.get('base:0xpay')).toMatchObject({ amount: -125_000 });
    // with no price for ETH, the swap is only its USDC leg, and there are no fees
    expect(got.get('base:0xswap')).toMatchObject({ amount: -30_100, description: 'Sent 301 USDC to 0x3333…3333' });
    expect(got.has('base:0xin')).toBe(false);
    expect([...got.keys()].some((k) => k.endsWith(':fee'))).toBe(false);
  });

  it('passes on what Etherscan says is wrong, without the key', async () => {
    stubFetch(() => ({ body: { status: '0', message: 'NOTOK', result: 'Invalid API Key (#err2)|test-etherscan-key' } }));
    const failed = walletProvider.sync({ network: 'ethereum', address: ME }, null);
    await expect(failed).rejects.toThrow(/Etherscan returned an error: Invalid API Key/);
    await expect(walletProvider.sync({ network: 'ethereum', address: ME }, null)).rejects.not.toThrow(/test-etherscan-key/);
  });

  it('reads a wallet with no history as empty', async () => {
    stubFetch(() => ({ body: { status: '0', message: 'No transactions found', result: [] } }));
    const result = await walletProvider.sync({ network: 'hyperevm', address: ME }, null);
    expect(result.transactions).toEqual([]);
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, block: 0, tokens: {}, symbols: {} });
    // Etherscan gave no balance either: the account says nothing rather than zero
    expect(result.accounts[0]!.balance).toBeNull();
  });
});

describe('a Solana wallet', () => {
  const SOL = 'So11111111111111111111111111111111111111111';
  const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const WALLET = '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2';
  const OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';

  it('uses the dollar value Solscan gives, and a dollar for stablecoins, and stops at the last sync', async () => {
    const calls = stubFetch((url) => {
      if (url.hostname === 'pro-api.solscan.io' && url.pathname.endsWith('/account/portfolio')) return solanaPortfolio();
      if (url.hostname === 'pro-api.solscan.io') {
        return {
          body: {
            success: true,
            data: [
              { trans_id: 'sigNew', block_time: DAY + 500, from_address: WALLET, to_address: OTHER, token_address: USDC, token_decimals: 6, amount: 40_000_000, flow: 'out', value: null },
              { trans_id: 'sigSol', block_time: DAY + 400, from_address: OTHER, to_address: WALLET, token_address: SOL, token_decimals: 9, amount: 2_000_000_000, flow: 'in', value: 360.5 },
              { trans_id: 'sigOld', block_time: DAY - 10, from_address: OTHER, to_address: WALLET, token_address: USDC, token_decimals: 6, amount: 5_000_000, flow: 'in' },
            ],
            metadata: { tokens: { [USDC]: { token_symbol: 'USDC' } } },
          },
        };
      }
      throw new Error(`unexpected call to ${url}`);
    });
    const result = await walletProvider.sync({ network: 'solana', address: WALLET }, JSON.stringify({ v: 1, time: DAY }));
    const got = rows(result);
    expect(got.get('solana:sigNew')).toMatchObject({ amount: -4000, description: 'Sent 40 USDC to 9WzDXw…AWWM', network: 'solana', txHash: 'sigNew' });
    expect(got.get('solana:sigSol')).toMatchObject({ amount: 36_050, description: 'Received 2 SOL from 9WzDXw…AWWM' });
    // older than the last sync: already read
    expect(got.has('solana:sigOld')).toBe(false);
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, time: DAY + 500 });
    expect(calls[0]!.headers.get('token')).toBe('test-solscan-key');
    expect(calls[0]!.url.searchParams.get('token')).toBeNull();
    // every value was known: no price lookups
    expect(calls.some((c) => c.url.hostname.includes('coingecko'))).toBe(false);
    // 2 SOL worth $360, and 100 USDC at a dollar (not Solscan's $99.98); the unpriced token counts for nothing
    expect(result.accounts[0]!.balance).toBe(46_000);
    expect(result.accounts[0]!.holdings).toEqual([
      { token: 'native', symbol: 'SOL', amount: 2, value: 36_000 },
      { token: USDC, symbol: 'USDC', amount: 100, value: 10_000 },
    ]);
    const portfolio = calls.find((c) => c.url.pathname.endsWith('/account/portfolio'))!;
    expect(portfolio.url.searchParams.get('address')).toBe(WALLET);
    expect(portfolio.headers.get('token')).toBe('test-solscan-key');
  });

  it('reads history from Helius when there is a key', async () => {
    vi.stubEnv('HELIUS_API_KEY', 'test-helius-key');
    const WSOL = 'So11111111111111111111111111111111111111112';
    const MEME = 'MemeMint111111111111111111111111111111111111';
    const token = (userAccount: string, mint: string, tokenAmount: string, decimals = 6) => ({ account: `${mint}-ata`, nativeBalanceChange: 0, tokenBalanceChanges: [{ userAccount, mint, rawTokenAmount: { tokenAmount, decimals } }] });
    const history = [
      // 40 USDC paid out; the wallet also paid 5,000 lamports for the transaction, which is not the payment
      { signature: 'sigPay', timestamp: DAY + 500, fee: 5000, feePayer: WALLET, transactionError: null, nativeTransfers: [], tokenTransfers: [{ fromUserAccount: WALLET, toUserAccount: OTHER, mint: USDC }], accountData: [{ account: WALLET, nativeBalanceChange: -5000 }, token(WALLET, USDC, '-40000000'), token(OTHER, USDC, '40000000')] },
      // 100 USDC swapped for SOL that came back partly wrapped
      { signature: 'sigSwap', timestamp: DAY + 400, fee: 5000, feePayer: WALLET, transactionError: null, accountData: [{ account: WALLET, nativeBalanceChange: 499_995_000 }, token(WALLET, USDC, '-100000000'), token(WALLET, WSOL, '50000000', 9)] },
      // failed: nothing moved
      { signature: 'sigFail', timestamp: DAY + 300, fee: 5000, feePayer: WALLET, transactionError: { InstructionError: [0, 'x'] }, accountData: [{ account: WALLET, nativeBalanceChange: -5000 }] },
      // spam nobody prices
      { signature: 'sigSpam', timestamp: DAY + 200, fee: 5000, feePayer: OTHER, transactionError: null, accountData: [token(WALLET, MEME, '999000000')] },
      // already read by the last sync
      { signature: 'sigOld', timestamp: DAY - 10, fee: 5000, feePayer: OTHER, transactionError: null, accountData: [token(WALLET, USDC, '5000000')] },
    ];
    const calls = stubFetch((url) => {
      if (url.hostname === 'api.helius.xyz') return { body: history };
      // no names for the mints, and no balance: the history comes in all the same
      if (url.hostname === 'mainnet.helius-rpc.com') return { body: { error: { message: 'busy' } } };
      if (url.pathname.endsWith('/coins/solana/market_chart/range')) return { body: { prices: [[DAY * 1000, 180]] } };
      return { status: 404, body: {} };
    });
    const result = await walletProvider.sync({ network: 'solana', address: WALLET }, JSON.stringify({ v: 1, time: DAY }));
    const got = rows(result);
    expect(got.get('solana:sigPay')).toMatchObject({ amount: -4000, description: 'Sent 40 USDC to 9WzDXw…AWWM' });
    // 0.5 SOL and 0.05 wrapped, with the fee left out: $99 in for $100 out
    expect(got.get('solana:sigSwap')).toMatchObject({ amount: -100, description: 'Swapped 100 USDC for 0.55 SOL' });
    expect([...got.keys()].sort()).toEqual(['solana:sigPay', 'solana:sigSwap']);
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, time: DAY + 500 });
    const first = calls.find((c) => c.url.hostname === 'api.helius.xyz')!;
    expect(first.url.pathname).toBe(`/v0/addresses/${WALLET}/transactions`);
    expect(first.url.searchParams.get('token-accounts')).toBe('balanceChanged');
    expect(calls.some((c) => c.url.hostname.includes('solscan'))).toBe(false);
  });

  it('adds up what a Solana wallet holds from Helius, a stablecoin at a dollar', async () => {
    vi.stubEnv('HELIUS_API_KEY', 'test-helius-key');
    vi.stubEnv('SOLSCAN_API_KEY', '');
    stubFetch((url) => {
      if (url.hostname === 'api.helius.xyz') return { body: [] };
      return {
        body: {
          result: {
            nativeBalance: { lamports: 2_000_000_000, price_per_sol: 180 },
            items: [
              { id: USDC, token_info: { symbol: 'USDC', balance: 100_000_000, decimals: 6, price_info: { price_per_token: 0.9998 } } },
              { id: 'SpamMint1111111111111111111111111111111111', token_info: { balance: 1_000_000, decimals: 0 } },
            ],
          },
        },
      };
    });
    const result = await walletProvider.sync({ network: 'solana', address: WALLET }, null);
    expect(result.accounts[0]).toMatchObject({
      balance: 46_000,
      holdings: [
        { token: 'native', symbol: 'SOL', amount: 2, value: 36_000 },
        { token: USDC, symbol: 'USDC', amount: 100, value: 10_000 },
      ],
    });
  });

  function solanaPortfolio() {
    return {
      body: {
        success: true,
        data: {
          total_value: 999_999,
          native_balance: { amount: 2_000_000_000, balance: 2, token_price: 180, token_value: 360, value: 360 },
          tokens: [
            { token_address: USDC, amount: 100_000_000, token_decimals: 6, balance: 100, token_price: 0.9998, value: 99.98 },
            { token_address: 'SpamMint1111111111111111111111111111111111', amount: 1_000_000, token_decimals: 0 },
          ],
        },
      },
    };
  }
});

describe('balances between syncs', () => {
  const SOL_WALLET = '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2';

  it('asks DeBank and Helius only for the wallets a sync has found, and never for history', async () => {
    vi.stubEnv('DEBANK_ACCESS_KEY', 'test-debank-key');
    vi.stubEnv('HELIUS_API_KEY', 'test-helius-key');
    const calls = stubFetch((url) => {
      if (url.hostname === 'pro-openapi.debank.com') return { body: [{ id: 'base', price: 3000, amount: 0.5, logo_url: 'https://static.debank.com/eth.png' }] };
      if (url.hostname === 'mainnet.helius-rpc.com') return { body: { result: { nativeBalance: { lamports: 1_000_000_000, price_per_sol: 180 }, items: [{ id: 'Jup', content: { files: [{ cdn_uri: 'https://cdn.helius-rpc.com/cdn-cgi/image//https://static.jup.ag/icon.png' }] }, token_info: { symbol: 'JUP', balance: 1, decimals: 0, price_info: { price_per_token: 1 } } }] } } };
      throw new Error(`unexpected call to ${url}`);
    });
    const cursor = JSON.stringify({ v: 1, wallets: { [`base:${ME}`]: { block: 5 }, [`solana:${SOL_WALLET}`]: { time: DAY } } });
    expect(await walletProvider.balances!({ addresses: `${ME}\n${SOL_WALLET}` }, cursor)).toEqual([
      { externalId: `base:${ME}`, balance: 150_000, holdings: [{ token: 'native', symbol: 'ETH', amount: 0.5, value: 150_000, logo: 'https://static.debank.com/eth.png' }] },
      { externalId: `solana:${SOL_WALLET}`, balance: 18_100, holdings: [
        { token: 'native', symbol: 'SOL', amount: 1, value: 18_000, logo: expect.stringMatching(/^https:\/\/cdn\.helius-rpc\.com\//) },
        { token: 'Jup', symbol: 'JUP', amount: 1, value: 100, logo: 'https://cdn.helius-rpc.com/cdn-cgi/image/width=96/https://static.jup.ag/icon.png' },
      ] },
    ]);
    expect(calls).toHaveLength(2);
  });

  it('leaves out a wallet that cannot be read, fails when none can, and waits for the daily sync without a key', async () => {
    vi.stubEnv('DEBANK_ACCESS_KEY', 'test-debank-key');
    let down = ['eth'];
    const calls = stubFetch((url) => (down.includes(url.searchParams.get('chain_id')!) ? { status: 401, body: {} } : { body: [] }));
    const cursor = JSON.stringify({ v: 1, wallets: { [`ethereum:${ME}`]: {}, [`base:${ME}`]: {} } });
    expect(await walletProvider.balances!({ addresses: ME }, cursor)).toEqual([{ externalId: `base:${ME}`, balance: 0, holdings: [] }]);
    down = ['eth', 'base'];
    await expect(walletProvider.balances!({ addresses: ME }, cursor)).rejects.toThrow(/DeBank/);
    calls.length = 0;
    vi.stubEnv('DEBANK_ACCESS_KEY', '');
    expect(await walletProvider.balances!({ network: 'base', address: ME }, null)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('shares prices between wallets for five minutes', async () => {
    const calls = stubFetch(baseWallet);
    const gecko = () => calls.filter((c) => c.url.hostname === 'pro-api.coingecko.com' && !c.url.pathname.includes(SPAM)).length;
    const first = await walletProvider.sync({ network: 'base', address: ME }, null);
    const asked = gecko();
    expect(asked).toBeGreaterThan(0);
    const second = await walletProvider.sync({ network: 'base', address: ME }, null);
    expect(second).toEqual(first);
    expect(gecko()).toBe(asked);
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ['Date'] });
    try {
      await walletProvider.sync({ network: 'base', address: ME }, null);
      expect(gecko()).toBe(asked * 2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a portfolio', () => {
  const SOL_WALLET = '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2';
  const USDC_SOL = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  it('takes addresses one a line, reads an EVM address on every EVM chain, and names the wallets it will hold', async () => {
    const made = await walletProvider.connect({ addresses: `${SOL_WALLET}\n ${ME.toUpperCase().replace('0X', '0x')}, ${ME}\n`, name: ' Treasury ' });
    expect(made.displayName).toBe('Treasury');
    expect(made.externalId).toMatch(/^portfolio:[0-9a-f]{24}$/);
    expect(made.credentials).toEqual({ addresses: [ME, SOL_WALLET].sort().join('\n') });
    expect(made.accounts).toEqual([`solana:${SOL_WALLET}`, `ethereum:${ME}`, `base:${ME}`, `hyperevm:${ME}`]);
    // the same addresses in another order are the same portfolio
    expect((await walletProvider.connect({ addresses: `${ME} ${SOL_WALLET}` })).externalId).toBe(made.externalId);
    expect((await walletProvider.connect({ addresses: ME })).displayName).toBe('Crypto portfolio (1 address)');

    await expect(walletProvider.connect({ addresses: `${ME}\nnot-an-address` })).rejects.toThrow(/not an address Ducat can read/);
    await expect(walletProvider.connect({ addresses: ' \n ' })).rejects.toThrow(/at least one/);
    vi.stubEnv('SOLSCAN_API_KEY', '');
    await expect(walletProvider.connect({ addresses: SOL_WALLET })).rejects.toThrow(/HELIUS_API_KEY/);
  });

  it('makes an account of each chain an address was used on, and carries on past a chain it cannot read', async () => {
    const calls = stubFetch((url) => {
      if (url.hostname === 'api.etherscan.io') {
        const chainId = url.searchParams.get('chainid');
        if (chainId === '8453') return baseWallet(url);
        // Hyperliquid is not in this key's plan; the address was never used on it anyway
        if (chainId === '999') return { body: { status: '0', message: 'NOTOK', result: 'Free API access is not supported for this chain' } };
        // Ethereum: never used
        const action = url.searchParams.get('action');
        if (action === 'balance') return { body: { status: '1', message: 'OK', result: '0' } };
        return { body: { status: '0', message: 'No transactions found', result: [] } };
      }
      if (url.hostname === 'pro-api.solscan.io' && url.pathname.endsWith('/account/portfolio')) {
        return { body: { success: true, data: { native_balance: { amount: 0, balance: 0, value: 0 }, tokens: [{ token_address: USDC_SOL, balance: 50, token_decimals: 6 }] } } };
      }
      if (url.hostname === 'pro-api.solscan.io') {
        return {
          body: {
            success: true,
            data: [{ trans_id: 'sigIn', block_time: DAY, from_address: ME, to_address: SOL_WALLET, token_address: USDC_SOL, token_decimals: 6, amount: 50_000_000, flow: 'in' }],
          },
        };
      }
      return baseWallet(url);
    });
    const { credentials } = await walletProvider.connect({ addresses: `${ME}\n${SOL_WALLET}` });
    const result = await walletProvider.sync(credentials!, null);

    expect(result.accounts.map((a) => [a.externalId, a.balance])).toEqual([
      [`base:${ME}`, 280_000],
      [`solana:${SOL_WALLET}`, 5_000],
    ]);
    const got = rows(result);
    expect(got.get('base:0xpay')).toMatchObject({ amount: -125_000 });
    expect(got.get('solana:sigIn')).toMatchObject({ amount: 5_000 });
    expect(result.transactions.find((t) => t.transaction.externalId === 'solana:sigIn')!.accountExternalId).toBe(`solana:${SOL_WALLET}`);
    // the chains it was never used on are not kept, so they are looked at again next time
    expect(Object.keys(JSON.parse(result.cursor!).wallets)).toEqual([`base:${ME}`, `solana:${SOL_WALLET}`]);
    expect(calls.some((c) => c.url.searchParams.get('chainid') === '1')).toBe(true);

    // the next sync goes on from each wallet's own position
    const next = stubFetch(baseWallet);
    await walletProvider.sync(credentials!, JSON.stringify({ v: 1, wallets: { [`base:${ME}`]: { block: 104, tokens: {} } } })).catch(() => null);
    const baseLists = next.filter((c) => c.url.searchParams.get('chainid') === '8453' && c.url.searchParams.get('startblock'));
    expect(baseLists.every((c) => c.url.searchParams.get('startblock') === '104')).toBe(true);
  });

  it('fails when a wallet it has read before cannot be read now', async () => {
    stubFetch((url) => {
      if (url.hostname === 'api.etherscan.io' && url.searchParams.get('chainid') === '8453') {
        return { body: { status: '0', message: 'NOTOK', result: 'Max rate limit reached' } };
      }
      return { body: { status: '0', message: 'No transactions found', result: [] } };
    });
    const cursor = JSON.stringify({ v: 1, wallets: { [`base:${ME}`]: { block: 104, tokens: {} } } });
    await expect(walletProvider.sync({ addresses: ME }, cursor)).rejects.toThrow(/limiting how often/);
  });
});
