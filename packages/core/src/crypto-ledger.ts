import { createHash } from 'node:crypto';
import { type Ctx, fail, requirePost, requireRead, systemCtx } from './ctx';
import type { Db } from './db';
import { type LineInput, postEntryIn, reverseEntryIn } from './entries';
import { audit } from './audit';
import { firstOpenDay } from './periods';

/**
 * Crypto booked from Awaken's own ledger. Awaken books every on-chain transaction as balanced lines against its
 * chart (a sale: proceeds into the wallet against Sales, and the cost of what left against Cost of Goods Sold).
 * Ducat keeps those lines, maps each Awaken account to one of its own once, and posts one journal entry per
 * transaction. When Awaken recalculates (an earlier lot changed, so a cost basis moved) the transaction's ledger
 * version changes, and Ducat reverses what it booked and books it again. Posted entries are never edited.
 *
 * The wallet's feed rows (one net dollar row per wallet per transaction) stay for search and receipts, but belong
 * to their crypto transaction: they are never categorized on their own, so nothing is counted twice.
 */

// ---------------------------------------------------------------- what a provider hands over

export interface CryptoLedgerAccountIn {
  awakenId: string;
  name: string;
  classification: string;
  type: string | null;
  subType: string | null;
}

export interface CryptoTransferIn {
  kind: 'transfer' | 'fee';
  direction: string | null;
  /** The external id of a company wallet it came from or went to (e.g. base:0xabc), else null. */
  fromWallet: string | null;
  toWallet: string | null;
  assetSymbol: string | null;
  assetName: string | null;
  assetLogo: string | null;
  amount: string | null;
  /** Cents. */
  value: number | null;
  basis: number | null;
  proceeds: number | null;
  gain: number | null;
  income: number | null;
}

export interface CryptoLineIn {
  awakenLedgerAccountId: string;
  /** The company wallet the line is about, by external id; null when it is none of the company's wallets. */
  wallet: string | null;
  /** Cents; exactly one is above zero. */
  debit: number;
  credit: number;
  assetSymbol: string | null;
  amount: string | null;
  /** The lots whose cost a disposal used, as Awaken says. */
  lots: unknown[];
}

export interface CryptoTransactionIn {
  /** Awaken's stable key: provider:idempotency. */
  awakenKey: string;
  awakenId: string;
  chain: string | null;
  txHash: string | null;
  occurredAt: string;
  label: string | null;
  title: string | null;
  /** Changes whenever what Awaken books for it changes. */
  ledgerVersion: string | null;
  /** Spam or hidden at Awaken: kept to show, never booked. */
  excluded: boolean;
  /** The transfer or bridge it is one side of (see crypto-links.ts); both sides carry the same id. */
  link?: { id: string; type: string } | null;
  /** The feed rows this sync made for it. */
  rows: { accountExternalId: string; externalId: string }[];
  transfers: CryptoTransferIn[];
  lines: CryptoLineIn[];
}

export interface CryptoImport {
  ledgerAccounts: CryptoLedgerAccountIn[];
  transactions: CryptoTransactionIn[];
  /** Keys Awaken no longer has: what was booked for them is reversed. */
  removedKeys: string[];
  /** Read again in full (Sync ledger): store what moved and Awaken's lines again even where the version is the same. */
  refresh?: boolean;
}

/** What a Sync ledger read again from Awaken, and what changed in the books for it. */
export interface LedgerResync {
  /** Transactions Awaken sent back, in batches. */
  read: number;
  /** Ones Awaken no longer has, whose entries are reversed. */
  removed: number;
  booked: number;
  rebooked: number;
  waiting: number;
}

// ---------------------------------------------------------------- where Awaken's accounts go by default

/** Ducat accounts crypto books to; made with Digital Assets (see connections.ts). */
export const CRYPTO_CLEARING = '1490';
export const REALIZED_GAINS = '7300';

const FEES = new Set([
  'cancellation_fee', 'transferless_gas_fees', 'transfer_fees', 'futures_fees', 'bridging_fees', 'failed_transaction_fee',
  'fee_expense_deduction', 'approval_fee', 'swapping_fee', 'protocol_fee', 'airdrop_fees', 'other_fees', 'donation_fees',
  'loan_expense_fees', 'income_expense_fees', 'prediction_market_fees',
]);
const INCOME = new Set([
  'interest_income', 'staking_income', 'rewards_income', 'airdrop_income', 'un_categorized_income', 'service_income',
  'mining_income', 'nft_royalty_income', 'perpetuals_income',
]);
const GAINS = new Set([
  // 'investments' is Awaken's Sale of Assets: what a swap or a sale brought in, against its cost in Cost of Goods Sold
  'sales', 'investments', 'investment_capital_gain', 'futures_proceeds', 'derivatives_proceeds', 'prediction_market_proceeds',
  'regulated_futures_sales', 'regulated_futures_cogs', 'wash_sale_expense', 'wash_sale_loss_deferral', 'impermanent_loss',
]);
const OTHER_EXPENSE = new Set(['scams_or_fraud', 'liquidation_expenses', 'gambling_losses', 'donations', 'gifts', 'futures_position_expenses']);

/** Where an Awaken account goes when nobody has said: a Ducat account code, or the wallet itself. */
export function defaultCryptoTarget(a: { classification: string; type: string | null; subType: string | null }): { target: 'wallet' } | { code: string } | null {
  const sub = a.subType ?? '';
  if (a.classification === 'asset') return sub === 'cash_assets' || sub === 'accounts_receivable' ? { code: CRYPTO_CLEARING } : { target: 'wallet' };
  if (FEES.has(sub)) return { code: '6820' };
  if (a.type === 'cost_of_goods_sold' || GAINS.has(sub)) return { code: REALIZED_GAINS };
  if (INCOME.has(sub)) return { code: '7200' };
  if (sub === 'interest_expense') return { code: '8000' };
  if (sub === 'gambling_winnings') return { code: '7100' };
  if (OTHER_EXPENSE.has(sub)) return { code: '8100' };
  // money that came from or went to somewhere outside the wallets: matched against the bank side later
  if (a.classification === 'equity') return { code: CRYPTO_CLEARING };
  // the plain headings and the rare ones, so that nothing waits on a person: loans, income with no kind, the rest
  if (a.classification === 'liability') return { code: '2500' };
  if (a.classification === 'revenue') return { code: sub === 'partner_contributions' ? '4000' : '7200' };
  if (a.classification === 'expense') return { code: a.type === 'reward_expense' ? '8100' : '6990' };
  return null;
}

// ---------------------------------------------------------------- import

async function accountIdsByCode(db: Db, companyId: string): Promise<Map<string, string>> {
  const rows = await db.query<{ id: string; code: string }>(`select id, code from accounts where company_id = $1`, [companyId]);
  return new Map(rows.map((r) => [r.code, r.id]));
}

async function upsertLedgerAccounts(db: Db, companyId: string, accounts: CryptoLedgerAccountIn[]): Promise<Map<string, string>> {
  const codes = await accountIdsByCode(db, companyId);
  for (const a of accounts) {
    const d = defaultCryptoTarget(a);
    const target = !d ? null : 'target' in d ? 'wallet' : codes.has(d.code) ? 'account' : null;
    const accountId = d && 'code' in d ? (codes.get(d.code) ?? null) : null;
    await db.query(
      `insert into crypto_ledger_accounts (company_id, awaken_id, name, classification, type, sub_type, target, account_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (company_id, awaken_id) do update
         set name = excluded.name, classification = excluded.classification, type = excluded.type, sub_type = excluded.sub_type,
             -- a default follows Awaken's account; what a person chose stays
             target = case when crypto_ledger_accounts.mapped_by = 'default' and crypto_ledger_accounts.target is null then excluded.target else crypto_ledger_accounts.target end,
             account_id = case when crypto_ledger_accounts.mapped_by = 'default' and crypto_ledger_accounts.target is null then excluded.account_id else crypto_ledger_accounts.account_id end,
             updated_at = now()`,
      [companyId, a.awakenId, a.name.slice(0, 200), a.classification, a.type, a.subType, target, target === 'account' ? accountId : null],
    );
  }
  const rows = await db.query<{ id: string; awaken_id: string }>(`select id, awaken_id from crypto_ledger_accounts where company_id = $1`, [companyId]);
  return new Map(rows.map((r) => [r.awaken_id, r.id]));
}

/**
 * Gives every account still without a place its default, and books what was waiting only for that. Run with each
 * wallet sync, so a default added later reaches transactions read before it, and an import that was cut off before
 * it booked what it read is finished.
 */
export async function settleCryptoDefaults(ctx: Ctx): Promise<void> {
  const open = await ctx.db.query<{ awaken_id: string; name: string; classification: string; type: string | null; sub_type: string | null }>(
    `select awaken_id, name, classification, type, sub_type from crypto_ledger_accounts where company_id = $1 and target is null and mapped_by = 'default'`,
    [ctx.companyId],
  );
  if (open.length) {
    await upsertLedgerAccounts(ctx.db, ctx.companyId, open.map((a) => ({ awakenId: a.awaken_id, name: a.name, classification: a.classification, type: a.type, subType: a.sub_type })));
  }
  const ready = await ctx.db.query<{ id: string }>(
    `select t.id from crypto_transactions t
      where t.company_id = $1 and t.status = 'needs_mapping'
        and not exists (select 1 from crypto_ledger_lines l join crypto_ledger_accounts a on a.id = l.crypto_ledger_account_id
                         where l.crypto_transaction_id = t.id and a.target is null)
      order by t.occurred_at`,
    [ctx.companyId],
  );
  if (ready.length) await bookCrypto(ctx, ready.map((t) => t.id));
}

async function walletsByExternalId(db: Db, companyId: string): Promise<Map<string, string>> {
  const rows = await db.query<{ id: string; external_id: string }>(
    `select id, external_id from source_accounts where company_id = $1 and kind = 'wallet'`,
    [companyId],
  );
  return new Map(rows.map((r) => [r.external_id, r.id]));
}

/** Whether fewer of the stored lines and transfers name a wallet than could now. */
async function missesWallet(tx: Db, id: string, t: CryptoTransactionIn, wallets: Map<string, string>): Promise<boolean> {
  const known = (wallet: string | null) => (wallet && wallets.has(wallet) ? 1 : 0);
  const lines = t.lines.filter((l) => l.debit !== 0 || l.credit !== 0).reduce((n, l) => n + known(l.wallet), 0);
  const sides = t.transfers.reduce((n, x) => n + known(x.fromWallet) + known(x.toWallet), 0);
  const [stored] = await tx.query<{ lines: number; sides: number }>(
    `select (select count(wallet_source_account_id)::int from crypto_ledger_lines where crypto_transaction_id = $1) as lines,
            (select (count(from_source_account_id) + count(to_source_account_id))::int from crypto_transfers where crypto_transaction_id = $1) as sides`,
    [id],
  );
  return stored!.lines < lines || stored!.sides < sides;
}

/**
 * Keeps what a sync read from Awaken and books it. Returns the feed rows that now belong to a crypto transaction,
 * which the categorizer must leave alone.
 */
export async function importCrypto(
  ctx: Ctx,
  sourceIds: Map<string, string>,
  imp: CryptoImport,
): Promise<{ linked: Set<string>; booked: number; rebooked: number; waiting: number }> {
  const db = ctx.db;
  const ledgerIds = await upsertLedgerAccounts(db, ctx.companyId, imp.ledgerAccounts);
  const wallets = await walletsByExternalId(db, ctx.companyId);
  const linked = new Set<string>();
  const toBook: string[] = [];

  // A row of a transaction that is already booked (its other wallet brought it in) joins it at once: the rest of this
  // can take minutes, and until then the row would ask a person for a category.
  const arrived = imp.transactions.flatMap((t) =>
    t.rows.map((r) => ({ key: t.awakenKey, account: sourceIds.get(r.accountExternalId) ?? wallets.get(r.accountExternalId), id: r.externalId })).filter((r) => r.account));
  if (arrived.length) {
    await db.query(
      `update source_transactions s
          set crypto_transaction_id = c.id, entry_id = coalesce(s.entry_id, c.entry_id),
              status = case when c.entry_id is null then s.status else 'posted' end
         from unnest($2::text[], $3::uuid[], $4::text[]) as a(key, account, id)
         join crypto_transactions c on c.company_id = $1 and c.awaken_key = a.key
        where s.company_id = $1 and s.source_account_id = a.account and s.external_id = a.id
          and s.status = 'needs_review' and s.crypto_transaction_id is null`,
      [ctx.companyId, arrived.map((r) => r.key), arrived.map((r) => r.account), arrived.map((r) => r.id)],
    );
  }

  for (const t of imp.transactions) {
    const id = await db.tx(async (tx) => {
      const [row] = await tx.query<{ id: string; ledger_version: string | null; inserted: boolean }>(
        `insert into crypto_transactions (company_id, awaken_key, awaken_id, chain, tx_hash, occurred_at, label, title, ledger_version, status, raw)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'needs_mapping', $10::jsonb)
         on conflict (company_id, awaken_key) do update
           set awaken_id = excluded.awaken_id, chain = excluded.chain, tx_hash = excluded.tx_hash, occurred_at = excluded.occurred_at,
               label = excluded.label, title = excluded.title, raw = excluded.raw, updated_at = now()
         returning id, (select c.ledger_version from crypto_transactions c where c.company_id = $1 and c.awaken_key = $2) as ledger_version,
                   (xmax = 0) as inserted`,
        [ctx.companyId, t.awakenKey, t.awakenId, t.chain, t.txHash, t.occurredAt, t.label, t.title, t.ledgerVersion, JSON.stringify({ excluded: t.excluded, ...(t.link ? { link: t.link } : {}) })],
      );
      const cid = row!.id;
      // what moved and what Awaken booked, replaced whole when its version changes
      // and when a wallet it names was added (or added again) after the others: its side was kept without one
      if (imp.refresh || row!.inserted || row!.ledger_version !== t.ledgerVersion || (await missesWallet(tx, cid, t, wallets))) {
        await tx.query(`delete from crypto_transfers where crypto_transaction_id = $1`, [cid]);
        await tx.query(`delete from crypto_ledger_lines where crypto_transaction_id = $1`, [cid]);
        for (const [i, x] of t.transfers.entries()) {
          await tx.query(
            `insert into crypto_transfers (company_id, crypto_transaction_id, kind, direction, from_source_account_id, to_source_account_id,
               asset_symbol, asset_name, asset_logo, amount, value, basis, proceeds, gain, income, position)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
            [ctx.companyId, cid, x.kind, x.direction, (x.fromWallet && wallets.get(x.fromWallet)) ?? null, (x.toWallet && wallets.get(x.toWallet)) ?? null,
              x.assetSymbol, x.assetName, x.assetLogo, x.amount, x.value, x.basis, x.proceeds, x.gain, x.income, i],
          );
        }
        for (const [i, l] of t.lines.entries()) {
          const accountId = ledgerIds.get(l.awakenLedgerAccountId);
          if (!accountId || (l.debit === 0 && l.credit === 0)) continue;
          await tx.query(
            `insert into crypto_ledger_lines (company_id, crypto_transaction_id, crypto_ledger_account_id, wallet_source_account_id,
               debit, credit, asset_symbol, amount, lots, position)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
            [ctx.companyId, cid, accountId, (l.wallet && wallets.get(l.wallet)) ?? null, l.debit, l.credit, l.assetSymbol, l.amount, JSON.stringify(l.lots ?? []), i],
          );
        }
        await tx.query(`update crypto_transactions set ledger_version = $2 where id = $1`, [cid, t.ledgerVersion]);
      }
      // its feed rows belong to it now
      for (const r of t.rows) {
        const sourceId = sourceIds.get(r.accountExternalId) ?? wallets.get(r.accountExternalId);
        if (!sourceId) continue;
        const [s] = await tx.query<{ id: string }>(
          `update source_transactions set crypto_transaction_id = $3
            where company_id = $1 and source_account_id = $2 and external_id = $4 returning id`,
          [ctx.companyId, sourceId, cid, r.externalId],
        );
        if (s) linked.add(s.id);
      }
      return cid;
    });
    toBook.push(id);
  }

  for (const key of imp.removedKeys) {
    const [row] = await db.query<{ id: string }>(
      `update crypto_transactions set raw = coalesce(raw, '{}'::jsonb) || '{"removed": true}'::jsonb, updated_at = now()
        where company_id = $1 and awaken_key = $2 returning id`,
      [ctx.companyId, key],
    );
    if (row) toBook.push(row.id);
  }

  return { linked, ...(await bookCrypto(ctx, toBook)) };
}

// ---------------------------------------------------------------- booking

/** Awaken's equity lines are money that came from or went to somewhere outside the wallets: what a person can categorize. */
const isPayment = (classification: string) => classification === 'equity';

interface Side {
  accountId: string | null;
  crypto: { id: string; name: string; classification: string; type: string | null; subType: string | null };
  debit: number;
  credit: number;
  symbol: string | null;
  amount: string | null;
  lots: unknown[];
}

const plainAmount = (n: number) => n.toFixed(12).replace(/\.?0+$/, '');

/**
 * One line for each account, the way a person would write the entry. Awaken books a sale and its cost apart, once for
 * the coins and once for the fee's; what is left of those in one account is the gain or loss. Each coin keeps its own
 * line, so a swap still shows what went out and what came in.
 */
function combine(sides: Side[]): Side[] {
  const groups = new Map<string, Side[]>();
  for (const l of sides) {
    const key = [l.accountId ?? `unmapped:${l.crypto.id}`, l.crypto.classification === 'asset' ? l.symbol : '', isPayment(l.crypto.classification)].join('|');
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const out: Side[] = [];
  for (const group of groups.values()) {
    const net = group.reduce((n, l) => n + l.debit - l.credit, 0);
    if (net === 0) continue;
    const first = group[0]!;
    const names = [...new Set(group.map((l) => l.crypto.name))];
    const gain = group.every((l) => l.crypto.type === 'cost_of_goods_sold' || GAINS.has(l.crypto.subType ?? ''));
    const symbols = new Set(group.map((l) => l.symbol));
    const moved = symbols.size === 1 ? Math.abs(group.reduce((n, l) => n + (l.debit > 0 ? 1 : -1) * Number(l.amount ?? 0), 0)) : 0;
    out.push({
      ...first,
      crypto: { ...first.crypto, name: names.length === 1 ? names[0]! : gain ? (net > 0 ? 'Loss' : 'Gain') : names.join(', ') },
      debit: Math.max(net, 0),
      credit: Math.max(-net, 0),
      symbol: moved ? first.symbol : null,
      amount: moved ? plainAmount(moved) : null,
      lots: group.flatMap((l) => l.lots),
    });
  }
  // coins moved within one account leave nothing to add up: shown as they were
  return out.length >= 2 ? out : sides;
}

interface WantedEntry {
  status: 'booked' | 'needs_mapping' | 'excluded' | 'unbalanced';
  lines: LineInput[];
  /** What is booked, so a change of version or mapping is seen. */
  fingerprint: string;
  reason?: string;
}

/** Less than this many cents off balance is Awaken's rounding, put on Realized Gain (Loss); more is a problem. */
const ROUNDING = 5;

async function wanted(db: Db, companyId: string, txnId: string): Promise<WantedEntry> {
  const [t] = await db.query<{ raw: any; ledger_version: string | null; category_account_id: string | null }>(
    `select raw, ledger_version, category_account_id from crypto_transactions where id = $1`,
    [txnId],
  );
  const feedTaken = await db.query<{ id: string }>(
    `select s.id from source_transactions s
      left join journal_entries e on e.company_id = s.company_id and e.id = s.entry_id
      where s.company_id = $1 and s.crypto_transaction_id = $2
        and (s.status = 'proposed' or (s.status = 'posted' and e.source_type <> 'crypto'))`,
    [companyId, txnId],
  );
  if (t!.raw?.removed) return { status: 'excluded', lines: [], fingerprint: 'removed', reason: 'It is no longer on record.' };
  if (t!.raw?.excluded) return { status: 'excluded', lines: [], fingerprint: 'excluded', reason: 'Spam or hidden.' };
  // booked before Awaken (from the feed): left as it is, so nothing counts twice
  if (feedTaken.length) return { status: 'excluded', lines: [], fingerprint: 'feed', reason: 'Already booked from the wallet feed.' };

  const lines = await db.query<{
    debit: string; credit: string; target: string | null; account_id: string | null; wallet_ledger: string | null;
    crypto_id: string; awaken_name: string; classification: string; type: string | null; sub_type: string | null; asset_symbol: string | null; amount: string | null;
  }>(
    `select l.debit, l.credit, a.target, a.account_id, sa.ledger_account_id as wallet_ledger, a.id as crypto_id, a.name as awaken_name,
            a.classification, a.type, a.sub_type, l.asset_symbol, l.amount
       from crypto_ledger_lines l
       join crypto_ledger_accounts a on a.id = l.crypto_ledger_account_id
       left join source_accounts sa on sa.company_id = l.company_id and sa.id = l.wallet_source_account_id
      where l.crypto_transaction_id = $1
      order by l.position`,
    [txnId],
  );
  if (!lines.length) return { status: 'excluded', lines: [], fingerprint: 'empty', reason: 'There is nothing to book for it.' };
  const codes = await accountIdsByCode(db, companyId);
  const clearing = codes.get(CRYPTO_CLEARING);
  const sides: Side[] = [];
  let missing = false;
  for (const l of lines) {
    const chosen = isPayment(l.classification) ? t!.category_account_id : null;
    const accountId = chosen ? chosen : l.target === 'account' ? l.account_id : l.target === 'wallet' ? (l.wallet_ledger ?? clearing ?? null) : null;
    if (!accountId) {
      missing = true;
      continue;
    }
    sides.push({
      accountId,
      crypto: { id: l.crypto_id, name: l.awaken_name, classification: l.classification, type: l.type, subType: l.sub_type },
      debit: Number(l.debit),
      credit: Number(l.credit),
      symbol: l.asset_symbol,
      amount: l.amount,
      lots: [],
    });
  }
  const base = `${t!.ledger_version}|`;
  if (missing) return { status: 'needs_mapping', lines: [], fingerprint: `${base}unmapped` };
  // told by Awaken's own lines, so an entry booked before its lines were added up is left as it stands
  const each = sides.map((l) => `${l.accountId}:${l.debit > 0 ? l.debit : 0}:${l.debit > 0 ? 0 : l.credit}`);
  const out: LineInput[] = combine(sides).map((l) => {
    const memo = [l.crypto.name, Number(l.amount) && l.symbol ? `${Number(l.amount).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${l.symbol}` : null].filter(Boolean).join(': ').slice(0, 200);
    return l.debit > 0 ? { accountId: l.accountId!, debit: l.debit, memo } : { accountId: l.accountId!, credit: l.credit, memo };
  });
  const diff = sides.reduce((n, l) => n + l.debit - l.credit, 0);
  if (diff !== 0) {
    const gains = codes.get(REALIZED_GAINS);
    if (Math.abs(diff) > ROUNDING || !gains) return { status: 'unbalanced', lines: [], fingerprint: `${base}unbalanced`, reason: `Its lines are off by ${diff} cents.` };
    out.push(diff > 0 ? { accountId: gains, credit: diff, memo: 'Rounding' } : { accountId: gains, debit: -diff, memo: 'Rounding' });
    each.push(`${gains}:${diff > 0 ? 0 : -diff}:${diff > 0 ? diff : 0}`);
  }
  const fingerprint = createHash('sha256')
    .update(base + each.join(','))
    .digest('hex')
    .slice(0, 24);
  return { status: 'booked', lines: out, fingerprint };
}

const describe = (t: { label: string | null; title: string | null; chain: string | null; tx_hash: string | null }) =>
  (t.title || t.label || `${t.chain ?? 'On-chain'} transaction`) + (t.tx_hash ? ` (${t.tx_hash.slice(0, 10)}…)` : '');

/**
 * Brings each crypto transaction's entry in step with what Awaken booked and where its accounts are mapped:
 * books what is new, reverses and books again what changed, reverses what should no longer be booked. A month
 * that is closed is not touched: a correction to it is booked on the first open day.
 */
export async function bookCrypto(ctx: Ctx, txnIds: string[]): Promise<{ booked: number; rebooked: number; waiting: number }> {
  const sys = systemCtx(ctx.db, ctx.companyId, 'Crypto ledger');
  const total = { booked: 0, rebooked: 0, waiting: 0 };
  for (const id of [...new Set(txnIds)]) {
    const did = await ctx.db.tx((tx) => bookOneIn(sys, tx, id, 'Recalculated'));
    if (did.booked) total.booked++;
    if (did.rebooked) total.rebooked++;
    if (did.waiting) total.waiting++;
  }
  return total;
}

/** bookCrypto for one transaction, inside an existing database transaction. `why` starts the reversal's memo. */
async function bookOneIn(ctx: Ctx, tx: Db, id: string, why: string): Promise<{ booked?: boolean; rebooked?: boolean; waiting?: boolean }> {
  // Held until its entry is recorded, so it is booked once. No idempotency key: what was booked, reversed and is
  // wanted again (a mapping changed back, a wallet deleted and added again) has to post a new entry.
  const [t] = await tx.query<{ entry_id: string | null; booked_version: string | null; occurred_at: Date; awaken_key: string; label: string | null; title: string | null; chain: string | null; tx_hash: string | null }>(
    `select entry_id, booked_version, occurred_at, awaken_key, label, title, chain, tx_hash from crypto_transactions where id = $1 for update`,
    [id],
  );
  if (!t) return {};
  const want = await wanted(tx, ctx.companyId, id);
  if (t.entry_id && t.booked_version === want.fingerprint) {
    // a row that came after it was booked: the other wallet's half of a cross-chain swap
    await tx.query(`update source_transactions set status = 'posted', entry_id = $2 where crypto_transaction_id = $1 and status = 'needs_review'`, [id, t.entry_id]);
    return {};
  }
  if (!t.entry_id && want.status !== 'booked') {
    await tx.query(`update crypto_transactions set status = $2, updated_at = now() where id = $1`, [id, want.status]);
    // its feed rows wait with it, out of the categorizer's way
    await tx.query(`update source_transactions set status = 'excluded' where crypto_transaction_id = $1 and status = 'needs_review'`, [id]);
    return want.status === 'needs_mapping' || want.status === 'unbalanced' ? { waiting: true } : {};
  }
  const day = new Date(t.occurred_at).toISOString().slice(0, 10);
  const open = await firstOpenDay(ctx, tx);
  const closed = !!open && day < open;
  if (closed && !t.entry_id) {
    await tx.query(`update crypto_transactions set status = 'closed', updated_at = now() where id = $1`, [id]);
    await tx.query(`update source_transactions set status = 'excluded' where crypto_transaction_id = $1 and status = 'needs_review'`, [id]);
    return { waiting: true };
  }
  const did: { booked?: boolean; rebooked?: boolean; waiting?: boolean } = {};
  const date = closed ? open! : day;
  if (t.entry_id) {
    await reverseEntryIn(ctx, tx, t.entry_id, { date, memo: `${why}: ${describe(t)}` });
    did.rebooked = true;
  }
  let entryId: string | null = null;
  if (want.status === 'booked') {
    entryId = await postEntryIn(ctx, tx, {
      date,
      memo: describe(t).slice(0, 200),
      lines: want.lines,
      sourceType: 'crypto',
      sourceId: id,
      explanation: closed ? `Belongs to ${day}, a closed month; booked on the first open day.` : null,
    });
    if (!t.entry_id) did.booked = true;
  } else if (want.status !== 'excluded') {
    did.waiting = true;
  }
  await tx.query(
    `update crypto_transactions set status = $2, entry_id = $3, booked_version = $4, updated_at = now() where id = $1`,
    [id, want.status, entryId, entryId ? want.fingerprint : null],
  );
  await tx.query(
    entryId
      ? `update source_transactions set status = 'posted', entry_id = $2 where crypto_transaction_id = $1 and status in ('needs_review', 'excluded', 'posted')`
      : `update source_transactions set status = 'excluded', entry_id = null where crypto_transaction_id = $1 and status in ('needs_review', 'posted')`,
    entryId ? [id, entryId] : [id],
  );
  return did;
}

/**
 * Says what crypto sent or received was for. Only the side outside the wallets moves: the gain or loss and the network
 * fee stay where they are. It is kept with the transaction, so it holds when the cost basis is recalculated. Null, or
 * the account such money goes to anyway, puts it back. Gives back the entry it is now booked in.
 */
export async function categorizeCryptoIn(ctx: Ctx, tx: Db, id: string, accountId: string | null): Promise<string | null> {
  const [t] = await tx.query<{ status: string; entry_id: string | null }>(
    `select status, entry_id from crypto_transactions where company_id = $1 and id = $2 for update`,
    [ctx.companyId, id],
  );
  if (!t) fail('not_found', `No crypto transaction ${id}.`);
  if (t!.status === 'excluded') fail('conflict', 'This transaction is not in the books, so there is nothing to categorize.');
  const outside = await tx.query<{ target: string | null; account_id: string | null; net: string }>(
    `select a.target, a.account_id, sum(l.debit - l.credit) as net from crypto_ledger_lines l
       join crypto_ledger_accounts a on a.id = l.crypto_ledger_account_id
      where l.crypto_transaction_id = $1 and a.classification = 'equity' group by a.target, a.account_id`,
    [id],
  );
  if (!outside.reduce((n, l) => n + Number(l.net), 0)) {
    fail('validation', 'Nothing was sent to or received from outside your wallets here, so there is no category to choose. Its gain, loss and fees follow More → Crypto.');
  }
  if (accountId) {
    const [acc] = await tx.query<{ feed: boolean }>(
      `select exists (select 1 from source_accounts s where s.company_id = a.company_id and s.ledger_account_id = a.id) as feed
         from accounts a where a.company_id = $1 and a.id = $2 and a.is_active`,
      [ctx.companyId, accountId],
    );
    if (!acc) fail('validation', 'Choose an active account in this chart.');
    // both sides of a move between own accounts meet in Crypto Clearing; booked straight to the bank it would count twice
    if (acc!.feed) fail('validation', 'That account has its own feed. Leave this in Crypto Clearing, and categorize the other side there too.');
  }
  const category = accountId && outside.every((l) => l.target === 'account' && l.account_id === accountId) ? null : accountId;
  await tx.query(`update crypto_transactions set category_account_id = $2, updated_at = now() where id = $1`, [id, category]);
  await bookOneIn(ctx, tx, id, 'Recategorized');
  await audit(ctx, 'crypto.categorized', 'crypto_transaction', id, { accountId: category }, tx);
  const [now] = await tx.query<{ entry_id: string | null }>(`select entry_id from crypto_transactions where id = $1`, [id]);
  return now!.entry_id;
}

export async function categorizeCrypto(ctx: Ctx, id: string, accountId: string | null): Promise<CryptoTransactionView> {
  requirePost(ctx);
  await ctx.db.tx((tx) => categorizeCryptoIn(ctx, tx, id, accountId));
  return getCryptoTransaction(ctx, id);
}

/**
 * After an undo or a restore reversed entries and posted others again: points each crypto transaction, and its feed
 * rows, at the entry that stands for it now, and takes its category from that entry.
 */
export async function relinkCryptoIn(ctx: Ctx, tx: Db, entryIds: string[]): Promise<void> {
  if (!entryIds.length) return;
  const rows = await tx.query<{ id: string; entry_id: string | null; category_account_id: string | null; live: string | null }>(
    `select t.id, t.entry_id, t.category_account_id,
            (select e.id from journal_entries e where e.company_id = t.company_id and e.source_type = 'crypto' and e.source_id = t.id
                and not exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_entry_id = e.id)
              order by e.entry_number desc limit 1) as live
       from crypto_transactions t
      where t.company_id = $1 and t.id in (select source_id from journal_entries where company_id = $1 and id = any($2::uuid[]) and source_type = 'crypto')`,
    [ctx.companyId, entryIds],
  );
  for (const t of rows) {
    if (t.live === t.entry_id) continue;
    if (t.live) {
      // the one account in it that none of the other lines goes to, nor such money by default, is the category
      const odd = await tx.query<{ account_id: string }>(
        `select distinct l.account_id from entry_lines l where l.entry_id = $2 and l.account_id not in (
           select coalesce(case when a.target = 'account' then a.account_id end, sa.ledger_account_id, c.id) from crypto_ledger_lines x
             join crypto_ledger_accounts a on a.id = x.crypto_ledger_account_id
             left join source_accounts sa on sa.id = x.wallet_source_account_id
             join accounts c on c.company_id = x.company_id and c.code = $3
            where x.crypto_transaction_id = $1)
           and l.account_id not in (select id from accounts where company_id = $4 and code = $5)`,
        [t.id, t.live, CRYPTO_CLEARING, ctx.companyId, REALIZED_GAINS],
      );
      await tx.query(`update crypto_transactions set category_account_id = $2 where id = $1`, [t.id, odd.length === 1 ? odd[0]!.account_id : null]);
    }
    // as Awaken has it now: the next recalculation finds it up to date, unless something did change
    const fingerprint = t.live ? (await wanted(tx, ctx.companyId, t.id)).fingerprint : null;
    await tx.query(`update crypto_transactions set entry_id = $2, booked_version = $3, status = $4, updated_at = now() where id = $1`, [
      t.id, t.live, fingerprint, t.live ? 'booked' : 'excluded',
    ]);
    await tx.query(`update source_transactions set status = $3, entry_id = $2 where crypto_transaction_id = $1 and status <> 'pending'`, [
      t.id, t.live, t.live ? 'posted' : 'excluded',
    ]);
  }
}

// ---------------------------------------------------------------- reading and mapping

export interface CryptoLedgerAccount {
  id: string;
  awakenId: string;
  name: string;
  classification: string;
  type: string | null;
  subType: string | null;
  /** 'wallet': each line goes to the wallet's own account; 'account': to accountId; null: not mapped. */
  target: 'wallet' | 'account' | null;
  accountId: string | null;
  accountName: string | null;
  accountCode: string | null;
  mappedBy: 'default' | 'person';
  /** Crypto transactions waiting on this account to be mapped. */
  waiting: number;
  /** Lines booked through it. */
  lines: number;
}

export async function listCryptoAccounts(ctx: Ctx): Promise<CryptoLedgerAccount[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select a.*, acc.name as account_name, acc.code as account_code,
            (select count(distinct l.crypto_transaction_id)::int from crypto_ledger_lines l
               join crypto_transactions t on t.id = l.crypto_transaction_id
              where l.crypto_ledger_account_id = a.id and t.status = 'needs_mapping') as waiting,
            (select count(*)::int from crypto_ledger_lines l where l.crypto_ledger_account_id = a.id) as line_count
       from crypto_ledger_accounts a
       left join accounts acc on acc.company_id = a.company_id and acc.id = a.account_id
      where a.company_id = $1
      order by (a.target is null) desc, a.classification, a.name`,
    [ctx.companyId],
  );
  return rows.map((r) => ({
    id: r.id,
    awakenId: r.awaken_id,
    name: r.name,
    classification: r.classification,
    type: r.type,
    subType: r.sub_type,
    target: r.target,
    accountId: r.account_id,
    accountName: r.account_name ?? null,
    accountCode: r.account_code ?? null,
    mappedBy: r.mapped_by,
    waiting: r.waiting,
    lines: r.line_count,
  }));
}

/**
 * Says where one of Awaken's accounts goes in Ducat's chart, for every transaction that uses it: those waiting are
 * booked, and those already booked to somewhere else are reversed and booked again. `also` takes others to the same
 * place in one go (sales and what they cost, which together are the gain), so a transaction is booked again only once.
 */
export async function mapCryptoAccount(
  ctx: Ctx,
  id: string,
  to: { target: 'wallet' } | { target: 'account'; accountId: string } | { target: null },
  also: string[] = [],
): Promise<{ account: CryptoLedgerAccount; booked: number; rebooked: number; waiting: number }> {
  requirePost(ctx);
  const ids = [...new Set([id, ...also])];
  const found = await ctx.db.query<{ id: string; name: string }>(`select id, name from crypto_ledger_accounts where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, ids]);
  const missing = ids.find((x) => !found.some((a) => a.id === x));
  if (missing) fail('not_found', `No crypto account ${missing}.`);
  if (to.target === 'account') {
    const [acc] = await ctx.db.query(`select 1 from accounts where company_id = $1 and id = $2 and is_active`, [ctx.companyId, to.accountId]);
    if (!acc) fail('validation', 'Choose an active account in this chart.');
  }
  await ctx.db.query(
    `update crypto_ledger_accounts set target = $3, account_id = $4, mapped_by = 'person', updated_at = now() where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, ids, to.target, to.target === 'account' ? to.accountId : null],
  );
  for (const a of found) await audit(ctx, 'crypto.account_mapped', 'crypto_ledger_account', a.id, { name: a.name, ...to });
  const txns = await ctx.db.query<{ id: string }>(
    `select distinct crypto_transaction_id as id from crypto_ledger_lines where company_id = $1 and crypto_ledger_account_id = any($2::uuid[])`,
    [ctx.companyId, ids],
  );
  const result = await bookCrypto(ctx, txns.map((t) => t.id));
  const account = (await listCryptoAccounts(ctx)).find((x) => x.id === id)!;
  return { account, ...result };
}

export interface CryptoTransactionView {
  id: string;
  awakenKey: string;
  chain: string | null;
  txHash: string | null;
  occurredAt: string;
  label: string | null;
  title: string | null;
  status: 'booked' | 'needs_mapping' | 'closed' | 'excluded' | 'unbalanced';
  entryId: string | null;
  /** Linked with another as one move of the company's own money, and the row to open for the other side. */
  link: { type: 'internal_transfer' | 'bridge'; with: { sourceTransactionId: string | null; chain: string | null; occurredAt: string } | null } | null;
  /** Linked or unlinked a moment ago: its cost basis is being worked out again. */
  recalculating: boolean;
  transfers: {
    kind: 'transfer' | 'fee';
    direction: string | null;
    from: { sourceAccountId: string; name: string } | null;
    to: { sourceAccountId: string; name: string } | null;
    assetSymbol: string | null;
    assetName: string | null;
    assetLogo: string | null;
    amount: string | null;
    value: number | null;
    basis: number | null;
    proceeds: number | null;
    gain: number | null;
    income: number | null;
  }[];
  /**
   * What was sent to or received from outside the wallets, and the account it is booked to: the one a person chose
   * (chosen), else where such money goes by default. Null for a swap, or a move between the company's own wallets.
   */
  payment: { direction: 'sent' | 'received'; amount: number; account: { id: string; name: string; code: string } | null; chosen: boolean } | null;
  /** Its lines, one for each account and coin, and the Ducat account each goes to (null while unmapped). */
  lines: {
    awakenAccount: { id: string; name: string; classification: string; subType: string | null };
    account: { id: string; name: string; code: string } | null;
    debit: number;
    credit: number;
    assetSymbol: string | null;
    amount: string | null;
    lots: unknown[];
  }[];
}

export async function getCryptoTransaction(ctx: Ctx, id: string): Promise<CryptoTransactionView> {
  requireRead(ctx);
  const [t] = await ctx.db.query<Record<string, any>>(`select * from crypto_transactions where company_id = $1 and id = $2`, [ctx.companyId, id]);
  if (!t) fail('not_found', `No crypto transaction ${id}.`);
  const transfers = await ctx.db.query<Record<string, any>>(
    `select x.*, f.name as from_name, tt.name as to_name from crypto_transfers x
       left join source_accounts f on f.id = x.from_source_account_id
       left join source_accounts tt on tt.id = x.to_source_account_id
      where x.crypto_transaction_id = $1 order by x.position`,
    [id],
  );
  const lines = await ctx.db.query<Record<string, any>>(
    `select l.*, a.id as a_id, a.name as a_name, a.classification, a.type, a.sub_type, a.target, a.account_id as mapped_account,
            coalesce(case when a.classification = 'equity' then $3::uuid end, case when a.target = 'account' then a.account_id end,
                     case when a.target = 'wallet' then coalesce(sa.ledger_account_id, (select id from accounts where company_id = l.company_id and code = $2)) end) as resolved
       from crypto_ledger_lines l
       join crypto_ledger_accounts a on a.id = l.crypto_ledger_account_id
       left join source_accounts sa on sa.id = l.wallet_source_account_id
      where l.crypto_transaction_id = $1 order by l.position`,
    [id, CRYPTO_CLEARING, t!.category_account_id],
  );
  const accountIds = [...new Set(lines.map((l) => l.resolved).filter(Boolean))];
  const accounts = accountIds.length
    ? await ctx.db.query<{ id: string; name: string; code: string }>(`select id, name, code from accounts where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, accountIds])
    : [];
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const account = (aid: string | null) => (aid ? (byId.get(aid) ?? null) : null);
  const outside = lines.filter((l) => isPayment(l.classification));
  const net = outside.reduce((n, l) => n + Number(l.debit) - Number(l.credit), 0);
  const num = (v: unknown) => (v == null ? null : Number(v));
  const link = t!.raw?.link ?? null;
  const [other] = link
    ? await ctx.db.query<Record<string, any>>(
        `select o.chain, o.occurred_at, (select s.id from source_transactions s where s.company_id = $1 and s.crypto_transaction_id = o.id
                                          order by (s.external_id like '%:fee'), s.id limit 1) as source_id
           from crypto_transactions o where o.company_id = $1 and o.id <> $2 and o.raw->'link'->>'id' = $3 order by o.occurred_at limit 1`,
        [ctx.companyId, id, link.id],
      )
    : [];
  // one that never came back is picked up by the daily check, so it is not said for ever
  const since = t!.raw?.recalculating ? Date.now() - Date.parse(t!.raw.recalculating) : null;
  return {
    id: t!.id,
    awakenKey: t!.awaken_key,
    chain: t!.chain,
    txHash: t!.tx_hash,
    occurredAt: new Date(t!.occurred_at).toISOString(),
    label: t!.label,
    title: t!.title,
    status: t!.status,
    entryId: t!.entry_id,
    link: link && {
      type: link.type,
      with: other ? { sourceTransactionId: other.source_id ?? null, chain: other.chain, occurredAt: new Date(other.occurred_at).toISOString() } : null,
    },
    recalculating: since != null && since < 3_600_000,
    transfers: transfers.map((x) => ({
      kind: x.kind,
      direction: x.direction,
      from: x.from_source_account_id ? { sourceAccountId: x.from_source_account_id, name: x.from_name } : null,
      to: x.to_source_account_id ? { sourceAccountId: x.to_source_account_id, name: x.to_name } : null,
      assetSymbol: x.asset_symbol,
      assetName: x.asset_name,
      assetLogo: x.asset_logo,
      amount: x.amount == null ? null : String(x.amount),
      value: num(x.value),
      basis: num(x.basis),
      proceeds: num(x.proceeds),
      gain: num(x.gain),
      income: num(x.income),
    })),
    payment: net
      ? { direction: net > 0 ? 'sent' : 'received', amount: Math.abs(net), account: account(outside[0]!.resolved), chosen: !!t!.category_account_id }
      : null,
    lines: combine(
      lines.map((l) => ({
        accountId: l.resolved,
        crypto: { id: l.a_id, name: l.a_name, classification: l.classification, type: l.type, subType: l.sub_type },
        debit: Number(l.debit),
        credit: Number(l.credit),
        symbol: l.asset_symbol,
        amount: l.amount == null ? null : String(l.amount),
        lots: l.lots ?? [],
      })),
    ).map((l) => ({
      awakenAccount: { id: l.crypto.id, name: l.crypto.name, classification: l.crypto.classification, subType: l.crypto.subType },
      account: account(l.accountId),
      debit: l.debit,
      credit: l.credit,
      assetSymbol: l.symbol,
      amount: l.amount,
      lots: l.lots,
    })),
  };
}

/** Crypto transactions by status, newest first: for the review queue's "needs mapping" and the like. */
export async function listCryptoTransactions(
  ctx: Ctx,
  opts: { status?: CryptoTransactionView['status']; limit?: number } = {},
): Promise<{ id: string; occurredAt: string; chain: string | null; txHash: string | null; label: string | null; title: string | null; status: string; value: number }[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select t.id, t.occurred_at, t.chain, t.tx_hash, t.label, t.title, t.status,
            coalesce((select sum(l.debit) from crypto_ledger_lines l where l.crypto_transaction_id = t.id), 0) as value
       from crypto_transactions t
      where t.company_id = $1 and ($2::text is null or t.status = $2)
      order by t.occurred_at desc limit $3`,
    [ctx.companyId, opts.status ?? null, Math.min(opts.limit ?? 100, 500)],
  );
  return rows.map((r) => ({
    id: r.id,
    occurredAt: new Date(r.occurred_at).toISOString(),
    chain: r.chain,
    txHash: r.tx_hash,
    label: r.label,
    title: r.title,
    status: r.status,
    value: Number(r.value),
  }));
}

/**
 * What each company keeps of Awaken's ledger versions, for a provider to find what Awaken recalculated. One that moved
 * money in a wallet of this connection and another's (a cross-chain swap) has no version until its row is here too, so
 * it is read again whichever wallet brought it in first.
 */
export async function cryptoVersions(db: Db, companyId: string, connectionId?: string): Promise<Map<string, string>> {
  const rows = await db.query<{ awaken_key: string; ledger_version: string | null }>(
    `select c.awaken_key, case when c.id = any(array(
              select x.crypto_transaction_id from crypto_transfers x
                join source_accounts sa on sa.company_id = x.company_id and sa.connection_id = $2::uuid
                     and sa.id in (x.from_source_account_id, x.to_source_account_id)
               where x.company_id = $1 and x.kind = 'transfer' and x.value <> 0
                 and x.from_source_account_id is distinct from x.to_source_account_id
                 and exists (select 1 from crypto_transfers y
                               join source_accounts o on o.id in (y.from_source_account_id, y.to_source_account_id) and o.connection_id <> $2::uuid
                              where y.crypto_transaction_id = x.crypto_transaction_id)
                 and not exists (select 1 from source_transactions s
                                  where s.company_id = $1 and s.crypto_transaction_id = x.crypto_transaction_id and s.source_account_id = sa.id)
            )) then null else c.ledger_version end as ledger_version
       from crypto_transactions c where c.company_id = $1`,
    [companyId, connectionId ?? null],
  );
  return new Map(rows.map((r) => [r.awaken_key, r.ledger_version ?? '']));
}
