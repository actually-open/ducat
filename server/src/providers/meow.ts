import type { IncomingTransaction, Provider, ProviderAccount, SyncResult } from '@florin/core';
import { credential, currencyCode, dateOf, daysFromToday, paginate, ProviderError, readCursor, requestJson, toMinor } from './http';

/**
 * Meow: business checking, treasury (T-bill) accounts and USDC wallets.
 *
 * Checked against developer.meow.com on 2026-12-11 (authentication,
 * api-reference/core-api/list-bank-accounts, get-account-details,
 * list-transactions-for-an-account, list-card-transactions, errors):
 *   GET https://api.meow.com/v1/accounts
 *       -> { accounts: [{ depositAccount | investmentAccount | digitalWallet:
 *            { accountId, accountType, accountNumberDisplay, productName, nickname,
 *              status, currency: { currencyCode } } }], page: { nextOffset } }
 *   GET /v1/accounts/{account_id}
 *       -> the same wrapper, with currentBalance ("total balance of posted
 *          transactions") on deposit accounts and wallets, and currentValue
 *          ("total current value of the account including all holdings") on
 *          investment accounts. Null without the accounts:balances scope.
 *   GET /v1/accounts/{account_id}/transactions ?start_time &end_time (ISO 8601)
 *       &limit (1-100) &offset (page.nextOffset) &status
 *       -> { transactions: [{ depositTransaction | investmentTransaction |
 *            digitalWalletTransaction: { transactionId, postedTimestamp,
 *            transactionTimestamp, description, debitCreditMemo (CREDIT | DEBIT |
 *            MEMO | NONE), status (PENDING | POSTED | ...), amount, currency,
 *            transactionType, payee, card_id } }], page: { nextOffset } }
 *   Auth: "x-api-key: <key>"; an optional x-entity-id header picks one entity
 *   when a key reaches several. Scopes for this: accounts:read,
 *   accounts:balances, accounts:transactions.
 *
 * Choices:
 *   - Only POSTED transactions are read. Meow gives the pending and the posted
 *     version of a payment different ids, so a pending one would stay behind as
 *     a double once it posted.
 *   - The direction is debitCreditMemo; the amount is taken as a size. MEMO and
 *     NONE move nothing and are skipped.
 *   - Card spending is not read from /cards/transactions: Meow cards draw on a
 *     bank account, and those payments arrive in that account's transactions.
 *   - In a treasury account, buying and selling T-bills moves value around
 *     inside the account; only money in and out, interest, dividends and fees
 *     are read (TREASURY_KINDS). Its balance is its current value, so the
 *     change in the bills' price shows as a difference to explain.
 *
 * NOT verified, because there is no account to try it on: that amounts are
 * decimal dollars (the docs type them as numbers in the account's currency and
 * never mention cents), and that a card payment does appear among the bank
 * account's transactions.
 */

const BASE = 'https://api.meow.com/v1';
const NAME = 'Meow';
const PAGE = 100;
const BACKFILL_DAYS = 365;
/** Re-read the last week on every sync, so late postings are seen. */
const OVERLAP_DAYS = 7;

interface Cursor {
  v: 1;
  /** Earliest day the next sync asks for. */
  from: string;
}

type Get = <T>(path: string, query?: Record<string, string | number | null | undefined>) => Promise<T>;

function client(credentials: Record<string, string>): Get {
  const key = credential(credentials, 'apiKey', 'The Meow API key');
  const entity = credentials.entityId?.trim() || null;
  const headers: Record<string, string> = { 'x-api-key': key };
  if (entity) headers['x-entity-id'] = entity;
  return (path, query) => requestJson(NAME, `${BASE}${path}`, { query, headers, secrets: [key] });
}

type Kind = 'depositAccount' | 'investmentAccount' | 'digitalWallet';
const KINDS: Kind[] = ['depositAccount', 'investmentAccount', 'digitalWallet'];

/** The one key a wrapper holds, and what is under it. */
function unwrap(item: Record<string, any>): { kind: Kind; info: Record<string, any> } | null {
  for (const kind of KINDS) if (item?.[kind] && typeof item[kind] === 'object') return { kind, info: item[kind] };
  return null;
}

const transactionBody = (item: Record<string, any>): Record<string, any> | null =>
  item?.depositTransaction ?? item?.investmentTransaction ?? item?.digitalWalletTransaction ?? null;

/** Money in and out of a treasury account, and what it earns or costs; trades inside it are left out. */
const TREASURY_KINDS = new Set([
  'DEPOSIT', 'DEP', 'DIRECTDEP', 'CONTRIBUTION', 'TRANSFER', 'XFER', 'JRNLFUND', 'PAYMENT', 'DIRECTDEBIT', 'CASH', 'CHECK',
  'INTEREST', 'DIV', 'DIVIDEND', 'INCOME', 'FEE', 'SRVCHG', 'EXPENSE', 'INVEXPENSE', 'MARGININTEREST', 'ADJUSTMENT', 'CLOSURE',
]);

export function meowTransaction(item: Record<string, any>, treasury = false): IncomingTransaction | null {
  const t = transactionBody(item);
  if (!t || t.status !== 'POSTED') return null;
  if (typeof t.transactionId !== 'string' || typeof t.amount !== 'number' || t.amount === 0) return null;
  const sign = t.debitCreditMemo === 'CREDIT' ? 1 : t.debitCreditMemo === 'DEBIT' ? -1 : 0;
  if (!sign) return null;
  if (treasury && !TREASURY_KINDS.has(String(t.transactionType))) return null;
  const currency = currencyCode(t.currency?.currencyCode ?? t.currency) ?? 'USD';
  const postedDate = dateOf(t.postedTimestamp) ?? dateOf(t.transactionTimestamp);
  if (!postedDate) return null;
  return {
    externalId: t.transactionId,
    postedDate,
    occurredAt: typeof t.transactionTimestamp === 'string' ? t.transactionTimestamp : null,
    amount: sign * Math.abs(toMinor(t.amount, currency)),
    currency,
    description: t.description || t.payee || 'Meow transaction',
    merchantName: t.payee || null,
    pending: false,
    raw: t,
  };
}

function providerAccount(kind: Kind, info: Record<string, any>, detail: Record<string, any> | null): ProviderAccount {
  const currency = currencyCode(info.currency?.currencyCode) ?? 'USD';
  const value = kind === 'investmentAccount' ? detail?.currentValue : detail?.currentBalance;
  const mask = typeof info.accountNumberDisplay === 'string' || typeof info.accountNumberDisplay === 'number' ? String(info.accountNumberDisplay).slice(-4) : null;
  return {
    externalId: info.accountId,
    name: info.nickname || (info.productName ? `Meow ${info.productName}` : 'Meow account'),
    mask,
    // core has no investment kind; "other" is an asset that the low-balance alert ignores
    kind: kind === 'depositAccount' ? (info.accountType === 'SAVINGS' || info.accountType === 'MONEYMARKET' ? 'savings' : 'checking') : 'other',
    currency,
    balance: typeof value === 'number' ? toMinor(value, currency) : null,
  };
}

async function listAccounts(get: Get) {
  const page = await get<{ accounts?: Record<string, any>[] }>('/accounts');
  return (page.accounts ?? [])
    .map(unwrap)
    .filter((a): a is { kind: Kind; info: Record<string, any> } => !!a && typeof a.info.accountId === 'string')
    .filter((a) => a.info.status !== 'PENDINGOPEN');
}

export const meowProvider: Provider = {
  id: 'meow',

  async connect(credentials) {
    const accounts = await listAccounts(client(credentials));
    if (!accounts.length) throw new ProviderError('This Meow key cannot see any accounts. Give it the accounts:read scope.');
    return { displayName: 'Meow', externalId: credentials.entityId?.trim() || null };
  },

  history: true,

  async sync(credentials, cursor, opts): Promise<SyncResult> {
    const get = client(credentials);
    const from = opts?.from ?? readCursor<Cursor>(cursor, 1)?.from ?? daysFromToday(-BACKFILL_DAYS);
    const listed = await listAccounts(get);

    const accounts: ProviderAccount[] = [];
    const transactions: SyncResult['transactions'] = [];
    for (const { kind, info } of listed) {
      const detail = await get<Record<string, any>>(`/accounts/${encodeURIComponent(info.accountId)}`)
        .then((d) => unwrap(d)?.info ?? null)
        // a key without accounts:balances still syncs, with no balance to check against
        .catch((err) => {
          if (err instanceof ProviderError && err.upstreamStatus === 403) return null;
          throw err;
        });
      accounts.push(providerAccount(kind, info, detail));
      const items = await paginate<Record<string, any>, string | null>(NAME, null, async (offset) => {
        const page = await get<{ transactions?: Record<string, any>[]; page?: { nextOffset?: string | null } | null }>(
          `/accounts/${encodeURIComponent(info.accountId)}/transactions`,
          // the status filter's query form is not documented; pending ones are dropped below
          { start_time: `${from}T00:00:00Z`, limit: PAGE, offset },
        );
        return { items: page.transactions ?? [], next: page.page?.nextOffset || null };
      });
      for (const item of items) {
        const transaction = meowTransaction(item, kind === 'investmentAccount');
        if (transaction) transactions.push({ accountExternalId: info.accountId, transaction });
      }
    }

    return { accounts, transactions, cursor: JSON.stringify({ v: 1, from: daysFromToday(-OVERLAP_DAYS) } satisfies Cursor) };
  },
};
