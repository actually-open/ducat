import type { IncomingTransaction, Provider, SyncResult } from '@florin/core';
import { ProviderError, readCursor, requestJson } from './http';

/**
 * Wallets on chains: Ethereum, Base and HyperEVM through Etherscan's multichain API, Solana through
 * Solscan. A wallet is one account in the books, kept in dollars.
 *
 * Each on-chain transaction becomes one row: the net dollar change in the wallet. A payment of 1,000 USDC
 * is -$1,000.00; a swap of 100 USDC for ETH is the few cents it cost. The network fee the wallet paid is a
 * row of its own, so it can be booked as a fee. Stablecoins count at $1; every other token is valued at
 * its CoinGecko price on the day. A token with no price is left out, which also leaves out the spam tokens
 * people airdrop to wallets. Network fees on Solana are fractions of a cent and are left out too.
 *
 * Checked against the providers' documentation (2026-12):
 *   GET https://api.etherscan.io/v2/api ?chainid &module=account &action=txlist|txlistinternal|tokentx
 *       &address &startblock &endblock &page &offset &sort=asc &apikey
 *       -> { status: '1'|'0', message, result: [...] | 'error text' }. "No transactions found" is status 0 too.
 *       Rows: blockNumber, timeStamp (seconds), hash, from, to, value (base units), isError, gasUsed, gasPrice,
 *       and on tokentx contractAddress, tokenSymbol, tokenDecimal. page × offset may not pass 10,000.
 *   GET https://pro-api.solscan.io/v2.0/account/transfer ?address &page &page_size (≤100) &sort_by=block_time
 *       &sort_order=desc, header `token` -> { success, data: [{ trans_id, block_time, from_address, to_address,
 *       token_address, token_decimals, amount, flow: 'in'|'out', value? }], metadata: { tokens } }
 *   GET https://pro-api.coingecko.com/api/v3/coins/{id}/market_chart/range and
 *       /coins/{platform}/contract/{address}/market_chart/range ?vs_currency=usd &from &to (seconds)
 *       -> { prices: [[ms, usd], ...] }. A demo key uses api.coingecko.com and x-cg-demo-api-key instead.
 *
 * NOT verified against a live account (the keys here are placeholders): whether Solscan's `value` is
 * always present, and HyperEVM's chain id and stablecoin contracts on Etherscan.
 */

export interface WalletChain {
  id: 'ethereum' | 'base' | 'hyperevm' | 'solana';
  name: string;
  /** Which explorer API reads it. */
  via: 'etherscan' | 'solscan';
  /** Etherscan's chain id. */
  chainId?: number;
  /** The coin fees are paid in, and how CoinGecko knows it. */
  native: { symbol: string; decimals: number; coingecko: string };
  /** CoinGecko's name for the chain, to price its tokens by contract. */
  platform: string;
  /** Contracts (lowercased; Solana mints as they are) worth exactly one dollar. */
  stable: Record<string, string>;
}

export const WALLET_CHAINS: WalletChain[] = [
  {
    id: 'ethereum',
    name: 'Ethereum',
    via: 'etherscan',
    chainId: 1,
    native: { symbol: 'ETH', decimals: 18, coingecko: 'ethereum' },
    platform: 'ethereum',
    stable: {
      '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'USDC',
      '0xdac17f958d2ee523a2206206994597c13d831ec7': 'USDT',
      '0x6b175474e89094c44da98b954eedeac495271d0f': 'DAI',
      '0x6c3ea9036406852006290770bedfcaba0e23a0e8': 'PYUSD',
      '0xdc035d45d973e3ec169d2276ddab16f1e407384f': 'USDS',
    },
  },
  {
    id: 'base',
    name: 'Base',
    via: 'etherscan',
    chainId: 8453,
    native: { symbol: 'ETH', decimals: 18, coingecko: 'ethereum' },
    platform: 'base',
    stable: {
      '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'USDC',
      '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': 'USDbC',
      '0x50c5725949a6f0c72e6c4a641f24049a917db0cb': 'DAI',
      '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2': 'USDT',
    },
  },
  {
    id: 'hyperevm',
    name: 'Hyperliquid',
    via: 'etherscan',
    chainId: 999,
    native: { symbol: 'HYPE', decimals: 18, coingecko: 'hyperliquid' },
    platform: 'hyperevm',
    stable: {
      '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb': 'USDT0',
      '0xb88339cb7199b77e23db6e890353e22632ba630f': 'USDC',
    },
  },
  {
    id: 'solana',
    name: 'Solana',
    via: 'solscan',
    native: { symbol: 'SOL', decimals: 9, coingecko: 'solana' },
    platform: 'solana',
    stable: {
      EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
      Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
      '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
    },
  },
];

const SOL_NATIVE = new Set(['So11111111111111111111111111111111111111111', 'So11111111111111111111111111111111111111112']);
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The key a chain needs, read when it is needed so a key added to the environment works after a restart. */
const etherscanKey = (): string => process.env.ETHERSCAN_API_KEY?.trim() ?? '';
const solscanKey = (): string => process.env.SOLSCAN_API_KEY?.trim() ?? '';
const coingeckoKey = (): string => process.env.COINGECKO_API_KEY?.trim() ?? '';

/** Whether this server can read a chain, and what is missing when it cannot. */
export function chainReadiness(chain: WalletChain): { available: boolean; note?: string } {
  if (chain.via === 'etherscan' && !etherscanKey()) return { available: false, note: 'Needs ETHERSCAN_API_KEY on the server.' };
  if (chain.via === 'solscan' && !solscanKey()) return { available: false, note: 'Needs SOLSCAN_API_KEY on the server.' };
  return { available: true };
}

export function walletChain(id: string | undefined): WalletChain {
  const chain = WALLET_CHAINS.find((c) => c.id === id);
  if (!chain) throw new ProviderError('Choose a network: Ethereum, Base, Hyperliquid or Solana.');
  return chain;
}

/** The address as it will be kept: EVM addresses lowercased, Solana ones exactly as typed. */
export function walletAddress(chain: WalletChain, address: string | undefined): string {
  const value = address?.trim() ?? '';
  if (chain.via === 'etherscan') {
    if (!EVM_ADDRESS.test(value)) throw new ProviderError(`That is not a ${chain.name} address. It starts with 0x and has 40 more letters and digits.`);
    return value.toLowerCase();
  }
  if (!SOLANA_ADDRESS.test(value)) throw new ProviderError('That is not a Solana address.');
  return value;
}

const short = (address: string): string => (address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- what happened, before it is priced

/** One token moving in or out of the wallet. */
interface Leg {
  hash: string;
  time: number; // seconds
  /** 'native' for the chain's own coin, else the token's contract or mint. */
  token: string;
  symbol: string;
  /** Whole tokens; positive into the wallet. */
  amount: number;
  counterparty: string | null;
  /** A dollar value the explorer already gave, when it did. */
  usd?: number | null;
}

interface Fee {
  hash: string;
  time: number;
  /** In the native coin. */
  amount: number;
}

const units = (value: string, decimals: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n / 10 ** decimals : 0;
};

// ---------------------------------------------------------------- Etherscan

interface EtherscanReply<T> {
  status: string;
  message: string;
  result: T[] | string;
}

const ETHERSCAN_PAGE = 1000;
/** No more than this many pages a list a sync, so the first sync of a very busy wallet ends; the next one goes on. */
const ETHERSCAN_MAX_PAGES = 10;

/** One list, from a block on. `complete` is false when the page cap stopped it early: the next sync must go on from `lastBlock`. */
async function etherscanList<T extends { blockNumber: string }>(
  chain: WalletChain,
  action: string,
  address: string,
  fromBlock: number,
): Promise<{ rows: T[]; complete: boolean; lastBlock: number }> {
  const key = etherscanKey();
  const out: T[] = [];
  let start = fromBlock;
  let complete = false;
  for (let page = 0; page < ETHERSCAN_MAX_PAGES; page++) {
    const reply = await requestJson<EtherscanReply<T>>('Etherscan', 'https://api.etherscan.io/v2/api', {
      query: { chainid: chain.chainId, module: 'account', action, address, startblock: start, endblock: 99_999_999, page: 1, offset: ETHERSCAN_PAGE, sort: 'asc', apikey: key },
      secrets: [key],
    });
    if (reply.status !== '1') {
      if (/no transactions found/i.test(reply.message) || (Array.isArray(reply.result) && reply.result.length === 0)) {
        complete = true;
        break;
      }
      const detail = typeof reply.result === 'string' ? reply.result : reply.message;
      const safe = key ? detail.split(key).join('[hidden]') : detail;
      if (/rate limit/i.test(safe)) throw new ProviderError('Etherscan is limiting how often we can ask. Try again in a few minutes.', 429);
      throw new ProviderError(`Etherscan returned an error: ${safe.slice(0, 160)}`);
    }
    const rows = Array.isArray(reply.result) ? reply.result : [];
    for (const row of rows) out.push(row);
    if (rows.length < ETHERSCAN_PAGE) {
      complete = true;
      break;
    }
    // the next page starts at the last block seen; rows from it come again and are told apart below
    start = Number(rows[rows.length - 1]!.blockNumber);
    // the free tier allows a few calls a second
    await sleep(350);
  }
  const lastBlock = out.reduce((max, r) => Math.max(max, Number(r.blockNumber) || 0), fromBlock);
  return { rows: out, complete, lastBlock };
}

interface EtherscanTx {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string;
  value: string;
  isError?: string;
  gasUsed?: string;
  gasPrice?: string;
  traceId?: string;
  logIndex?: string;
  contractAddress?: string;
  tokenSymbol?: string;
  tokenDecimal?: string;
}

async function readEvm(chain: WalletChain, address: string, fromBlock: number): Promise<{ legs: Leg[]; fees: Fee[]; lastBlock: number }> {
  const lists = [
    await etherscanList<EtherscanTx>(chain, 'txlist', address, fromBlock),
    await etherscanList<EtherscanTx>(chain, 'txlistinternal', address, fromBlock),
    await etherscanList<EtherscanTx>(chain, 'tokentx', address, fromBlock),
  ];
  const [normal, internal, tokens] = lists.map((l) => l.rows) as [EtherscanTx[], EtherscanTx[], EtherscanTx[]];

  const legs: Leg[] = [];
  const fees: Fee[] = [];
  const seen = new Set<string>();
  const once = (key: string) => (seen.has(key) ? false : (seen.add(key), true));
  const direction = (row: EtherscanTx): number => {
    const from = row.from?.toLowerCase();
    const to = row.to?.toLowerCase();
    if (from === address && to === address) return 0;
    return to === address ? 1 : from === address ? -1 : 0;
  };

  for (const row of normal) {
    if (!once(`n:${row.hash}`)) continue;
    const time = Number(row.timeStamp);
    // whoever sends a transaction pays for it, even when it fails
    if (row.from?.toLowerCase() === address && row.gasUsed && row.gasPrice) {
      fees.push({ hash: row.hash, time, amount: units(String(BigInt(row.gasUsed) * BigInt(row.gasPrice)), chain.native.decimals) });
    }
    if (row.isError === '1') continue;
    const sign = direction(row);
    const amount = units(row.value, chain.native.decimals);
    if (sign && amount > 0) {
      legs.push({ hash: row.hash, time, token: 'native', symbol: chain.native.symbol, amount: sign * amount, counterparty: sign > 0 ? row.from : row.to });
    }
  }
  for (const row of internal) {
    if (row.isError === '1' || !once(`i:${row.hash}:${row.traceId ?? ''}:${row.from}:${row.to}:${row.value}`)) continue;
    const sign = direction(row);
    const amount = units(row.value, chain.native.decimals);
    if (sign && amount > 0) {
      legs.push({ hash: row.hash, time: Number(row.timeStamp), token: 'native', symbol: chain.native.symbol, amount: sign * amount, counterparty: sign > 0 ? row.from : row.to });
    }
  }
  for (const row of tokens) {
    if (!once(`t:${row.hash}:${row.logIndex ?? ''}:${row.contractAddress}:${row.from}:${row.to}:${row.value}`)) continue;
    const sign = direction(row);
    const amount = units(row.value, Number(row.tokenDecimal ?? 18));
    if (!sign || !(amount > 0) || !row.contractAddress) continue;
    legs.push({
      hash: row.hash,
      time: Number(row.timeStamp),
      token: row.contractAddress.toLowerCase(),
      symbol: (row.tokenSymbol ?? '').slice(0, 16) || 'token',
      amount: sign * amount,
      counterparty: sign > 0 ? row.from : row.to,
    });
  }
  // the next sync starts where the shortest unfinished list stopped, so nothing is skipped; rows read twice are told apart by their ids
  const unfinished = lists.filter((l) => !l.complete);
  const lastBlock = unfinished.length ? Math.min(...unfinished.map((l) => l.lastBlock)) : Math.max(...lists.map((l) => l.lastBlock));
  return { legs, fees, lastBlock };
}

// ---------------------------------------------------------------- Solscan

interface SolscanTransfer {
  trans_id: string;
  block_time: number;
  from_address: string;
  to_address: string;
  token_address: string;
  token_decimals: number;
  amount: number | string;
  flow: 'in' | 'out';
  value?: number | null;
}

interface SolscanReply {
  success: boolean;
  data: SolscanTransfer[];
  metadata?: { tokens?: Record<string, { token_symbol?: string }> };
  errors?: { message?: string };
}

const SOLSCAN_PAGE = 100;
const SOLSCAN_MAX_PAGES = 50;

async function readSolana(chain: WalletChain, address: string, sinceTime: number): Promise<{ legs: Leg[]; lastTime: number }> {
  const key = solscanKey();
  const legs: Leg[] = [];
  const seen = new Set<string>();
  let lastTime = sinceTime;
  // newest first, until we reach what the last sync already read
  for (let page = 1; page <= SOLSCAN_MAX_PAGES; page++) {
    const reply = await requestJson<SolscanReply>('Solscan', 'https://pro-api.solscan.io/v2.0/account/transfer', {
      query: { address, page, page_size: SOLSCAN_PAGE, sort_by: 'block_time', sort_order: 'desc', exclude_amount_zero: 'true' },
      headers: { token: key },
      secrets: [key],
    });
    if (!reply.success) throw new ProviderError(`Solscan returned an error: ${(reply.errors?.message ?? 'unknown').slice(0, 160)}`);
    const rows = reply.data ?? [];
    const symbols = reply.metadata?.tokens ?? {};
    let reachedOld = false;
    for (const row of rows) {
      if (row.block_time < sinceTime) {
        reachedOld = true;
        continue;
      }
      lastTime = Math.max(lastTime, row.block_time);
      const sign = row.flow === 'in' ? 1 : row.flow === 'out' ? -1 : 0;
      if (!sign || row.from_address === row.to_address) continue;
      const k = `${row.trans_id}:${row.token_address}:${row.from_address}:${row.to_address}:${row.amount}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const native = SOL_NATIVE.has(row.token_address);
      const amount = units(String(row.amount), Number(row.token_decimals ?? (native ? 9 : 0)));
      if (!(amount > 0)) continue;
      legs.push({
        hash: row.trans_id,
        time: row.block_time,
        token: native ? 'native' : row.token_address,
        symbol: native ? 'SOL' : (symbols[row.token_address]?.token_symbol ?? chain.stable[row.token_address] ?? 'token').slice(0, 16),
        amount: sign * amount,
        counterparty: sign > 0 ? row.from_address : row.to_address,
        usd: typeof row.value === 'number' && Number.isFinite(row.value) ? Math.abs(row.value) : null,
      });
    }
    if (reachedOld || rows.length < SOLSCAN_PAGE) break;
    await sleep(250);
  }
  return { legs, lastTime };
}

// ---------------------------------------------------------------- prices

/** Daily dollar prices for one token, from CoinGecko; empty when it has none or no key is set. */
async function priceHistory(path: string, from: number, to: number): Promise<[number, number][]> {
  const key = coingeckoKey();
  if (!key) return [];
  const range = { vs_currency: 'usd', from: from - 86_400, to: to + 86_400 };
  // a paid key and a demo key use different hosts; try the paid one first
  for (const [host, header] of [
    ['https://pro-api.coingecko.com/api/v3', 'x-cg-pro-api-key'],
    ['https://api.coingecko.com/api/v3', 'x-cg-demo-api-key'],
  ] as const) {
    try {
      const reply = await requestJson<{ prices?: [number, number][] }>('CoinGecko', `${host}${path}`, { query: range, headers: { [header]: key }, secrets: [key] });
      return Array.isArray(reply.prices) ? reply.prices : [];
    } catch (err) {
      const status = err instanceof ProviderError ? err.upstreamStatus : 0;
      // 404: CoinGecko does not know the token, which is the usual answer for spam
      if (status === 404) return [];
      if (status !== 400 && status !== 401 && status !== 403) return [];
    }
  }
  return [];
}

/** The price at a moment: the last one at or before it, else the first after. */
const priceAt = (prices: [number, number][], seconds: number): number | null => {
  if (prices.length === 0) return null;
  const ms = seconds * 1000;
  let best: number | null = null;
  for (const [t, p] of prices) {
    if (t <= ms) best = p;
    else return best ?? p;
  }
  return best;
};

async function pricer(chain: WalletChain, legs: Leg[], fees: Fee[]): Promise<(token: string, seconds: number) => number | null> {
  const needed = new Map<string, { from: number; to: number }>();
  const want = (token: string, time: number) => {
    if (chain.stable[token]) return;
    const r = needed.get(token);
    needed.set(token, { from: Math.min(r?.from ?? time, time), to: Math.max(r?.to ?? time, time) });
  };
  for (const leg of legs) if (leg.usd == null) want(leg.token, leg.time);
  for (const fee of fees) want('native', fee.time);

  const histories = new Map<string, [number, number][]>();
  for (const [token, { from, to }] of needed) {
    const path =
      token === 'native' ? `/coins/${chain.native.coingecko}/market_chart/range` : `/coins/${chain.platform}/contract/${encodeURIComponent(token)}/market_chart/range`;
    histories.set(token, await priceHistory(path, from, to));
  }
  return (token, seconds) => (chain.stable[token] ? 1 : priceAt(histories.get(token) ?? [], seconds));
}

// ---------------------------------------------------------------- legs to rows

const tokenAmount = (n: number): string => {
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return abs.toLocaleString('en-US', { maximumFractionDigits: digits });
};

/** What a person would say happened, from the legs of one transaction. */
function describe(legs: Leg[]): { description: string; counterparty: string | null } {
  const out = legs.filter((l) => l.amount < 0);
  const inn = legs.filter((l) => l.amount > 0);
  const list = (ls: Leg[]) => ls.map((l) => `${tokenAmount(l.amount)} ${l.symbol}`).join(' + ');
  if (out.length && inn.length) return { description: `Swapped ${list(out)} for ${list(inn)}`, counterparty: null };
  if (out.length) {
    const to = out[0]!.counterparty;
    return { description: `Sent ${list(out)}${to ? ` to ${short(to)}` : ''}`, counterparty: to };
  }
  const from = inn[0]?.counterparty ?? null;
  return { description: `Received ${list(inn)}${from ? ` from ${short(from)}` : ''}`, counterparty: from };
}

export function toRows(chain: WalletChain, legs: Leg[], fees: Fee[], price: (token: string, seconds: number) => number | null): IncomingTransaction[] {
  const byHash = new Map<string, Leg[]>();
  for (const leg of legs) byHash.set(leg.hash, [...(byHash.get(leg.hash) ?? []), leg]);
  const rows: IncomingTransaction[] = [];
  const at = (seconds: number) => new Date(seconds * 1000);

  for (const [hash, group] of byHash) {
    // a token with no price is left out: it cannot be put in dollars, and it is usually spam
    const priced = group
      .map((l) => ({ leg: l, usd: l.usd != null ? Math.sign(l.amount) * l.usd : (() => {
        const p = price(l.token, l.time);
        return p == null ? null : l.amount * p;
      })() }))
      .filter((p): p is { leg: Leg; usd: number } => p.usd != null);
    if (priced.length === 0) continue;
    const cents = Math.round(priced.reduce((sum, p) => sum + p.usd, 0) * 100);
    if (cents === 0) continue;
    const { description, counterparty } = describe(priced.map((p) => p.leg));
    const time = group[0]!.time;
    rows.push({
      externalId: `${chain.id}:${hash}`,
      postedDate: at(time).toISOString().slice(0, 10),
      occurredAt: at(time).toISOString(),
      amount: cents,
      currency: 'USD',
      description: description.slice(0, 300),
      merchantName: null,
      network: chain.id,
      txHash: hash,
      raw: {
        chain: chain.id,
        counterparty,
        legs: priced.map((p) => ({ token: p.leg.token, symbol: p.leg.symbol, amount: p.leg.amount, usd: Math.round(p.usd * 100) / 100 })),
      },
    });
  }
  for (const fee of fees) {
    const p = price('native', fee.time);
    if (p == null) continue;
    const cents = Math.round(fee.amount * p * 100);
    if (cents < 1) continue;
    rows.push({
      externalId: `${chain.id}:${fee.hash}:fee`,
      postedDate: at(fee.time).toISOString().slice(0, 10),
      occurredAt: at(fee.time).toISOString(),
      amount: -cents,
      currency: 'USD',
      description: `${chain.name} network fee: ${tokenAmount(fee.amount)} ${chain.native.symbol}`,
      merchantName: `${chain.name} network fee`,
      network: chain.id,
      txHash: fee.hash,
      raw: { chain: chain.id, fee: fee.amount, symbol: chain.native.symbol },
    });
  }
  return rows.sort((a, b) => (a.occurredAt! < b.occurredAt! ? -1 : 1));
}

// ---------------------------------------------------------------- the provider

interface Cursor {
  v: 1;
  block?: number;
  time?: number;
}

export const walletProvider: Provider = {
  id: 'wallet',
  async connect(credentials) {
    const chain = walletChain(credentials.network);
    const address = walletAddress(chain, credentials.address);
    const ready = chainReadiness(chain);
    if (!ready.available) throw new ProviderError(`${chain.name} wallets are not set up on this server. ${ready.note}`);
    return {
      displayName: `${chain.name} wallet ${short(address)}`,
      externalId: `${chain.id}:${address}`,
      credentials: { network: chain.id, address },
    };
  },
  async sync(credentials, cursor): Promise<SyncResult> {
    const chain = walletChain(credentials.network);
    const address = walletAddress(chain, credentials.address);
    const ready = chainReadiness(chain);
    if (!ready.available) throw new ProviderError(`${chain.name} wallets are not set up on this server. ${ready.note}`);
    const from = readCursor<Cursor>(cursor, 1);
    const accountId = `${chain.id}:${address}`;
    const account = { externalId: accountId, name: `${chain.name} wallet`, mask: address.slice(-4), kind: 'wallet' as const, currency: 'USD', balance: null };

    let legs: Leg[];
    let fees: Fee[] = [];
    let next: Cursor;
    if (chain.via === 'etherscan') {
      const read = await readEvm(chain, address, from?.block ?? 0);
      legs = read.legs;
      fees = read.fees;
      next = { v: 1, block: read.lastBlock };
    } else {
      const read = await readSolana(chain, address, from?.time ?? 0);
      legs = read.legs;
      next = { v: 1, time: read.lastTime };
    }
    const price = await pricer(chain, legs, fees);
    const rows = toRows(chain, legs, fees, price);
    return {
      accounts: [account],
      transactions: rows.map((transaction) => ({ accountExternalId: accountId, transaction })),
      cursor: JSON.stringify(next),
    };
  },
};
