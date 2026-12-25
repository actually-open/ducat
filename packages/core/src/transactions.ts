import { audit, emit, emitMany } from './audit';
import { SYSTEM } from './accounts';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { categorizeCryptoIn } from './crypto-ledger';
import { assertNotAmortized, ensureContact, postEntryIn, reverseEntryIn, type LineInput } from './entries';
import { merchantLogo, type MerchantLogo } from './merchants';
import { uploadedVendorLogo, vendorKeySql } from './vendors';
import { assertDate } from './money';
import { detectOnchain, isSaneHash, normalizeNetwork, onchainRef, type OnchainRef } from './onchain';
import { closedThrough } from './periods';

export type TxnStatus = 'pending' | 'needs_review' | 'proposed' | 'posted' | 'excluded';

export interface Suggestion {
  /** How it was arrived at. 'merchant' is Ducat's built-in list of common vendors. */
  method: 'rule' | 'history' | 'merchant' | 'model' | 'transfer';
  accountId?: string;
  accountName?: string;
  contactName?: string;
  confidence: number;
  reason: string;
  ruleId?: string;
  counterpartTransactionId?: string;
  /**
   * For a transfer: the counterpart is already posted to a category (a payout deposit booked as revenue), and
   * matching reverses that entry first.
   */
  rebooksCounterpart?: boolean;
}

export interface SourceTransaction {
  id: string;
  sourceAccountId: string;
  sourceAccountName: string;
  sourceAccountKind: string;
  ledgerAccountId: string;
  externalId: string;
  date: string;
  /** When it happened, to the second, where the bank says; null when it gives only the day. */
  occurredAt: string | null;
  /** Signed minor units from the account's point of view; positive is money in. */
  amount: number;
  currency: string;
  description: string;
  merchantName: string | null;
  /** Explicitly approved QuickBooks payee. The original bank merchant stays intact. */
  quickBooksPayee?: string | null;
  pending: boolean;
  status: TxnStatus;
  entryId: string | null;
  suggestion: Suggestion | null;
  /** The account(s) this was categorized to, once posted. */
  /** The category side of its entry; a class and department are null for a company that keeps none. */
  category: { accountId: string; accountName: string; accountCode: string; classId?: string | null; departmentId?: string | null }[];
  /** For a transaction that happened on a blockchain: the network, its hash, and where to look it up. */
  onchain: OnchainRef | null;
  /** The company's vendor logo, then one from the bank or the business's website. */
  logo: MerchantLogo | null;
  /**
   * A move between the company's own accounts whose other side has not arrived yet: a payout on its way to the
   * bank. It is matched as a transfer when the deposit lands, so it waits for the bank and not for a person.
   */
  inTransit: boolean;
  /** For a wallet's row: the crypto transaction it belongs to, booked from Awaken's ledger (see crypto-ledger.ts). */
  cryptoTransactionId: string | null;
  /**
   * For a wallet's row: something was sent to or received from outside, so its category (what it was for) can be
   * changed. False for a swap, a network fee, and anything that is not a wallet's.
   */
  cryptoPayment: boolean;
  /**
   * For a wallet's row: the tokens that moved, amount and value (minor units) signed from the wallet's side. Tokens
   * with no price are not among them. Empty for anything else, a network fee included.
   */
  tokens: { symbol: string; amount: number; value: number | null }[];
  /**
   * For a wallet's row, the whole transaction as Awaken has it: one that moved money in two of the company's wallets
   * (a cross-chain swap) is one transaction here, though each wallet keeps its own row. Null for a network fee's row
   * and anything that is not a wallet's.
   */
  crypto: CryptoSummary | null;
}

export interface CryptoSummary {
  title: string | null;
  /** The tokens that left the company's wallets (negative), then those that came in. */
  moves: { symbol: string; amount: number }[];
  /** The company's wallets in it, the one whose chain it is on first. */
  wallets: { name: string; network: string | null; networkName: string | null; sent: boolean }[];
  /** Where each wallet's side of it can be looked up. */
  onchain: OnchainRef[];
}

/** What a provider hands us for one transaction. */
export interface IncomingTransaction {
  externalId: string;
  postedDate: string;
  occurredAt?: string | null;
  amount: number;
  currency?: string;
  description: string;
  merchantName?: string | null;
  pending?: boolean;
  raw?: unknown;
  /** The blockchain this happened on, as the provider or file names it ("ethereum", "ETH", "Arbitrum One"). */
  network?: string | null;
  /** The transaction's hash, signature or txid on that chain. */
  txHash?: string | null;
  /**
   * The provider knows this is money moving between the company's own accounts, such as a Stripe payout to
   * the bank. It is never given a category on its own: it waits for the other side and is matched as a transfer.
   */
  ownTransfer?: boolean;
}

/** Where `ownTransfer` is kept: inside the provider's raw payload, like the on-chain reference. */
export const OWN_TRANSFER_KEY = '_ownTransfer';

/** How long a move between own accounts is taken to be on its way before it is a person's to sort out. */
export const IN_TRANSIT_DAYS = 7;

/**
 * A row of source_transactions `t` that is a transfer in transit: marked by its provider as a move between own
 * accounts, recent, and with nothing offered for it yet. Past IN_TRANSIT_DAYS the other side is not coming on
 * its own (the bank is not connected, say), and the line is one to review like any other.
 */
export const IN_TRANSIT = `(t.status = 'needs_review' and coalesce(t.raw->>'${OWN_TRANSFER_KEY}', '') = 'true'
    and t.suggestion is null and t.posted_date >= current_date - ${IN_TRANSIT_DAYS})`;

/** The payload to store for an incoming line: the provider's own, with the on-chain reference and the transfer mark. */
function storedRaw(t: IncomingTransaction, onchain: StoredOnchain | null | undefined): unknown {
  const raw = rawWith(t.raw, onchain);
  if (!t.ownTransfer) return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>), [OWN_TRANSFER_KEY]: true };
  return raw == null ? { [OWN_TRANSFER_KEY]: true } : { [OWN_TRANSFER_KEY]: true, value: raw };
}

/**
 * The on-chain reference lives inside the provider's raw payload under this key, so it needs no column of
 * its own. A null there means "looked at and there is none": nothing is then guessed from the description.
 */
const ONCHAIN_KEY = '_onchain';
type StoredOnchain = { network: string | null; hash: string | null };

/** What to keep of a network and hash as they arrive: the network by its canonical id, and only a believable hash. */
function storedOnchain(network: string | null | undefined, hash: string | null | undefined): StoredOnchain | null {
  const typed = network?.trim().slice(0, 40) || null;
  const h = hash?.trim() || null;
  const kept = h && isSaneHash(h) ? h : null;
  if (!typed && !kept) return null;
  return { network: typed ? (normalizeNetwork(typed) ?? typed) : null, hash: kept };
}

/** The provider's payload with the on-chain reference folded in; a payload that is not an object is kept under `value`. */
function rawWith(raw: unknown, onchain: StoredOnchain | null | undefined): unknown {
  if (onchain === undefined) return raw ?? null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ...(raw as Record<string, unknown>), [ONCHAIN_KEY]: onchain };
  return raw == null ? { [ONCHAIN_KEY]: onchain } : { [ONCHAIN_KEY]: onchain, value: raw };
}

/** Set the reference on a stored row, whatever shape its payload has. */
const SET_ONCHAIN_SQL = `
  update source_transactions
     set raw = case when jsonb_typeof(raw) = 'object' then raw || jsonb_build_object('${ONCHAIN_KEY}', $2::jsonb)
                    when raw is null or jsonb_typeof(raw) = 'null' then jsonb_build_object('${ONCHAIN_KEY}', $2::jsonb)
                    else jsonb_build_object('${ONCHAIN_KEY}', $2::jsonb, 'value', raw) end
   where id = $1`;

function onchainOf(r: Record<string, any>): OnchainRef | null {
  const raw = r.raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && ONCHAIN_KEY in raw) {
    const stored = raw[ONCHAIN_KEY] as StoredOnchain | null;
    return stored ? onchainRef(stored) : null;
  }
  return onchainRef(detectOnchain(`${r.description ?? ''} ${r.external_id ?? ''}`));
}

/** The tokens a wallet's row is made of, as the wallet provider kept them in its payload. */
function tokensOf(r: Record<string, any>): SourceTransaction['tokens'] {
  if (r.source_account_kind !== 'wallet' || !Array.isArray(r.raw?.legs)) return [];
  const moved = new Map<string, SourceTransaction['tokens'][number]>();
  for (const l of r.raw.legs) {
    const symbol = String(l?.symbol ?? '');
    const amount = Number(l?.amount);
    if (!symbol || !Number.isFinite(amount) || amount === 0) continue;
    const value = typeof l.usd === 'number' ? Math.round(l.usd * 100) : null;
    // one token sent in several pieces is one line; what went out is never netted against what came in
    const key = `${amount < 0 ? 'out' : 'in'}|${l.token ?? ''}|${symbol}`;
    const same = moved.get(key);
    if (!same) moved.set(key, { symbol, amount, value });
    else {
      same.amount += amount;
      same.value = same.value === null || value === null ? null : same.value + value;
    }
  }
  return [...moved.values()];
}

const QUICKBOOKS_PAYEE = `(select c.name from quickbooks_links q
    join contacts p on p.id = q.payee_id and p.company_id = q.company_id
    join contacts c on c.id = coalesce(p.merged_into, p.id) and c.company_id = q.company_id
   where q.company_id = t.company_id and q.transaction_id = t.id and q.entry_id = t.entry_id)`;

const TXN_SELECT = `
  select t.*, sa.name as source_account_name, sa.kind as source_account_kind,
         sa.ledger_account_id,
         ${IN_TRANSIT} as in_transit,
         ${QUICKBOOKS_PAYEE} as quickbooks_payee,
         (select coalesce(json_agg(json_build_object('accountId', a.id, 'accountName', a.name, 'accountCode', a.code, 'classId', l.class_id, 'departmentId', l.department_id)), '[]'::json)
            from entry_lines l join accounts a on a.id = l.account_id
           where l.entry_id = t.entry_id and l.account_id <> sa.ledger_account_id) as category,
         -- for a wallet's row, the account what went outside is booked to; a network fee's row has none
         case when t.crypto_transaction_id is not null and t.external_id not like '%:fee' then (
           select coalesce(ct.category_account_id, min(ca.account_id::text)::uuid) from crypto_transactions ct
             join crypto_ledger_lines cl on cl.crypto_transaction_id = ct.id
             join crypto_ledger_accounts ca on ca.id = cl.crypto_ledger_account_id and ca.classification = 'equity'
            where ct.id = t.crypto_transaction_id group by ct.category_account_id having sum(cl.debit - cl.credit) <> 0) end as crypto_payment_account,
         case when t.crypto_transaction_id is not null and t.external_id not like '%:fee' then (
           select json_build_object('title', ct.title, 'chain', ct.chain,
             'transfers', (select json_agg(json_build_object('symbol', x.asset_symbol, 'amount', x.amount::text,
                                  'from', f.external_id, 'fromName', f.name, 'to', o.external_id, 'toName', o.name) order by x.position)
                             from crypto_transfers x
                             left join source_accounts f on f.id = x.from_source_account_id
                             left join source_accounts o on o.id = x.to_source_account_id
                            where x.crypto_transaction_id = ct.id and x.kind = 'transfer'),
             'refs', (select json_agg(s.raw->'${ONCHAIN_KEY}' order by s.amount) from source_transactions s
                       where s.crypto_transaction_id = ct.id and s.external_id not like '%:fee'))
             from crypto_transactions ct where ct.id = t.crypto_transaction_id) end as crypto_summary,
         (select v.domain from vendor_sites v where v.name_key = ${vendorKeySql('t.merchant_name')}) as vendor_domain,
         -- Use the posted contact when present. For uncategorized lines, match the name as ensureContact does.
         (select f.id from files f where f.company_id = t.company_id and f.vendor_id = coalesce(
           (select coalesce(c.merged_into, c.id) from entry_lines l join contacts c on c.id = l.contact_id
             where l.entry_id = t.entry_id and c.company_id = t.company_id limit 1),
           (select coalesce(c.merged_into, c.id) from contacts c
             where c.company_id = t.company_id and lower(c.name) = lower(btrim(t.merchant_name)))
         )) as logo_file_id
    from source_transactions t
    join source_accounts sa on sa.id = t.source_account_id`;

/** A wallet's row shares its entry with the gain and the fee: its own part is what it was for, or the fee; a swap has each account once. */
function cryptoCategory(r: Record<string, any>): SourceTransaction['category'] {
  const all = (r.category ?? []) as SourceTransaction['category'];
  const once = all.filter((c, i) => all.findIndex((x) => x.accountId === c.accountId) === i);
  const own = once.filter((c) => (r.crypto_payment_account ? c.accountId === r.crypto_payment_account : String(r.external_id).endsWith(':fee') && c.accountCode === '6820'));
  return own.length ? own : once;
}

/** The whole of the transaction a wallet's row is part of: what went out of and into the company's wallets, and on which chains. */
function cryptoSummary(r: Record<string, any>): CryptoSummary | null {
  const c = r.crypto_summary;
  if (!c) return null;
  const moved = new Map<string, { symbol: string; amount: number }>();
  const wallets = new Map<string, CryptoSummary['wallets'][number]>();
  const touch = (key: string, name: string, sent: boolean) => {
    const known = wallets.get(key);
    if (known) known.sent ||= sent;
    else {
      const ref = onchainRef({ network: key.slice(0, key.indexOf(':')) });
      wallets.set(key, { name, network: ref?.network ?? null, networkName: ref?.networkName ?? null, sent });
    }
  };
  for (const x of c.transfers ?? []) {
    // within one wallet, or between others altogether
    if ((x.from ?? null) === (x.to ?? null)) continue;
    if (x.from) touch(x.from, x.fromName, true);
    if (x.to) touch(x.to, x.toName, false);
    const amount = Number(x.amount);
    if (!x.symbol || !amount) continue;
    for (const sign of [x.from ? -1 : 0, x.to ? 1 : 0]) {
      if (!sign) continue;
      const key = `${sign}|${x.symbol}`;
      const same = moved.get(key) ?? { symbol: x.symbol, amount: 0 };
      same.amount += sign * amount;
      moved.set(key, same);
    }
  }
  const refs = new Map<string, OnchainRef>();
  for (const stored of c.refs ?? []) {
    const ref = onchainRef(stored);
    if (ref?.hash) refs.set(`${ref.network}|${ref.hash}`, ref);
  }
  return {
    title: c.title?.trim() || null,
    moves: [...moved.values()].sort((a, b) => Math.sign(a.amount) - Math.sign(b.amount)),
    wallets: [...wallets.values()].sort((a, b) => Number(b.network === c.chain) - Number(a.network === c.chain)),
    onchain: [...refs.values()],
  };
}

const toTxn = (r: Record<string, any>): SourceTransaction => ({
  id: r.id,
  sourceAccountId: r.source_account_id,
  sourceAccountName: r.source_account_name,
  sourceAccountKind: r.source_account_kind,
  ledgerAccountId: r.ledger_account_id,
  externalId: r.external_id,
  date: r.posted_date,
  occurredAt: r.occurred_at ? new Date(r.occurred_at).toISOString() : null,
  amount: r.amount,
  currency: r.currency,
  description: r.description,
  merchantName: r.merchant_name,
  quickBooksPayee: r.quickbooks_payee ?? null,
  pending: r.pending,
  status: r.status,
  entryId: r.entry_id,
  suggestion: r.suggestion ?? null,
  category: !r.entry_id ? [] : r.crypto_transaction_id ? cryptoCategory(r) : (r.category ?? []),
  onchain: onchainOf(r),
  logo:
    uploadedVendorLogo(r.company_id, r.logo_file_id) ??
    merchantLogo({ merchantName: r.merchant_name, description: r.description, raw: r.raw }) ??
    (r.vendor_domain ? { url: null, domain: r.vendor_domain } : null),
  inTransit: !!r.in_transit,
  cryptoTransactionId: r.crypto_transaction_id ?? null,
  cryptoPayment: r.crypto_payment_account != null,
  tokens: tokensOf(r),
  crypto: cryptoSummary(r),
});

export async function getTransaction(ctx: Ctx, id: string, db: Db = ctx.db): Promise<SourceTransaction> {
  requireRead(ctx);
  const [row] = await db.query<Record<string, any>>(`${TXN_SELECT} where t.company_id = $1 and t.id = $2`, [
    ctx.companyId,
    id,
  ]);
  if (!row) fail('not_found', `No transaction ${id} in this company.`);
  return toTxn(row!);
}

export interface TxnSearch {
  status?: TxnStatus | TxnStatus[];
  sourceAccountId?: string;
  from?: string;
  to?: string;
  text?: string;
  /** Case-insensitive match if any of these substrings appear in description or merchant_name. */
  textAny?: string[];
  /** The text a rule looks for, matched as a rule matches it: the bank's own words, never a QuickBooks payee. */
  ruleText?: string;
  direction?: 'in' | 'out';
  minAmount?: number;
  maxAmount?: number;
  /**
   * Show a transaction between two of the company's wallets once, as Awaken has it, by the row it arrived in. Only
   * where every row is listed: one wallet's own list, or a search by amount, still finds each side.
   */
  wholeCrypto?: boolean;
  /** Leave out transfers in transit: what is left of 'needs_review' is what waits for a person. */
  excludeInTransit?: boolean;
  limit?: number;
  offset?: number;
}

/** The company's time zone, in a query whose $1 is the company. */
const ZONE_SQL = `(select co.settings->>'timeZone' from companies co where co.id = $1)`;
/**
 * True when transaction `t` can be placed by its exact moment: the company has a time zone, and the stored date
 * is only that moment's UTC day (not a date the bank chose itself, nor a day dressed as midnight). A day asked
 * for is then the stretch of UTC time it covers where the company is; stored dates stay UTC.
 */
const TXN_TIMED = `(t.occurred_at is not null and ${ZONE_SQL} is not null
       and (t.occurred_at at time zone 'UTC')::date = t.posted_date and (t.occurred_at at time zone 'UTC')::time <> time '00:00:00')`;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');

export async function listTransactions(
  ctx: Ctx,
  f: TxnSearch = {},
): Promise<{ transactions: SourceTransaction[]; total: number }> {
  requireRead(ctx);
  const statuses = f.status ? (Array.isArray(f.status) ? f.status : [f.status]) : null;
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 1000);
  const textPattern = f.text?.trim() ? `%${escapeLike(f.text.trim())}%` : null;
  const patterns = f.textAny?.map((s) => s.trim()).filter(Boolean).map((s) => `%${escapeLike(s)}%`) ?? [];
  const where = `
     t.company_id = $1
     and ($2::text[] is null or t.status = any($2::text[]))
     and ($3::uuid is null or t.source_account_id = $3::uuid)
     and ($4::date is null or case when ${TXN_TIMED} then t.occurred_at >= ($4::date::timestamp at time zone ${ZONE_SQL}) else t.posted_date >= $4::date end)
     and ($5::date is null or case when ${TXN_TIMED} then t.occurred_at < (($5::date + 1)::timestamp at time zone ${ZONE_SQL}) else t.posted_date <= $5::date end)
     and ($6::text is null or t.description ilike $6 or t.merchant_name ilike $6 or ${QUICKBOOKS_PAYEE} ilike $6
          or exists (select 1 from crypto_transactions ct where ct.id = t.crypto_transaction_id and t.external_id not like '%:fee' and ct.title ilike $6))
     and ($7::bigint is null or abs(t.amount) >= $7::bigint)
     and ($8::bigint is null or abs(t.amount) <= $8::bigint)
     and ($9::text is null or ($9 = 'in' and t.amount > 0) or ($9 = 'out' and t.amount < 0))
     and ($10::text[] is null or t.description ilike any($10::text[]) or coalesce(t.merchant_name, '') ilike any($10::text[])
          or ${QUICKBOOKS_PAYEE} ilike any($10::text[]))
     and ($11::text is null or coalesce(t.merchant_name, '') || ' ' || t.description ilike $11)
     and ($12::boolean is not true or t.external_id like '%:fee' or not exists (
           select 1 from source_transactions s
            where s.crypto_transaction_id = t.crypto_transaction_id and s.source_account_id <> t.source_account_id
              and s.status = t.status and s.external_id not like '%:fee' and (s.amount, s.id) > (t.amount, t.id)))
     ${f.excludeInTransit ? `and not ${IN_TRANSIT}` : ''}`;
  const params = [
    ctx.companyId,
    statuses,
    f.sourceAccountId ?? null,
    f.from ?? null,
    f.to ?? null,
    textPattern,
    f.minAmount ?? null,
    f.maxAmount ?? null,
    f.direction ?? null,
    patterns.length ? patterns : null,
    f.ruleText ? `%${escapeLike(f.ruleText)}%` : null,
    !!f.wholeCrypto && !f.sourceAccountId && !f.direction && f.minAmount == null && f.maxAmount == null && !textPattern && !patterns.length && !f.ruleText,
  ];
  // the count and the page at once
  const [[count], rows] = await Promise.all([
    ctx.db.query<{ n: number }>(`select count(*) as n from source_transactions t where ${where}`, params),
    ctx.db.query<Record<string, any>>(
      `${TXN_SELECT} where ${where} order by t.posted_date desc, t.created_at desc, t.id limit $13 offset $14`,
      [...params, limit, f.offset ?? 0],
    ),
  ]);
  return { transactions: rows.map(toTxn), total: count?.n ?? 0 };
}

/**
 * Store transactions from a feed. Idempotent on (account, external id): a retry
 * changes nothing, and a pending authorization is replaced when it settles
 * rather than duplicated. Returns the ids that are new or newly settled.
 */
/** New rows stored per insert while syncing. */
const INGEST_BATCH = 200;

export async function ingestTransactions(
  ctx: Ctx,
  sourceAccountId: string,
  incoming: IncomingTransaction[],
  /** quiet: store them without a transaction.new event each, for history nobody needs telling about. */
  opts: { quiet?: boolean } = {},
): Promise<{ created: string[]; settled: string[] }> {
  const created: string[] = [];
  const settled: string[] = [];
  await ctx.db.tx(async (tx) => {
    const [account] = await tx.query<{ id: string; name: string }>(
      `select id, name from source_accounts where company_id = $1 and id = $2`,
      [ctx.companyId, sourceAccountId],
    );
    if (!account) fail('not_found', `No source account ${sourceAccountId}.`);
    // one row per bank id: the first one wins, as it did when they were stored one by one
    const seen = new Set<string>();
    const rows: IncomingTransaction[] = [];
    for (const t of incoming) {
      assertDate(t.postedDate, 'postedDate');
      if (!Number.isInteger(t.amount) || t.amount === 0 || seen.has(t.externalId)) continue;
      seen.add(t.externalId);
      rows.push(t);
    }
    if (rows.length === 0) return;
    // what is already stored, read in one query: one select per row made a first sync take minutes
    const known = await tx.query<{ id: string; external_id: string; pending: boolean; status: TxnStatus; onchain: StoredOnchain | null; onchain_type: string | null }>(
      `select id, external_id, pending, status, raw->'${ONCHAIN_KEY}' as onchain, jsonb_typeof(raw->'${ONCHAIN_KEY}') as onchain_type
         from source_transactions where source_account_id = $1 and external_id = any($2::text[])`,
      [sourceAccountId, rows.map((t) => t.externalId)],
    );
    const existingById = new Map(known.map((k) => [k.external_id, k]));
    const fresh: IncomingTransaction[] = [];
    for (const t of rows) {
      const existing = existingById.get(t.externalId);
      if (!existing) {
        fresh.push(t);
        continue;
      }
      const pending = t.pending ?? false;
      const onchain = storedOnchain(t.network, t.txHash);
      // what is already known about its chain outlives a feed that says nothing about it
      const kept = onchain ?? (existing.onchain_type ? existing.onchain : undefined);
      if (existing.pending && !pending && existing.status === 'pending') {
        await tx.query(
          `update source_transactions
              set pending = false, status = 'needs_review', amount = $2, posted_date = $3,
                  description = $4, merchant_name = $5, raw = $6::jsonb
            where id = $1`,
          [
            existing.id,
            t.amount,
            t.postedDate,
            t.description,
            t.merchantName ?? null,
            JSON.stringify(storedRaw(t, kept)),
          ],
        );
        settled.push(existing.id);
      } else if (onchain && (!existing.onchain_type || (onchain.hash && !existing.onchain?.hash && existing.onchain?.network === onchain.network))) {
        // the same row imported again, this time with its network or hash: worth keeping
        await tx.query(SET_ONCHAIN_SQL, [existing.id, JSON.stringify(onchain)]);
      }
    }
    for (let i = 0; i < fresh.length; i += INGEST_BATCH) {
      const batch = fresh.slice(i, i + INGEST_BATCH);
      const params: unknown[] = [ctx.companyId, sourceAccountId];
      const values = batch.map((t) => {
        const pending = t.pending ?? false;
        const at = params.length;
        params.push(
          t.externalId,
          t.postedDate,
          t.occurredAt ?? null,
          t.amount,
          t.currency ?? 'USD',
          t.description,
          t.merchantName ?? null,
          pending,
          pending ? 'pending' : 'needs_review',
          JSON.stringify(storedRaw(t, storedOnchain(t.network, t.txHash) ?? undefined)),
        );
        const n = (k: number) => `$${at + k}`;
        return `($1, $2, ${n(1)}, ${n(2)}::date, ${n(3)}::timestamptz, ${n(4)}::bigint, ${n(5)}, ${n(6)}, ${n(7)}, ${n(8)}::boolean, ${n(9)}, ${n(10)}::jsonb)`;
      });
      const inserted = await tx.query<{ id: string; external_id: string }>(
        `insert into source_transactions
           (company_id, source_account_id, external_id, posted_date, occurred_at, amount, currency,
            description, merchant_name, pending, status, raw)
         values ${values.join(', ')}
         on conflict (source_account_id, external_id) do nothing
         returning id, external_id`,
        params,
      );
      // another sync stored some a moment ago: the bank's own id says they are the same transactions
      const idOf = new Map(inserted.map((r) => [r.external_id, r.id]));
      const events: { type: 'transaction.new'; payload: unknown }[] = [];
      for (const t of batch) {
        const id = idOf.get(t.externalId);
        if (!id) continue;
        created.push(id);
        events.push({
          type: 'transaction.new',
          payload: {
            transactionId: id,
            sourceAccountId,
            sourceAccountName: account!.name,
            amount: t.amount,
            date: t.postedDate,
            description: t.merchantName ?? t.description,
            pending: t.pending ?? false,
          },
        });
      }
      if (!opts.quiet) await emitMany(tx, ctx.companyId, events);
    }
  });
  return { created, settled };
}

export interface CategorizeInput {
  accountId?: string;
  /** Split across several accounts; amounts are positive and must add up to the transaction. */
  splits?: { accountId: string; amount: number; memo?: string | null; classId?: string | null; departmentId?: string | null }[];
  contactName?: string | null;
  memo?: string | null;
  tags?: string[];
  /** A class and a department for the category side, for a company that keeps them. A split's own wins. */
  classId?: string | null;
  departmentId?: string | null;
  explanation?: string | null;
  /**
   * Post on this date instead of the transaction's own: how a transaction in a closed month is corrected,
   * in the first open month. Never earlier than the transaction.
   */
  postOn?: string | null;
}

/** Build the entry lines for a bank transaction categorized to one or more accounts. */
export function linesForCategorization(
  txn: Pick<SourceTransaction, 'amount' | 'ledgerAccountId'>,
  input: CategorizeInput,
  contactId: string | null,
): LineInput[] {
  const total = Math.abs(txn.amount);
  const splits =
    input.splits && input.splits.length > 0
      ? input.splits
      : input.accountId
        ? [{ accountId: input.accountId, amount: total, memo: null, classId: null, departmentId: null }]
        : fail('validation', 'Provide accountId, or splits that add up to the transaction amount.');
  const sum = splits.reduce((s, p) => s + p.amount, 0);
  if (splits.some((p) => !Number.isInteger(p.amount) || p.amount <= 0)) {
    fail('validation', 'Each split amount must be a positive whole number of minor units.');
  }
  if (sum !== total) {
    fail('validation', `Splits add up to ${(sum / 100).toFixed(2)} but the transaction is ${(total / 100).toFixed(2)}.`);
  }
  if (splits.some((p) => p.accountId === txn.ledgerAccountId)) {
    fail('validation', 'A transaction cannot be categorized to its own bank account.');
  }
  const moneyIn = txn.amount > 0;
  const bankLine: LineInput = {
    accountId: txn.ledgerAccountId,
    ...(moneyIn ? { debit: total } : { credit: total }),
    contactId,
  };
  const categoryLines: LineInput[] = splits.map((p) => ({
    accountId: p.accountId,
    ...(moneyIn ? { credit: p.amount } : { debit: p.amount }),
    contactId,
    memo: p.memo ?? null,
    tags: input.tags ?? [],
    classId: p.classId ?? input.classId ?? null,
    departmentId: p.departmentId ?? input.departmentId ?? null,
  }));
  return [bankLine, ...categoryLines];
}

/** Post the entry for a transaction inside an existing transaction. */
export async function categorizeIn(ctx: Ctx, tx: Db, txnId: string, input: CategorizeInput): Promise<string> {
  return (await categorizeLocked(ctx, tx, txnId, input)).entryId;
}

/** categorizeIn, also giving back the transaction as it was read under the lock, before it was posted. */
async function categorizeLocked(
  ctx: Ctx,
  tx: Db,
  txnId: string,
  input: CategorizeInput,
): Promise<{ entryId: string; before: SourceTransaction }> {
  // Held until the transaction ends: a second categorization of the same row waits here, then finds it posted,
  // so two at once can never post two entries for one bank transaction. Locked and read in one query.
  const [locked] = await tx.query<Record<string, any>>(`${TXN_SELECT} where t.company_id = $1 and t.id = $2 for update of t`, [
    ctx.companyId,
    txnId,
  ]);
  if (!locked) fail('not_found', `No transaction ${txnId} in this company.`);
  const txn = toTxn(locked!);
  if (txn.status === 'posted') {
    fail('conflict', 'This transaction is already posted. Recategorize it instead.');
  }
  if (txn.status === 'pending') fail('conflict', 'This card authorization has not settled yet.');
  if (txn.status === 'excluded') fail('conflict', 'This transaction is excluded from the books.');
  const contactName = input.contactName?.trim() || txn.merchantName?.trim() || null;
  const contactId = contactName
    ? await ensureContact(tx, ctx.companyId, contactName, txn.amount > 0 ? 'customer' : 'vendor')
    : null;
  const postOn = forwardDate(txn.date, input.postOn);
  const entryId = await postEntryIn(ctx, tx, {
    date: postOn ?? txn.date,
    memo: input.memo?.trim() || txn.merchantName || txn.description,
    sourceType: 'bank',
    sourceId: txn.id,
    explanation: [postOn ? `For a ${txn.date} transaction, posted ${postOn} because its month is closed.` : '', input.explanation ?? '']
      .filter(Boolean)
      .join(' ') || null,
    lines: linesForCategorization(txn, input, contactId),
  });
  await tx.query(
    `update source_transactions set status = 'posted', entry_id = $3 where company_id = $1 and id = $2`,
    [ctx.companyId, txnId, entryId],
  );
  await emit(tx, ctx.companyId, 'transaction.posted', { transactionId: txnId, entryId, actor: ctx.actor.label });
  return { entryId, before: txn };
}

/** A date to post a correction on instead of the transaction's own, checked; null when there is none. */
function forwardDate(txnDate: string, postOn: string | null | undefined): string | null {
  if (!postOn) return null;
  assertDate(postOn, 'postOn');
  if (postOn < txnDate) fail('validation', 'A correction cannot be dated before the transaction.');
  return postOn === txnDate ? null : postOn;
}

export async function categorizeTransaction(ctx: Ctx, txnId: string, input: CategorizeInput): Promise<SourceTransaction> {
  await postCategorization(ctx, txnId, input);
  return getTransaction(ctx, txnId);
}

/**
 * categorizeTransaction without reading the transaction back afterwards, for loops over many that only need
 * to know each one posted. Gives back the new entry's id.
 */
export async function postCategorization(ctx: Ctx, txnId: string, input: CategorizeInput): Promise<string> {
  requirePost(ctx);
  return ctx.db.tx(async (tx) => {
    const { before, entryId } = await categorizeLocked(ctx, tx, txnId, input);
    // a rule's suggestion taken as it stands counts as the rule having matched
    const s = before.suggestion;
    if (s?.method === 'rule' && s.ruleId && s.accountId === input.accountId) {
      await tx.query(`update rules set match_count = match_count + 1 where company_id = $1 and id = $2`, [
        ctx.companyId,
        s.ruleId,
      ]);
    }
    // a human or agent decision supersedes any open proposal for this transaction
    await tx.query(
      `update proposals set status = 'superseded', updated_at = now()
        where company_id = $1 and source_transaction_id = $2 and status = 'open'`,
      [ctx.companyId, txnId],
    );
    return entryId;
  });
}

/** Several transactions by id in one query, in no particular order; ids not in this company are left out. */
export async function getTransactions(ctx: Ctx, ids: string[], db: Db = ctx.db): Promise<SourceTransaction[]> {
  requireRead(ctx);
  if (ids.length === 0) return [];
  const rows = await db.query<Record<string, any>>(`${TXN_SELECT} where t.company_id = $1 and t.id = any($2::uuid[])`, [
    ctx.companyId,
    ids,
  ]);
  return rows.map(toTxn);
}

async function isCryptoEntry(ctx: Ctx, db: Db, entryId: string): Promise<boolean> {
  const [row] = await db.query(`select 1 from journal_entries where company_id = $1 and id = $2 and source_type = 'crypto'`, [ctx.companyId, entryId]);
  return !!row;
}

/** Reverse a posted transaction's entry and post a corrected one. */
export async function recategorizeIn(ctx: Ctx, tx: Db, txnId: string, input: CategorizeInput): Promise<string> {
  const txn = await getTransaction(ctx, txnId, tx);
  if (txn.status !== 'posted' || !txn.entryId) {
    fail('conflict', 'Only a posted transaction can be recategorized.');
  }
  // a wallet's row is one part of its crypto transaction's entry: only what it was for changes
  if (txn.cryptoTransactionId && (await isCryptoEntry(ctx, tx, txn.entryId!))) {
    if (txn.externalId.endsWith(':fee')) fail('validation', 'Network fees all go to one account. Change it in More → Crypto.');
    if (!input.accountId || input.splits?.length) fail('validation', 'Choose one category for a crypto transaction. It cannot be split.');
    return (await categorizeCryptoIn(ctx, tx, txn.cryptoTransactionId, input.accountId!))!;
  }
  await assertNotAmortized(ctx, tx, { transactionId: txnId });
  // corrected forward, the old entry is reversed on the same later date: the closed month stays as it was.
  // Reversing unlinks every line it booked, so the other side of a transfer goes back for review too.
  await reverseEntryIn(ctx, tx, txn.entryId!, { date: forwardDate(txn.date, input.postOn) ?? undefined });
  return categorizeIn(ctx, tx, txnId, input);
}

export async function recategorizeTransaction(
  ctx: Ctx,
  txnId: string,
  input: CategorizeInput,
): Promise<SourceTransaction> {
  requirePost(ctx);
  await ctx.db.tx((tx) => recategorizeIn(ctx, tx, txnId, input));
  return getTransaction(ctx, txnId);
}

export async function excludeTransaction(ctx: Ctx, txnId: string, reason: string): Promise<SourceTransaction> {
  requirePost(ctx);
  const txn = await getTransaction(ctx, txnId);
  if (txn.status === 'posted') fail('conflict', 'Reverse the entry before excluding a posted transaction.');
  await ctx.db.query(`update source_transactions set status = 'excluded' where company_id = $1 and id = $2`, [
    ctx.companyId,
    txnId,
  ]);
  await audit(ctx, 'transaction.excluded', 'transaction', txnId, { reason });
  return getTransaction(ctx, txnId);
}

export async function restoreTransaction(ctx: Ctx, txnId: string): Promise<SourceTransaction> {
  requirePost(ctx);
  const [crypto] = await ctx.db.query(`select 1 from source_transactions where company_id = $1 and id = $2 and crypto_transaction_id is not null`, [ctx.companyId, txnId]);
  if (crypto) fail('conflict', 'This is booked from the crypto ledger. Map its crypto accounts instead of categorizing it.');
  await ctx.db.query(
    `update source_transactions set status = 'needs_review'
      where company_id = $1 and id = $2 and status = 'excluded'`,
    [ctx.companyId, txnId],
  );
  return getTransaction(ctx, txnId);
}

/**
 * Say which chain a transaction happened on and what its hash is, or clear it with null. Clearing is
 * remembered, so a hash that was only guessed from the description stays gone.
 */
export async function setTransactionOnchain(
  ctx: Ctx,
  txnId: string,
  input: { network?: string | null; hash?: string | null } | null,
): Promise<SourceTransaction> {
  requirePost(ctx);
  await getTransaction(ctx, txnId);
  const network = input?.network?.trim() || null;
  const hash = input?.hash?.trim() || null;
  if (network && network.length > 40) fail('validation', 'That network name is too long.');
  if (hash && !isSaneHash(hash)) {
    fail('validation', 'That does not look like a transaction hash: it should be one run of 16 to 128 letters and digits, with no spaces.');
  }
  const stored = storedOnchain(network, hash);
  await ctx.db.query(SET_ONCHAIN_SQL, [txnId, JSON.stringify(stored)]);
  await audit(ctx, stored ? 'transaction.onchain_set' : 'transaction.onchain_cleared', 'transaction', txnId, stored ?? undefined);
  return getTransaction(ctx, txnId);
}

export async function setSuggestion(db: Db, txnId: string, suggestion: Suggestion | null): Promise<void> {
  await db.query(`update source_transactions set suggestion = $2::jsonb where id = $1`, [
    txnId,
    suggestion ? JSON.stringify(suggestion) : null,
  ]);
}

export interface TransferCandidate {
  out: SourceTransaction;
  in: SourceTransaction;
  daysApart: number;
}

/** Pairs of unposted transactions that look like one movement between the company's own accounts. */
export async function findTransferCandidates(ctx: Ctx, db: Db = ctx.db): Promise<TransferCandidate[]> {
  requireRead(ctx);
  const rows = await db.query<{ out_id: string; in_id: string; days: number }>(
    `select o.id as out_id, i.id as in_id, abs(i.posted_date - o.posted_date) as days
       from source_transactions o
       join source_transactions i
         on i.company_id = o.company_id
        and i.source_account_id <> o.source_account_id
        and i.amount = -o.amount
        and abs(i.posted_date - o.posted_date) <= 5
      where o.company_id = $1
        and o.amount < 0
        and o.status in ('needs_review', 'proposed')
        and i.status in ('needs_review', 'proposed')
        -- a closed month is final: a pair in one is for a person, posted in an open month
        and least(o.posted_date, i.posted_date) > coalesce(
          (select max(end_date) from periods p where p.company_id = $1 and p.status = 'locked'), '0001-01-01'::date)
      order by days, o.posted_date desc`,
    [ctx.companyId],
  );
  const used = new Set<string>();
  const pairs: { outId: string; inId: string; days: number }[] = [];
  for (const r of rows) {
    if (used.has(r.out_id) || used.has(r.in_id)) continue;
    used.add(r.out_id);
    used.add(r.in_id);
    pairs.push({ outId: r.out_id, inId: r.in_id, days: r.days });
  }
  if (pairs.length === 0) return [];
  // both sides of every pair in one query: two each in turn took about half a second a pair
  const txns = await db.query<Record<string, any>>(`${TXN_SELECT} where t.company_id = $1 and t.id = any($2::uuid[])`, [
    ctx.companyId,
    [...used],
  ]);
  const byId = new Map(txns.map((r) => [r.id as string, toTxn(r)]));
  return pairs
    .filter((p) => byId.has(p.outId) && byId.has(p.inId))
    .map((p) => ({ out: byId.get(p.outId)!, in: byId.get(p.inId)!, daysApart: p.days }));
}

/**
 * Lines a provider marked as moves between the company's own accounts (a Stripe payout), each paired with the
 * other side when that side was already posted to a category: a bank deposit booked as revenue before the
 * processor was connected. Equal and opposite, at most 5 days apart, in open months, each side used once.
 * Matching such a pair reverses the deposit's entry and books the two as one transfer.
 */
export async function findPostedCounterparts(
  ctx: Ctx,
  ids: string[],
  db: Db = ctx.db,
): Promise<{ ownId: string; counterpartId: string; counterpartAccountName: string; categoryName: string; daysApart: number }[]> {
  if (ids.length === 0) return [];
  const rows = await db.query<{ own_id: string; other_id: string; account_name: string; category_name: string; days: number }>(
    `select o.id as own_id, d.id as other_id, sa.name as account_name, a.name as category_name,
            abs(d.posted_date - o.posted_date) as days
       from source_transactions o
       join source_transactions d
         on d.company_id = o.company_id
        and d.source_account_id <> o.source_account_id
        and d.amount = -o.amount
        and abs(d.posted_date - o.posted_date) <= 5
       join source_accounts sa on sa.id = d.source_account_id
       join entry_lines l on l.company_id = d.company_id and l.entry_id = d.entry_id and l.account_id <> sa.ledger_account_id
       join accounts a on a.id = l.account_id
      where o.company_id = $1 and o.id = any($2::uuid[])
        and o.status in ('needs_review', 'proposed')
        and o.raw->>'${OWN_TRANSFER_KEY}' = 'true'
        and d.status = 'posted' and d.entry_id is not null and d.crypto_transaction_id is null
        -- a plain categorization: two lines, booked for this one bank line alone, not reversed
        and (select count(*) from entry_lines x where x.company_id = d.company_id and x.entry_id = d.entry_id) = 2
        and not exists (select 1 from source_transactions s where s.company_id = d.company_id and s.entry_id = d.entry_id and s.id <> d.id)
        and not exists (select 1 from journal_entries r where r.company_id = d.company_id and r.reverses_entry_id = d.entry_id)
        -- the other side of a move between own accounts is a bank or card, not another processor line
        and coalesce(a.subtype, '') not in ('bank', 'credit_card', 'processor', 'clearing')
        and least(o.posted_date, d.posted_date) > coalesce(
          (select max(end_date) from periods p where p.company_id = $1 and p.status = 'locked'), '0001-01-01'::date)
      order by days, o.posted_date desc`,
    [ctx.companyId, ids],
  );
  const used = new Set<string>();
  const pairs: { ownId: string; counterpartId: string; counterpartAccountName: string; categoryName: string; daysApart: number }[] = [];
  for (const r of rows) {
    if (used.has(r.own_id) || used.has(r.other_id)) continue;
    used.add(r.own_id);
    used.add(r.other_id);
    pairs.push({ ownId: r.own_id, counterpartId: r.other_id, counterpartAccountName: r.account_name, categoryName: r.category_name, daysApart: Number(r.days) });
  }
  return pairs;
}

export interface SplitTransfer {
  out: SourceTransaction;
  in: SourceTransaction;
  daysApart: number;
}

/** Lower case words only, padded so a name can be looked for as whole words. */
const words = (text: string | null | undefined) => ` ${(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
/** A name without what every company or account name has: "Accrue Finance Inc" is " accrue finance ". */
const bareName = (text: string | null | undefined) =>
  words(words(text).replace(/ (?:(?:inc|llc|ltd|corp|co|corporation|company|limited|the|business|bank|checking|savings|account|card|credit|debit|balance|usd|\d+) )+/g, ' '));

/** What a bank writes when it does not say who the money is from or to: "Deposit: posted", "Incoming wire". */
const NAMELESS = /^(?: (?:incoming|outgoing|domestic|online|mobile|bank|ach|wire|book|internal|external|account|transfer|xfer|deposit|withdrawal|payment|credit|debit|money|funds|sent|received|send|posted|transaction|from|to|in|out|of|\d+))* $/;

/**
 * How far one side's own words say it is a transfer with the other side's account. 2: it names that account or its
 * bank, names the company itself, or was put in Transfers in Transit. 1: it names nobody. 0: it names someone else.
 */
function transferSign(r: { text: string; clearing: boolean }, otherNames: string[], ownNames: string[]): 0 | 1 | 2 {
  if (r.clearing) return 2;
  const text = words(r.text);
  const named = (n: string) => n.trim().length >= 3;
  if (otherNames.some((n) => named(n) && text.includes(n))) return 2;
  // the company has to be who the money is from or to: a customer's deposit often names it further on, as the payee
  if (ownNames.some((n) => named(n) && text.startsWith(n))) return 2;
  return NAMELESS.test(text) ? 1 : 0;
}

/**
 * Transfers between own accounts that came apart: the two sides arrived in different syncs, so at least one was
 * posted to a category before the other was there to match. Pass ids for pairs with one of those lines in them, or
 * a date for every pair since.
 *
 * Undoing a posting takes more than an equal and opposite amount, since a customer can pay what a vendor was paid:
 * one side has to say it is a transfer, and the other must not name someone else (transferSign). Only a guess of Ducat's own is undone, or a line left in
 * Uncategorized or Transfers in Transit; never a category a person or a rule chose. A pair that was matched
 * before and taken apart again stays apart.
 */
export async function findSplitTransfers(ctx: Ctx, which: { ids: string[] } | { since: string }, db: Db = ctx.db): Promise<SplitTransfer[]> {
  requireRead(ctx);
  const ids = 'ids' in which ? which.ids : null;
  if (ids && ids.length === 0) return [];
  const rows = await db.query<Record<string, any>>(
    `with span as (
       select coalesce($3::date, min(posted_date) - 5) as first, case when $3::date is null then max(posted_date) + 5 end as last
         from source_transactions where company_id = $1 and ($2::uuid[] is null or id = any($2::uuid[]))
     ), side as (
       select t.id, t.source_account_id, t.amount, t.currency, t.posted_date, t.status, sa.ledger_account_id, sa.connection_id,
              coalesce(nullif(btrim(t.merchant_name), ''), t.description) as text,
              sa.name as account_name, c.display_name, c.provider,
              coalesce(a.subtype = 'clearing', false) as clearing
         from source_transactions t
         join span on t.posted_date >= span.first and (span.last is null or t.posted_date <= span.last)
         join source_accounts sa on sa.id = t.source_account_id
         join connections c on c.id = sa.connection_id
         left join journal_entries e on e.id = t.entry_id
         left join entry_lines l on l.entry_id = e.id and l.account_id <> sa.ledger_account_id
         left join accounts a on a.id = l.account_id
        where t.company_id = $1 and t.crypto_transaction_id is null
          -- a processor's payouts are marked by the processor, and matched by findPostedCounterparts
          and sa.kind not in ('processor', 'wallet')
          -- a closed month is final
          and t.posted_date > coalesce((select max(end_date) from periods p where p.company_id = $1 and p.status = 'locked'), '0001-01-01'::date)
          and (t.status in ('needs_review', 'proposed') or (
            t.status = 'posted' and e.source_type = 'bank'
            -- a plain categorization: two lines, booked for this one bank line alone
            and (select count(*) from entry_lines x where x.entry_id = e.id) = 2
            and not exists (select 1 from source_transactions s where s.company_id = $1 and s.entry_id = e.id and s.id <> t.id)
            and coalesce(a.subtype, '') not in ('bank', 'credit_card', 'processor')
            and (a.subtype = 'clearing' or a.code in ('${SYSTEM.uncategorizedExpense}', '${SYSTEM.uncategorizedIncome}')
              or (e.channel = 'system' and (e.actor_kind = 'system' or e.actor_label = 'Claude categorizer')))))
     )
     select o.id as out_id, i.id as in_id, abs(i.posted_date - o.posted_date) as days, o.connection_id = i.connection_id as same_connection,
            o.text as out_text, o.clearing as out_clearing,
            o.account_name as out_account, o.display_name as out_connection, o.provider as out_provider,
            i.text as in_text, i.clearing as in_clearing,
            i.account_name as in_account, i.display_name as in_connection, i.provider as in_provider,
            (select name from companies where id = $1) as company_name
       from side o
       join side i on i.amount = -o.amount and i.currency = o.currency and i.source_account_id <> o.source_account_id
        and i.ledger_account_id <> o.ledger_account_id and abs(i.posted_date - o.posted_date) <= 5
      where o.amount < 0 and (o.status = 'posted' or i.status = 'posted')
        and ($2::uuid[] is null or o.id = any($2::uuid[]) or i.id = any($2::uuid[]))
        and not exists (
          select 1 from journal_entries was
           where was.company_id = $1 and was.source_type = 'bank' and was.source_id = o.id
             and exists (select 1 from journal_entries r where r.company_id = $1 and r.reverses_entry_id = was.id)
             and exists (select 1 from entry_lines l where l.entry_id = was.id and l.account_id = i.ledger_account_id))
      order by days, o.posted_date desc, o.id, i.id`,
    [ctx.companyId, ids, 'since' in which ? which.since : null],
  );
  // "Mercury (Accrue Finance Inc)": the bank, and the name the company banks under
  const legalName = (connection: string | null) => /\(([^)]+)\)/.exec(connection ?? '')?.[1];
  const signed = rows
    .map((r) => {
      const own = [r.company_name, legalName(r.out_connection), legalName(r.in_connection)].map(bareName);
      const names = (side: 'out' | 'in') =>
        [r[`${side}_account`], ...(r.same_connection ? [] : [String(r[`${side}_connection`] ?? '').replace(/\([^)]*\)/g, ' '), r[`${side}_provider`]])].map(bareName);
      const out = transferSign({ text: r.out_text, clearing: r.out_clearing }, names('in'), own);
      const inn = transferSign({ text: r.in_text, clearing: r.in_clearing }, names('out'), own);
      return { outId: r.out_id as string, inId: r.in_id as string, days: Number(r.days), sure: out && inn ? out + inn : 0 };
    })
    .filter((p) => p.sure >= 3)
    // the surest first, then the closest in time; the sort keeps the query's order for the rest
    .sort((a, b) => b.sure - a.sure || a.days - b.days);
  const used = new Set<string>();
  const pairs = signed.filter((p) => {
    if (used.has(p.outId) || used.has(p.inId)) return false;
    used.add(p.outId).add(p.inId);
    return true;
  });
  const byId = new Map((await getTransactions(ctx, [...used], db)).map((t) => [t.id, t]));
  return pairs
    .filter((p) => byId.has(p.outId) && byId.has(p.inId))
    .map((p) => ({ out: byId.get(p.outId)!, in: byId.get(p.inId)!, daysApart: p.days }));
}

/** Of these ids, the lines a provider marked as moves between the company's own accounts. */
export async function ownTransferIds(ctx: Ctx, ids: string[], db: Db = ctx.db): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.query<{ id: string }>(
    `select id from source_transactions where company_id = $1 and id = any($2::uuid[]) and raw->>'${OWN_TRANSFER_KEY}' = 'true'`,
    [ctx.companyId, ids],
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * Record two transactions as the two sides of one transfer between own accounts.
 *
 * Idempotent for the pair: matched again (a second click, a retry, two requests at once) it gives back the
 * entry it already posted. Both rows are locked first, in id order, so two matches of the same pair cannot both
 * pass the status check and post two entries. A transfer entry still in the books for these lines, whose link
 * was lost, is linked again rather than posted a second time; any other entry still booking one of the lines
 * stops the match until it is reversed.
 */
export async function matchTransferIn(
  ctx: Ctx,
  tx: Db,
  idA: string,
  idB: string,
  explanation?: string,
  /** rebookPosted: a side already posted to a category on its own is reversed first, then matched. */
  opts: { rebookPosted?: boolean } = {},
): Promise<string> {
  if (idA === idB) fail('validation', 'A transfer needs two different transactions.');
  const locked = await tx.query<Record<string, any>>(
    `${TXN_SELECT} where t.company_id = $1 and t.id = any($2::uuid[]) order by t.id for update of t`,
    [ctx.companyId, [idA, idB]],
  );
  const byId = new Map(locked.map((r) => [r.id as string, toTxn(r)]));
  const a = byId.get(idA);
  const b = byId.get(idB);
  if (!a) fail('not_found', `No transaction ${idA} in this company.`);
  if (!b) fail('not_found', `No transaction ${idB} in this company.`);
  // this pair is already matched: the same answer again, not a second entry
  if (a!.status === 'posted' && b!.status === 'posted' && a!.entryId && a!.entryId === b!.entryId) return a!.entryId;
  if (opts.rebookPosted) {
    for (const t of [a!, b!]) {
      if (t.status !== 'posted' || !t.entryId) continue;
      // only an entry that books this one line and nothing else: anything bigger is for a person to undo
      const [shape] = await tx.query<{ lines: number; others: number }>(
        `select (select count(*) from entry_lines l where l.company_id = $1 and l.entry_id = $2)::int as lines,
                (select count(*) from source_transactions s where s.company_id = $1 and s.entry_id = $2 and s.id <> $3)::int as others`,
        [ctx.companyId, t.entryId, t.id],
      );
      if (Number(shape?.lines) !== 2 || Number(shape?.others) !== 0) {
        fail('conflict', `Transaction "${t.description}" is booked in an entry with other lines. Reverse it before matching.`);
      }
      await reverseEntryIn(ctx, tx, t.entryId, { memo: `Rebooked as a transfer: ${t.merchantName ?? t.description}` });
      t.status = 'needs_review';
      t.entryId = null;
    }
  }
  for (const t of [a!, b!]) {
    if (t.status === 'posted' || t.status === 'pending' || t.status === 'excluded') {
      fail('conflict', `Transaction "${t.description}" is ${t.status} and cannot be matched as a transfer.`);
    }
  }
  if (a!.sourceAccountId === b!.sourceAccountId) fail('validation', 'A transfer needs two different accounts.');
  if (a!.amount !== -b!.amount) fail('validation', 'The two sides of a transfer must be equal and opposite.');
  const out = a!.amount < 0 ? a! : b!;
  const inn = a!.amount < 0 ? b! : a!;
  const amount = Math.abs(out.amount);

  // an entry still standing that was posted for one of these lines, which no line points at any more
  const standing = await tx.query<{ id: string; entry_number: number; is_this_transfer: boolean }>(
    `select e.id, e.entry_number,
            (select count(*) from entry_lines l where l.company_id = e.company_id and l.entry_id = e.id) = 2
              and exists (select 1 from entry_lines l where l.company_id = e.company_id and l.entry_id = e.id
                             and l.account_id = $4 and l.debit = $6)
              and exists (select 1 from entry_lines l where l.company_id = e.company_id and l.entry_id = e.id
                             and l.account_id = $5 and l.credit = $6) as is_this_transfer
       from journal_entries e
      where e.company_id = $1 and e.source_type = 'bank' and e.source_id = any($2::uuid[]) and e.reverses_entry_id is null
        and not exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_entry_id = e.id)
        and not exists (select 1 from source_transactions s where s.company_id = e.company_id and s.entry_id = e.id
                           and s.id <> all($3::uuid[]))
      order by e.entry_number`,
    [ctx.companyId, [out.id, inn.id], [out.id, inn.id], inn.ledgerAccountId, out.ledgerAccountId, amount],
  );
  const same = standing.find((e) => e.is_this_transfer);
  const other = standing.find((e) => !e.is_this_transfer);
  if (other) {
    fail('conflict', `Entry #${other.entry_number} still books one of these transactions. Reverse it before matching them as a transfer.`);
  }

  const entryId =
    same?.id ??
    (await postEntryIn(ctx, tx, {
      date: inn.date > out.date ? inn.date : out.date,
      memo: `Transfer from ${out.sourceAccountName} to ${inn.sourceAccountName}`,
      sourceType: 'bank',
      sourceId: out.id,
      explanation: explanation ?? 'Matched as a transfer between own accounts',
      lines: [
        { accountId: inn.ledgerAccountId, debit: amount },
        { accountId: out.ledgerAccountId, credit: amount },
      ],
    }));
  await tx.query(
    `update source_transactions set status = 'posted', entry_id = $2
      where company_id = $1 and id = any($3::uuid[])`,
    [ctx.companyId, entryId, [out.id, inn.id]],
  );
  return entryId;
}

export async function matchTransfer(ctx: Ctx, idA: string, idB: string, opts: { rebookPosted?: boolean } = {}): Promise<{ entryId: string }> {
  requirePost(ctx);
  const entryId = await ctx.db.tx((tx) => matchTransferIn(ctx, tx, idA, idB, undefined, opts));
  return { entryId };
}

/** Counts for the review inbox badge. A transfer in transit waits for the bank, so it is not among 'needs_review'. */
export async function reviewCounts(ctx: Ctx): Promise<Record<TxnStatus, number>> {
  requireRead(ctx);
  const rows = await ctx.db.query<{ status: TxnStatus; n: number }>(
    `select t.status, count(*) as n from source_transactions t where t.company_id = $1 and not ${IN_TRANSIT} group by t.status`,
    [ctx.companyId],
  );
  const counts: Record<TxnStatus, number> = { pending: 0, needs_review: 0, proposed: 0, posted: 0, excluded: 0 };
  for (const r of rows) counts[r.status] = r.n;
  return counts;
}

export interface BulkCategorizeFilter {
  sourceAccountId?: string;
  from?: string;
  to?: string;
  text?: string;
  textAny?: string[];
  direction?: 'in' | 'out';
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
}

export interface BulkCategorizeResult {
  matched: number;
  posted: number;
  totalAmount: number;
  skippedClosed: number;
  failed: { transactionId: string; date: string; description: string; error: string }[];
  sample: { id: string; date: string; description: string; amount: number; account: string }[];
}

/**
 * Categorize and post every unposted transaction in the review queue matching a filter.
 * Skips transactions dated in closed periods rather than failing the whole batch.
 */
export async function categorizeMatchingTransactions(
  ctx: Ctx,
  filter: BulkCategorizeFilter,
  input: Omit<CategorizeInput, 'splits'>,
): Promise<BulkCategorizeResult> {
  requirePost(ctx);
  const hasFilter =
    Boolean(filter.text?.trim()) ||
    Boolean(filter.textAny?.some((s) => s.trim())) ||
    Boolean(filter.sourceAccountId) ||
    Boolean(filter.direction) ||
    Boolean(filter.from) ||
    Boolean(filter.to) ||
    filter.minAmount != null ||
    filter.maxAmount != null;
  if (!hasFilter) fail('validation', 'Provide at least one filter (text, textAny, sourceAccountId, direction, or dates) before bulk-categorizing.');
  if (!input.accountId) fail('validation', 'Provide accountId.');

  const { transactions, total } = await listTransactions(ctx, {
    status: ['needs_review', 'proposed'],
    sourceAccountId: filter.sourceAccountId,
    from: filter.from,
    to: filter.to,
    text: filter.text,
    textAny: filter.textAny,
    direction: filter.direction,
    minAmount: filter.minAmount,
    maxAmount: filter.maxAmount,
    limit: Math.min(Math.max(filter.limit ?? 1000, 1), 1000),
  });

  const closed = await closedThrough(ctx);
  let posted = 0;
  let totalAmount = 0;
  let skippedClosed = 0;
  const failed: BulkCategorizeResult['failed'] = [];
  const sample: BulkCategorizeResult['sample'] = [];

  for (const txn of transactions) {
    if (txn.pending) continue;
    if (closed && txn.date <= closed && !input.postOn) {
      skippedClosed++;
      continue;
    }
    try {
      await postCategorization(ctx, txn.id, input);
      posted++;
      totalAmount += Math.abs(txn.amount);
      if (sample.length < 10) {
        sample.push({
          id: txn.id,
          date: txn.date,
          description: txn.merchantName ?? txn.description,
          amount: txn.amount,
          account: txn.sourceAccountName,
        });
      }
    } catch (err) {
      failed.push({
        transactionId: txn.id,
        date: txn.date,
        description: txn.merchantName ?? txn.description,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { matched: total, posted, totalAmount, skippedClosed, failed, sample };
}
