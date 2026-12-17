import { ProviderError, requestJson } from './http';

/**
 * Awaken's embedded API (https://awaken.tax/embedded), which reads every crypto wallet for Ducat: Awaken imports
 * the history, prices it and keeps the balances. Ducat is one partner; each Ducat company is one Awaken user,
 * named `ducat-<company id>`, and each wallet on each chain is one Awaken account of that user.
 *
 * Partner credentials: AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY, sent as x-client-id and x-api-secret. The
 * transactions and holdings endpoints also need "Full API access", which Awaken's staff turn on for the partner.
 *
 *   GET  /api/users/{ref}/user                      -> 200, or 404 when there is no such user
 *   POST /api/users { userId }                      -> 201, or 409 when it exists
 *   GET  /api/users/{ref}/accounts                  -> data: [{ id, name, provider, walletAddress }]
 *   POST /api/users/{ref}/accounts { wallets: [{ address, chain, name }] } -> 201 data: { accounts: [{ id, provider, walletAddress }] }
 *   POST /api/users/{ref}/account_syncs { account_ids } (1 to 50)          -> 202
 *   GET  /api/users/{ref}/transactions ?cursor &limit -> data: { currency, transactions, nextCursor, hasMore }
 *   GET  /api/users/{ref}/transactions ?ids=a,b     -> the same, for up to 100 transactions read again
 *   GET  /api/users/{ref}/holdings                  -> data: { currency, accounts: [{ accountId, totalFiatAmountCents, totalCostBasisCents, holdings }] }
 *   GET  /api/users/{ref}/ledger_versions ?cursor   -> data: { versions: [{ id, key, version }], nextCursor, hasMore }
 *   GET  /api/users/{ref}/ledger_accounts           -> data: { accounts: [{ id, name, classification, type, subType }] }
 *   POST /api/users/{ref}/transaction_links { type, transactionIds: [a, b] } -> 201, or 200 when linked already; data: { link, jobId }. Recalculates.
 *   DELETE /api/users/{ref}/transaction_links/{transactionId} -> data: { transactionIds, jobId }. Recalculates.
 *   GET  /api/users/{ref}/active-recalculate-job    -> data: the recalculation running, or null
 *   GET  /api/users/{ref}/account_syncs             -> data: { accounts: [{ account_id, account_status }] }
 * Every answer is { type: 'success', message, data }; an error is { message }.
 */

/** What an error calls it. Its own name is not shown in Ducat. */
const NAME = 'Crypto wallet sync';

export const awakenBaseUrl = (): string => (process.env.AWAKEN_API_URL?.trim() || 'https://api.awaken.tax').replace(/\/$/, '');
const clientId = (): string => process.env.AWAKEN_CLIENT_ID?.trim() ?? '';
const secretKey = (): string => process.env.AWAKEN_SECRET_KEY?.trim() ?? '';

/** Whether this server can read wallets at all. Read each time, so keys added to the environment work after a restart. */
export const awakenConfigured = (): boolean => !!clientId() && !!secretKey();

/** The Awaken user that holds a company's wallets. */
export const awakenUser = (companyId: string): string => `ducat-${companyId}`;

export interface AwakenAccount {
  id: string;
  provider: string;
  walletAddress: string | null;
  name?: string | null;
}

export interface AwakenAsset {
  id: string | null;
  identifier: string;
  symbol: string | null;
  name: string;
  iconImageUrl: string | null;
}

export interface AwakenTransfer {
  id: string;
  direction: 'sent' | 'received' | 'internal' | 'split_internal' | 'sent_to_virtual' | 'received_from_virtual' | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  asset: AwakenAsset | null;
  amount: string | null;
  fiatAmountCents: number | null;
  proceedsCents: number | null;
  basisCents: number | null;
  gainCents: number | null;
  incomeCents: number | null;
}

export interface AwakenEntry {
  id: string;
  direction: 'debit' | 'credit';
  accountId: string | null;
  ledgerAccountId: string | null;
  ledgerAccount: { id: string; name: string; classification: string; type: string | null; subType: string | null } | null;
  assetId: string | null;
  amount: string;
  fiatAmountCents: number;
  transferId: string | null;
  feeId: string | null;
  lots: { acquiredInTransactionId: string | null; acquiredAt: string | null; fiatAmountUsedCents: number; cryptoAmountUsed: string | null }[];
}

export interface AwakenLedgerAccount {
  id: string;
  name: string;
  classification: string;
  type: string | null;
  subType: string | null;
}

export interface AwakenTransaction {
  id: string;
  /** provider:idempotency: the same after Awaken re-imports the account, unlike the id. */
  key: string;
  provider: string;
  hash: string | null;
  timestamp: string;
  addedAt: string;
  cursor: string;
  label: string | null;
  title: string | null;
  isSpam: boolean;
  isHidden: boolean;
  /** False until Awaken has calculated the values. */
  valued: boolean;
  /** Changes whenever what Awaken books for it changes, such as a cost basis after a recalculation. */
  ledgerVersion?: string | null;
  /** Awaken's balanced ledger lines for it. */
  entries?: AwakenEntry[];
  /** The transfer or bridge it is one side of; both sides carry the same id. */
  link?: { id: string; type: 'internal_transfer' | 'bridge' } | null;
  /** The transactions merged into this one, such as the other chain's half of a cross-chain swap. Awaken keeps those, hidden. */
  mergedFrom?: { id: string; provider: string; hash: string | null }[];
  transfers: AwakenTransfer[];
  fees: { accountId: string | null; asset: AwakenAsset | null; amount: string | null; fiatAmountCents: number | null }[];
}

export interface AwakenTransactionsPage {
  currency: string;
  transactions: AwakenTransaction[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AwakenHolding {
  assetId: string | null;
  symbol: string;
  name: string;
  contractAddress: string | null;
  iconImageUrl: string | null;
  amount: string;
  priceCents: number | null;
  fiatAmountCents: number | null;
  costBasisCents?: number | null;
}

export interface AwakenHoldings {
  currency: string;
  accounts: {
    accountId: string;
    /** "unavailable": Awaken could not read it live, so its balance is unknown, not zero. */
    balanceStatus?: 'available' | 'unavailable';
    totalFiatAmountCents: number | null;
    totalCostBasisCents?: number | null;
    holdings: AwakenHolding[] | null;
  }[];
}

interface Envelope<T> {
  data: T;
}

async function call<T>(path: string, opts: { method?: 'GET' | 'POST' | 'DELETE'; json?: unknown; query?: Record<string, string | number | null | undefined> } = {}): Promise<T> {
  if (!awakenConfigured()) throw new ProviderError('Crypto wallets are not set up on this server. It needs AWAKEN_CLIENT_ID and AWAKEN_SECRET_KEY.');
  const reply = await requestJson<Envelope<T>>(NAME, `${awakenBaseUrl()}/api${path}`, {
    method: opts.method,
    json: opts.json,
    query: opts.query,
    headers: { 'x-client-id': clientId(), 'x-api-secret': secretKey() },
    secrets: [secretKey()],
    timeoutMs: 60_000,
  });
  return reply.data;
}

const user = (ref: string) => `/users/${encodeURIComponent(ref)}`;

/** Finds or makes the Awaken user. */
export async function ensureUser(ref: string): Promise<void> {
  try {
    await call(`${user(ref)}/user`);
    return;
  } catch (err) {
    if (!(err instanceof ProviderError) || err.upstreamStatus !== 404) throw err;
  }
  try {
    await call('/users', { method: 'POST', json: { userId: ref } });
  } catch (err) {
    // made a moment ago by another sync of the same company
    if (!(err instanceof ProviderError) || err.upstreamStatus !== 409) throw err;
  }
}

export const listAccounts = (ref: string): Promise<AwakenAccount[]> => call<AwakenAccount[]>(`${user(ref)}/accounts`);

/** Adds one wallet on one chain. Awaken starts importing its history at once. */
export async function addAccount(ref: string, wallet: { address: string; chain: string; name: string }): Promise<AwakenAccount | null> {
  const made = await call<{ accounts: AwakenAccount[] }>(`${user(ref)}/accounts`, { method: 'POST', json: { wallets: [wallet] } });
  return made.accounts[0] ?? null;
}

/** Asks Awaken to read new history for these accounts. */
export async function startSync(ref: string, accountIds: string[]): Promise<void> {
  for (let i = 0; i < accountIds.length; i += 50) {
    await call(`${user(ref)}/account_syncs`, { method: 'POST', json: { account_ids: accountIds.slice(i, i + 50) } });
  }
}

export const transactionsPage = (ref: string, cursor: string | null, limit = 500): Promise<AwakenTransactionsPage> =>
  call<AwakenTransactionsPage>(`${user(ref)}/transactions`, { query: { cursor, limit } });

export const holdings = (ref: string): Promise<AwakenHoldings> => call<AwakenHoldings>(`${user(ref)}/holdings`);

/** Every transaction's key and ledger version, 5,000 to a page, in the order /transactions pages. */
export const ledgerVersions = (
  ref: string,
  cursor: string | null,
): Promise<{ versions: { id: string; key: string; version: string }[]; nextCursor: string | null; hasMore: boolean }> =>
  call(`${user(ref)}/ledger_versions`, { query: { cursor, limit: 5000 } });

/** How many transactions Awaken compares in one call. */
export const LEDGER_BATCH = 200;

/**
 * Compares up to 200 transactions Ducat holds, as key and the ledger version it booked, with Awaken's: those that
 * changed come back whole and keys Awaken no longer has come back in `removed`. An empty version asks for it back
 * whatever its version.
 */
export const compareLedger = (
  ref: string,
  transactions: { key: string; version: string }[],
): Promise<{ currency: string; transactions: AwakenTransaction[]; removed: string[]; unchanged: number }> =>
  call(`${user(ref)}/ledger_sync`, { method: 'POST', json: { transactions } });

export const ledgerAccounts = async (ref: string): Promise<AwakenLedgerAccount[]> =>
  (await call<{ accounts: AwakenLedgerAccount[] }>(`${user(ref)}/ledger_accounts`)).accounts;

/**
 * A link Awaken will not make says why, in words for a person: shown as they are. A 404 is the endpoint missing from
 * the Awaken this server talks to, since the transactions were looked up a moment before.
 */
async function linking<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    const said = (err.body as { message?: unknown } | null)?.message;
    if ((err.upstreamStatus === 400 || err.upstreamStatus === 409) && typeof said === 'string') throw new ProviderError(said, err.upstreamStatus, err.body);
    if (err.upstreamStatus === 404) throw new ProviderError('Linking crypto transactions is not available yet. Try again later.', 404, err.body);
    throw err;
  }
}

export const linkTransactions = async (ref: string, type: 'internal_transfer' | 'bridge', transactionIds: [string, string]): Promise<{ id: string; type: string }> =>
  (await linking(call<{ link: { id: string; type: string } }>(`${user(ref)}/transaction_links`, { method: 'POST', json: { type, transactionIds } }))).link;

export const unlinkTransaction = async (ref: string, transactionId: string): Promise<void> => {
  await linking(call(`${user(ref)}/transaction_links/${encodeURIComponent(transactionId)}`, { method: 'DELETE' }));
};

/** Whether Awaken is still reading any of these wallets from the chain. */
export const importing = async (ref: string): Promise<boolean> => {
  const { accounts } = await call<{ accounts?: { account_status: string }[] }>(`${user(ref)}/account_syncs`);
  return (accounts ?? []).some((a) => a.account_status === 'syncing' || a.account_status === 'queued');
};

export const recalculating = async (ref: string): Promise<boolean> => (await call<unknown>(`${user(ref)}/active-recalculate-job`)) != null;
