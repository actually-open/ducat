import { type CryptoImport, type LedgerResync, CRYPTO_CLEARING, cryptoVersions, importCrypto, REALIZED_GAINS, settleCryptoDefaults } from './crypto-ledger';
import { CONNECTION_COVERED, mayAddConnection, plansEnforced, requireCoveredConnection, requireRoomForConnection } from './plans';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { accountByCode, nextChildCode, SYSTEM } from './accounts';
import { audit, emit } from './audit';
import { categorizeTransactions, type CategorizeResult, type ModelSuggester } from './categorizer';
import { type Ctx, fail, requireHumanAdmin, requirePropose, requireRead } from './ctx';
import type { Db } from './db';
import { postEntryIn, reverseEntryIn } from './entries';
import { assertDate } from './money';
import { addressExplorer } from './onchain';
import type { MerchantLogo } from './merchants';
import { ingestTransactions, type IncomingTransaction } from './transactions';
import { vendorLogo, vendorSites } from './vendors';
import { currentSecretsKey, secretsKey } from './secretkeys';

export type ProviderId = 'mercury' | 'brex' | 'stripe' | 'stripe_treasury' | 'shopify' | 'whop' | 'coinbase' | 'slash' | 'rho' | 'meow' | 'ramp' | 'plaid' | 'csv' | 'demo' | 'wallet';
export type SourceKind = 'checking' | 'savings' | 'credit_card' | 'processor' | 'other' | 'wallet';

/** One coin or token in a wallet, as it was at the last sync. */
export interface Holding {
  /** 'native' for the chain's own coin, else the token's contract or mint. */
  token: string;
  symbol: string;
  /** Whole tokens. */
  amount: number;
  /** What it was worth then, in minor units. */
  value: number;
  /** A picture of it, from an image server Awaken or a price service runs, when there is one. */
  logo?: string;
  /** What it cost, in minor units, from Awaken's ledger; it moves when Awaken recalculates. */
  costBasis?: number;
}

export interface ProviderAccount {
  externalId: string;
  name: string;
  mask?: string | null;
  kind: SourceKind;
  currency?: string;
  /**
   * Balance as the institution reports it, in minor units. For a credit card
   * this is the amount owed, as a positive number.
   */
  balance?: number | null;
  /** For a wallet: what makes up the balance. Read together with it, and kept only when the balance is. */
  holdings?: Holding[] | null;
}

export interface SyncResult {
  accounts: ProviderAccount[];
  transactions: { accountExternalId: string; transaction: IncomingTransaction }[];
  /** Opaque position to resume from next time. */
  cursor?: string | null;
  /**
   * Older history is still being read, a bounded amount per sync. While it is, each sync is treated as part of
   * the history import: quiet, and moving the opening balance back as older lines arrive.
   */
  historyPending?: boolean;
  /** For wallets read through Awaken: what moved, the lines Awaken booked, and its chart (see crypto-ledger.ts). */
  crypto?: CryptoImport;
  /** For wallets: Awaken is still reading or valuing transactions, so there is more to come in a moment. */
  arriving?: boolean;
}

/**
 * A feed. Each provider turns its own API into accounts and signed
 * transactions (positive is money into the account); everything after that is
 * shared.
 */
export interface Provider {
  id: ProviderId;
  /**
   * Check the credentials and describe the connection. A provider that trades
   * what it was given for something longer-lived (a Plaid public token for an
   * access token) returns the credentials to store instead.
   */
  connect(
    credentials: Record<string, string>,
    context?: ProviderContext,
  ): Promise<{
    displayName: string;
    externalId?: string | null;
    credentials?: Record<string, string>;
    /**
     * The accounts this connection will hold, by their externalId, when they are known up front (a wallet's
     * address). Connecting is refused while another connection to the same provider already holds one.
     */
    accounts?: string[];
  }>;
  sync(credentials: Record<string, string>, cursor: string | null, opts?: SyncOptions): Promise<SyncResult>;
  /**
   * True when sync honours `opts.from`. A connection's first sync reads its first year, so it is ready quickly;
   * the sync after that asks such a provider for everything from HISTORY_FROM, once.
   */
  history?: boolean;
  /**
   * What the accounts are worth now, without reading their history: for holdings whose price moves between syncs.
   * One that cannot be read is left out, and keeps the balance it has. Throws when none could be.
   */
  balances?(credentials: Record<string, string>, cursor: string | null, context?: ProviderContext): Promise<ReadBalance[]>;
  /** For wallets: says two transactions (by Awaken key) are one move of the company's own money, and recalculates. */
  link?(input: { type: 'internal_transfer' | 'bridge'; keys: [string, string] }, context: ProviderContext): Promise<{ id: string; type: string }>;
  /** Takes apart the link one transaction is in, and recalculates. */
  unlink?(key: string, context: ProviderContext): Promise<void>;
  /** Whether wallets are still being read from the chain, or a recalculation is still running. */
  recalculating?(context: ProviderContext): Promise<boolean>;
}

/** Who a provider is working for, for one that keeps its own record of each company (Awaken, for wallets). */
export interface ProviderContext {
  companyId: string;
}

/** A balance read between syncs. */
export interface ReadBalance {
  externalId: string;
  /** Minor units. */
  balance: number;
  holdings: Holding[] | null;
}

export interface SyncOptions {
  /** Read from this day (YYYY-MM-DD) instead of where the cursor says, and return the cursor as usual. */
  from?: string;
  /** The company the connection belongs to. */
  companyId?: string;
  /** Each crypto transaction Ducat holds, by Awaken key, with the ledger version it holds. */
  cryptoVersions?: () => Promise<Map<string, string>>;
  /** Sync ledger: read every crypto transaction Ducat holds again from Awaken, in batches, whatever its version. */
  resyncLedger?: boolean;
  /** Awaken has just finished reading and recalculating: take what it has now, without asking it to start again. */
  recalculated?: boolean;
}

/** How far back a connection's one full-history read asks: before any feed Ducat reads was opened. */
export const HISTORY_FROM = '2010-01-01';

const providers = new Map<ProviderId, Provider>();

export function registerProvider(provider: Provider): void {
  providers.set(provider.id, provider);
}

export function getProvider(id: ProviderId): Provider {
  const p = providers.get(id);
  if (!p) return fail('validation', `The ${id} integration is not available on this server.`);
  return p;
}

let whenArriving: ((companyId: string) => Promise<void>) | null = null;
/** What to do when a wallet's sync ends before Awaken is done: the server waits for it, then books the rest (bookRecalculated). */
export function onWalletArriving(run: ((companyId: string) => Promise<void>) | null): void {
  whenArriving = run;
}

export const availableProviders = (): ProviderId[] => [...providers.keys()];

/** Where wallets go in the chart: an asset account of their own, beside cash. */
export const DIGITAL_ASSETS = '1400';
/** What a wallet pays to have its transactions on chain. */
export const NETWORK_FEES = '6820';
/** Staking, rewards and airdrops a wallet received. */
export const CRYPTO_INCOME = '7200';
/**
 * Crypto is kept at fair value (ASU 2023-08): what it gained or lost since it came in is booked here, each time
 * the books are brought to what the wallets hold. A sale needs no account of its own: what it realized is already
 * in the value booked before it.
 */
export const DIGITAL_ASSET_GAINS = '7310';

/** The accounts crypto needs, made the first time a company has a wallet; an account already at a code is kept. */
const CRYPTO_ACCOUNTS: [code: string, name: string, type: string, subtype: string][] = [
  [DIGITAL_ASSETS, 'Digital Assets', 'asset', 'digital_asset'],
  [NETWORK_FEES, 'Blockchain Network Fees', 'expense', 'operating'],
  [CRYPTO_INCOME, 'Crypto Income', 'other_income', 'other'],
  [DIGITAL_ASSET_GAINS, 'Unrealized Gain (Loss) on Digital Assets', 'other_income', 'other'],
  [REALIZED_GAINS, 'Realized Gain (Loss) on Digital Assets', 'other_income', 'other'],
  // crypto that came from or went to somewhere outside the wallets, until it is matched with the other side
  [CRYPTO_CLEARING, 'Crypto Clearing', 'asset', 'current_asset'],
];

async function ensureDigitalAssets(db: Db, companyId: string): Promise<void> {
  for (const [code, name, type, subtype] of CRYPTO_ACCOUNTS) {
    await db.query(
      `insert into accounts (company_id, code, name, type, subtype)
       select $1, $2, $3, $4, $5
        where not exists (select 1 from accounts where company_id = $1 and code = $2)`,
      [companyId, code, name, type, subtype],
    );
  }
}

// ---------------------------------------------------------------- credentials at rest

/**
 * Whether this looks like a developer's own machine: not production, not on a host, and a database that is
 * embedded or local. Only there may credentials be sealed with the fixed development key.
 */
export function developing(): boolean {
  if (process.env.NODE_ENV === 'production' || process.env.RENDER) return false;
  const url = process.env.DATABASE_URL;
  if (!url) return true;
  try {
    return ['localhost', '127.0.0.1', '[::1]', 'db'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function key(): Buffer {
  const secret = process.env.FLORIN_SECRET_KEY;
  if (!secret) {
    if (!developing()) {
      throw new Error('FLORIN_SECRET_KEY must be set to store provider credentials.');
    }
    // development only: a fixed key so the embedded database stays readable across restarts
    return createHash('sha256').update('florin-development-key').digest();
  }
  return createHash('sha256').update(secret).digest();
}

/**
 * Seal a secret. With KMS, under the secrets key KMS wraps: "v2.<key id>.<iv>.<tag>.<body>". Without it, under
 * the key FLORIN_SECRET_KEY gives: "v1.<iv>.<tag>.<body>". Either opens with decryptCredentials.
 */
export function encryptCredentials(value: Record<string, string>): string {
  const iv = randomBytes(12);
  const current = currentSecretsKey();
  const cipher = createCipheriv('aes-256-gcm', current ? current.key : key(), iv);
  // the key's id is bound in, so a value cannot be passed off as sealed under another key
  if (current) cipher.setAAD(Buffer.from(`ducat secret:${current.id}`, 'utf8'));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const parts = [iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')];
  return (current ? ['v2', current.id, ...parts] : ['v1', ...parts]).join('.');
}

/** Whether a sealed secret is under the secrets key KMS wraps now; if not, reencryptSecrets moves it. */
export const sealedUnderCurrentKey = (stored: string): boolean => {
  const current = currentSecretsKey();
  return current ? stored.startsWith(`v2.${current.id}.`) : stored.startsWith('v1.');
};

export function decryptCredentials(stored: string | null): Record<string, string> {
  if (!stored) return {};
  const parts = stored.split('.');
  const v2 = parts[0] === 'v2';
  const [version, iv, tag, body] = v2 ? [parts[0], parts[2], parts[3], parts[4]] : parts;
  if ((version !== 'v1' && !v2) || !iv || !tag || !body || (v2 && !parts[1])) throw new Error('Unreadable credentials.');
  const decipher = createDecipheriv('aes-256-gcm', v2 ? secretsKey(parts[1]!) : key(), Buffer.from(iv, 'base64'));
  if (v2) decipher.setAAD(Buffer.from(`ducat secret:${parts[1]}`, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const text = Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(text);
}

// ---------------------------------------------------------------- connections

export interface Connection {
  id: string;
  provider: ProviderId;
  displayName: string;
  status: 'active' | 'error' | 'disconnected';
  lastSyncedAt: string | null;
  lastError: string | null;
  /** Past what the company's plan includes: it is kept, with its history, and does not sync. */
  paused: boolean;
  /** Its last year is in, or coming; everything before that is still to be read, by the sync after the first. */
  historyPending: boolean;
  accounts: SourceAccount[];
  /** The bank's or provider's logo: its own for a provider Ducat connects to directly, else the bank's website. */
  logo: MerchantLogo | null;
}

/** The website of each provider Ducat connects to directly, for its logo. */
const PROVIDER_SITES: Partial<Record<ProviderId, string>> = {
  mercury: 'mercury.com',
  brex: 'brex.com',
  stripe: 'stripe.com',
  stripe_treasury: 'stripe.com',
  shopify: 'shopify.com',
  whop: 'whop.com',
  coinbase: 'coinbase.com',
  slash: 'slash.com',
  rho: 'rho.co',
  meow: 'meow.com',
  ramp: 'ramp.com',
};

export interface SourceAccount {
  id: string;
  connectionId: string;
  name: string;
  mask: string | null;
  kind: SourceKind;
  ledgerAccountId: string;
  ledgerAccountName: string;
  reportedBalance: number | null;
  reportedBalanceAt: string | null;
  /** For a wallet: its address on the chain's block explorer. Null for anything else. */
  explorer: { url: string; name: string } | null;
  /** For a wallet: what it held at the last sync, the most valuable first. Null until a sync has read it. */
  holdings: Holding[] | null;
}

/** A wallet account is kept as "chain:address": its page on that chain's explorer. */
function walletExplorer(kind: string, externalId: string | null): { url: string; name: string } | null {
  if (kind !== 'wallet' || !externalId) return null;
  const at = externalId.indexOf(':');
  return at > 0 ? addressExplorer(externalId.slice(0, at), externalId.slice(at + 1)) : null;
}

export async function listConnections(ctx: Ctx): Promise<Connection[]> {
  requireRead(ctx);
  const [rows, accounts] = await Promise.all([
    ctx.db.query<Record<string, any>>(
      `select n.*, ($2::boolean and not ${CONNECTION_COVERED}) as paused
         from connections n where n.company_id = $1 and n.status <> 'disconnected' order by n.created_at, n.id`,
      [ctx.companyId, plansEnforced()],
    ),
    ctx.db.query<Record<string, any>>(
      `select sa.*, a.name as ledger_account_name
         from source_accounts sa join accounts a on a.id = sa.ledger_account_id
        where sa.company_id = $1 order by sa.created_at`,
      [ctx.companyId],
    ),
  ]);
  // a bank through Plaid is named for itself: its website was searched for like any vendor's
  const sites = await vendorSites(
    ctx.db,
    rows.filter((r) => r.provider === 'plaid').map((r) => r.display_name),
  );
  const list = rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    displayName: r.display_name,
    logo: PROVIDER_SITES[r.provider as ProviderId]
      ? { url: null, domain: PROVIDER_SITES[r.provider as ProviderId]! }
      : r.provider === 'plaid'
        ? vendorLogo(r.display_name, sites)
        : null,
    status: r.status,
    lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    lastError: r.last_error,
    paused: r.paused === true,
    historyPending: !r.history_synced_at && providers.get(r.provider)?.history === true,
    accounts: accounts
      .filter((a) => a.connection_id === r.id)
      .map((a) => ({
        id: a.id,
        connectionId: a.connection_id,
        name: a.name,
        mask: a.mask,
        kind: a.kind,
        ledgerAccountId: a.ledger_account_id,
        ledgerAccountName: a.ledger_account_name,
        reportedBalance: a.reported_balance,
        reportedBalanceAt: a.reported_balance_at ? new Date(a.reported_balance_at).toISOString() : null,
        explorer: walletExplorer(a.kind, a.external_id),
        holdings: a.holdings ?? null,
      }))
      .sort(byWorth),
  }));
  // the most valuable connection first; one with nothing read yet goes after any with a balance
  const worth = (c: Connection) => (c.accounts.some((a) => a.reportedBalance != null) ? c.accounts.reduce((sum, a) => sum + (accountWorth(a) ?? 0), 0) : null);
  const totals = new Map(list.map((c) => [c.id, worth(c)]));
  return list.sort((a, b) => descending(totals.get(a.id)!, totals.get(b.id)!));
}

/** What an account is worth in dollars: a card's balance is owed, so it counts against. Null before it has been read. */
const accountWorth = (a: Pick<SourceAccount, 'kind' | 'reportedBalance'>): number | null =>
  a.reportedBalance == null ? null : a.kind === 'credit_card' ? -Number(a.reportedBalance) : Number(a.reportedBalance);

/** Highest first, nothing known last. Sorting is stable, so equals keep the order they were made in. */
const descending = (a: number | null, b: number | null): number => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : b - a);

const byWorth = (a: SourceAccount, b: SourceAccount): number => descending(accountWorth(a), accountWorth(b));

export async function createConnection(
  ctx: Ctx,
  input: { provider: ProviderId; credentials?: Record<string, string>; displayName?: string },
): Promise<{ id: string }> {
  requireHumanAdmin(ctx);
  const counted = input.provider !== 'csv' && input.provider !== 'demo';
  if (counted && !(await mayAddConnection(ctx.db, ctx.companyId))) {
    // refused before anything is asked of the provider, unless this may be a broken login being replaced
    const [broken] = await ctx.db.query(`select 1 from connections where company_id = $1 and provider = $2 and status = 'error' limit 1`, [ctx.companyId, input.provider]);
    if (!broken) await requireRoomForConnection(ctx);
  }
  let credentials = input.credentials ?? {};
  let displayName = input.displayName ?? input.provider;
  let externalId: string | null = null;
  let claims: string[] = [];
  if (input.provider !== 'csv') {
    const info = await getProvider(input.provider).connect(credentials, { companyId: ctx.companyId });
    displayName = input.displayName ?? info.displayName;
    externalId = info.externalId ?? null;
    credentials = info.credentials ?? credentials;
    claims = info.accounts ?? [];
  }
  // The same login connected twice would sync every account twice over. One that works is refused; one that
  // has stopped working is replaced, which is what connecting it again means.
  const [same] = externalId
    ? await ctx.db.query<{ id: string; display_name: string; status: string }>(
        `select id, display_name, status from connections
          where company_id = $1 and provider = $2 and external_id = $3 and status <> 'disconnected'
          order by (status = 'active') desc limit 1`,
        [ctx.companyId, input.provider, externalId],
      )
    : [];
  if (same?.status === 'active') {
    fail('conflict', `${same.display_name} is already connected. Sync it instead, or disconnect it first to connect it again.`);
  }
  if (counted && !same) await requireRoomForConnection(ctx);
  // One wallet read by two connections (on its own and in a portfolio) would count every transaction twice.
  if (claims.length) {
    const [held] = await ctx.db.query<{ external_id: string; name: string; mask: string | null; display_name: string }>(
      `select sa.external_id, sa.name, sa.mask, c.display_name
         from source_accounts sa
         join connections c on c.company_id = sa.company_id and c.id = sa.connection_id
        where sa.company_id = $1 and c.provider = $2 and c.status <> 'disconnected'
          and sa.external_id = any($3::text[]) and ($4::uuid is null or c.id <> $4::uuid)
        limit 1`,
      [ctx.companyId, input.provider, claims, same?.id ?? null],
    );
    if (held) {
      fail(
        'conflict',
        `${withMask(held.name, held.mask)} is already connected in ${held.display_name}. Leave it out, or disconnect ${held.display_name} first; its history moves over.`,
      );
    }
  }
  const [row] = await ctx.db.query<{ id: string }>(
    // one that replaces another takes its place in line, which is what the free plan goes by
    `insert into connections (company_id, provider, display_name, external_id, credentials, created_at)
     values ($1, $2, $3, $4, $5, coalesce((select created_at from connections where id = $6::uuid), now())) returning id`,
    [ctx.companyId, input.provider, displayName, externalId, encryptCredentials(credentials), same?.id ?? null],
  );
  if (same) {
    // its accounts move to the new connection on its first sync (ensureSourceAccount)
    await ctx.db.query(`update connections set status = 'disconnected', credentials = null where id = $1`, [same.id]);
    await audit(ctx, 'connection.replaced', 'connection', same.id, { by: row!.id });
  }
  await audit(ctx, 'connection.created', 'connection', row!.id, { provider: input.provider, displayName });
  return { id: row!.id };
}

/** "Mercury Checking ••5575", without saying the last digits twice when the bank's own name has them. */
export function withMask(name: string, mask: string | null | undefined): string {
  if (!mask || name.includes(mask)) return name;
  return `${name} ••${mask}`;
}

/** Rename a connection, as it is shown on the Accounts page. */
export async function renameConnection(ctx: Ctx, connectionId: string, displayName: string): Promise<Connection> {
  requireHumanAdmin(ctx);
  const name = displayName.trim().slice(0, 80);
  if (!name) fail('validation', 'A connection needs a name.');
  const rows = await ctx.db.query(
    `update connections set display_name = $3 where company_id = $1 and id = $2 returning id`,
    [ctx.companyId, connectionId, name],
  );
  if (!rows.length) fail('not_found', 'No such connection.');
  await audit(ctx, 'connection.renamed', 'connection', connectionId, { name });
  return (await listConnections(ctx)).find((c) => c.id === connectionId)!;
}

/**
 * Rename an account a connection brings in. The ledger account it posts to takes the same name, so the
 * books and the Accounts page say the same thing; a later sync keeps the new name.
 */
export async function renameSourceAccount(ctx: Ctx, sourceAccountId: string, name: string): Promise<SourceAccount> {
  requireHumanAdmin(ctx);
  const next = name.trim().slice(0, 80);
  if (!next) fail('validation', 'An account needs a name.');
  const [row] = await ctx.db.query<{ ledger_account_id: string; mask: string | null; connection_id: string }>(
    `update source_accounts set name = $3 where company_id = $1 and id = $2 returning ledger_account_id, mask, connection_id`,
    [ctx.companyId, sourceAccountId, next],
  );
  if (!row) fail('not_found', 'No such account.');
  await ctx.db.query(`update accounts set name = $3 where company_id = $1 and id = $2`, [
    ctx.companyId,
    row!.ledger_account_id,
    withMask(next, row!.mask),
  ]);
  await audit(ctx, 'source_account.renamed', 'source_account', sourceAccountId, { name: next });
  const connection = (await listConnections(ctx)).find((c) => c.id === row!.connection_id);
  return connection!.accounts.find((a) => a.id === sourceAccountId)!;
}

/**
 * Connect an existing connection again, keeping everything it brought in: a new key for a provider
 * that takes one (checked with the provider before it replaces the old), or, with no credentials, a
 * Plaid login repaired in Link's update mode, where the stored access token stays good.
 */
export async function reconnectConnection(
  ctx: Ctx,
  connectionId: string,
  credentials: Record<string, string> | null,
): Promise<Connection> {
  requireHumanAdmin(ctx);
  const [row] = await ctx.db.query<{ provider: ProviderId; status: string; external_id: string | null }>(
    `select provider, status, external_id from connections where company_id = $1 and id = $2`,
    [ctx.companyId, connectionId],
  );
  if (!row || row.status === 'disconnected') fail('not_found', 'No such connection.');
  await requireCoveredConnection(ctx.db, connectionId);
  if (credentials) {
    const info = await getProvider(row!.provider).connect(credentials, { companyId: ctx.companyId });
    // a key for a different login would bring in someone else's accounts under these
    if (row!.external_id && info.externalId && info.externalId !== row!.external_id) {
      fail('validation', 'This key is for a different account than the one connected here. Connect it as a new account instead.');
    }
    await ctx.db.query(`update connections set credentials = $3 where company_id = $1 and id = $2`, [
      ctx.companyId,
      connectionId,
      encryptCredentials(info.credentials ?? credentials),
    ]);
  } else if (row!.provider !== 'plaid') {
    fail('validation', 'Enter the new key to reconnect.');
  }
  await ctx.db.query(`update connections set status = 'active', last_error = null where company_id = $1 and id = $2`, [
    ctx.companyId,
    connectionId,
  ]);
  await audit(ctx, 'connection.reconnected', 'connection', connectionId, { newCredentials: !!credentials });
  return (await listConnections(ctx)).find((c) => c.id === connectionId)!;
}

/** The access token Plaid Link needs to repair a login in update mode. */
export async function plaidAccessToken(ctx: Ctx, connectionId: string): Promise<string> {
  requireHumanAdmin(ctx);
  const [row] = await ctx.db.query<{ provider: string; credentials: string | null }>(
    `select provider, credentials from connections where company_id = $1 and id = $2 and status <> 'disconnected'`,
    [ctx.companyId, connectionId],
  );
  if (!row || row.provider !== 'plaid') fail('not_found', 'No such Plaid connection.');
  const token = decryptCredentials(row!.credentials).accessToken;
  if (!token) fail('validation', 'This connection has no Plaid login to repair. Connect the bank again instead.');
  return token!;
}

export async function disconnect(ctx: Ctx, connectionId: string): Promise<void> {
  requireHumanAdmin(ctx);
  await ctx.db.query(
    `update connections set status = 'disconnected', credentials = null where company_id = $1 and id = $2`,
    [ctx.companyId, connectionId],
  );
  await audit(ctx, 'connection.disconnected', 'connection', connectionId);
}

/** Whether another connection to the same provider, not disconnected, already holds this account. */
async function heldElsewhere(db: Db, companyId: string, connectionId: string, externalId: string): Promise<boolean> {
  const rows = await db.query(
    `select 1 from source_accounts sa
       join connections old on old.company_id = sa.company_id and old.id = sa.connection_id
       join connections cur on cur.company_id = sa.company_id and cur.id = $2
      where sa.company_id = $1 and sa.external_id = $3 and old.provider = cur.provider
        and old.id <> cur.id and old.status <> 'disconnected'
      limit 1`,
    [companyId, connectionId, externalId],
  );
  return rows.length > 0;
}

/**
 * Make sure a bank account, card or processor balance has a row and its own
 * ledger account (1010, 1020... under Cash; 2110... under Credit Cards).
 */
export async function ensureSourceAccount(
  db: Db,
  companyId: string,
  connectionId: string,
  account: ProviderAccount,
): Promise<string> {
  const holdings = account.balance != null && account.holdings ? JSON.stringify(account.holdings) : null;
  const [existing] = await db.query<{ id: string }>(
    `select id from source_accounts where connection_id = $1 and external_id = $2`,
    [connectionId, account.externalId],
  );
  if (existing) {
    if (account.balance != null) {
      await db.query(`update source_accounts set reported_balance = $2, reported_balance_at = now(), holdings = $3::jsonb where id = $1`, [
        existing.id,
        account.balance,
        holdings,
      ]);
    }
    return existing.id;
  }
  // The same bank account seen before through an earlier connection to the same provider (the bank was
  // disconnected and connected again): it moves to this connection with its history, ledger account and
  // review queue, rather than a second copy of every transaction arriving under a new account.
  const [earlier] = await db.query<{ id: string }>(
    `select sa.id from source_accounts sa
       join connections old on old.company_id = sa.company_id and old.id = sa.connection_id
       join connections cur on cur.company_id = sa.company_id and cur.id = $2
      where sa.company_id = $1 and sa.external_id = $3 and old.provider = cur.provider and old.id <> cur.id
      order by (old.status = 'active') asc, sa.created_at desc
      limit 1`,
    [companyId, connectionId, account.externalId],
  );
  if (earlier) {
    await db.query(
      `update source_accounts
          set connection_id = $2,
              reported_balance = coalesce($3::bigint, reported_balance),
              reported_balance_at = case when $3::bigint is null then reported_balance_at else now() end,
              holdings = case when $3::bigint is null then holdings else $4::jsonb end
        where id = $1`,
      [earlier.id, connectionId, account.balance ?? null, holdings],
    );
    return earlier.id;
  }
  const parentCode =
    account.kind === 'credit_card' ? SYSTEM.creditCards : account.kind === 'processor' ? '1300' : account.kind === 'wallet' ? DIGITAL_ASSETS : SYSTEM.cash;
  // wallets sit under Digital Assets, which a chart made before wallets existed does not have yet
  if (account.kind === 'wallet') await ensureDigitalAssets(db, companyId);
  const parent = await accountByCode(db, companyId, parentCode);
  const code = await nextChildCode(db, companyId, parentCode);
  const label = withMask(account.name, account.mask);
  const [ledger] = await db.query<{ id: string }>(
    `insert into accounts (company_id, code, name, type, subtype, parent_id)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [
      companyId,
      code,
      label,
      account.kind === 'credit_card' ? 'liability' : 'asset',
      account.kind === 'credit_card' ? 'credit_card' : account.kind === 'processor' ? 'processor' : account.kind === 'wallet' ? 'digital_asset' : 'bank',
      parent.id,
    ],
  );
  const [row] = await db.query<{ id: string }>(
    `insert into source_accounts
       (company_id, connection_id, external_id, name, mask, kind, currency, ledger_account_id,
        reported_balance, reported_balance_at, holdings)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $9::bigint is null then null else now() end, $10::jsonb)
     returning id`,
    [
      companyId,
      connectionId,
      account.externalId,
      account.name,
      account.mask ?? null,
      account.kind,
      account.currency ?? 'USD',
      ledger!.id,
      account.balance ?? null,
      holdings,
    ],
  );
  return row!.id;
}

export interface SyncOutcome extends CategorizeResult {
  connectionId: string;
  newTransactions: number;
  /** Set when a new connection's first sync is still running and the counts are not in yet. */
  syncing?: boolean;
  /** Set by a Sync ledger: what was read again from Awaken and what changed in the books. */
  ledger?: LedgerResync;
  /** A wallet is still being read: anything more comes in by itself once that is done. */
  arriving?: boolean;
}

export interface SyncAllOutcome extends CategorizeResult {
  /** Number of connections that synced without error. */
  synced: number;
  /** Connections that could not be synced. */
  failed: { connectionId: string; displayName: string }[];
  newTransactions: number;
  /** True if at least one wallet is still being read in the background. */
  arriving?: boolean;
}

/**
 * Pull a connection, store what is new, and categorize it. Safe to call from a
 * webhook, a schedule or a button: ingestion is idempotent.
 */
export async function syncConnection(
  ctx: Ctx,
  connectionId: string,
  opts: { model?: ModelSuggester | null; from?: string; resyncLedger?: boolean; recalculated?: boolean } = {},
): Promise<SyncOutcome> {
  const fetched = await fetchConnection(ctx, connectionId, { from: opts.from, resyncLedger: opts.resyncLedger, recalculated: opts.recalculated });
  const categorized = await categorizeTransactions(ctx, fetched.fresh, { model: opts.model, quiet: fetched.quiet || undefined });
  await finishSync(ctx, fetched, categorized.posted.length);
  return { connectionId, newTransactions: fetched.count, ...categorized, ...(fetched.ledger ? { ledger: fetched.ledger } : {}), ...(fetched.arriving ? { arriving: true } : {}) };
}

const SYNC_ALL_CONCURRENCY = 4;
const MAX_SYNC_ALL = 25;

/**
 * Pull syncable connections for the company (stalest first, capped per call), store what is new, and categorize it.
 * Skips CSV imports, connections paused past the plan, and connections whose initial sync is still running.
 */
export async function syncAllConnections(
  ctx: Ctx,
  opts: { model?: ModelSuggester | null } = {},
): Promise<SyncAllOutcome> {
  requirePropose(ctx);
  const all = await listConnections(ctx);
  const eligible = all.filter((c) => c.provider !== 'csv' && !c.paused && !(c.status === 'active' && !c.lastSyncedAt));
  const attempted = new Map<string, string>();
  if (eligible.length > MAX_SYNC_ALL) {
    const rows = await ctx.db.query<{ id: string; last_attempted_at: Date | string | null }>(
      `select id, last_attempted_at from connections where company_id = $1`,
      [ctx.companyId],
    );
    for (const r of rows) {
      if (r.last_attempted_at) attempted.set(r.id, new Date(r.last_attempted_at).toISOString());
    }
  }
  const lastTouch = (c: Connection): string => {
    const a = attempted.get(c.id) ?? '';
    const s = c.lastSyncedAt ?? '';
    return a > s ? a : s;
  };
  const targets = eligible.sort((a, b) => lastTouch(a).localeCompare(lastTouch(b))).slice(0, MAX_SYNC_ALL);
  const out: SyncAllOutcome = {
    synced: 0,
    failed: [],
    newTransactions: 0,
    posted: [],
    queued: [],
    needsInput: [],
  };
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const c = targets[next++]!;
      try {
        const res = await syncConnection(ctx, c.id, opts);
        out.synced += 1;
        out.newTransactions += res.newTransactions;
        out.posted.push(...res.posted);
        out.queued.push(...res.queued);
        out.needsInput.push(...res.needsInput);
        if (res.arriving) out.arriving = true;
      } catch {
        // syncConnection has already recorded the error on the connection
        out.failed.push({ connectionId: c.id, displayName: c.displayName });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SYNC_ALL_CONCURRENCY, targets.length) }, worker));
  return out;
}

/** What a sync brought in, before it is categorized: small enough to hand from one job step to the next. */
export interface FetchedSync {
  connectionId: string;
  displayName: string;
  /** New and newly settled transactions, to categorize. */
  fresh: string[];
  /** How many came in altogether: `fresh`, and a wallet's, which are booked already. */
  count: number;
  /** Old history being filled in: categorize without telling anyone about each. */
  quiet: boolean;
  /** Set by a Sync ledger. */
  ledger?: LedgerResync;
  /** A wallet is still being read. */
  arriving?: boolean;
}

/**
 * The first half of a sync: ask the provider, store what is new, and move the cursor on. Safe to run again: a
 * transaction already stored is matched on the bank's own id. `from` re-reads from that day on providers that
 * can, which a daily pass uses to pick up anything a webhook or a cursor missed.
 */
export async function fetchConnection(ctx: Ctx, connectionId: string, opts: { from?: string; resyncLedger?: boolean; recalculated?: boolean } = {}): Promise<FetchedSync> {
  // a sync can post to the ledger and spend on the model: not for viewers or read-only keys
  requirePropose(ctx);
  if (opts.from) assertDate(opts.from, 'from');
  const [conn] = await ctx.db.query<Record<string, any>>(
    `select * from connections where company_id = $1 and id = $2`,
    [ctx.companyId, connectionId],
  );
  if (!conn) fail('not_found', `No connection ${connectionId}.`);
  if (conn!.status === 'disconnected') fail('conflict', 'This connection has been disconnected.');
  if (opts.resyncLedger && conn!.provider !== 'wallet') fail('validation', 'Only a crypto wallet has a ledger to sync.');
  // a company that went back to the free plan keeps every connection and its history; those past its limit stop syncing
  await requireCoveredConnection(ctx.db, connectionId);
  const provider = getProvider(conn!.provider);
  // a company whose wallets came before the crypto accounts gets them now, so fees and income have somewhere to go
  if (conn!.provider === 'wallet') await ensureDigitalAssets(ctx.db, ctx.companyId);
  // after the first sync, once: everything the provider has from before the first year
  const history = conn!.history_synced_at == null && conn!.sync_cursor != null;
  const fullHistory = history && provider.history === true;
  await ctx.db.query(`update connections set last_attempted_at = now() where id = $1`, [connectionId]);
  let result: SyncResult;
  try {
    const from = fullHistory ? HISTORY_FROM : provider.history && opts.from ? opts.from : undefined;
    result = await provider.sync(decryptCredentials(conn!.credentials), conn!.sync_cursor, {
      ...(from ? { from } : {}),
      companyId: ctx.companyId,
      cryptoVersions: () => cryptoVersions(ctx.db, ctx.companyId, connectionId),
      ...(opts.resyncLedger ? { resyncLedger: true } : {}),
      ...(opts.recalculated ? { recalculated: true } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The provider did not answer, was down, or asked us to slow down: the next scheduled sync will
    // most likely work, so the connection is not called broken and nobody is told to reconnect.
    if ((err as { retryable?: unknown } | null)?.retryable === true) {
      await ctx.db.query(`update connections set last_error = $2 where id = $1`, [connectionId, message]);
      throw err;
    }
    await ctx.db.query(`update connections set status = 'error', last_error = $2 where id = $1`, [connectionId, message]);
    if (conn!.status !== 'error') {
      await emit(ctx.db, ctx.companyId, 'connection.error', {
        connectionId,
        displayName: conn!.display_name,
        error: message,
      });
    }
    throw err;
  }

  const sourceIds = new Map<string, string>();
  for (const account of result.accounts) {
    // a wallet another live connection already reads (on its own, or in a portfolio) stays with that one
    if (account.kind === 'wallet' && (await heldElsewhere(ctx.db, ctx.companyId, connectionId, account.externalId))) continue;
    sourceIds.set(account.externalId, await ensureSourceAccount(ctx.db, ctx.companyId, connectionId, account));
  }
  const byAccount = new Map<string, IncomingTransaction[]>();
  for (const { accountExternalId, transaction } of result.transactions) {
    const list = byAccount.get(accountExternalId) ?? [];
    list.push(transaction);
    byAccount.set(accountExternalId, list);
  }
  const fresh: string[] = [];
  const older = new Map<string, string[]>();
  for (const [externalId, txns] of byAccount) {
    const sourceId = sourceIds.get(externalId);
    if (!sourceId) continue;
    // years of old transactions are not news: no alert for each
    const { created, settled } = await ingestTransactions(ctx, sourceId, txns, { quiet: fullHistory });
    fresh.push(...created, ...settled);
    if (fullHistory && created.length) older.set(sourceId, created);
  }
  // the history import is done once the provider has nothing older left to read
  const historyDone = history && !result.historyPending;
  // a wallet added a moment ago is not synced until it has been read: it says so, and is tried again in an hour if need be
  const synced = result.arriving && conn!.last_synced_at == null && whenArriving ? '' : 'last_synced_at = now(), ';
  await ctx.db.query(
    `update connections set status = 'active', last_error = null, ${synced}sync_cursor = $2${
      historyDone ? ', history_synced_at = now()' : ''
    } where id = $1`,
    [connectionId, result.cursor ?? conn!.sync_cursor ?? null],
  );
  if (older.size) await moveOpeningBalances(ctx, older);
  await postOpeningBalances(ctx, connectionId);
  const count = fresh.length;
  // a wallet's rows are booked from Awaken's own lines, not categorized one by one
  let ledger: LedgerResync | undefined;
  if (result.crypto) {
    const { linked, ...booking } = await importCrypto(ctx, sourceIds, result.crypto);
    const keep = fresh.filter((id) => !linked.has(id));
    fresh.length = 0;
    fresh.push(...keep);
    if (opts.resyncLedger) ledger = { read: result.crypto.transactions.length, removed: result.crypto.removedKeys.length, ...booking };
  }
  if (conn!.provider === 'wallet') await settleCryptoDefaults(ctx);
  // what is here is kept whether or not the wait can be started; the next pass reads the rest
  if (result.arriving) await whenArriving?.(ctx.companyId).catch(() => undefined);
  return { connectionId, displayName: conn!.display_name, fresh, count, quiet: fullHistory, ...(ledger ? { ledger } : {}), ...(result.arriving ? { arriving: true } : {}) };
}

/** The last of a sync, once what it brought in is categorized: tell whoever is listening, and check balances. */
export async function finishSync(ctx: Ctx, fetched: FetchedSync, posted: number): Promise<void> {
  await emit(ctx.db, ctx.companyId, 'connection.synced', {
    connectionId: fetched.connectionId,
    displayName: fetched.displayName,
    newTransactions: fetched.count,
    posted,
  });
  await checkLowBalance(ctx);
}

/**
 * Whether a wallet is due in a pass that runs every few minutes, in SQL, for a row of connections called n. Awaken
 * reads wallets on its own schedule, and books are kept by the day, so a wallet is read once a day, by the
 * daily pass; this only picks up one that pass missed. One that failed waits hours, not minutes, to be asked for again.
 */
const WALLET_DUE = `coalesce(greatest(n.last_attempted_at, n.last_synced_at) < now() - case
  when n.last_error is not null then interval '6 hours'
  when n.last_synced_at is null then interval '1 hour'
  else interval '25 hours' end, true)`;

/**
 * A new connection that is not finished arriving: its first sync was cut off, or its older history is still to be
 * read. It goes on every few minutes until it is all in. One that failed waits like any other.
 */
const STILL_ARRIVING = `(n.last_error is null and (n.last_synced_at is null or (n.history_synced_at is null and n.sync_cursor is not null)))`;

/**
 * Connections a scheduled pass should sync: every live feed (not file imports), oldest first. `syncedBefore`
 * leaves out the ones synced or tried since then, except one still arriving, and wallets read in the last day. Where plans are enforced, the ones past a company's limit are left out.
 */
export async function connectionsToSync(
  db: Db,
  opts: { syncedBefore?: Date; limit?: number } = {},
): Promise<{ id: string; company_id: string; display_name: string }[]> {
  return db.query(
    `select id, company_id, display_name from connections n
      where provider <> 'csv' and status in ('active', 'error')
        and ($1::timestamptz is null
             or case when provider = 'wallet' then ${WALLET_DUE}
                     else coalesce(greatest(n.last_attempted_at, n.last_synced_at)
                       < case when ${STILL_ARRIVING} then greatest($1::timestamptz, now() - interval '4 minutes') else $1::timestamptz end, true) end)
        and (not $3::boolean or ${CONNECTION_COVERED})
      order by last_synced_at nulls first
      limit $2`,
    [opts.syncedBefore?.toISOString() ?? null, opts.limit ?? 500, plansEnforced()],
  );
}

/** How old a wallet's balance is before it is read again. A little under the hour the refresh runs at, so each pass takes it. */
const BALANCE_AGE = `interval '50 minutes'`;

/**
 * Wallets whose balance is due another read, the oldest first: live ones that have been synced, within the plan's
 * limit. A balance that could not be read stays due, and waits for the next hourly pass.
 */
export async function walletsToRefresh(db: Db, limit = 500): Promise<{ id: string; company_id: string }[]> {
  return db.query(
    `select n.id, n.company_id from connections n
       join source_accounts sa on sa.company_id = n.company_id and sa.connection_id = n.id
      where n.provider = 'wallet' and n.status in ('active', 'error') and n.last_synced_at is not null
        and (not $2::boolean or ${CONNECTION_COVERED})
      group by n.id, n.company_id
     having bool_or(sa.reported_balance_at is null or sa.reported_balance_at < now() - ${BALANCE_AGE})
      order by min(coalesce(sa.reported_balance_at, '-infinity'::timestamptz))
      limit $1`,
    [limit, plansEnforced()],
  );
}

/**
 * Read again what a connection's accounts hold, between syncs. History, the cursor and the books are left alone, and
 * a failure is not the connection's: its last balance stands until the next read. Returns how many came to something else.
 */
export async function refreshBalances(ctx: Ctx, connectionId: string): Promise<{ read: number; changed: number }> {
  requirePropose(ctx);
  const [conn] = await ctx.db.query<Record<string, any>>(
    `select * from connections where company_id = $1 and id = $2 and status <> 'disconnected'`,
    [ctx.companyId, connectionId],
  );
  // disconnected since it was asked for: nothing to do
  if (!conn) return { read: 0, changed: 0 };
  const provider = getProvider(conn.provider);
  if (!provider.balances) return { read: 0, changed: 0 };
  await requireCoveredConnection(ctx.db, connectionId);
  const balances = await provider.balances(decryptCredentials(conn.credentials), conn.sync_cursor, { companyId: ctx.companyId });
  let changed = 0;
  for (const b of balances) {
    // only accounts a sync has already brought in, and still on this connection
    const [row] = await ctx.db.query<{ changed: boolean }>(
      `update source_accounts sa
          set reported_balance = $4, reported_balance_at = now(), holdings = $5::jsonb
         from (select id, reported_balance, holdings from source_accounts
                where company_id = $1 and connection_id = $2 and external_id = $3 for update) was
        where sa.id = was.id
        returning (was.reported_balance is distinct from $4::bigint or was.holdings is distinct from $5::jsonb) as changed`,
      [ctx.companyId, connectionId, b.externalId, b.balance, b.holdings ? JSON.stringify(b.holdings) : null],
    );
    if (row?.changed) changed++;
  }
  if (changed) await emit(ctx.db, ctx.companyId, 'connection.balances', { connectionId });
  return { read: balances.length, changed };
}

/**
 * A bank's history starts somewhere: the account already held money before the first transaction Ducat was
 * given. Without that amount the books add the history up from zero, so an account with more going out than
 * coming in looks overdrawn. The first time an account has a balance from its bank and nothing in the ledger,
 * this posts what it must have held (or, for a card, owed) before its first transaction, against Opening
 * Balance Equity. After that the ledger plus what is still in review comes to what the bank reports.
 */
async function postOpeningBalances(ctx: Ctx, connectionId: string): Promise<void> {
  const rows = await ctx.db.query<Record<string, any>>(
    `select sa.id, sa.name, sa.kind, sa.ledger_account_id, sa.reported_balance,
            coalesce((select sum(t.amount) from source_transactions t
                       where t.source_account_id = sa.id and t.status in ('needs_review', 'proposed')), 0) as unposted,
            -- the day before the first transaction: the last day nothing is known about
            to_char(coalesce((select min(t.posted_date) from source_transactions t where t.source_account_id = sa.id) - 1,
                             current_date), 'YYYY-MM-DD') as opening_date
       from source_accounts sa
      where sa.company_id = $1 and sa.connection_id = $2 and sa.reported_balance is not null
        -- a wallet's history is read from its first transaction, so there is no before; what it is worth today
        -- differs from what went in by its gain or loss, which is not an opening balance
        and sa.kind <> 'wallet'
        and not exists (select 1 from entry_lines l where l.company_id = sa.company_id and l.account_id = sa.ledger_account_id)`,
    [ctx.companyId, connectionId],
  );
  if (rows.length === 0) return;
  const equity = await accountByCode(ctx.db, ctx.companyId, SYSTEM.openingBalanceEquity);
  for (const r of rows) {
    const reported = Number(r.reported_balance);
    const unposted = Number(r.unposted);
    // a bank account is an asset, so its balance is a debit; a card's balance is what is owed, a credit
    const debit = r.kind === 'credit_card' ? -(reported + unposted) : reported - unposted;
    if (debit === 0) continue;
    const amount = Math.abs(debit);
    try {
      await ctx.db.tx((tx) =>
        postEntryIn(ctx, tx, {
          date: r.opening_date,
          memo: `Opening balance: ${r.name}`,
          sourceType: 'opening',
          sourceId: r.id,
          idempotencyKey: `opening:${r.id}`,
          explanation: 'What the account held before its first imported transaction, worked back from the balance the bank reports.',
          lines:
            debit > 0
              ? [{ accountId: r.ledger_account_id, debit: amount }, { accountId: equity.id, credit: amount }]
              : [{ accountId: equity.id, debit: amount }, { accountId: r.ledger_account_id, credit: amount }],
        }),
      );
    } catch {
      // a closed period or an inactive account: the sync still stands, and the balance check keeps showing the gap
    }
  }
}

/**
 * An account's opening balance stands for everything before its first imported transaction. When older
 * transactions arrive later, they are part of that amount: the opening entry is reversed and posted again the
 * day before the new first transaction, less what the older ones add, so the books still come to what the bank
 * reports. An account with no ledger lines yet is left to postOpeningBalances.
 */
async function moveOpeningBalances(ctx: Ctx, older: Map<string, string[]>): Promise<void> {
  const equity = await accountByCode(ctx.db, ctx.companyId, SYSTEM.openingBalanceEquity);
  for (const [sourceId, ids] of older) {
    const [r] = await ctx.db.query<Record<string, any>>(
      `select sa.name, sa.ledger_account_id,
              -- only lines dated on or before the earliest one known before them: older history that the opening
              -- balance was standing in for. A new transaction made today is in the bank's balance already.
              (select sum(t.amount) from source_transactions t
                where t.id = any($3::uuid[])
                  and t.posted_date <= coalesce((select min(k.posted_date) from source_transactions k
                                                  where k.source_account_id = sa.id and not (k.id = any($3::uuid[]))), t.posted_date)) as added,
              to_char((select min(t.posted_date) from source_transactions t where t.source_account_id = sa.id) - 1, 'YYYY-MM-DD') as opening_date,
              (select e.id from journal_entries e
                where e.company_id = sa.company_id and e.source_type = 'opening' and e.source_id = sa.id
                  and not exists (select 1 from journal_entries r where r.reverses_entry_id = e.id)
                order by e.created_at desc limit 1) as opening_id,
              exists (select 1 from entry_lines l where l.company_id = sa.company_id and l.account_id = sa.ledger_account_id) as has_lines
         from source_accounts sa
        where sa.company_id = $1 and sa.id = $2 and sa.reported_balance is not null
          -- a wallet never has an opening balance (postOpeningBalances says why), so there is none to move
          and sa.kind <> 'wallet'`,
      [ctx.companyId, sourceId, ids],
    );
    // nothing older arrived for this account (new activity only, during a history import spread over syncs)
    if (!r || !r.has_lines || r.added == null) continue;
    let before = 0;
    if (r.opening_id) {
      const [line] = await ctx.db.query<{ net: number }>(
        `select coalesce(sum(debit) - sum(credit), 0) as net from entry_lines where entry_id = $1 and account_id = $2`,
        [r.opening_id, r.ledger_account_id],
      );
      before = Number(line?.net ?? 0);
    }
    // a transaction adds its amount to the account's debit side, bank or card alike
    const debit = before - Number(r.added ?? 0);
    try {
      await ctx.db.tx(async (tx) => {
        if (r.opening_id) await reverseEntryIn(ctx, tx, r.opening_id, { memo: `Opening balance moved: ${r.name} has older history` });
        if (debit === 0) return;
        const amount = Math.abs(debit);
        await postEntryIn(ctx, tx, {
          date: r.opening_date,
          memo: `Opening balance: ${r.name}`,
          sourceType: 'opening',
          sourceId,
          idempotencyKey: `opening:${sourceId}:${r.opening_date}`,
          explanation: 'What the account held before its first imported transaction, worked back from the balance the bank reports.',
          lines:
            debit > 0
              ? [{ accountId: r.ledger_account_id, debit: amount }, { accountId: equity.id, credit: amount }]
              : [{ accountId: equity.id, debit: amount }, { accountId: r.ledger_account_id, credit: amount }],
        });
      });
    } catch {
      // a closed period: the old opening stands, and the balance check shows the gap
    }
  }
}

async function checkLowBalance(ctx: Ctx): Promise<void> {
  const [company] = await ctx.db.query<{ settings: { lowBalance?: number } }>(
    `select settings from companies where id = $1`,
    [ctx.companyId],
  );
  const floor = company?.settings?.lowBalance;
  if (!floor) return;
  const lows = await ctx.db.query<{ name: string; reported_balance: number }>(
    `select name, reported_balance from source_accounts
      where company_id = $1 and kind in ('checking', 'savings') and reported_balance is not null and reported_balance < $2`,
    [ctx.companyId, floor],
  );
  for (const low of lows) {
    await emit(ctx.db, ctx.companyId, 'balance.low', { accountName: low.name, balance: low.reported_balance, floor });
  }
}

// ---------------------------------------------------------------- continuous balance check

export interface BalanceCheck {
  sourceAccountId: string;
  name: string;
  kind: SourceKind;
  /** What the institution says, or null if it has not reported a balance. */
  reported: number | null;
  /** What the ledger says for the matching account. */
  ledger: number;
  /** Transactions received but not yet posted; these explain an expected gap. */
  unposted: number;
  /** reported - ledger - unposted. Zero means the books agree with the bank. */
  difference: number | null;
  /**
   * Lines marked posted whose entry was reversed or is gone: nothing books them, and they are not counted as
   * unposted either, so they show up as a difference. Amounts signed as the bank reports them.
   */
  onReversedEntries: { count: number; total: number };
}

/** Compare each connected account's ledger balance with the balance the institution reports. */
export async function balanceCheck(ctx: Ctx): Promise<BalanceCheck[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select sa.id, sa.name, sa.kind, sa.reported_balance,
            coalesce((select sum(l.debit) - sum(l.credit) from entry_lines l
                       where l.company_id = sa.company_id and l.account_id = sa.ledger_account_id), 0) as net_debit,
            coalesce((select sum(t.amount) from source_transactions t
                       where t.source_account_id = sa.id and t.status in ('needs_review', 'proposed')), 0) as unposted,
            orphan.n as orphaned, orphan.total as orphaned_total
       from source_accounts sa
       cross join lateral (
         select count(*)::int as n, coalesce(sum(t.amount), 0) as total
           from source_transactions t
           left join journal_entries e on e.company_id = t.company_id and e.id = t.entry_id
          where t.source_account_id = sa.id and t.status = 'posted'
            and (e.id is null
                 or exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_entry_id = e.id))
       ) orphan
      where sa.company_id = $1
      -- the most valuable first, as on the Accounts page: a card is owed, so it counts against
      order by case when sa.kind = 'credit_card' then -sa.reported_balance else sa.reported_balance end desc nulls last, sa.created_at, sa.id`,
    [ctx.companyId],
  );
  return rows.map((r) => {
    const isCard = r.kind === 'credit_card';
    // a card's ledger account is a liability: owed is credits minus debits
    const ledger = isCard ? -r.net_debit : r.net_debit;
    // unposted transactions are signed from the account's view; spending on a card raises what is owed
    const unposted = isCard ? -r.unposted : r.unposted;
    return {
      sourceAccountId: r.id,
      name: r.name,
      kind: r.kind,
      reported: r.reported_balance,
      ledger,
      unposted,
      difference: r.reported_balance == null ? null : r.reported_balance - ledger - unposted,
      onReversedEntries: { count: r.orphaned, total: Number(r.orphaned_total) },
    };
  });
}

// ---------------------------------------------------------------- CSV & file import

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, CRLF, configurable delimiter. */
export function parseDelimited(text: string, delimiter: ',' | ';' | '\t' | '|' = ','): string[][] {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  return parseDelimited(text, ',');
}

const MONTH_ABBR: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseFlexibleDate(
  value: string,
  dateOrder: 'mdy' | 'dmy' | 'ymd' | null = null,
): { postedDate: string; occurredAt?: string } | null {
  const v = value.trim();
  if (!v) return null;

  // ISO date or timestamp: 2026-12-20 or 2026-12-20T14:35:00Z / 2026-12-20 14:35:00
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s](\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?))?/.exec(v);
  if (m) {
    const postedDate = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
    if (!postedDate) return null;
    if (m[4]) {
      const iso = `${postedDate}T${m[4]}${/[Zz]|[+-]\d{2}:?\d{2}$/.test(m[4]) ? '' : 'Z'}`;
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) return { postedDate, occurredAt: d.toISOString() };
    }
    return { postedDate };
  }

  // Compact YYYYMMDD
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) {
    const postedDate = validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
    return postedDate ? { postedDate } : null;
  }

  // Slash or dash numeric: MM/DD/YYYY or DD/MM/YYYY
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(v);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const useDmy = dateOrder === 'dmy' || (dateOrder !== 'mdy' && a > 12 && b <= 12);
    const postedDate = useDmy ? validYmd(year, b, a) : validYmd(year, a, b);
    return postedDate ? { postedDate } : null;
  }

  // Named month: "Dec 20, 2026" or "December 20 2026"
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(v);
  if (m) {
    const mo = MONTH_ABBR[m[1]!.toLowerCase()];
    if (mo) {
      const postedDate = validYmd(Number(m[3]), Number(mo), Number(m[2]));
      return postedDate ? { postedDate } : null;
    }
  }

  // Day first named month: "20 Dec 2026" or "20-Dec-2026"
  m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{2,4})/.exec(v);
  if (m) {
    const mo = MONTH_ABBR[m[2]!.toLowerCase()];
    if (mo) {
      const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      const postedDate = validYmd(year, Number(mo), Number(m[1]));
      return postedDate ? { postedDate } : null;
    }
  }

  return null;
}

/**
 * Exact decimal string to integer minor units (cents) with half-away-from-zero rounding.
 * Avoids IEEE-754 binary float errors like `Math.round(1.005 * 100) === 100`.
 */
function decimalStringToMinorUnits(raw: string): number | null {
  const m = /^(\d*)(?:\.(\d+))?$/.exec(raw);
  if (!m || (!m[1] && !m[2])) return null;
  const whole = m[1] ? Number(m[1]) : 0;
  if (!Number.isSafeInteger(whole)) return null;
  const frac = m[2] ?? '';
  const two = Number(frac.slice(0, 2).padEnd(2, '0'));
  const roundUp = frac.length > 2 && Number(frac[2]) >= 5 ? 1 : 0;
  const minor = whole * 100 + two + roundUp;
  return Number.isSafeInteger(minor) ? minor : null;
}

function parseAmount(value: string | undefined): number | null {
  if (value == null) return null;
  let v = value.trim();
  if (v === '') return null;
  const trailingMinus = v.endsWith('-');
  const negative = /^\(.*\)$/.test(v) || v.startsWith('-') || trailingMinus;
  // Strip currency symbols/codes, spaces, parens, signs
  v = v.replace(/^[A-Z]{3}\s*/i, '').replace(/\s*[A-Z]{3}$/i, '').replace(/[$€£¥\s()\-+]/g, '');
  if (v === '') return null;
  // Normalize European decimal commas (e.g. "12,34" or "1.234,56") vs US thousands commas ("1,234.56")
  const lastComma = v.lastIndexOf(',');
  const lastDot = v.lastIndexOf('.');
  if (lastComma > lastDot && v.length - lastComma - 1 <= 2 && v.length - lastComma - 1 >= 1) {
    v = v.replaceAll('.', '').replace(',', '.');
  } else {
    v = v.replaceAll(',', '');
  }
  const minor = decimalStringToMinorUnits(v);
  if (minor === null) return null;
  return negative ? -minor : minor;
}

const find = (header: string[], names: string[]): number =>
  header.findIndex((h) => names.includes(h.trim().toLowerCase()));

export interface TabularMapping {
  delimiter: ',' | ';' | '\t' | '|';
  /** 0-based row index of the header in non-empty rows, or -1 if the file has no header row. */
  headerRowIndex: number;
  dateColumn: number;
  descriptionColumns: number[];
  amountColumn: number | null;
  debitColumn: number | null;
  creditColumn: number | null;
  typeColumn?: number | null;
  debitKeywords?: string[];
  creditKeywords?: string[];
  /** True when positive numbers in amountColumn represent money out (common on credit card exports). */
  invertSign?: boolean;
  idColumn?: number | null;
  merchantColumn?: number | null;
  networkColumn?: number | null;
  txHashColumn?: number | null;
  dateOrder?: 'mdy' | 'dmy' | 'ymd' | null;
}

export interface ParsedTransactionRow {
  postedDate: string;
  occurredAt?: string | null;
  description: string;
  merchantName?: string | null;
  /** Signed decimal amount in major units (negative = money out, positive = money in), as an exact decimal string or finite number. */
  amount: string | number;
  externalId?: string | null;
  network?: string | null;
  txHash?: string | null;
}

export interface TransactionFileParseRequest {
  companyId: string;
  accountName: string;
  kind: SourceKind;
  fileName?: string | null;
  mediaType?: string | null;
  textSample?: string | null;
  fileBase64?: string | null;
}

export type TransactionFileParseResult =
  | { mode: 'mapping'; mapping: TabularMapping }
  | { mode: 'transactions'; transactions: ParsedTransactionRow[] };

/** Optional AI parser that infers a column mapping for arbitrary tabular files or extracts rows from PDFs/non-CSV statements. */
export type TransactionFileParser = (request: TransactionFileParseRequest) => Promise<TransactionFileParseResult | null>;

function makeExternalId(base: string, seen: Map<string, number>): string {
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return createHash('sha1').update(`${base}|${n}`).digest('hex').slice(0, 24);
}

/** Infer consistent day-first vs month-first order across a column of numeric dates. */
function inferDateOrder(values: string[]): 'dmy' | 'mdy' | null {
  let sawDmy = false;
  let sawMdy = false;
  let sawDot = false;
  for (const raw of values) {
    const m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2,4})/.exec(raw.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[3]);
    if (m[2] === '.') sawDot = true;
    if (a > 12 && b <= 12) sawDmy = true;
    else if (b > 12 && a <= 12) sawMdy = true;
  }
  if (sawDmy && !sawMdy) return 'dmy';
  if (sawMdy && !sawDmy) return 'mdy';
  if (sawDot && !sawMdy) return 'dmy';
  return null;
}

/** Apply an AI-inferred column mapping deterministically across all rows of a delimited file. */
export function applyTabularMapping(text: string, mapping: TabularMapping): IncomingTransaction[] {
  const rows = parseDelimited(text, mapping.delimiter);
  const start = mapping.headerRowIndex >= 0 ? mapping.headerRowIndex + 1 : 0;
  const dateOrder =
    mapping.dateOrder ??
    inferDateOrder(rows.slice(start).map((r) => r[mapping.dateColumn] ?? ''));
  const out: IncomingTransaction[] = [];
  const seen = new Map<string, number>();
  const debitKw = (mapping.debitKeywords ?? ['debit', 'dr', 'withdrawal', 'out', 'charge', 'purchase', 'sale', 'fee']).map((s) => s.toLowerCase());
  const creditKw = (mapping.creditKeywords ?? ['credit', 'cr', 'deposit', 'in', 'payment', 'refund', 'return']).map((s) => s.toLowerCase());

  for (let i = start; i < rows.length; i++) {
    const r = rows[i]!;
    const parsedDate = parseFlexibleDate(r[mapping.dateColumn] ?? '', dateOrder);
    if (!parsedDate) continue;

    let value: number | null = mapping.amountColumn != null && mapping.amountColumn >= 0 ? parseAmount(r[mapping.amountColumn]) : null;
    if (value != null) {
      if (mapping.typeColumn != null && mapping.typeColumn >= 0) {
        const flag = (r[mapping.typeColumn] ?? '').trim().toLowerCase();
        if (flag && debitKw.some((k) => flag === k || flag.includes(k))) value = -Math.abs(value);
        else if (flag && creditKw.some((k) => flag === k || flag.includes(k))) value = Math.abs(value);
      } else if (mapping.invertSign) {
        value = -value;
      }
    } else {
      const d = mapping.debitColumn != null && mapping.debitColumn >= 0 ? parseAmount(r[mapping.debitColumn]) : null;
      const c = mapping.creditColumn != null && mapping.creditColumn >= 0 ? parseAmount(r[mapping.creditColumn]) : null;
      value = (c ? Math.abs(c) : 0) - (d ? Math.abs(d) : 0);
    }
    if (!value) continue;

    const descParts = mapping.descriptionColumns
      .filter((idx) => idx >= 0)
      .map((idx) => (r[idx] ?? '').trim())
      .filter(Boolean);
    const description = descParts.join(' — ') || 'Imported transaction';
    const merchantName = mapping.merchantColumn != null && mapping.merchantColumn >= 0 ? (r[mapping.merchantColumn] ?? '').trim() || null : null;
    const rawId = mapping.idColumn != null && mapping.idColumn >= 0 ? (r[mapping.idColumn] ?? '').trim() : '';
    const base = rawId || `${parsedDate.postedDate}|${value}|${description}`;
    out.push({
      externalId: makeExternalId(base, seen),
      postedDate: parsedDate.postedDate,
      occurredAt: parsedDate.occurredAt ?? null,
      amount: value,
      description,
      merchantName,
      raw: r,
      network: mapping.networkColumn != null && mapping.networkColumn >= 0 ? (r[mapping.networkColumn] ?? '').trim() || null : null,
      txHash: mapping.txHashColumn != null && mapping.txHashColumn >= 0 ? (r[mapping.txHashColumn] ?? '').trim() || null : null,
    });
  }
  return out;
}

/** Convert AI-extracted transaction rows (e.g. from PDF or OFX statements) into deduplicated IncomingTransactions. */
export function parsedRowsToIncoming(rows: ParsedTransactionRow[]): IncomingTransaction[] {
  const out: IncomingTransaction[] = [];
  const seen = new Map<string, number>();
  for (const r of rows) {
    const parsedDate = parseFlexibleDate(r.postedDate);
    if (!parsedDate) continue;
    let value: number | null;
    if (typeof r.amount === 'string') {
      value = parseAmount(r.amount);
    } else {
      if (!Number.isFinite(r.amount)) continue;
      const minor = decimalStringToMinorUnits(Math.abs(r.amount).toString());
      if (minor === null) continue;
      value = r.amount < 0 ? -minor : minor;
    }
    if (!value || !Number.isSafeInteger(value)) continue;
    const description = r.description.trim() || 'Imported transaction';
    const occurredAt = r.occurredAt && !Number.isNaN(Date.parse(r.occurredAt)) ? new Date(r.occurredAt).toISOString() : parsedDate.occurredAt ?? null;
    const base = r.externalId?.trim() || `${parsedDate.postedDate}|${value}|${description}`;
    out.push({
      externalId: makeExternalId(base, seen),
      postedDate: parsedDate.postedDate,
      occurredAt,
      amount: value,
      description,
      merchantName: r.merchantName?.trim() || null,
      raw: r,
      network: r.network?.trim() || null,
      txHash: r.txHash?.trim() || null,
    });
  }
  return out;
}

/**
 * Turn a bank's CSV export into transactions. Recognizes the usual column
 * names: a date, a description, and either one signed amount or separate
 * debit and credit columns. A wallet or exchange export may also carry the
 * network and the transaction hash, which are kept so the row can link to a
 * block explorer.
 */
export function csvToTransactions(text: string): IncomingTransaction[] {
  const rows = parseCsv(text);
  const header = rows.shift();
  if (!header) fail('validation', 'The file is empty.');
  const date = find(header!, ['date', 'posted date', 'transaction date', 'posting date', 'posted']);
  const desc = find(header!, ['description', 'name', 'memo', 'details', 'payee', 'merchant']);
  const amount = find(header!, ['amount', 'amount (usd)', 'transaction amount']);
  const debit = find(header!, ['debit', 'withdrawal', 'withdrawals', 'money out']);
  const credit = find(header!, ['credit', 'deposit', 'deposits', 'money in']);
  const id = find(header!, ['id', 'transaction id', 'reference', 'reference number']);
  const network = find(header!, ['network', 'chain', 'blockchain', 'blockchain network', 'network name', 'chain name']);
  const hash = find(header!, [
    'tx hash', 'txn hash', 'transaction hash', 'hash', 'txhash', 'txnhash', 'tx_hash', 'txn_hash', 'transaction_hash',
    'txid', 'tx id', 'tx_id', 'txn id', 'signature', 'transaction signature',
  ]);
  if (date < 0 || desc < 0 || (amount < 0 && debit < 0 && credit < 0)) {
    fail(
      'validation',
      'Could not find the columns. The file needs a header row with a date, a description, and an amount (or debit and credit).',
    );
  }
  const dateOrder = inferDateOrder(rows.map((r) => r[date] ?? ''));
  const out: IncomingTransaction[] = [];
  const seen = new Map<string, number>();
  for (const r of rows) {
    const parsedDate = parseFlexibleDate(r[date] ?? '', dateOrder);
    if (!parsedDate) continue;
    let value = amount >= 0 ? parseAmount(r[amount]) : null;
    if (value == null) {
      const d = debit >= 0 ? parseAmount(r[debit]) : null;
      const c = credit >= 0 ? parseAmount(r[credit]) : null;
      value = (c ? Math.abs(c) : 0) - (d ? Math.abs(d) : 0);
    }
    if (!value) continue;
    const description = (r[desc] ?? '').trim() || 'Imported transaction';
    // a stable id so importing the same file twice changes nothing
    const base = id >= 0 && r[id]?.trim() ? r[id]!.trim() : `${parsedDate.postedDate}|${value}|${description}`;
    out.push({
      externalId: makeExternalId(base, seen),
      postedDate: parsedDate.postedDate,
      occurredAt: parsedDate.occurredAt ?? null,
      amount: value,
      description,
      merchantName: null,
      raw: r,
      network: network >= 0 ? r[network]?.trim() || null : null,
      txHash: hash >= 0 ? r[hash]?.trim() || null : null,
    });
  }
  return out;
}

function sampleTextForAi(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  // If the whole file is small (e.g. OFX/JSON or a short statement), send it all up to 24 KB;
  // for large tabular exports, send the first 35 non-empty lines so AI infers the column mapping fast.
  if (text.length <= 16_000 && lines.length <= 60) return text;
  return lines.slice(0, 35).join('\n').slice(0, 16_000);
}

/** Import a CSV, XLSX-converted CSV, PDF statement, or arbitrary text export into a named account. */
export async function importCsv(
  ctx: Ctx,
  input: {
    accountName: string;
    kind?: SourceKind;
    csv?: string;
    fileData?: string;
    mediaType?: string;
    fileName?: string;
  },
  opts: { model?: ModelSuggester | null; parser?: TransactionFileParser | null } = {},
): Promise<{ sourceAccountId: string; imported: number; duplicates: number; parsedByAi: boolean } & CategorizeResult> {
  // An agent that may only propose may import, but what it imports only fills the review queue: the lines
  // come from a file, not a bank, so nothing posts on their word until someone who may post approves it.
  requirePropose(ctx);
  const mayPostNow = ctx.role !== 'viewer' && ctx.scopes.has('ledger:post') && ctx.actor.kind !== 'agent';
  const kind: SourceKind = input.kind ?? 'checking';
  const name = input.accountName.trim() || 'Imported account';
  const safeFileName = input.fileName?.replace(/\0/g, '').trim() || null;

  let txns: IncomingTransaction[] = [];
  let parsedByAi = false;
  let deterministicError: unknown = null;

  if (input.fileData) {
    if (!opts.parser) {
      fail('validation', 'AI file parsing requires an AI model to be configured in Settings.');
    }
    const parsed = await opts.parser({
      companyId: ctx.companyId,
      accountName: name,
      kind,
      fileName: safeFileName,
      mediaType: input.mediaType ?? 'application/pdf',
      fileBase64: input.fileData,
    });
    if (!parsed) {
      fail('validation', 'AI file parsing requires an AI model to be configured in Settings.');
    }
    txns = parsed.mode === 'transactions' ? parsedRowsToIncoming(parsed.transactions) : [];
    parsedByAi = true;
  } else if (input.csv?.trim()) {
    try {
      txns = csvToTransactions(input.csv);
    } catch (err) {
      deterministicError = err;
    }
    if (txns.length === 0 && opts.parser) {
      const sample = sampleTextForAi(input.csv);
      const wasTruncated = sample.length < input.csv.trim().length;
      let parsed = await opts.parser({
        companyId: ctx.companyId,
        accountName: name,
        kind,
        fileName: safeFileName,
        mediaType: input.mediaType ?? 'text/csv',
        textSample: sample,
      });
      if (parsed && parsed.mode === 'transactions' && wasTruncated) {
        if (input.csv.length > 48_000) {
          fail(
            'validation',
            'This non-tabular statement is too large to extract in one pass. Export it as CSV/XLSX or split it into smaller files.',
          );
        }
        parsed = await opts.parser({
          companyId: ctx.companyId,
          accountName: name,
          kind,
          fileName: safeFileName,
          mediaType: input.mediaType ?? 'text/csv',
          textSample: input.csv,
        });
      }
      if (parsed) {
        txns =
          parsed.mode === 'mapping'
            ? applyTabularMapping(input.csv, parsed.mapping)
            : parsedRowsToIncoming(parsed.transactions);
        if (txns.length > 0) parsedByAi = true;
      }
    }
    if (txns.length === 0 && deterministicError) throw deterministicError;
  } else {
    fail('validation', 'The file is empty.');
  }

  if (txns.length === 0) fail('validation', 'No transactions found in the file.');
  let [conn] = await ctx.db.query<{ id: string }>(
    `select id from connections where company_id = $1 and provider = 'csv' and status = 'active' limit 1`,
    [ctx.companyId],
  );
  if (!conn) {
    [conn] = await ctx.db.query<{ id: string }>(
      `insert into connections (company_id, provider, display_name) values ($1, 'csv', 'File imports') returning id`,
      [ctx.companyId],
    );
  }
  const sourceAccountId = await ensureSourceAccount(ctx.db, ctx.companyId, conn!.id, {
    externalId: `csv:${name.toLowerCase()}`,
    name,
    kind,
  });
  const { created } = await ingestTransactions(ctx, sourceAccountId, txns);
  await ctx.db.query(`update connections set last_synced_at = now() where id = $1`, [conn!.id]);
  await audit(ctx, 'import.csv', 'source_account', sourceAccountId, {
    rows: txns.length,
    imported: created.length,
    parsedByAi,
    fileName: safeFileName,
  });
  const categorized = await categorizeTransactions(ctx, created, { ...opts, holdForReview: !mayPostNow || parsedByAi });
  return { sourceAccountId, imported: created.length, duplicates: txns.length - created.length, parsedByAi, ...categorized };
}

/**
 * Before a processor is connected: how many of its payouts the bank feed already booked as income, and for how
 * much. Once connected, the processor's charges are the revenue, and each of those deposits that matches a
 * payout is rebooked as a transfer, so the person is told first.
 */
export type PayoutProvider = 'stripe' | 'shopify' | 'whop';

export async function depositsBookedAsIncome(ctx: Ctx, provider: PayoutProvider): Promise<{ count: number; total: number }> {
  requireRead(ctx);
  // how the payout reads on the bank statement: "STRIPE; TRANSFER", "SHOPIFY TRANSFER", "WHOP …"
  const name = { stripe: 'stripe', shopify: 'shopify', whop: 'whop' }[provider];
  const [r] = await ctx.db.query<{ count: string; total: string | null }>(
    `select count(*) as count, sum(t.amount) as total
       from source_transactions t
       join source_accounts sa on sa.id = t.source_account_id
      where t.company_id = $1 and t.status = 'posted' and t.amount > 0 and sa.kind <> 'processor'
        and (t.merchant_name ilike $2 or t.description ilike $2)
        and exists (select 1 from entry_lines l join accounts a on a.id = l.account_id
                     where l.company_id = t.company_id and l.entry_id = t.entry_id and a.type in ('income', 'other_income'))`,
    [ctx.companyId, `%${name}%`],
  );
  return { count: Number(r?.count ?? 0), total: Number(r?.total ?? 0) };
}
