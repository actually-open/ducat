import { createHash } from 'node:crypto';
import type { CryptoImport, CryptoTransactionIn, Holding, IncomingTransaction, Provider, ProviderContext, ReadBalance, SyncOptions, SyncResult } from '@florin/core';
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
  id: 'ethereum' | 'base' | 'arbitrum' | 'polygon' | 'bsc' | 'optimism' | 'hyperevm' | 'avalanche' | 'tempo' | 'solana';
  name: string;
  family: 'evm' | 'solana';
  /** How Awaken names the chain. */
  awaken: string;
}

export const WALLET_CHAINS: WalletChain[] = [
  { id: 'ethereum', name: 'Ethereum', family: 'evm', awaken: 'ethereum' },
  { id: 'base', name: 'Base', family: 'evm', awaken: 'base' },
  { id: 'arbitrum', name: 'Arbitrum', family: 'evm', awaken: 'arbitrum' },
  { id: 'polygon', name: 'Polygon', family: 'evm', awaken: 'polygon' },
  { id: 'bsc', name: 'BNB Chain', family: 'evm', awaken: 'bsc' },
  { id: 'optimism', name: 'Optimism', family: 'evm', awaken: 'optimism' },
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
  /** When Ducat last looked for transactions Awaken recalculated, in ms. */
  versionsAt?: number;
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
async function awakenAccounts(ref: string, targets: Target[]): Promise<{ accounts: Record<string, string>; added: string[]; all: awaken.AwakenAccount[] }> {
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
        existing.push(made);
      }
    } catch (err) {
      failed ??= err;
    }
  }
  if (Object.keys(accounts).length === 0 && failed) throw failed;
  return { accounts, added, all: existing };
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
  // a cross-chain swap is one transaction with a hash on each chain: this wallet's, or none rather than the other chain's
  const txHash = t.chain.awaken === txn.provider ? txn.hash : txn.mergedFrom?.find((m) => m.provider === t.chain.awaken)?.hash;
  const base = txn.hash ? `${t.chain.id}:${txn.hash}` : `awaken:${txn.key}`;
  const common = { postedDate: at.toISOString().slice(0, 10), occurredAt: at.toISOString(), currency, network: t.chain.id, txHash: txHash ?? null };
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
 * before it, so it comes in valued next time (`waiting`), unless Awaken has been at it for two days or is `done`
 * working: then it has no value to come. One that is hidden (as the half of a merged swap is) or spam never gets one.
 */
async function readNew(ref: string, targets: Target[], accounts: Record<string, string>, from: string | null, now: number, walletOf: WalletOf, done: boolean) {
  const rows: { accountExternalId: string; transaction: IncomingTransaction }[] = [];
  const crypto: CryptoTransactionIn[] = [];
  const read: awaken.AwakenTransaction[] = [];
  const touched = new Set<string>();
  let cursor = from;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = await awaken.transactionsPage(ref, cursor);
    for (const txn of got.transactions) {
      if (!done && stillValuing(txn) && now - Date.parse(txn.addedAt) < VALUE_WAIT_MS) return { rows, crypto, read, cursor, touched, waiting: true };
      cursor = txn.cursor;
      const made = toRows(targets, accounts, txn, got.currency, walletOf);
      if (!made) continue;
      for (const r of made.rows) {
        touched.add(r.accountExternalId);
        rows.push(r);
      }
      crypto.push(made.crypto);
      read.push(txn);
    }
    cursor = got.nextCursor ?? cursor;
    if (!got.hasMore) break;
  }
  return { rows, crypto, read, cursor, touched, waiting: false };
}

const stillValuing = (txn: awaken.AwakenTransaction): boolean => !txn.valued && !txn.isHidden && !txn.isSpam;

/** An Awaken account's wallet in Ducat's terms (base:0xabc), whichever connection holds it; null when it is not a wallet. */
type WalletOf = (awakenAccountId: string | null | undefined) => string | null;

function walletResolver(all: awaken.AwakenAccount[]): WalletOf {
  const map = new Map<string, string>();
  for (const a of all) {
    const chain = WALLET_CHAINS.find((c) => c.awaken === a.provider);
    if (!chain || !a.walletAddress) continue;
    map.set(a.id, `${chain.id}:${chain.family === 'evm' ? a.walletAddress.toLowerCase() : a.walletAddress}`);
  }
  return (id) => (id ? (map.get(id) ?? null) : null);
}

/**
 * One Awaken transaction: the feed rows it makes for this connection's wallets, and everything Awaken knows about
 * it (what moved, the lines it booked) for the books. Null for spam and for one none of these wallets is in.
 */
function toRows(targets: Target[], accounts: Record<string, string>, txn: awaken.AwakenTransaction, currency: string, walletOf: WalletOf) {
  const byAccount = new Map(targets.filter((t) => accounts[keyOf(t)]).map((t) => [accounts[keyOf(t)]!, t]));
  const involved = new Set([
    ...txn.transfers.flatMap((x) => [x.fromAccountId, x.toAccountId]),
    ...txn.fees.map((f) => f.accountId),
    ...(txn.entries ?? []).map((e) => e.accountId),
  ]);
  const mine = [...involved].filter((id): id is string => !!id && byAccount.has(id));
  if (!mine.length) return null;
  // spam and what Awaken hides never become rows, but are kept, excluded, so the daily check knows them and does not read them again
  if (txn.isSpam || txn.isHidden) return { rows: [], crypto: cryptoOf(txn, walletOf, []) };
  const rows: { accountExternalId: string; transaction: IncomingTransaction }[] = [];
  for (const id of mine) {
    const t = byAccount.get(id)!;
    for (const transaction of rowsFor(t, id, txn, currency)) rows.push({ accountExternalId: keyOf(t), transaction });
  }
  return { rows, crypto: cryptoOf(txn, walletOf, rows) };
}

const cents = (n: number | null | undefined): number | null => (n == null ? null : Math.round(n));

function cryptoOf(txn: awaken.AwakenTransaction, walletOf: WalletOf, rows: { accountExternalId: string; transaction: IncomingTransaction }[]): CryptoTransactionIn {
  const chain = WALLET_CHAINS.find((c) => c.awaken === txn.provider)?.id ?? txn.provider;
  const symbolOf = new Map<string, string>();
  for (const x of txn.transfers) if (x.asset?.id && x.asset.symbol) symbolOf.set(x.asset.id, x.asset.symbol);
  for (const f of txn.fees) if (f.asset?.id && f.asset.symbol) symbolOf.set(f.asset.id, f.asset.symbol);
  return {
    awakenKey: txn.key,
    awakenId: txn.id,
    chain,
    txHash: txn.hash,
    occurredAt: txn.timestamp,
    label: txn.label,
    title: txn.title,
    ledgerVersion: txn.ledgerVersion ?? null,
    excluded: txn.isHidden || txn.isSpam,
    link: txn.link ?? null,
    rows: rows.map((r) => ({ accountExternalId: r.accountExternalId, externalId: r.transaction.externalId })),
    transfers: [
      ...txn.transfers.map((x) => ({
        kind: 'transfer' as const,
        direction: x.direction,
        fromWallet: walletOf(x.fromAccountId),
        toWallet: walletOf(x.toAccountId),
        assetSymbol: x.asset?.symbol ?? null,
        assetName: x.asset?.name ?? null,
        assetLogo: tokenLogo(x.asset?.iconImageUrl) ?? null,
        amount: x.amount,
        value: cents(x.fiatAmountCents),
        basis: cents(x.basisCents),
        proceeds: cents(x.proceedsCents),
        gain: cents(x.gainCents),
        income: cents(x.incomeCents),
      })),
      ...txn.fees.map((f) => ({
        kind: 'fee' as const,
        direction: 'sent',
        fromWallet: walletOf(f.accountId),
        toWallet: null,
        assetSymbol: f.asset?.symbol ?? null,
        assetName: f.asset?.name ?? null,
        assetLogo: tokenLogo(f.asset?.iconImageUrl) ?? null,
        amount: f.amount,
        value: cents(f.fiatAmountCents),
        basis: null,
        proceeds: null,
        gain: null,
        income: null,
      })),
    ],
    lines: (txn.entries ?? [])
      .filter((e) => e.ledgerAccountId && Math.round(e.fiatAmountCents) !== 0)
      .map((e) => {
        const value = Math.round(e.fiatAmountCents);
        // a negative amount is the other side
        const debit = (e.direction === 'debit') === value > 0;
        return {
          awakenLedgerAccountId: e.ledgerAccountId!,
          wallet: walletOf(e.accountId),
          debit: debit ? Math.abs(value) : 0,
          credit: debit ? 0 : Math.abs(value),
          assetSymbol: (e.assetId && symbolOf.get(e.assetId)) || null,
          amount: e.amount,
          lots: e.lots ?? [],
        };
      }),
  };
}

/** How often Ducat looks for transactions Awaken recalculated or removed. */
const VERSIONS_EVERY_MS = 20 * 3_600_000;

/**
 * Everything that differs between Awaken and what Ducat holds, found both ways. Awaken lists every transaction's key
 * and ledger version (5,000 to a page); against what Ducat booked:
 * - a key Ducat lacks is new: one a re-import or a late backfill put behind the paging cursor, which pages by when a
 *   transaction happened;
 * - a different version was recalculated (a cost basis moved, a sale took another lot);
 * - a key missing from the list may have been removed. The list takes several requests, and a re-import between two of
 *   them gives a transaction a new id that can land on a page already read, so Awaken is asked about each missing key
 *   directly, and only those it confirms are gone count as removed.
 * New and changed ones are then read whole, 200 to a call. `everything` (Sync ledger) reads every one again.
 * `chains` keeps out new keys on chains this connection does not read: another connection's wallets.
 */
async function readChanged(ref: string, known: Map<string, string>, chains: Set<string>, everything = false, done = false) {
  const theirs = new Map<string, string>();
  let cursor: string | null = null;
  for (let page = 0; page < 1_000; page++) {
    const got = await awaken.ledgerVersions(ref, cursor);
    for (const v of got.versions) theirs.set(v.key, v.version);
    cursor = got.nextCursor;
    if (!got.hasMore) break;
  }
  const wanted = [...theirs]
    .filter(([key, version]) => (known.has(key) ? everything || known.get(key) !== version : chains.has(key.slice(0, key.indexOf(':')))))
    .map(([key]) => ({ key, version: '' }));
  // an Awaken user that lists nothing at all was more likely reset than emptied: nothing is removed on its word
  const missing = theirs.size ? [...known].filter(([key]) => !theirs.has(key)).map(([key, version]) => ({ key, version: everything ? '' : version })) : [];
  const asked = [...wanted, ...missing];
  const removed: string[] = [];
  const txns: awaken.AwakenTransaction[] = [];
  let currency = 'USD';
  for (let i = 0; i < asked.length; i += awaken.LEDGER_BATCH) {
    const got = await awaken.compareLedger(ref, asked.slice(i, i + awaken.LEDGER_BATCH));
    currency = got.currency;
    removed.push(...got.removed.filter((key) => known.has(key)));
    // a new one Awaken is still valuing waits: it is still new next time
    txns.push(...got.transactions.filter((t) => done || !stillValuing(t) || known.has(t.key)));
  }
  return { txns, removed, currency };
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
/** What each Awaken account holds; an account Awaken could not read is left out, so its balance stays unknown. */
async function holdingsBy(ref: string): Promise<Map<string, Held>> {
  const read = await awaken.holdings(ref);
  return new Map(
    read.accounts
      .filter((a) => a.balanceStatus !== 'unavailable' && a.holdings != null && a.totalFiatAmountCents != null)
      .map((a) => [
      a.accountId,
      {
        balance: Math.round(a.totalFiatAmountCents!),
        holdings: a.holdings!
          .map((h): Holding => {
            const logo = tokenLogo(h.iconImageUrl);
            return {
              token: h.contractAddress ?? 'native',
              symbol: h.symbol,
              amount: Number(h.amount),
              value: Math.round(h.fiatAmountCents ?? 0),
              ...(logo && { logo }),
              ...(h.costBasisCents != null && { costBasis: Math.round(h.costBasisCents) }),
            };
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

async function sync(credentials: Record<string, string>, cursor: string | null, opts: SyncOptions | undefined): Promise<SyncResult> {
  requireAwaken();
  const ref = userOf(opts?.companyId ? { companyId: opts.companyId } : undefined);
  const targets = targetsOf(credentials);
  // a cursor from before Awaken starts at the beginning: rows already here keep their keys and are not brought in twice
  const from = readCursor<Cursor>(cursor, 2);
  const { accounts, added, all } = await awakenAccounts(ref, targets);
  const walletOf = walletResolver(all);
  const now = Date.now();
  let askedAt = from?.askedAt;
  // Awaken answers at once and reads after: what it finds is there a little later
  let asked = added.length > 0;
  // Sync ledger asks Awaken to read the wallets again too
  if (!opts?.recalculated && (opts?.resyncLedger || added.length || !askedAt || now - askedAt > ASK_EVERY_MS)) {
    // the ones just added are being read already
    const ids = Object.values(accounts).filter((id) => !added.includes(id));
    if (ids.length) await awaken.startSync(ref, ids);
    asked = true;
    askedAt = now;
  }
  const read = await readNew(ref, targets, accounts, from?.awaken ?? null, now, walletOf, !!opts?.recalculated);
  // Awaken's chart, and what it recalculated in what Ducat holds, about once a day
  const crypto: CryptoImport = { ledgerAccounts: [], transactions: read.crypto, removedKeys: [], ...(opts?.resyncLedger ? { refresh: true } : {}) };
  let versionsAt = from?.versionsAt;
  const changedTxns: awaken.AwakenTransaction[] = [];
  if (from && opts?.cryptoVersions && (opts.resyncLedger || opts.recalculated || !versionsAt || now - versionsAt > VERSIONS_EVERY_MS)) {
    const changed = await readChanged(ref, await opts.cryptoVersions(), new Set(targets.map((t) => t.chain.awaken)), opts.resyncLedger, opts.recalculated);
    changedTxns.push(...changed.txns);
    for (const txn of changed.txns) {
      const made = toRows(targets, accounts, txn, changed.currency, walletOf);
      if (!made) continue;
      crypto.transactions.push(made.crypto);
      // and its rows: one the paging cursor had passed, or that another wallet's sync brought in first, has none here yet
      read.rows.push(...made.rows);
    }
    crypto.removedKeys = changed.removed;
    versionsAt = now;
  }
  if (opts?.resyncLedger || crypto.transactions.length || crypto.removedKeys.length) {
    const chart = new Map((await awaken.ledgerAccounts(ref)).map((a) => [a.id, a]));
    // and any account a line names that the chart left out
    for (const t of [...read.read, ...changedTxns]) for (const e of t.entries ?? []) if (e.ledgerAccount && !chart.has(e.ledgerAccount.id)) chart.set(e.ledgerAccount.id, e.ledgerAccount);
    crypto.ledgerAccounts = [...chart.values()].map((a) => ({ awakenId: a.id, name: a.name, classification: a.classification, type: a.type, subType: a.subType }));
  }
  // the balance is worth having but not worth failing the sync for: the history still comes in without it
  const held = await holdingsBy(ref).catch(() => null);
  const seen = new Set(from?.seen ?? []);
  for (const key of read.touched) seen.add(key);
  const result: SyncResult = { accounts: [], transactions: read.rows, crypto, ...(asked || read.waiting ? { arriving: true } : {}) };
  for (const t of targets) {
    const key = keyOf(t);
    // an account Awaken listed but could not read is not in `held`: unknown, not empty
    const listed = accounts[key] ? held?.has(accounts[key]!) : false;
    const h = listed ? held!.get(accounts[key]!)! : null;
    if (h && h.balance > 0) seen.add(key);
    // a single wallet is always an account; in a portfolio, an address is only an account on the chains it has been used on
    if (isPortfolio(credentials) && !seen.has(key)) continue;
    result.accounts.push(accountOf(t, h));
  }
  result.cursor = JSON.stringify({ v: 2, awaken: read.cursor, accounts, seen: [...seen], askedAt, versionsAt } satisfies Cursor);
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
    // one Awaken could not read keeps the balance it had
    const h = held.get(id);
    if (h) out.push({ externalId: key, ...h });
  }
  return out;
}

// ---------------------------------------------------------------- two transactions that are one move

/** Awaken's ids for these keys now: an id changes when Awaken re-imports the wallet, the key does not. */
async function idsOf(ref: string, keys: string[]): Promise<string[]> {
  const found = await awaken.compareLedger(ref, keys.map((key) => ({ key, version: '' })));
  return keys.map((key) => {
    const txn = found.transactions.find((t) => t.key === key);
    if (!txn) throw new ProviderError('One of these transactions is no longer on record. Sync the wallet, then try again.');
    return txn.id;
  });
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
  sync: (credentials, cursor, opts) => sync(credentials, cursor, opts),
  balances: (credentials, cursor, context) => readBalances(credentials, cursor, context),
  async link({ type, keys }, context) {
    requireAwaken();
    const ref = userOf(context);
    return awaken.linkTransactions(ref, type, (await idsOf(ref, keys)) as [string, string]);
  },
  async unlink(key, context) {
    requireAwaken();
    const ref = userOf(context);
    await awaken.unlinkTransaction(ref, (await idsOf(ref, [key]))[0]!);
  },
  recalculating: async (context) => (await awaken.importing(userOf(context))) || (await awaken.recalculating(userOf(context))),
};
