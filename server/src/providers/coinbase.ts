import { createPrivateKey, type KeyObject, randomBytes, sign } from 'node:crypto';
import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, paginate, ProviderError, readCursor, requestJson, toMinor } from './http';

/**
 * Coinbase Business, read with a CDP API key: the cash and crypto a business holds at Coinbase.
 *
 * Checked against docs.cdp.coinbase.com on 2026-12-16 (coinbase-business: api-key-authentication, track-apis/accounts,
 * transactions, prices, exchange-rates, api-architecture/pagination; advanced-trade: get-api-key-permissions) and
 * coinbase-advanced-py's jwt_generator.py:
 *   Each request carries its own JWT, "Authorization: Bearer <jwt>", good for two minutes. Header { alg, typ, kid: key
 *   name, nonce }, claims { iss: 'cdp', sub: key name, nbf, exp, uri: "GET api.coinbase.com/v2/accounts" }.
 *   The documented key is ECDSA (ES256, a PEM). Ed25519 keys (base64, 32 or 64 bytes) are signed as Coinbase's own
 *   SDK does, though the docs do not promise that these endpoints accept them.
 *   GET /v2/accounts -> { pagination, data: [{ id, name, type, currency: { code, type }, balance: { amount, currency } }] }
 *   GET /v2/accounts/:id/transactions -> { pagination: { next_uri }, data: [{ id, type, status, amount, native_amount,
 *     description, created_at, network, to, from }] }, newest first; limit ≤ 100; starting_after is the last id read.
 *   GET /api/v3/brokerage/key_permissions -> { can_view, can_trade, can_transfer, portfolio_uuid }
 *   GET /v2/prices/:pair/spot ?date and /v2/exchange-rates ?currency: public, no key.
 * NOT verified against a live account: that the query string stays out of `uri` (no sample has one), that
 * key_permissions answers for a Business key (connecting goes on without it), and whether native_amount is the value
 * on the day (the docs only call it the amount in the user's own currency).
 *
 * Choices:
 *   - Each Coinbase balance is an account: dollars under Cash, each coin under Digital Assets, kept in dollars. Each
 *     Coinbase transaction is one line, under Coinbase's own id, so it can be looked up there.
 *   - Stablecoins count at $1, as in a wallet. Other coins use the dollar value Coinbase gives the transaction.
 *   - Buying, selling and converting move money between these accounts, and a deposit or withdrawal between one and
 *     the bank, so they are marked ownTransfer and matched with their other side instead of given a category.
 *   - Only completed transactions are read: one still clearing arrives once it is done, which the overlap allows for.
 */

const HOST = 'api.coinbase.com';
const NAME = 'Coinbase';
const PAGE = 100;
const DAY_MS = 86_400_000;
const BACKFILL_DAYS = 365;
/** Transactions are listed by when they began: how long one may take to complete and still be picked up. */
const OVERLAP_DAYS = 14;
const JWT_SECONDS = 120;
/** Accounts read at once. Coinbase allows 10,000 requests an hour. */
const PARALLEL = 4;

const STABLE = new Set(['USDC', 'USDT', 'DAI', 'PYUSD', 'USDS']);

interface Amount {
  amount: string;
  currency: string;
}

interface CoinbaseAccount {
  id: string;
  name?: string | null;
  type?: string;
  currency: { code: string; type?: string } | string;
  balance?: Amount | null;
}

export interface CoinbaseTransaction {
  id: string;
  type: string;
  status: string;
  amount: Amount;
  native_amount?: Amount | null;
  description?: string | null;
  created_at: string;
  network?: { hash?: string | null; network_name?: string | null } | null;
  to?: { address?: string | null; email?: string | null; name?: string | null } | null;
  from?: { address?: string | null; email?: string | null; name?: string | null } | null;
}

interface Page<T> {
  data?: T[];
  pagination?: { next_uri?: string | null };
}

interface Cursor {
  v: 1;
  /** Whose Coinbase this is, as connect found it. */
  owner: string;
  /** When the last sync began. */
  read: string;
  /** Coinbase accounts that have been given one in the books, so one that empties still has its balance read. */
  accounts: string[];
}

// ---------------------------------------------------------------- the key

/**
 * The private key as Coinbase hands it out. A PEM pasted into a one-line box loses its line breaks, and one copied
 * from the key file has them written as \n: both are put back. Anything else is an Ed25519 key in base64.
 */
export function coinbaseKey(secret: string): KeyObject {
  const unreadable = () =>
    new ProviderError('That is not a Coinbase private key. Paste all of it, from -----BEGIN EC PRIVATE KEY----- to -----END EC PRIVATE KEY-----.');
  const text = secret.trim().replace(/^"|"$/g, '').replace(/\\n/g, '\n');
  const pem = /-----BEGIN ((?:EC )?PRIVATE KEY)-----([\s\S]+?)-----END \1-----/.exec(text);
  let key: KeyObject;
  try {
    if (pem) {
      const body = pem[2]!.replace(/\s+/g, '').match(/.{1,64}/g)!.join('\n');
      key = createPrivateKey(`-----BEGIN ${pem[1]}-----\n${body}\n-----END ${pem[1]}-----\n`);
    } else {
      const compact = text.replace(/\s+/g, '');
      const raw = /^[A-Za-z0-9+/]+={0,2}$/.test(compact) ? Buffer.from(compact, 'base64') : Buffer.alloc(0);
      if (raw.length !== 32 && raw.length !== 64) throw unreadable();
      // the seed is the first 32 bytes, wrapped in the fixed PKCS#8 header of an Ed25519 key
      key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
    }
  } catch {
    throw unreadable();
  }
  const p256 = key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (!p256 && key.asymmetricKeyType !== 'ed25519') throw unreadable();
  return key;
}

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The token for one request: Coinbase wants a new one for each, naming its method and path. */
export function coinbaseJwt(name: string, key: KeyObject, method: string, path: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const ec = key.asymmetricKeyType === 'ec';
  const signed = [
    part({ alg: ec ? 'ES256' : 'EdDSA', typ: 'JWT', kid: name, nonce: randomBytes(16).toString('hex') }),
    part({ iss: 'cdp', sub: name, nbf: seconds, exp: seconds + JWT_SECONDS, uri: `${method} ${HOST}${path}` }),
  ].join('.');
  // a JWT carries an ES256 signature as r and s side by side, not in OpenSSL's DER
  const signature = ec ? sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }) : sign(null, Buffer.from(signed), key);
  return `${signed}.${signature.toString('base64url')}`;
}

type Query = Record<string, string | number | null | undefined>;
type Get = <T>(path: string, query?: Query) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const name = credential(credentials, 'keyName', 'The Coinbase API key name');
  const secret = credential(credentials, 'privateKey', 'The Coinbase private key');
  const key = coinbaseKey(secret);
  return async (path, query) => {
    try {
      return await requestJson(NAME, `https://${HOST}${path}`, {
        query,
        headers: { authorization: `Bearer ${coinbaseJwt(name, key, 'GET', path)}` },
        secrets: [secret],
      });
    } catch (err) {
      if (err instanceof ProviderError && err.upstreamStatus === 401) {
        throw new ProviderError(
          'Coinbase did not accept this key. Check that the key name and private key belong together, that its signature algorithm is ECDSA, and that any IP allowlist includes Ducat.',
          401,
          err.body,
        );
      }
      throw err;
    }
  };
}

/** A public endpoint: prices need no key. */
const open = <T>(path: string, query?: Query): Promise<T> => requestJson<T>(NAME, `https://${HOST}${path}`, { query });

async function listAll<T extends { id: string }>(get: Get, path: string, until?: (row: T) => boolean): Promise<T[]> {
  return paginate<T, string | null>(NAME, null, async (after) => {
    const page = await get<Page<T>>(path, { limit: PAGE, order: until ? 'desc' : undefined, starting_after: after });
    const items = page.data ?? [];
    const last = items.at(-1);
    return { items, next: last && page.pagination?.next_uri && !until?.(last) ? last.id : null };
  });
}

// ---------------------------------------------------------------- one transaction as a line

/** Money moving between the company's own accounts: at Coinbase, or between Coinbase and its bank. */
const OWN_TRANSFERS = new Set([
  'advanced_trade_fill',
  'buy',
  'sell',
  'trade',
  'wrap_asset',
  'unwrap_asset',
  'retail_simple_dust',
  'fiat_deposit',
  'fiat_withdrawal',
  'exchange_deposit',
  'exchange_withdrawal',
  'pro_deposit',
  'pro_withdrawal',
  'intx_deposit',
  'intx_withdrawal',
  'staking_transfer',
  'unstaking_transfer',
  'vault_withdrawal',
  'transfer',
]);

/** [money in, money out], where the type's own name would not say it plainly. */
const LABELS: Record<string, [string, string]> = {
  send: ['Received', 'Sent'],
  receive: ['Received', 'Sent'],
  buy: ['Bought', 'Paid for a purchase with'],
  sell: ['Proceeds of a sale:', 'Sold'],
  trade: ['Converted to', 'Converted from'],
  advanced_trade_fill: ['Trade: received', 'Trade: paid'],
  fiat_deposit: ['Deposit from bank:', 'Deposit returned:'],
  fiat_withdrawal: ['Withdrawal returned:', 'Withdrawal to bank:'],
  earn_payout: ['Reward:', 'Reward taken back:'],
  incentives_rewards_payout: ['Reward:', 'Reward taken back:'],
  subscription: ['Coinbase subscription refund:', 'Coinbase subscription:'],
  subscription_rebate: ['Coinbase subscription rebate:', 'Coinbase subscription rebate taken back:'],
};

const codeOf = (account: CoinbaseAccount): string => (typeof account.currency === 'string' ? account.currency : account.currency.code).toUpperCase();

/** Whether the account holds government money rather than a coin. */
const isFiat = (account: CoinbaseAccount): boolean =>
  account.type === 'fiat' || (typeof account.currency === 'object' && account.currency.type === 'fiat');

const short = (address: string): string => (address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address);

const quantity = (amount: number): string => Math.abs(amount).toLocaleString('en-US', { maximumFractionDigits: 8 });

/** One transaction as a line, worth `minor`; null when it is not one to book. */
export function coinbaseLine(row: CoinbaseTransaction, minor: number, currency: string): IncomingTransaction | null {
  if (row.status !== 'completed' || minor === 0) return null;
  const postedDate = dateOf(new Date(row.created_at).toISOString())!;
  const into = minor > 0;
  const label = LABELS[row.type]?.[into ? 0 : 1] ?? `${row.type.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}:`;
  const party = into ? row.from : row.to;
  const who = party?.name || party?.email || (party?.address ? short(party.address) : null);
  const what = `${label} ${quantity(Number(row.amount.amount))} ${row.amount.currency}${who ? ` ${into ? 'from' : 'to'} ${who}` : ''}`;
  const note = row.description?.trim();
  return {
    externalId: row.id,
    postedDate,
    occurredAt: new Date(row.created_at).toISOString(),
    amount: minor,
    currency,
    description: (note ? `${what}: ${note}` : what).slice(0, 300),
    merchantName: null,
    raw: row,
    ...(row.network?.hash ? { network: row.network.network_name ?? null, txHash: row.network.hash } : {}),
    ...(OWN_TRANSFERS.has(row.type) ? { ownTransfer: true } : {}),
  };
}

/** What transactions are worth in dollars, asking for a day's price only when Coinbase gave no dollar value. */
function valuer(): (row: CoinbaseTransaction) => Promise<number | null> {
  const prices = new Map<string, Promise<number | null>>();
  const priceOn = (code: string, date: string): Promise<number | null> => {
    const key = `${code}:${date}`;
    let price = prices.get(key);
    if (!price) {
      price = open<{ data?: { amount?: string } }>(`/v2/prices/${encodeURIComponent(code)}-USD/spot`, { date }).then(
        (reply) => (Number(reply.data?.amount) > 0 ? Number(reply.data!.amount) : null),
        (err) => {
          // a coin with no market has no price, ever; an outage is a reason to try the sync again
          if (err instanceof ProviderError && !err.retryable) return null;
          throw err;
        },
      );
      prices.set(key, price);
    }
    return price;
  };
  return async (row) => {
    const amount = Number(row.amount.amount);
    const code = row.amount.currency.toUpperCase();
    if (!Number.isFinite(amount)) return null;
    if (STABLE.has(code)) return toMinor(amount);
    const native = Number(row.native_amount?.amount);
    if (row.native_amount?.currency === 'USD' && Number.isFinite(native)) return Math.sign(amount) * Math.abs(toMinor(native));
    const price = await priceOn(code, dateOf(new Date(row.created_at).toISOString())!);
    return price == null ? null : toMinor(amount * price);
  };
}

// ---------------------------------------------------------------- whose key it is

interface KeyPermissions {
  can_view?: boolean;
  can_trade?: boolean;
  can_transfer?: boolean;
  portfolio_uuid?: string;
}

/**
 * Whose Coinbase a key opens, so a second key for it is known as the same one. Coinbase says which portfolio the key
 * is for; where it will not, the key's name starts with its organization. A key that can move money is refused.
 */
async function ownerOf(get: Get, keyName: string): Promise<string> {
  let key: KeyPermissions = {};
  try {
    key = await get<KeyPermissions>('/api/v3/brokerage/key_permissions');
  } catch (err) {
    // not documented for a Business key: one that may not ask is still one that can read
    if (!(err instanceof ProviderError) || err.retryable || err.upstreamStatus === 401) throw err;
  }
  if (key.can_trade || key.can_transfer) {
    throw new ProviderError('This key can trade or move money. Create one with only the View permission, which is all Ducat needs.');
  }
  return key.portfolio_uuid || (/^organizations\/([^/]+)\//.exec(keyName)?.[1] ?? keyName);
}

// ---------------------------------------------------------------- the provider

const idOf = (owner: string, account: CoinbaseAccount): string => `${owner}/${account.id}`;

export const coinbaseProvider: Provider = {
  id: 'coinbase',

  async connect(credentials) {
    const get = client(credentials);
    const keyName = credential(credentials, 'keyName', 'The Coinbase API key name');
    const owner = await ownerOf(get, keyName);
    // proves the key may read the accounts
    await get('/v2/accounts', { limit: 1 });
    return { displayName: 'Coinbase', externalId: owner, credentials: { keyName, privateKey: credentials.privateKey!.trim(), owner } };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const now = Date.now();
    const saved = readCursor<Cursor>(cursor, 1);
    const owner = saved?.owner ?? (credentials.owner || (await ownerOf(get, credentials.keyName!.trim())));
    let since = saved ? Date.parse(saved.read) - OVERLAP_DAYS * DAY_MS : now - BACKFILL_DAYS * DAY_MS;
    if (opts?.from) since = Math.min(since, Date.parse(`${opts.from}T00:00:00Z`));
    const older = (row: CoinbaseTransaction): boolean => Date.parse(row.created_at) < since;

    const listed = await listAll<CoinbaseAccount>(get, '/v2/accounts');
    const known = new Set(saved?.accounts);
    const holds = (a: CoinbaseAccount): boolean => Number(a.balance?.amount) !== 0 && a.balance != null;
    // Coinbase lists every currency it offers; one never used has its code for an id, and no transactions
    const used = listed.filter((a) => a.id.toUpperCase() !== codeOf(a) || holds(a) || known.has(a.id));

    const rows = new Map<string, CoinbaseTransaction[]>();
    const waiting = [...used];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let a = waiting.shift(); a; a = waiting.shift()) {
          const read = await listAll<CoinbaseTransaction>(get, `/v2/accounts/${encodeURIComponent(a.id)}/transactions`, older);
          rows.set(a.id, read.filter((row) => !older(row)));
        }
      }),
    );

    // today's prices, for what the coins are worth now: how many of each a dollar buys
    let rates: Record<string, string> = {};
    if (used.some((a) => !isFiat(a) && !STABLE.has(codeOf(a)) && holds(a))) {
      // a balance is not worth failing the sync for: the history still comes in without it
      rates = await open<{ data?: { rates?: Record<string, string> } }>('/v2/exchange-rates', { currency: 'USD' }).then(
        (reply) => reply.data?.rates ?? {},
        () => ({}),
      );
    }
    const worth = (code: string, amount: number): number | null => {
      if (amount === 0 || STABLE.has(code)) return toMinor(amount);
      const perDollar = Number(rates[code]);
      return perDollar > 0 ? toMinor(amount / perDollar) : null;
    };

    const value = valuer();
    const accounts: ProviderAccount[] = [];
    const transactions: SyncResult['transactions'] = [];
    const kept: string[] = [];
    for (const a of used) {
      const code = codeOf(a);
      const externalId = idOf(owner, a);
      const fiat = isFiat(a);
      const currency = fiat ? currencyCode(code) : 'USD';
      if (!currency) continue;
      const lines: IncomingTransaction[] = [];
      for (const row of rows.get(a.id) ?? []) {
        const minor = fiat ? toMinor(Number(row.amount.amount), currency) : await value(row);
        const line = minor == null || !Number.isFinite(minor) ? null : coinbaseLine(row, minor, currency);
        if (line) lines.push(line);
      }
      if (!lines.length && !holds(a) && !known.has(a.id)) continue;
      kept.push(a.id);
      const amount = a.balance ? Number(a.balance.amount) : NaN;
      const balance = !Number.isFinite(amount) ? null : fiat ? toMinor(amount, currency) : worth(code, amount);
      accounts.push({
        externalId,
        name: a.type === 'vault' && a.name ? `Coinbase ${a.name}` : `Coinbase ${code}`,
        mask: null,
        kind: fiat ? 'other' : 'wallet',
        currency,
        balance,
        ...(fiat ? {} : { holdings: balance == null ? null : amount > 0 ? [{ token: 'native', symbol: code, amount, value: balance }] : [] }),
      });
      for (const transaction of lines) transactions.push({ accountExternalId: externalId, transaction });
    }

    const next: Cursor = { v: 1, owner, read: new Date(now).toISOString(), accounts: kept };
    return { accounts, transactions, cursor: JSON.stringify(next) };
  },
};
