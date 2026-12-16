import type { IncomingTransaction, Provider, ProviderAccount, SourceKind, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, ProviderError, requestJson, toMinor } from './http';

/**
 * Plaid: other banks and cards, connected through Plaid Link.
 *
 * Checked against plaid.com/docs on 2026-12-08 (api, api/link, api/items,
 * api/accounts, api/products/transactions, api/webhooks/webhook-verification, errors):
 *   POST /link/token/create  { client_name, language, country_codes,
 *        user: { client_user_id }, products, webhook, transactions: { days_requested } }
 *        -> { link_token, expiration }        (days_requested: 1-730, default 90)
 *   POST /item/public_token/exchange { public_token } -> { access_token, item_id }
 *   POST /item/get { access_token } -> { item: { item_id, institution_name, ... } }
 *   POST /accounts/get { access_token }
 *        -> { accounts: [{ account_id, name, official_name, mask, type, subtype,
 *             balances: { current, available, iso_currency_code, ... } }] }
 *        Cached balances (free). For credit, "a positive balance indicates the amount owed".
 *   POST /transactions/sync { access_token, cursor, count (1-500),
 *        options: { include_original_description, days_requested } }
 *        -> { added, modified, removed: [{ transaction_id, account_id }],
 *             next_cursor, has_more }
 *        amount: "Positive values when money moves out of the account; negative
 *        values when money moves in" - the opposite of ours, for every account type.
 *        next_cursor is an empty string while the first pull is not ready. If a
 *        page fails with TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION the whole
 *        loop restarts from the cursor it began with.
 *   POST /webhook_verification_key/get { key_id } -> { key: JWK with expired_at }
 *   Auth: PLAID-CLIENT-ID and PLAID-SECRET headers. Errors are JSON with
 *   error_type, error_code, error_message, display_message.
 *
 *   Hosts (plaid.com/docs/api): https://sandbox.plaid.com, https://production.plaid.com.
 *
 * From memory, not found on the pages above:
 *   - that a pending transaction which settles arrives as its id in `removed`
 *     plus a new transaction in `added` whose pending_transaction_id points at
 *     it. (The pending_transaction_id field itself is documented.)
 *
 * Choices:
 *   - externalId is pending_transaction_id when there is one, else
 *     transaction_id. That is what keeps the id the same from pending to posted.
 *   - Only depository and credit accounts are fed. Loans and investments are
 *     skipped: core has no account kind for them.
 */

const NAME = 'Plaid';
const PAGE = 500;
const BACKFILL_DAYS = 730;
const MUTATION = 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION';

interface Config {
  clientId: string;
  secret: string;
  base: string;
}

/** Null unless PLAID_CLIENT_ID and PLAID_SECRET are both set. */
export function plaidConfig(): Config | null {
  const clientId = process.env.PLAID_CLIENT_ID?.trim();
  const secret = process.env.PLAID_SECRET?.trim();
  if (!clientId || !secret) return null;
  const production = process.env.PLAID_ENV?.trim().toLowerCase() === 'production';
  return { clientId, secret, base: production ? 'https://production.plaid.com' : 'https://sandbox.plaid.com' };
}

const FRIENDLY: Record<string, string> = {
  ITEM_LOGIN_REQUIRED: 'The bank needs you to sign in again. Disconnect this account and connect it again.',
  INVALID_PUBLIC_TOKEN: 'That bank link has expired. Start the connection again.',
  ITEM_NOT_FOUND: 'This bank connection no longer exists at Plaid. Disconnect it and connect again.',
  INVALID_ACCESS_TOKEN: 'This bank connection is no longer valid. Disconnect it and connect again.',
};

const codeOf = (err: unknown): string | null =>
  err instanceof ProviderError && err.body && typeof err.body === 'object'
    ? ((err.body as { error_code?: string }).error_code ?? null)
    : null;

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const config = plaidConfig();
  if (!config) throw new ProviderError('Plaid is not set up on this server.');
  try {
    return await requestJson<T>(NAME, `${config.base}${path}`, {
      json: body,
      headers: { 'PLAID-CLIENT-ID': config.clientId, 'PLAID-SECRET': config.secret },
      secrets: [config.secret, body.access_token as string | undefined, body.public_token as string | undefined],
    });
  } catch (err) {
    const friendly = FRIENDLY[codeOf(err) ?? ''];
    if (friendly && err instanceof ProviderError) throw new ProviderError(friendly, err.upstreamStatus, err.body, err.retryable);
    throw err;
  }
}

/**
 * A token that opens Plaid Link in the browser for this person. With an access token it opens Link in
 * update mode, which repairs that login (a new password, consent again) and keeps its accounts.
 */
export async function createLinkToken(userId: string, accessToken?: string): Promise<string> {
  return (await createLink(userId, accessToken)).linkToken;
}

/**
 * Link for the phone app, which has no Plaid SDK: Plaid hosts the whole of Link at a web address, opened in an
 * in-app browser, and sends the person to completionRedirect when they finish or leave. The public token is read
 * afterwards with hostedLinkResult, so it never passes through the address bar.
 */
export async function createHostedLink(userId: string, completionRedirect: string, accessToken?: string): Promise<{ linkToken: string; url: string }> {
  const made = await createLink(userId, accessToken, completionRedirect);
  if (!made.url) throw new ProviderError('Plaid did not return a hosted Link address.');
  return { linkToken: made.linkToken, url: made.url };
}

/**
 * What became of a hosted Link session: the public token of the bank login it added (or repaired), or null if
 * the person left without finishing.
 */
export async function hostedLinkResult(linkToken: string): Promise<{ publicToken: string | null; finished: boolean }> {
  const res = await post<{ link_sessions?: Record<string, any>[] }>('/link/token/get', { link_token: linkToken });
  for (const session of res.link_sessions ?? []) {
    const added = session.results?.item_add_results?.[0]?.public_token ?? session.on_success?.public_token;
    if (typeof added === 'string' && added) return { publicToken: added, finished: true };
  }
  const finished = (res.link_sessions ?? []).some((s) => s.finished_at || s.on_success || s.results?.item_add_results?.length);
  return { publicToken: null, finished };
}

async function createLink(userId: string, accessToken?: string, completionRedirect?: string): Promise<{ linkToken: string; url: string | null }> {
  const publicUrl = process.env.PUBLIC_API_URL?.trim().replace(/\/$/, '');
  const res = await post<{ link_token: string; hosted_link_url?: string }>('/link/token/create', {
    client_name: 'Ducat',
    language: 'en',
    country_codes: ['US'],
    user: { client_user_id: userId },
    // update mode takes the login it repairs and no products
    ...(accessToken ? { access_token: accessToken } : { products: ['transactions'], transactions: { days_requested: BACKFILL_DAYS } }),
    // Plaid can only call a public https address
    ...(publicUrl?.startsWith('https://') ? { webhook: `${publicUrl}/webhooks/plaid` } : {}),
    ...(completionRedirect ? { hosted_link: { completion_redirect_uri: completionRedirect, url_lifetime_seconds: 1800 } } : {}),
  });
  return { linkToken: res.link_token, url: res.hosted_link_url ?? null };
}

/** The public key (a JWK) Plaid signed a webhook with. */
export async function webhookVerificationKey(keyId: string): Promise<Record<string, unknown> | null> {
  const res = await post<{ key?: Record<string, unknown> }>('/webhook_verification_key/get', { key_id: keyId });
  return res.key ?? null;
}

function kindOf(account: Record<string, any>): SourceKind | null {
  if (account.type === 'credit') return 'credit_card';
  if (account.type !== 'depository') return null;
  return ['savings', 'cd', 'money market'].includes(account.subtype) ? 'savings' : 'checking';
}

interface Changes {
  /** Added or modified transactions, latest version of each, in the order Plaid sent them. */
  current: Record<string, any>[];
  next: string | null;
}

async function readChanges(accessToken: string, cursor: string | null): Promise<Changes> {
  const current = new Map<string, Record<string, any>>();
  let position = cursor;
  for (let page = 0; page < 1000; page++) {
    const res = await post<{
      added?: Record<string, any>[];
      modified?: Record<string, any>[];
      removed?: { transaction_id: string }[];
      next_cursor?: string;
      has_more?: boolean;
    }>('/transactions/sync', {
      access_token: accessToken,
      ...(position ? { cursor: position } : {}),
      count: PAGE,
      options: { include_original_description: true, ...(cursor ? {} : { days_requested: BACKFILL_DAYS }) },
    });
    for (const t of [...(res.added ?? []), ...(res.modified ?? [])]) current.set(t.transaction_id, t);
    // removed within the same run: never show it. (Removed after an earlier sync: see the report.)
    for (const r of res.removed ?? []) current.delete(r.transaction_id);
    position = res.next_cursor || position;
    if (!res.has_more) return { current: [...current.values()], next: position };
  }
  throw new ProviderError('Plaid returned more pages than we can read in one sync.');
}

/** Read every change since the cursor, starting over if the data moved underneath us. */
async function changesSince(accessToken: string, cursor: string | null): Promise<Changes> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readChanges(accessToken, cursor);
    } catch (err) {
      if (codeOf(err) !== MUTATION || attempt >= 3) throw err;
    }
  }
}

function transaction(t: Record<string, any>, externalId: string): IncomingTransaction | null {
  const postedDate = dateOf(t.date);
  // an unofficial code (a cryptocurrency, say) is not something the ledger can hold
  const currency = t.iso_currency_code ? currencyCode(t.iso_currency_code) : t.unofficial_currency_code ? null : 'USD';
  if (!postedDate || !currency || typeof t.amount !== 'number') return null;
  return {
    externalId,
    postedDate,
    occurredAt: t.authorized_datetime ?? t.datetime ?? null,
    // Plaid: positive is money out. Ours: positive is money in.
    amount: 0 - toMinor(t.amount, currency),
    currency,
    description: t.original_description || t.name || t.merchant_name || 'Bank transaction',
    merchantName: t.merchant_name || null,
    pending: t.pending === true,
    raw: t,
  };
}

export const plaidProvider: Provider = {
  id: 'plaid',

  async connect(credentials) {
    const publicToken = credential(credentials, 'publicToken', 'The Plaid Link result');
    const exchanged = await post<{ access_token: string; item_id: string }>('/item/public_token/exchange', {
      public_token: publicToken,
    });
    const item = await post<{ item?: { institution_name?: string | null } }>('/item/get', {
      access_token: exchanged.access_token,
    }).catch(() => null);
    return {
      displayName: item?.item?.institution_name || 'Bank account',
      externalId: exchanged.item_id,
      credentials: { accessToken: exchanged.access_token, itemId: exchanged.item_id },
    };
  },

  async sync(credentials, cursor): Promise<SyncResult> {
    const accessToken = credential(credentials, 'accessToken', 'The Plaid access token');
    const { current, next } = await changesSince(accessToken, cursor);
    const listed = await post<{ accounts?: Record<string, any>[] }>('/accounts/get', { access_token: accessToken });

    const accounts: ProviderAccount[] = [];
    for (const a of listed.accounts ?? []) {
      const kind = kindOf(a);
      if (!kind) continue;
      const currency = currencyCode(a.balances?.iso_currency_code) ?? 'USD';
      accounts.push({
        externalId: a.account_id,
        name: a.name || a.official_name || 'Account',
        mask: a.mask ?? null,
        kind,
        currency,
        // depository: money in the account; credit: the amount owed, positive - both as core wants
        balance: typeof a.balances?.current === 'number' ? toMinor(a.balances.current, currency) : null,
      });
    }
    const fed = new Set(accounts.map((a) => a.externalId));

    // a pending transaction whose posted version is in the same batch is already superseded
    const settled = new Set(current.filter((t) => !t.pending && t.pending_transaction_id).map((t) => t.pending_transaction_id));
    const used = new Set<string>();
    const transactions: SyncResult['transactions'] = [];
    for (const t of current) {
      if (!fed.has(t.account_id)) continue;
      if (t.pending && settled.has(t.transaction_id)) continue;
      // The posted transaction takes over the pending one's id, so core sees one
      // transaction settle. If a hold settles as two charges, the second keeps its own id.
      let externalId: string = t.pending_transaction_id || t.transaction_id;
      if (used.has(externalId)) externalId = t.transaction_id;
      used.add(externalId);
      const mapped = transaction(t, externalId);
      if (mapped) transactions.push({ accountExternalId: t.account_id, transaction: mapped });
    }

    // an empty cursor means Plaid has nothing yet; keep the old position
    return { accounts, transactions, cursor: next || null };
  },
};
