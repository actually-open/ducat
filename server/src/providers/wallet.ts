import { createHash } from 'node:crypto';
import type { Holding, IncomingTransaction, Provider, ReadBalance, SyncResult } from '@florin/core';
import { ProviderError, readCursor, requestJson } from './http';

/**
 * Wallets on chains. History comes from Etherscan's multichain API for Ethereum, Base and HyperEVM and from
 * Helius for Solana; what a wallet holds today comes from DeBank (EVM) and Helius (Solana). Without a DeBank
 * key the EVM balance is read from Etherscan token by token, and without a Helius key Solana is read from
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
 *   GET https://api.helius.xyz/v0/addresses/{address}/transactions ?api-key &limit (≤100) &before={signature}
 *       &token-accounts=balanceChanged, newest first -> [{ signature, timestamp (seconds), fee (lamports), feePayer,
 *       transactionError, nativeTransfers, tokenTransfers, accountData: [{ account, nativeBalanceChange,
 *       tokenBalanceChanges: [{ userAccount, mint, rawTokenAmount: { tokenAmount, decimals } }] }] }].
 *       Without token-accounts, a token sent to an account the wallet already had is missed.
 *   GET https://pro-api.coingecko.com/api/v3/coins/{id}/market_chart/range and
 *       /coins/{platform}/contract/{address}/market_chart/range ?vs_currency=usd &from &to (seconds)
 *       -> { prices: [[ms, usd], ...] }. A demo key uses api.coingecko.com and x-cg-demo-api-key instead.
 *
 * What a wallet holds today is its balance in the books ("Bank says"), in dollars at today's prices:
 *   GET https://pro-openapi.debank.com/v1/user/token_list ?id={address} &chain_id=eth|base|hyper &is_all=false, header
 *       `AccessKey` -> [{ id (contract, or the chain id for its coin), symbol, optimized_symbol, price, amount, is_suspicious }]
 *   POST https://mainnet.helius-rpc.com/ ?api-key { method: 'searchAssets', params: { ownerAddress, tokenType: 'fungible', page, limit,
 *       displayOptions: { showNativeBalance } } } -> { result: { nativeBalance: { lamports, price_per_sol },
 *       items: [{ id, token_info: { symbol, balance, decimals, price_info: { price_per_token } } }] } }
 *   GET https://api.etherscan.io/v2/api ?chainid &module=account &action=balance|tokenbalance &address
 *       [&contractaddress] &tag=latest &apikey -> { status: '1', result: '<base units>' }
 *   GET https://pro-api.solscan.io/v2.0/account/portfolio ?address, header `token`
 *       -> { success, data: { total_value, native_balance, tokens: [{ token_address, token_symbol, amount, balance, token_decimals, token_price, value }] } }
 *   GET coingecko /simple/price ?ids &vs_currencies=usd and /simple/token_price/{platform} ?contract_addresses &vs_currencies=usd
 * The ledger adds up what went in and out at each day's price, so for anything but stablecoins the two differ
 * by the gain or loss since: that difference is shown, never booked as an opening balance.
 *
 * A portfolio is one connection of many addresses: an EVM address is read on every EVM chain, a Solana one
 * on Solana, and each becomes an account on the chains it has been used on.
 *
 * Checked against the live services with public addresses (2026-12): Etherscan on all three chains, DeBank, Helius
 * and CoinGecko. NOT verified live: Solscan (no working key here), so its portfolio answer is read defensively.
 */

export interface WalletChain {
  id: 'ethereum' | 'base' | 'hyperevm' | 'solana';
  name: string;
  family: 'evm' | 'solana';
  /** Etherscan's chain id. */
  chainId?: number;
  /** DeBank's id for the chain, which is also how it names the chain's own coin. */
  debank?: string;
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
    family: 'evm',
    chainId: 1,
    debank: 'eth',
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
    family: 'evm',
    chainId: 8453,
    debank: 'base',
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
    family: 'evm',
    chainId: 999,
    debank: 'hyper',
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
    family: 'solana',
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
const debankKey = (): string => process.env.DEBANK_ACCESS_KEY?.trim() ?? '';
const heliusKey = (): string => process.env.HELIUS_API_KEY?.trim() ?? '';
const coingeckoKey = (): string => process.env.COINGECKO_API_KEY?.trim() ?? '';

/** Whether this server can read a chain, and what is missing when it cannot. */
export function chainReadiness(chain: WalletChain): { available: boolean; note?: string } {
  if (chain.family === 'evm' && !etherscanKey()) return { available: false, note: 'Needs ETHERSCAN_API_KEY on the server.' };
  if (chain.family === 'solana' && !heliusKey() && !solscanKey()) return { available: false, note: 'Needs HELIUS_API_KEY on the server.' };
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
  if (chain.family === 'evm') {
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
  /** The token's decimals, for an EVM token: kept to read its balance later. */
  decimals?: number;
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
      decimals: Number(row.tokenDecimal ?? 18),
      amount: sign * amount,
      counterparty: sign > 0 ? row.from : row.to,
    });
  }
  // the next sync starts where the shortest unfinished list stopped, so nothing is skipped; rows read twice are told apart by their ids
  const unfinished = lists.filter((l) => !l.complete);
  const lastBlock = unfinished.length ? Math.min(...unfinished.map((l) => l.lastBlock)) : Math.max(...lists.map((l) => l.lastBlock));
  return { legs, fees, lastBlock };
}

// ---------------------------------------------------------------- Helius

interface HeliusTransaction {
  signature: string;
  timestamp: number;
  fee?: number;
  feePayer?: string;
  transactionError?: unknown;
  nativeTransfers?: { fromUserAccount?: string; toUserAccount?: string; amount: number }[] | null;
  tokenTransfers?: { fromUserAccount?: string; toUserAccount?: string; mint: string }[] | null;
  accountData?:
    | {
        account: string;
        nativeBalanceChange?: number;
        tokenBalanceChanges?: { userAccount: string; mint: string; rawTokenAmount: { tokenAmount: string; decimals: number } }[] | null;
      }[]
    | null;
}

const HELIUS_PAGE = 100;
const HELIUS_MAX_PAGES = 50;

async function heliusRpc<T>(method: string, params: unknown): Promise<T> {
  const key = heliusKey();
  const reply = await requestJson<{ result?: T; error?: { message?: string } }>('Helius', 'https://mainnet.helius-rpc.com/', {
    query: { 'api-key': key },
    json: { jsonrpc: '2.0', id: 'ducat', method, params },
    secrets: [key],
  });
  if (reply.result == null) throw new ProviderError(`Helius returned an error: ${(reply.error?.message ?? 'unknown').split(key).join('[hidden]').slice(0, 160)}`);
  return reply.result;
}

/** What some mints are called. A name is not worth failing a sync for, so what cannot be read is left out. */
async function mintSymbols(mints: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < mints.length; i += 1000) {
    try {
      const assets = await heliusRpc<(HeliusAsset | null)[]>('getAssetBatch', { ids: mints.slice(i, i + 1000) });
      for (const a of assets) {
        const symbol = assetSymbol(a);
        if (a?.id && symbol) out.set(a.id, symbol);
      }
    } catch {
      // the mint's short address stands in for its name
    }
  }
  return out;
}

/**
 * What moved in a Solana wallet, from what each transaction did to its balances: one leg a token, the net of every
 * transfer in it, so a swap routed through many pools is still one thing out and one thing in. SOL leaves out the
 * network fee, and wrapped SOL counts as SOL.
 */
async function readSolana(chain: WalletChain, address: string, sinceTime: number): Promise<{ legs: Leg[]; lastTime: number }> {
  const key = heliusKey();
  const legs: Leg[] = [];
  let lastTime = sinceTime;
  let before: string | undefined;
  // newest first, until we reach what the last sync already read
  for (let page = 0; page < HELIUS_MAX_PAGES; page++) {
    const rows = await requestJson<HeliusTransaction[]>('Helius', `https://api.helius.xyz/v0/addresses/${address}/transactions`, {
      query: { 'api-key': key, limit: HELIUS_PAGE, 'token-accounts': 'balanceChanged', before },
      secrets: [key],
    });
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      if (row.timestamp < sinceTime) continue;
      lastTime = Math.max(lastTime, row.timestamp);
      if (row.transactionError) continue;
      const moved = new Map<string, { base: number; decimals: number }>();
      const add = (token: string, base: number, decimals: number) => moved.set(token, { base: (moved.get(token)?.base ?? 0) + base, decimals });
      for (const a of row.accountData ?? []) {
        if (a.account === address) add('native', (a.nativeBalanceChange ?? 0) + (row.feePayer === address ? (row.fee ?? 0) : 0), chain.native.decimals);
        for (const c of a.tokenBalanceChanges ?? []) {
          if (c.userAccount === address) add(SOL_NATIVE.has(c.mint) ? 'native' : c.mint, Number(c.rawTokenAmount.tokenAmount), c.rawTokenAmount.decimals);
        }
      }
      for (const [token, { base, decimals }] of moved) {
        const amount = base / 10 ** decimals;
        if (!Number.isFinite(amount) || amount === 0) continue;
        const transfers =
          token === 'native'
            ? [...(row.nativeTransfers ?? []), ...(row.tokenTransfers ?? []).filter((x) => SOL_NATIVE.has(x.mint))]
            : (row.tokenTransfers ?? []).filter((x) => x.mint === token);
        const other =
          amount > 0
            ? transfers.find((x) => x.toUserAccount === address && x.fromUserAccount !== address)?.fromUserAccount
            : transfers.find((x) => x.fromUserAccount === address && x.toUserAccount !== address)?.toUserAccount;
        legs.push({
          hash: row.signature,
          time: row.timestamp,
          token,
          symbol: token === 'native' ? chain.native.symbol : (chain.stable[token] ?? ''),
          amount,
          counterparty: other || null,
        });
      }
    }
    if (rows[rows.length - 1]!.timestamp < sinceTime || rows.length < HELIUS_PAGE) break;
    before = rows[rows.length - 1]!.signature;
    await sleep(250);
  }
  const unnamed = [...new Set(legs.filter((l) => !l.symbol).map((l) => l.token))];
  const names = unnamed.length ? await mintSymbols(unnamed) : new Map<string, string>();
  for (const leg of legs) leg.symbol ||= names.get(leg.token) ?? short(leg.token);
  return { legs, lastTime };
}

// ---------------------------------------------------------------- Solscan, when there is no Helius key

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
/** Calls are limited by plan: one more try, then the sync waits for a later pass. */
const SOLSCAN_ATTEMPTS = 2;

async function readSolscan(chain: WalletChain, address: string, sinceTime: number): Promise<{ legs: Leg[]; lastTime: number }> {
  const key = solscanKey();
  const legs: Leg[] = [];
  const seen = new Set<string>();
  let lastTime = sinceTime;
  // newest first, until we reach what the last sync already read
  for (let page = 1; page <= SOLSCAN_MAX_PAGES; page++) {
    const reply = await requestJson<SolscanReply>('Solscan', 'https://pro-api.solscan.io/v2.0/account/transfer', {
      query: { address, page, page_size: SOLSCAN_PAGE, sort_by: 'block_time', sort_order: 'desc', exclude_amount_zero: 'true' },
      headers: { token: key },
      attempts: SOLSCAN_ATTEMPTS,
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

/** One CoinGecko call; null when there is no key or it has no answer (a 404 is the usual answer for spam). */
async function gecko<T>(path: string, query: Record<string, string | number>): Promise<T | null> {
  const key = coingeckoKey();
  if (!key) return null;
  // a paid key and a demo key use different hosts; try the paid one first
  for (const [host, header] of [
    ['https://pro-api.coingecko.com/api/v3', 'x-cg-pro-api-key'],
    ['https://api.coingecko.com/api/v3', 'x-cg-demo-api-key'],
  ] as const) {
    try {
      return await requestJson<T>('CoinGecko', `${host}${path}`, { query, headers: { [header]: key }, secrets: [key] });
    } catch (err) {
      const status = err instanceof ProviderError ? err.upstreamStatus : 0;
      if (status !== 400 && status !== 401 && status !== 403) return null;
    }
  }
  return null;
}

/** How long a price is shared between wallets, so two that hold the same token ask for it once. */
const PRICE_TTL_MS = 5 * 60_000;
const MAX_PRICES = 5000;

/** Answers kept in this process for a few minutes. The answer may be that there is no price, which is worth keeping too. */
class Recent<T> {
  private kept = new Map<string, { at: number; value: T }>();
  get(key: string): T | undefined {
    const hit = this.kept.get(key);
    return hit && Date.now() - hit.at < PRICE_TTL_MS ? hit.value : undefined;
  }
  set(key: string, value: T): void {
    // the oldest goes first once it is full
    this.kept.delete(key);
    if (this.kept.size >= MAX_PRICES) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(key, { at: Date.now(), value });
  }
  clear(): void {
    this.kept.clear();
  }
}

/** Dollar prices now, by CoinGecko's platform and contract; null when it has none. */
const spot = new Recent<number | null>();
/** Daily prices, by token and the days asked for. */
const daily = new Recent<[number, number][]>();

/** Forget the prices kept, for tests. */
export const forgetPrices = (): void => {
  spot.clear();
  daily.clear();
};

const DAY_SECONDS = 86_400;

/** Daily dollar prices for one token, from CoinGecko; empty when it has none or no key is set. Asked for in whole days, so wallets share them. */
async function priceHistory(path: string, from: number, to: number): Promise<[number, number][]> {
  const start = (Math.floor(from / DAY_SECONDS) - 1) * DAY_SECONDS;
  const end = (Math.floor(to / DAY_SECONDS) + 2) * DAY_SECONDS;
  const key = `${path} ${start} ${end}`;
  const kept = daily.get(key);
  if (kept) return kept;
  const reply = await gecko<{ prices?: [number, number][] }>(path, { vs_currency: 'usd', from: start, to: end });
  // no answer is not kept: the next wallet asks again
  if (!Array.isArray(reply?.prices)) return [];
  daily.set(key, reply.prices);
  return reply.prices;
}

const usdOf = (v: { usd?: number } | undefined): number | null => (typeof v?.usd === 'number' && Number.isFinite(v.usd) ? v.usd : null);

/** Today's dollar price for the native coin ('native') and for each contract CoinGecko knows. Stablecoins are a dollar. */
async function currentPrices(chain: WalletChain, contracts: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const coin = chain.native.coingecko;
  let nativeUsd = spot.get(coin);
  if (nativeUsd === undefined) {
    const reply = await gecko<Record<string, { usd?: number }>>('/simple/price', { ids: coin, vs_currencies: 'usd' });
    nativeUsd = usdOf(reply?.[coin]);
    if (reply) spot.set(coin, nativeUsd);
  }
  if (nativeUsd != null) out.set('native', nativeUsd);
  const keyFor = (contract: string) => `${chain.platform}:${contract}`;
  const unknown: string[] = [];
  for (const c of contracts) {
    const kept = chain.stable[c] ? 1 : spot.get(keyFor(c));
    if (kept === undefined) unknown.push(c);
    else if (kept !== null) out.set(c, kept);
  }
  for (let i = 0; i < unknown.length; i += PRICE_BATCH) {
    const batch = unknown.slice(i, i + PRICE_BATCH);
    const reply = await gecko<Record<string, { usd?: number }>>(`/simple/token_price/${chain.platform}`, { contract_addresses: batch.join(','), vs_currencies: 'usd' });
    if (!reply) continue;
    const byContract = new Map(Object.entries(reply).map(([contract, value]) => [contract.toLowerCase(), usdOf(value)]));
    for (const c of batch) {
      const usd = byContract.get(c.toLowerCase()) ?? null;
      spot.set(keyFor(c), usd);
      if (usd != null) out.set(c, usd);
    }
  }
  return out;
}

const PRICE_BATCH = 30;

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

// ---------------------------------------------------------------- what the wallet holds now

/** Pause between Etherscan calls: the free tier allows a few a second. */
const ETHERSCAN_GAP_MS = 250;
/** No more than this many token contracts are remembered for a wallet. */
const MAX_TOKENS = 200;

/** One Etherscan call whose result is a whole number in base units, such as a balance. */
async function etherscanValue(chain: WalletChain, query: Record<string, string>): Promise<string> {
  const key = etherscanKey();
  const reply = await requestJson<{ status: string; message: string; result: unknown }>('Etherscan', 'https://api.etherscan.io/v2/api', {
    query: { chainid: chain.chainId, module: 'account', ...query, tag: 'latest', apikey: key },
    secrets: [key],
  });
  if (reply.status !== '1' || typeof reply.result !== 'string' || !/^\d+$/.test(reply.result)) {
    throw new ProviderError(`Etherscan did not give the ${chain.name} balance.`);
  }
  return reply.result;
}

/** One token on its way into the list. */
interface Valued {
  token: string;
  symbol: string;
  amount: number;
  usd: number;
  logo?: string;
}

/** What a wallet holds now: the total in cents, and the tokens that make it up (null when only a total is known). */
interface Held {
  balance: number;
  holdings: Holding[] | null;
}

/** No more than this many tokens are listed for a wallet. */
const MAX_HOLDINGS = 100;

/** The most valuable first, without what is worth less than a cent. */
const listed = (held: Valued[]): Holding[] =>
  held
    .map((h) => ({ token: h.token, symbol: h.symbol, amount: h.amount, value: Math.round(h.usd * 100), ...(h.logo && { logo: h.logo }) }))
    .filter((h) => h.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, MAX_HOLDINGS);

/**
 * A token's picture, only from DeBank's and Helius's own image servers: anyone can make a token, and a picture on
 * its maker's server would tell them who looks at it.
 */
const LOGO_HOSTS = new Set(['static.debank.com', 'cdn.helius-rpc.com']);
const tokenLogo = (url: string | null | undefined): string | undefined => {
  if (!url || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && LOGO_HOSTS.has(hostname) ? url : undefined;
};
/** Helius's image server draws any picture to a size, so a token's full artwork is not loaded for a small circle. */
const HELIUS_IMAGE = 'https://cdn.helius-rpc.com/cdn-cgi/image/';
const SOL_LOGO = `${HELIUS_IMAGE}width=96/https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png`;

interface DebankToken {
  id: string;
  symbol?: string;
  optimized_symbol?: string;
  price?: number;
  amount?: number;
  is_suspicious?: boolean;
  logo_url?: string | null;
}

/** What an EVM wallet holds today, from DeBank: every token it lists with a price, leaving out those it suspects. */
async function debankBalance(chain: WalletChain, address: string): Promise<Held> {
  const key = debankKey();
  const reply = await requestJson<DebankToken[]>('DeBank', 'https://pro-openapi.debank.com/v1/user/token_list', {
    // is_all=false leaves out what DeBank has not verified, which is where the airdropped spam is
    query: { id: address, chain_id: chain.debank, is_all: 'false' },
    headers: { AccessKey: key },
    secrets: [key],
  });
  if (!Array.isArray(reply)) throw new ProviderError('DeBank did not give a token list.');
  const held = reply
    .filter((t) => !t.is_suspicious)
    .map((t) => {
      const token = t.id === chain.debank ? 'native' : t.id.toLowerCase();
      const amount = Number(t.amount ?? 0);
      const symbol = token === 'native' ? chain.native.symbol : (chain.stable[token] ?? ((t.optimized_symbol || t.symbol)?.trim().slice(0, 16) || short(token)));
      return { token, symbol, amount, usd: amount * (chain.stable[token] ? 1 : Number(t.price ?? 0)), logo: tokenLogo(t.logo_url) };
    })
    .filter((h) => Number.isFinite(h.usd) && h.usd > 0);
  return heldOf(held);
}

interface HeliusAsset {
  id: string;
  content?: { metadata?: { symbol?: string }; files?: { cdn_uri?: string }[] };
  token_info?: { symbol?: string; balance?: number; decimals?: number; price_info?: { price_per_token?: number } };
}

const assetSymbol = (a: HeliusAsset | null): string => (a?.token_info?.symbol || a?.content?.metadata?.symbol || '').trim().slice(0, 16);

const assetLogo = (a: HeliusAsset): string | undefined => tokenLogo(a.content?.files?.find((f) => f.cdn_uri)?.cdn_uri?.replace(`${HELIUS_IMAGE}/`, `${HELIUS_IMAGE}width=96/`));

const HELIUS_ASSETS = 1000;
const HELIUS_ASSET_PAGES = 10;

/** What a Solana wallet holds today, from Helius: its SOL and each token with a price. Null when it holds SOL and there is no price for it. */
async function heliusBalance(chain: WalletChain, address: string): Promise<Held | null> {
  const held = new Map<string, Valued>();
  const add = (token: string, symbol: string, amount: number, usd: number, logo: string | undefined) => {
    if (!(usd > 0)) return;
    const had = held.get(token);
    held.set(token, { token, symbol, amount: (had?.amount ?? 0) + amount, usd: (had?.usd ?? 0) + usd, logo: had?.logo ?? logo });
  };
  for (let page = 1; page <= HELIUS_ASSET_PAGES; page++) {
    const reply = await heliusRpc<{ items?: HeliusAsset[]; nativeBalance?: { lamports?: number; price_per_sol?: number } }>('searchAssets', {
      ownerAddress: address,
      // coins and tokens only: a busy wallet holds thousands of collectibles with no price
      tokenType: 'fungible',
      page,
      limit: HELIUS_ASSETS,
      displayOptions: { showNativeBalance: true },
    });
    if (page === 1) {
      const sol = Number(reply.nativeBalance?.lamports ?? 0) / 10 ** chain.native.decimals;
      if (sol > 0) {
        const price = reply.nativeBalance?.price_per_sol ?? (await currentPrices(chain, [])).get('native');
        if (price == null) return null;
        add('native', chain.native.symbol, sol, sol * price, SOL_LOGO);
      }
    }
    const items = reply.items ?? [];
    for (const item of items) {
      const info = item.token_info;
      if (!info?.balance) continue;
      const amount = info.balance / 10 ** (info.decimals ?? 0);
      const wrapped = SOL_NATIVE.has(item.id);
      const price = chain.stable[item.id] ? 1 : (info.price_info?.price_per_token ?? 0);
      add(wrapped ? 'native' : item.id, wrapped ? chain.native.symbol : (chain.stable[item.id] ?? (assetSymbol(item) || short(item.id))), amount, amount * price, wrapped ? SOL_LOGO : assetLogo(item));
    }
    if (items.length < HELIUS_ASSETS) break;
  }
  return heldOf([...held.values()]);
}

const heldOf = (held: Valued[]): Held => ({
  balance: Math.round(held.reduce((sum, h) => sum + h.usd, 0) * 100),
  holdings: listed(held),
});

/** Every token contract the wallet has ever sent or received, with its decimals and symbol. For a wallet synced before these were kept. */
async function tokensSeen(chain: WalletChain, address: string): Promise<{ tokens: Record<string, number>; symbols: Record<string, string> }> {
  const { rows } = await etherscanList<EtherscanTx>(chain, 'tokentx', address, 0);
  const tokens: Record<string, number> = {};
  const symbols: Record<string, string> = {};
  for (const row of rows) {
    if (!row.contractAddress || Object.keys(tokens).length >= MAX_TOKENS) continue;
    const contract = row.contractAddress.toLowerCase();
    tokens[contract] = Number(row.tokenDecimal ?? 18);
    if (row.tokenSymbol) symbols[contract] = row.tokenSymbol.slice(0, 16);
  }
  return { tokens, symbols };
}

/**
 * What an EVM wallet holds today when DeBank cannot say: its coin from Etherscan's balance, and each token it has held
 * that CoinGecko prices (or that is a stablecoin) from tokenbalance. A token with no price is left out, as in
 * the history. Null when the wallet holds its coin and there is no price for it: a figure without it would be wrong.
 */
async function etherscanBalance(chain: WalletChain, address: string, tokens: Record<string, number>, symbols: Record<string, string>): Promise<Held | null> {
  const prices = await currentPrices(chain, Object.keys(tokens));
  const held: Valued[] = [];
  const coin = units(await etherscanValue(chain, { action: 'balance', address }), chain.native.decimals);
  if (coin > 0) {
    const p = prices.get('native');
    if (p == null) return null;
    held.push({ token: 'native', symbol: chain.native.symbol, amount: coin, usd: coin * p });
  }
  for (const [contract, decimals] of Object.entries(tokens)) {
    const p = prices.get(contract);
    if (p == null) continue;
    await sleep(ETHERSCAN_GAP_MS);
    const amount = units(await etherscanValue(chain, { action: 'tokenbalance', contractaddress: contract, address }), decimals);
    held.push({ token: contract, symbol: chain.stable[contract] ?? symbols[contract] ?? short(contract), amount, usd: amount * p });
  }
  return heldOf(held);
}

interface SolscanHolding {
  token_address?: string;
  token_symbol?: string;
  amount?: number | string;
  balance?: number | string;
  token_decimals?: number;
  token_price?: number;
  value?: number;
}

interface SolscanPortfolio {
  success: boolean;
  data?: { total_value?: number; native_balance?: SolscanHolding; tokens?: SolscanHolding[] };
}

/**
 * What a Solana wallet holds today, from Solscan's portfolio: its SOL and tokens at Solscan's
 * prices, stablecoins at a dollar. Null when the answer has nothing that can be put in dollars.
 */
async function solscanBalance(chain: WalletChain, address: string): Promise<Held | null> {
  const key = solscanKey();
  const reply = await requestJson<SolscanPortfolio>('Solscan', 'https://pro-api.solscan.io/v2.0/account/portfolio', {
    query: { address },
    headers: { token: key },
    attempts: SOLSCAN_ATTEMPTS,
    secrets: [key],
  });
  if (!reply.success || !reply.data) return null;
  const num = (v: unknown): number | null => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  const wholeOf = (h: SolscanHolding): number | null =>
    num(h.balance) ?? (num(h.amount) != null && h.token_decimals != null ? num(h.amount)! / 10 ** h.token_decimals : null);
  const worth = (h: SolscanHolding): number | null => {
    const whole = wholeOf(h);
    if (h.token_address && chain.stable[h.token_address] && whole != null) return whole;
    const value = num(h.value);
    if (value != null) return value;
    const price = num(h.token_price);
    return whole != null && price != null ? whole * price : null;
  };
  const held: Valued[] = [];
  // a token worth something whose amount cannot be read counts towards the total, but then the list is not the whole of it
  let complete = true;
  const { native_balance: coin, tokens = [] } = reply.data;
  for (const h of [coin, ...tokens]) {
    if (!h) continue;
    const usd = worth(h);
    if (usd == null) continue;
    const amount = wholeOf(h);
    if (amount == null) complete = false;
    const token = h === coin ? 'native' : (h.token_address ?? '');
    const symbol = h === coin ? chain.native.symbol : (chain.stable[token] ?? (h.token_symbol?.trim().slice(0, 16) || (token ? short(token) : 'Token')));
    held.push({ token, symbol, amount: amount ?? 0, usd });
  }
  if (held.length === 0) {
    const total = num(reply.data.total_value);
    return total == null ? null : { balance: Math.round(total * 100), holdings: null };
  }
  return { balance: Math.round(held.reduce((sum, h) => sum + h.usd, 0) * 100), holdings: complete ? listed(held) : null };
}

// ---------------------------------------------------------------- one wallet

/** Where one wallet's last sync stopped, and the tokens it has held. */
interface WalletCursor {
  block?: number;
  time?: number;
  /** EVM token contracts the wallet has held, with their decimals, to read their balances. */
  tokens?: Record<string, number>;
  /** What those tokens are called, to list them. */
  symbols?: Record<string, string>;
}

/** A single wallet keeps its position at the top; a portfolio keeps one a wallet under `wallets`. */
interface Cursor extends WalletCursor {
  v: 1;
  wallets?: Record<string, WalletCursor>;
}

/** One address on one chain: one account in the books. */
interface Target {
  chain: WalletChain;
  address: string;
}

const keyOf = (t: Target): string => `${t.chain.id}:${t.address}`;

const accountOf = (t: Target, held: Held | null) => ({
  externalId: keyOf(t),
  name: `${t.chain.name} wallet`,
  mask: t.address.slice(-4),
  kind: 'wallet' as const,
  currency: 'USD',
  balance: held?.balance ?? null,
  holdings: held?.holdings ?? null,
});

/** What a wallet holds now, from the best source this server has a key for. */
async function holdingsOf(chain: WalletChain, address: string, at: WalletCursor): Promise<Held | null> {
  if (chain.family === 'solana') return heliusKey() ? heliusBalance(chain, address) : solscanBalance(chain, address);
  if (debankKey()) {
    try {
      return await debankBalance(chain, address);
    } catch {
      // Etherscan can still say, token by token
    }
  }
  return etherscanBalance(chain, address, at.tokens ?? {}, at.symbols ?? {});
}

/** A wallet's new rows, where to start next time, and what it holds now (null when that could not be read). */
async function readWallet(t: Target, prev: WalletCursor | undefined): Promise<{ rows: IncomingTransaction[]; next: WalletCursor; held: Held | null }> {
  const { chain, address } = t;
  let legs: Leg[];
  let fees: Fee[] = [];
  let next: WalletCursor;
  if (chain.family === 'evm') {
    const read = await readEvm(chain, address, prev?.block ?? 0);
    legs = read.legs;
    fees = read.fees;
    const past = prev?.tokens == null && (prev?.block ?? 0) > 0 ? await tokensSeen(chain, address) : null;
    const tokens = { ...(prev?.tokens ?? past?.tokens) };
    let symbols: Record<string, string> | undefined = { ...(prev?.symbols ?? past?.symbols) };
    if (prev?.tokens && !prev.symbols && Object.keys(tokens).some((c) => !chain.stable[c])) {
      // synced before symbols were kept: read them once. A name is not worth failing the sync for, so the next one tries again
      symbols = await tokensSeen(chain, address).then((seen) => seen.symbols, () => undefined);
    }
    for (const leg of legs) {
      if (leg.token !== 'native' && leg.decimals != null && (leg.token in tokens || Object.keys(tokens).length < MAX_TOKENS)) tokens[leg.token] = leg.decimals;
      if (symbols && leg.token in tokens) symbols[leg.token] = leg.symbol;
    }
    next = { block: read.lastBlock, tokens, ...(symbols && { symbols }) };
  } else {
    const read = await (heliusKey() ? readSolana : readSolscan)(chain, address, prev?.time ?? 0);
    legs = read.legs;
    next = { time: read.lastTime };
  }
  const price = await pricer(chain, legs, fees);
  const rows = toRows(chain, legs, fees, price);
  // the balance is worth having but not worth failing the sync for: the history still comes in without it
  let held: Held | null = null;
  try {
    held = await holdingsOf(chain, address, next);
  } catch {
    held = null;
  }
  return { rows, next, held };
}

// ---------------------------------------------------------------- a portfolio

/** No more addresses than this in one portfolio, so a sync ends in reasonable time. */
const MAX_PORTFOLIO = 25;

/**
 * The wallets a portfolio's addresses stand for: an EVM address on every EVM chain (the same address holds
 * money on each), a Solana address on Solana. Addresses may be separated by new lines, commas or spaces.
 */
export function portfolioTargets(text: string | undefined): Target[] {
  const seen = new Set<string>();
  const out: Target[] = [];
  const words = (text ?? '').split(/[\s,;]+/).filter(Boolean);
  for (const word of words) {
    if (EVM_ADDRESS.test(word)) {
      const address = word.toLowerCase();
      if (seen.has(address)) continue;
      seen.add(address);
      for (const chain of WALLET_CHAINS.filter((c) => c.family === 'evm')) out.push({ chain, address });
    } else if (SOLANA_ADDRESS.test(word)) {
      if (seen.has(word)) continue;
      seen.add(word);
      out.push({ chain: walletChain('solana'), address: word });
    } else {
      throw new ProviderError(`${short(word)} is not an address Ducat can read. Use addresses that start with 0x (Ethereum, Base, Hyperliquid) or Solana addresses.`);
    }
  }
  if (seen.size === 0) throw new ProviderError('Add at least one wallet address.');
  if (seen.size > MAX_PORTFOLIO) throw new ProviderError(`A portfolio holds up to ${MAX_PORTFOLIO} addresses. Split the rest into a second portfolio.`);
  return out;
}

/** The addresses, one a line, as a portfolio keeps them. */
const portfolioAddresses = (targets: Target[]): string[] => [...new Set(targets.map((t) => t.address))];

async function syncPortfolio(credentials: Record<string, string>, from: Cursor | null): Promise<SyncResult> {
  const targets = portfolioTargets(credentials.addresses);
  const before = from?.wallets ?? {};
  const wallets: Record<string, WalletCursor> = {};
  const result: SyncResult = { accounts: [], transactions: [] };
  let read = 0;
  for (const t of targets) {
    const key = keyOf(t);
    // a chain whose explorer key is not set here is skipped, and read once it is
    if (!chainReadiness(t.chain).available) {
      if (before[key]) wallets[key] = before[key];
      continue;
    }
    read++;
    let got: Awaited<ReturnType<typeof readWallet>>;
    try {
      got = await readWallet(t, before[key]);
    } catch (err) {
      // a wallet with history that cannot be read is a problem to show; a chain the address was never used on is not
      if (before[key]) throw err;
      continue;
    }
    // an address is only an account on the chains it has been used on
    if (!before[key] && got.rows.length === 0 && !(got.held && got.held.balance > 0)) continue;
    wallets[key] = got.next;
    result.accounts.push(accountOf(t, got.held));
    for (const transaction of got.rows) result.transactions.push({ accountExternalId: key, transaction });
  }
  if (read === 0) throw new ProviderError('None of these wallets can be read on this server. It needs ETHERSCAN_API_KEY or HELIUS_API_KEY.');
  result.cursor = JSON.stringify({ v: 1, wallets } satisfies Cursor);
  return result;
}

// ---------------------------------------------------------------- balances between syncs

/**
 * What the wallets hold now, read every hour: one call to DeBank or Helius a wallet. Without their key a balance
 * takes a call for every token, so it waits for the daily sync. Only wallets a sync has found are asked about.
 */
async function readBalances(credentials: Record<string, string>, cursor: Cursor | null): Promise<ReadBalance[]> {
  let targets: Target[];
  if (isPortfolio(credentials)) targets = portfolioTargets(credentials.addresses).filter((t) => cursor?.wallets?.[keyOf(t)]);
  else {
    const chain = walletChain(credentials.network);
    targets = [{ chain, address: walletAddress(chain, credentials.address) }];
  }
  const out: ReadBalance[] = [];
  let failed: unknown;
  for (const t of targets) {
    if (!(t.chain.family === 'solana' ? heliusKey() : debankKey())) continue;
    try {
      const held = await (t.chain.family === 'solana' ? heliusBalance : debankBalance)(t.chain, t.address);
      if (held) out.push({ externalId: keyOf(t), ...held });
    } catch (err) {
      failed ??= err;
    }
  }
  if (failed && out.length === 0) throw failed;
  return out;
}

// ---------------------------------------------------------------- the provider

/** A connection is a portfolio when it was given a list of addresses, and a single wallet when given a network and an address. */
const isPortfolio = (credentials: Record<string, string>): boolean => credentials.addresses != null;

export const walletProvider: Provider = {
  id: 'wallet',
  async connect(credentials): Promise<{ displayName: string; externalId: string; credentials: Record<string, string>; accounts: string[] }> {
    if (isPortfolio(credentials)) {
      const targets = portfolioTargets(credentials.addresses);
      const addresses = portfolioAddresses(targets);
      for (const address of addresses) {
        const chains = targets.filter((t) => t.address === address).map((t) => t.chain);
        if (!chains.some((c) => chainReadiness(c).available)) {
          throw new ProviderError(`${short(address)} cannot be read on this server. ${chainReadiness(chains[0]!).note}`);
        }
      }
      const sorted = [...addresses].sort();
      const name = credentials.name?.trim().slice(0, 80);
      return {
        displayName: name || `Crypto portfolio (${addresses.length} ${addresses.length === 1 ? 'address' : 'addresses'})`,
        externalId: `portfolio:${createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 24)}`,
        credentials: { addresses: sorted.join('\n') },
        accounts: targets.map(keyOf),
      };
    }
    const chain = walletChain(credentials.network);
    const address = walletAddress(chain, credentials.address);
    const ready = chainReadiness(chain);
    if (!ready.available) throw new ProviderError(`${chain.name} wallets are not set up on this server. ${ready.note}`);
    return {
      displayName: `${chain.name} wallet ${short(address)}`,
      externalId: `${chain.id}:${address}`,
      credentials: { network: chain.id, address },
      accounts: [`${chain.id}:${address}`],
    };
  },
  async sync(credentials, cursor): Promise<SyncResult> {
    const from = readCursor<Cursor>(cursor, 1);
    if (isPortfolio(credentials)) return syncPortfolio(credentials, from);
    const chain = walletChain(credentials.network);
    const address = walletAddress(chain, credentials.address);
    const ready = chainReadiness(chain);
    if (!ready.available) throw new ProviderError(`${chain.name} wallets are not set up on this server. ${ready.note}`);
    const t = { chain, address };
    const { rows, next, held } = await readWallet(t, from ?? undefined);
    return {
      accounts: [accountOf(t, held)],
      transactions: rows.map((transaction) => ({ accountExternalId: keyOf(t), transaction })),
      cursor: JSON.stringify({ v: 1, ...next } satisfies Cursor),
    };
  },
  balances: async (credentials, cursor) => readBalances(credentials, readCursor<Cursor>(cursor, 1)),
};
