import type { IncomingTransaction } from '@florin/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { providerInfo } from '../src/providers';
import { walletProvider } from '../src/providers/wallet';

/**
 * No network: Etherscan, Solscan and CoinGecko are stood in for by answers shaped like their documented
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

/** A Base wallet that paid a vendor in USDC, received ETH, swapped USDC for ETH, and was sent a spam token. */
function baseWallet(url: URL) {
  if (url.hostname === 'api.etherscan.io') {
    const action = url.searchParams.get('action');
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
    if (url.pathname.endsWith('/coins/ethereum/market_chart/range')) return { body: { prices: [[(DAY - 3600) * 1000, ETH_PRICE]] } };
    // CoinGecko does not know the spam token
    return { status: 404, body: { error: 'coin not found' } };
  }
  throw new Error(`unexpected call to ${url}`);
}

const rows = (result: { transactions: { transaction: IncomingTransaction }[] }) => new Map(result.transactions.map((t) => [t.transaction.externalId, t.transaction]));

beforeEach(() => {
  vi.stubEnv('ETHERSCAN_API_KEY', 'test-etherscan-key');
  vi.stubEnv('SOLSCAN_API_KEY', 'test-solscan-key');
  vi.stubEnv('COINGECKO_API_KEY', 'test-coingecko-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('connecting a wallet', () => {
  it('checks the network and the address, and keeps EVM addresses lowercased', async () => {
    const made = await walletProvider.connect({ network: 'base', address: ` ${ME.toUpperCase().replace('0X', '0x')} ` });
    expect(made).toEqual({ displayName: 'Base wallet 0x1111…1111', externalId: `base:${ME}`, credentials: { network: 'base', address: ME } });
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

    expect(result.accounts).toEqual([{ externalId: `base:${ME}`, name: 'Base wallet', mask: '1111', kind: 'wallet', currency: 'USD', balance: null }]);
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
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, block: 104 });

    // the key went only where it had to; the stablecoin needed no price
    const etherscan = calls.filter((c) => c.url.hostname === 'api.etherscan.io');
    expect(etherscan.map((c) => c.url.searchParams.get('chainid'))).toEqual(['8453', '8453', '8453']);
    expect(etherscan.every((c) => c.url.searchParams.get('apikey') === 'test-etherscan-key')).toBe(true);
    const gecko = calls.filter((c) => c.url.hostname.includes('coingecko'));
    expect(gecko.every((c) => c.headers.get('x-cg-pro-api-key') === 'test-coingecko-key')).toBe(true);
    expect(gecko.some((c) => c.url.pathname.includes(USDC_BASE))).toBe(false);
  });

  it('starts the next sync at the last block it read', async () => {
    const calls = stubFetch(baseWallet);
    await walletProvider.sync({ network: 'base', address: ME }, JSON.stringify({ v: 1, block: 102 }));
    expect(calls.filter((c) => c.url.hostname === 'api.etherscan.io').every((c) => c.url.searchParams.get('startblock') === '102')).toBe(true);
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
    expect(JSON.parse(result.cursor!)).toEqual({ v: 1, block: 0 });
  });
});

describe('a Solana wallet', () => {
  const SOL = 'So11111111111111111111111111111111111111111';
  const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const WALLET = '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2';
  const OTHER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';

  it('uses the dollar value Solscan gives, and a dollar for stablecoins, and stops at the last sync', async () => {
    const calls = stubFetch((url) => {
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
  });
});
