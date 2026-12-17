import { createHash } from 'node:crypto';
import type { Holding, IncomingTransaction, Provider, ProviderContext, ReadBalance, SyncResult } from '@florin/core';
import * as awaken from './awaken';
import { ProviderError, readCursor } from './http';

/**
 * Wallets on chains, read through Awaken's embedded API (see ./awaken.ts): Awaken imports each wallet's history,
 * values every transfer from its own ledger and keeps what the wallet holds now. Ducat keeps no explorer, price or
 * balance keys of its own. A wallet is one account in the books, kept in dollars.
 *
 * Each on-chain transaction becomes one row for each of the company's wallets it touched: the net dollar change in
 * that wallet. A payment of 1,000 USDC is -$1,000.00; a swap of 100 USDC for ETH is the few cents it cost. The
 * network fee the wallet paid is a row of its own, so it can be booked to Blockchain Network Fees. A transfer Awaken
 * has no price for is left out, which also leaves out the spam tokens people airdrop to wallets. What a wallet
 * received as income (staking, rewards) says so, to be booked to Crypto Income.
 *
 * Rows are keyed so a line is never brought in twice: `<chain>:<hash>` (as rows read before Awaken were), else
 * Awaken's own key, which survives Awaken re-importing the wallet. Ducat keeps one row per account and key.
 *
 * What the wallet holds today is its balance in the books ("Bank says"). The ledger adds up what went in and out at
 * each day's value, so the two differ by the gain or loss since: that is booked by a revaluation, never as an
 * opening balance.
 *
 * A portfolio is one connection of many addresses: an EVM address is read on every EVM chain, a Solana one on
 * Solana, and each becomes an account on the chains it has been used on.
 */

export interface WalletChain {
  id: 'ethereum' | 'base' | 'hyperevm' | 'avalanche' | 'tempo' | 'solana';
  name: string;
  family: 'evm' | 'solana';
  /** How Awaken names the chain. */
  awaken: string;
}

export const WALLET_CHAINS: WalletChain[] = [
  { id: 'ethereum', name: 'Ethereum', family: 'evm', awaken: 'ethereum' },
  { id: 'base', name: 'Base', family: 'evm', awaken: 'base' },
  { id: 'hyperevm', name: 'Hyperliquid', family: 'evm', awaken: 'hyper_evm' },
  { id: 'avalanche', name: 'Avalanche', family: 'evm', awaken: 'avalanche' },
  { id: 'tempo', name: 'Tempo', family: 'evm', awaken: 'tempo' },
  { id: 'solana', name: 'Solana', family: 'solana', awaken: 'solana' },
];

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Whether this server can read a chain, and what is missing when it cannot. */
export function chainReadiness(_chain: WalletChain): { available: boolean; note?: string } {
  return awaken.awakenConfigured() ? { available: true } : { available: false, note: 'Needs AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY on the server.' };
}

const chainList = (): string => {
  const names = WALLET_CHAINS.map((c) => c.name);
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
};

export function walletChain(id: string | undefined): WalletChain {
  const chain = WALLET_CHAINS.find((c) => c.id === id);
  if (!chain) throw new ProviderError(`Choose a network: ${chainList()}.`);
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

// ---------------------------------------------------------------- one wallet, and where a sync got to

/** One address on one chain: one account in the books, and one account at Awaken. */
interface Target {
  chain: WalletChain;
  address: string;
}

const keyOf = (t: Target): string => `${t.chain.id}:${t.address}`;

interface Cursor {
  v: 2;
  /** Where the next read of the Awaken user's transactions starts. */
  awaken: string | null;
  /** Each wallet's Awaken account, by its key. */
  accounts: Record<string, string>;
  /** Wallets with something in them or some history: the ones that are accounts in the books. */
  seen: string[];
  /** When Awaken was last asked to read new history, in ms. */
  askedAt?: number;
}

interface Held {
  balance: number;
  holdings: Holding[] | null;
}

const accountOf = (t: Target, held: Held | null) => ({
  externalId: keyOf(t),
  name: `${t.chain.name} wallet`,
  mask: t.address.slice(-4),
  kind: 'wallet' as const,
  currency: 'USD',
  balance: held?.balance ?? null,
  holdings: held?.holdings ?? null,
});

const sameAddress = (t: Target, address: string | null | undefined): boolean =>
  !!address && (t.chain.family === 'evm' ? address.toLowerCase() === t.address : address === t.address);

/**
 * Each wallet's Awaken account, adding the ones Awaken does not have yet (Awaken starts importing them at once).
 * One that cannot be added is left out and tried again next time; only if none can be is it an error.
 */
async function awakenAccounts(ref: string, targets: Target[]): Promise<{ accounts: Record<string, string>; added: string[] }> {
  await awaken.ensureUser(ref);
  const existing = await awaken.listAccounts(ref);
  const accounts: Record<string, string> = {};
  const added: string[] = [];
  let failed: unknown;
  for (const t of targets) {
    const found = existing.find((a) => a.provider === t.chain.awaken && sameAddress(t, a.walletAddress));
    if (found) {
      accounts[keyOf(t)] = found.id;
      continue;
    }
    try {
      const made = await awaken.addAccount(ref, { address: t.address, chain: t.chain.awaken, name: `${t.chain.name} wallet ${short(t.address)}` });
      if (made) {
        accounts[keyOf(t)] = made.id;
        added.push(made.id);
      }
    } catch (err) {
      failed ??= err;
    }
  }
  if (Object.keys(accounts).length === 0 && failed) throw failed;
  return { accounts, added };
}

// ---------------------------------------------------------------- Awaken's transactions to rows

const tokenAmount = (n: number): string => {
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return abs.toLocaleString('en-US', { maximumFractionDigits: digits });
};

interface Leg {
  symbol: string;
  /** Whole tokens; positive into the wallet. */
  amount: number;
  /** Signed like the amount, in cents. */
  cents: number;
  gain: number | null;
  income: number | null;
  basis: number | null;
  proceeds: number | null;
}

/** Awaken counts a transfer as income when it is rewards, staking, an airdrop and the like. */
const isIncome = (legs: Leg[]): boolean => legs.every((l) => l.amount > 0) && legs.some((l) => (l.income ?? 0) > 0);

/** What a person would say happened, from the legs of one transaction. */
function describe(legs: Leg[]): { description: string; merchantName: string | null } {
  const out = legs.filter((l) => l.amount < 0);
  const inn = legs.filter((l) => l.amount > 0);
  const list = (ls: Leg[]) => ls.map((l) => `${tokenAmount(l.amount)} ${l.symbol}`).join(' + ');
  if (out.length && inn.length) return { description: `Swapped ${list(out)} for ${list(inn)}`, merchantName: null };
  if (out.length) return { description: `Sent ${list(out)}`, merchantName: null };
  // Blockchain Network Fees and Crypto Income are found by these words (see merchants.ts)
  if (isIncome(legs)) return { description: `Crypto income: received ${list(inn)}`, merchantName: 'Crypto income' };
  return { description: `Received ${list(inn)}`, merchantName: null };
}

/** The rows one Awaken transaction makes for one of this connection's wallets. */
export function rowsFor(t: Target, accountId: string, txn: awaken.AwakenTransaction, currency: string): IncomingTransaction[] {
  const legs: Leg[] = [];
  let own = false;
  for (const x of txn.transfers) {
    const into = x.toAccountId === accountId;
    const outOf = x.fromAccountId === accountId;
    // between two addresses of this same wallet, or not this wallet's
    if (into === outOf) continue;
    // no value: cannot be put in dollars, and usually spam
    if (x.fiatAmountCents == null) continue;
    const sign = into ? 1 : -1;
    if (x.direction === 'internal' || x.direction === 'split_internal') own = true;
    legs.push({
      symbol: x.asset?.symbol || x.asset?.name || 'token',
      amount: sign * Math.abs(Number(x.amount ?? 0)),
      cents: sign * Math.abs(x.fiatAmountCents),
      gain: x.gainCents,
      income: x.incomeCents,
      basis: x.basisCents,
      proceeds: x.proceedsCents,
    });
  }
  const at = new Date(txn.timestamp);
  const base = txn.hash ? `${t.chain.id}:${txn.hash}` : `awaken:${txn.key}`;
  const common = { postedDate: at.toISOString().slice(0, 10), occurredAt: at.toISOString(), currency, network: t.chain.id, txHash: txn.hash ?? null };
  const rows: IncomingTransaction[] = [];
  const cents = legs.reduce((sum, l) => sum + l.cents, 0);
  if (legs.length && cents !== 0) {
    const { description, merchantName } = describe(legs);
    rows.push({
      ...common,
      externalId: base,
      amount: cents,
      description: description.slice(0, 300),
      merchantName,
      // money between the company's own wallets: matched as a transfer, never a category
      ...(own && { ownTransfer: true }),
      raw: {
        chain: t.chain.id,
        awaken: { key: txn.key, id: txn.id, label: txn.label },
        legs: legs.map((l) => ({ symbol: l.symbol, amount: l.amount, usd: l.cents / 100, gain: l.gain, income: l.income, basis: l.basis, proceeds: l.proceeds })),
      },
    });
  }
  const paid = txn.fees.filter((f) => f.accountId === accountId && (f.fiatAmountCents ?? 0) >= 1);
  if (paid.length) {
    const feeCents = paid.reduce((sum, f) => sum + (f.fiatAmountCents ?? 0), 0);
    const what = paid.map((f) => `${tokenAmount(Number(f.amount ?? 0))} ${f.asset?.symbol ?? ''}`.trim()).join(' + ');
    rows.push({
      ...common,
      externalId: `${base}:fee`,
      amount: -feeCents,
      description: `${t.chain.name} network fee: ${what}`.slice(0, 300),
      merchantName: `${t.chain.name} network fee`,
      raw: { chain: t.chain.id, awaken: { key: txn.key, id: txn.id }, fee: what },
    });
  }
  return rows;
}

/** How long a transaction Awaken has not valued yet is waited for before it comes in with what it has. */
const VALUE_WAIT_MS = 2 * 24 * 3_600_000;
/** No more than this many pages of 500 in one sync, so it ends in reasonable time; the next one goes on. */
const MAX_PAGES = 40;

/**
 * Everything new for these wallets since the cursor. A transaction Awaken is still valuing stops the read just
 * before it, so it comes in valued next time, unless Awaken has been at it for two days.
 */
async function readNew(ref: string, targets: Target[], accounts: Record<string, string>, from: string | null, now: number) {
  const byAccount = new Map(targets.filter((t) => accounts[keyOf(t)]).map((t) => [accounts[keyOf(t)]!, t]));
  const rows: { accountExternalId: string; transaction: IncomingTransaction }[] = [];
  const touched = new Set<string>();
  let cursor = from;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await awaken.transactionsPage(ref, cursor);
    for (const txn of got.transactions) {
      if (!txn.valued && now - Date.parse(txn.addedAt) < VALUE_WAIT_MS) return { rows, cursor, touched };
      cursor = txn.cursor;
      if (txn.isSpam) continue;
      const involved = new Set([...txn.transfers.flatMap((x) => [x.fromAccountId, x.toAccountId]), ...txn.fees.map((f) => f.accountId)]);
      for (const id of involved) {
        const t = id ? byAccount.get(id) : undefined;
        if (!t) continue;
        const made = rowsFor(t, id!, txn, got.currency);
        if (made.length) touched.add(keyOf(t));
        for (const transaction of made) rows.push({ accountExternalId: keyOf(t), transaction });
      }
    }
    cursor = got.nextCursor ?? cursor;
    if (!got.hasMore) break;
  }
  return { rows, cursor, touched };
}

// ---------------------------------------------------------------- what the wallets hold now

/** No more than this many tokens are listed for a wallet. */
const MAX_HOLDINGS = 100;

/**
 * A token's picture, only from image servers Awaken or a price service runs: anyone can make a token, and a
 * picture on its maker's server would tell them who looks at it.
 */
const LOGO_HOSTS = ['assets.awaken.tax', 'coin-images.coingecko.com', 'assets.coingecko.com', 'static.debank.com', 'cdn.helius-rpc.com'];
export const tokenLogo = (url: string | null | undefined): string | undefined => {
  if (!url || !URL.canParse(url)) return undefined;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && LOGO_HOSTS.includes(hostname) ? url : undefined;
};

/** What each of the company's Awaken accounts holds, by Awaken account id. */
async function holdingsBy(ref: string): Promise<Map<string, Held>> {
  const read = await awaken.holdings(ref);
  return new Map(
    read.accounts.map((a) => [
      a.accountId,
      {
        balance: Math.round(a.totalFiatAmountCents),
        holdings: a.holdings
          .map((h): Holding => {
            const logo = tokenLogo(h.iconImageUrl);
            return { token: h.contractAddress ?? 'native', symbol: h.symbol, amount: Number(h.amount), value: Math.round(h.fiatAmountCents ?? 0), ...(logo && { logo }) };
          })
          .filter((h) => h.value > 0)
          .sort((x, y) => y.value - x.value)
          .slice(0, MAX_HOLDINGS),
      },
    ]),
  );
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
      throw new ProviderError(`${short(word)} is not an address Ducat can read. Use addresses that start with 0x (${WALLET_CHAINS.filter((c) => c.family === 'evm').map((c) => c.name).join(', ')}) or Solana addresses.`);
    }
  }
  if (seen.size === 0) throw new ProviderError('Add at least one wallet address.');
  if (seen.size > MAX_PORTFOLIO) throw new ProviderError(`A portfolio holds up to ${MAX_PORTFOLIO} addresses. Split the rest into a second portfolio.`);
  return out;
}

/** A connection is a portfolio when it was given a list of addresses, and a single wallet when given a network and an address. */
const isPortfolio = (credentials: Record<string, string>): boolean => credentials.addresses != null;

function targetsOf(credentials: Record<string, string>): Target[] {
  if (isPortfolio(credentials)) return portfolioTargets(credentials.addresses);
  const chain = walletChain(credentials.network);
  return [{ chain, address: walletAddress(chain, credentials.address) }];
}

function userOf(context: ProviderContext | undefined): string {
  if (!context?.companyId) throw new ProviderError('Wallets are read for a company, and none was given.');
  return awaken.awakenUser(context.companyId);
}

function requireAwaken(): void {
  const ready = chainReadiness(WALLET_CHAINS[0]!);
  if (!ready.available) throw new ProviderError(`Crypto wallets are not set up on this server. ${ready.note}`);
}

/** How often Awaken is asked to read new history. Its own schedule reads wallets too; this keeps Ducat current. */
const ASK_EVERY_MS = 50 * 60_000;

async function sync(credentials: Record<string, string>, cursor: string | null, context: ProviderContext | undefined): Promise<SyncResult> {
  requireAwaken();
  const ref = userOf(context);
  const targets = targetsOf(credentials);
  // a cursor from before Awaken starts at the beginning: rows already here keep their keys and are not brought in twice
  const from = readCursor<Cursor>(cursor, 2);
  const { accounts, added } = await awakenAccounts(ref, targets);
  const now = Date.now();
  let askedAt = from?.askedAt;
  if (added.length || !askedAt || now - askedAt > ASK_EVERY_MS) {
    // the ones just added are being read already
    const ids = Object.values(accounts).filter((id) => !added.includes(id));
    if (ids.length) await awaken.startSync(ref, ids);
    askedAt = now;
  }
  const read = await readNew(ref, targets, accounts, from?.awaken ?? null, now);
  // the balance is worth having but not worth failing the sync for: the history still comes in without it
  const held = await holdingsBy(ref).catch(() => null);
  const seen = new Set(from?.seen ?? []);
  for (const key of read.touched) seen.add(key);
  const result: SyncResult = { accounts: [], transactions: read.rows };
  for (const t of targets) {
    const key = keyOf(t);
    const h = accounts[key] ? (held?.get(accounts[key]!) ?? null) : null;
    if (h && h.balance > 0) seen.add(key);
    // a single wallet is always an account; in a portfolio, an address is only an account on the chains it has been used on
    if (isPortfolio(credentials) && !seen.has(key)) continue;
    result.accounts.push(accountOf(t, held ? (h ?? { balance: 0, holdings: [] }) : null));
  }
  result.cursor = JSON.stringify({ v: 2, awaken: read.cursor, accounts, seen: [...seen], askedAt } satisfies Cursor);
  return result;
}

/** What the wallets hold now, read every hour: one call for all of a company's wallets. Only wallets a sync has found. */
async function readBalances(credentials: Record<string, string>, cursor: string | null, context: ProviderContext | undefined): Promise<ReadBalance[]> {
  const from = readCursor<Cursor>(cursor, 2);
  if (!from || !awaken.awakenConfigured()) return [];
  const held = await holdingsBy(userOf(context));
  const out: ReadBalance[] = [];
  for (const t of targetsOf(credentials)) {
    const key = keyOf(t);
    const id = from.accounts[key];
    if (!id || (isPortfolio(credentials) && !from.seen.includes(key))) continue;
    out.push({ externalId: key, ...(held.get(id) ?? { balance: 0, holdings: [] }) });
  }
  return out;
}

// ---------------------------------------------------------------- the provider

export const walletProvider: Provider = {
  id: 'wallet',
  async connect(credentials, context): Promise<{ displayName: string; externalId: string; credentials: Record<string, string>; accounts: string[] }> {
    const targets = targetsOf(credentials);
    requireAwaken();
    // Awaken starts reading them now, so the first sync finds history waiting
    if (context) await awakenAccounts(userOf(context), targets);
    if (isPortfolio(credentials)) {
      const sorted = [...new Set(targets.map((t) => t.address))].sort();
      const name = credentials.name?.trim().slice(0, 80);
      return {
        displayName: name || `Crypto portfolio (${sorted.length} ${sorted.length === 1 ? 'address' : 'addresses'})`,
        externalId: `portfolio:${createHash('sha256').update(sorted.join('\n')).digest('hex').slice(0, 24)}`,
        credentials: { addresses: sorted.join('\n') },
        accounts: targets.map(keyOf),
      };
    }
    const t = targets[0]!;
    return {
      displayName: `${t.chain.name} wallet ${short(t.address)}`,
      externalId: keyOf(t),
      credentials: { network: t.chain.id, address: t.address },
      accounts: [keyOf(t)],
    };
  },
  sync: (credentials, cursor, opts) => sync(credentials, cursor, opts?.companyId ? { companyId: opts.companyId } : undefined),
  balances: (credentials, cursor, context) => readBalances(credentials, cursor, context),
};
