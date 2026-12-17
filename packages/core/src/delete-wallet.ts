import { audit, emit } from './audit';
import { bookCrypto } from './crypto-ledger';
import { type Ctx, fail, requireHumanAdmin, requirePost } from './ctx';
import type { Db } from './db';
import { closedThrough, monthName } from './periods';
import { applyPlan, describe, digest, type Plan, type PlannedEntry, WALLET_DELETED } from './rewind';

/**
 * Deleting a crypto wallet, as if it had never been connected, so it can be added again and booked afresh.
 *
 * Disconnecting stops the feed and keeps everything. This takes the wallet out: every entry that stands for it is
 * reversed on its own date, and its transactions, what Awaken said about them and the connection are removed. The
 * ledger is append-only, so the entries and their reversals stay to be read, and the wallet's ledger account is
 * retired rather than removed. It cannot be undone or restored past (see entriesOfDeletedWallets); adding the
 * wallet again reads its history from the start.
 */

export interface WalletDeletion {
  /** Hand this back to delete exactly what was previewed; it stops matching once the books change. */
  revision: string;
  name: string;
  transactions: number;
  /** Entries to be reversed, and how many of them a person posted or categorized by hand. */
  entries: number;
  byHand: number;
  /** Among the entries, ones that only touch the wallet: revaluations and journal entries. */
  otherEntries: { number: number; date: string; memo: string }[];
  otherEntryCount: number;
  /** Bank transactions matched to the wallet as transfers, which go back to be reviewed. */
  backToReview: number;
  /** Receipts and files attached to its transactions, deleted with them. */
  files: number;
  netIncomeChange: number;
  /** Closed months it would change. While there are any it cannot be deleted. */
  closedMonths: string[];
}

interface Target {
  connectionId: string;
  name: string;
  sources: string[];
  ledgers: string[];
}

async function targetOf(ctx: Ctx, db: Db, connectionId: string): Promise<Target> {
  const [conn] = await db.query<{ provider: string; display_name: string }>(
    `select provider, display_name from connections where company_id = $1 and id = $2`,
    [ctx.companyId, connectionId],
  );
  if (!conn) fail('not_found', 'No such connection.');
  if (conn!.provider !== 'wallet') fail('validation', 'Only a crypto wallet can be deleted. Disconnect a bank instead; its history stays.');
  const accounts = await db.query<{ id: string; ledger_account_id: string }>(
    `select id, ledger_account_id from source_accounts where company_id = $1 and connection_id = $2 order by id`,
    [ctx.companyId, connectionId],
  );
  return { connectionId, name: conn!.display_name, sources: accounts.map((a) => a.id), ledgers: accounts.map((a) => a.ledger_account_id) };
}

async function planDeletion(ctx: Ctx, db: Db, target: Target): Promise<{ plan: Plan; preview: WalletDeletion }> {
  const entries = await db.query<Record<string, any>>(
    `with own as (select id, entry_id, crypto_transaction_id from source_transactions where company_id = $1 and source_account_id = any($2::uuid[])),
          linked as (
            select entry_id as id from own where entry_id is not null
            union select c.entry_id from crypto_transactions c join own on own.crypto_transaction_id = c.id where c.entry_id is not null
            -- a payment spread over months has an entry for each
            union select e.id from journal_entries e join amortization_schedules s on s.id = e.source_id join own on own.id = s.transaction_id
                   where e.company_id = $1 and e.source_type = 'amortization'
          )
     select e.id, e.entry_number, e.source_type, e.source_id, e.memo, e.entry_date::text as entry_date, e.actor_kind,
            e.id in (select id from linked) as linked
       from journal_entries e
      where e.company_id = $1 and e.reverses_entry_id is null
        and not exists (select 1 from journal_entries r where r.company_id = $1 and r.reverses_entry_id = e.id)
        and (e.id in (select id from linked)
             or exists (select 1 from entry_lines l where l.company_id = $1 and l.entry_id = e.id and l.account_id = any($3::uuid[])))
      order by e.entry_number`,
    [ctx.companyId, target.sources, target.ledgers],
  );
  const ids = entries.map((e) => e.id as string);
  // the other side of a transfer, in an account that stays
  const far = await db.query<{ id: string }>(
    `select id from source_transactions where company_id = $1 and entry_id = any($2::uuid[]) and source_account_id <> all($3::uuid[]) order by id`,
    [ctx.companyId, ids, target.sources],
  );
  const [counts] = await db.query<{ transactions: number; files: number }>(
    `select count(*)::int as transactions,
            (select count(*)::int from files f join source_transactions t on t.id = f.transaction_id
              where t.company_id = $1 and t.source_account_id = any($2::uuid[])) as files
       from source_transactions where company_id = $1 and source_account_id = any($2::uuid[])`,
    [ctx.companyId, target.sources],
  );
  const through = await closedThrough(ctx, db);
  const closedMonths = through
    ? [...new Set(entries.filter((e) => e.entry_date <= through).map((e) => (e.entry_date as string).slice(0, 7)))].sort().map((m) => monthName(`${m}-01`))
    : [];
  const plan: Plan = {
    undo: entries.map((e): PlannedEntry => ({
      id: e.id, number: Number(e.entry_number), sourceType: e.source_type, sourceId: e.source_id, memo: e.memo, date: e.entry_date,
    })),
    redo: [],
    same: new Map(),
    transactions: far.map((t) => ({ id: t.id, status: 'needs_review', entryId: null })),
    schedules: [],
    links: far.map((t) => ({ transactionId: t.id, row: null })),
    imports: [],
    kept: 0,
    closedMonths,
    revision: digest([target, ids, far.map((t) => t.id), counts!.transactions, counts!.files]),
  };
  const impact = await describe(ctx, db, plan);
  const others = entries.filter((e) => !e.linked);
  return {
    plan,
    preview: {
      revision: plan.revision,
      name: target.name,
      transactions: counts!.transactions,
      entries: entries.length,
      byHand: entries.filter((e) => e.actor_kind === 'user').length,
      otherEntries: others.slice(0, 5).map((e) => ({ number: Number(e.entry_number), date: e.entry_date, memo: e.memo })),
      otherEntryCount: others.length,
      backToReview: far.length,
      files: counts!.files,
      netIncomeChange: impact.netIncomeChange,
      closedMonths,
    },
  };
}

/** What deleting a wallet would take out of the books. Nothing is written. */
export async function previewWalletDeletion(ctx: Ctx, connectionId: string): Promise<WalletDeletion> {
  requireHumanAdmin(ctx);
  return (await planDeletion(ctx, ctx.db, await targetOf(ctx, ctx.db, connectionId))).preview;
}

/**
 * Deletes a wallet, all or nothing. `revision` comes from the preview, so what goes is what was shown. Gives back the
 * storage keys of the files that were attached, for the server to remove.
 */
export async function deleteWallet(ctx: Ctx, connectionId: string, revision: string): Promise<{ deleted: WalletDeletion; storageKeys: string[] }> {
  requireHumanAdmin(ctx);
  requirePost(ctx);
  const done = await ctx.db.tx(async (tx) => {
    await tx.query(`select id from connections where company_id = $1 and id = $2 for update`, [ctx.companyId, connectionId]);
    // the order posting takes them in: everything that posts waits here while the plan is made and carried out
    await tx.query(`select id from source_transactions where company_id = $1 order by id for update`, [ctx.companyId]);
    await tx.query(`select id from companies where id = $1 for update`, [ctx.companyId]);
    const target = await targetOf(ctx, tx, connectionId);
    const { plan, preview } = await planDeletion(ctx, tx, target);
    if (plan.revision !== revision) fail('conflict', 'The books changed since this was shown. Look at it again before deleting the wallet.');
    if (plan.closedMonths.length) {
      fail('period_locked', `This would change ${plan.closedMonths.join(', ')}, which ${plan.closedMonths.length === 1 ? 'is' : 'are'} closed. Reopen first, then delete the wallet.`);
    }
    const posted = await applyPlan(ctx, tx, plan, `${WALLET_DELETED}${target.name}`);
    const where = [ctx.companyId, target.sources];
    const own = `(select id from source_transactions where company_id = $1 and source_account_id = any($2::uuid[]))`;

    // what was proposed for it, or against its accounts, has nothing left to post to
    const dropped = await tx.query<{ source_transaction_id: string | null }>(
      `update proposals p set status = 'superseded', updated_at = now()
        where p.company_id = $1 and p.status = 'open'
          and (p.source_transaction_id in ${own}
               or exists (select 1 from source_transactions t where t.company_id = $1 and t.source_account_id = any($2::uuid[]) and strpos(p.payload::text, t.id::text) > 0)
               or exists (select 1 from unnest($3::text[]) as a(id) where strpos(p.payload::text, a.id) > 0))
        returning source_transaction_id`,
      [...where, [...target.ledgers, ...plan.undo.map((e) => e.id)]],
    );
    await tx.query(`update source_transactions set status = 'needs_review' where company_id = $1 and id = any($2::uuid[]) and status = 'proposed'`, [
      ctx.companyId,
      dropped.flatMap((p) => p.source_transaction_id ?? []),
    ]);
    await tx.query(`update proposals set source_transaction_id = null where company_id = $1 and source_transaction_id in ${own}`, where);
    await tx.query(
      `update source_transactions t set suggestion = null
        where t.company_id = $1 and t.source_account_id <> all($2::uuid[]) and t.suggestion->>'counterpartTransactionId' in (select id::text from ${own} o)`,
      where,
    );

    // a transaction between this wallet and one that stays is kept for the other, and booked again without this one
    const touched = await tx.query<{ id: string; shared: boolean }>(
      `with part as (
         select crypto_transaction_id as id, source_account_id as source from source_transactions where company_id = $1 and crypto_transaction_id is not null
         union select crypto_transaction_id, from_source_account_id from crypto_transfers where company_id = $1
         union select crypto_transaction_id, to_source_account_id from crypto_transfers where company_id = $1
         union select crypto_transaction_id, wallet_source_account_id from crypto_ledger_lines where company_id = $1
       )
       select id, bool_or(source <> all($2::uuid[])) as shared from part where source is not null group by id having bool_or(source = any($2::uuid[]))`,
      where,
    );
    const shared = touched.filter((t) => t.shared).map((t) => t.id);
    const keys = await tx.query<{ storage_key: string }>(`delete from files where company_id = $1 and transaction_id in ${own} returning storage_key`, where);
    await tx.query(`delete from source_transactions where company_id = $1 and source_account_id = any($2::uuid[])`, where);
    await tx.query(`delete from crypto_transactions where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, touched.filter((t) => !t.shared).map((t) => t.id)]);
    await tx.query(
      `update crypto_transfers set from_source_account_id = case when from_source_account_id = any($2::uuid[]) then null else from_source_account_id end,
                                   to_source_account_id = case when to_source_account_id = any($2::uuid[]) then null else to_source_account_id end
        where company_id = $1 and crypto_transaction_id = any($3::uuid[])`,
      [...where, shared],
    );
    await tx.query(
      `update crypto_ledger_lines set wallet_source_account_id = null
        where company_id = $1 and crypto_transaction_id = any($3::uuid[]) and wallet_source_account_id = any($2::uuid[])`,
      [...where, shared],
    );
    // also any whose entry was reversed only because it touched this wallet's ledger account
    const unbooked = await tx.query<{ id: string }>(
      `update crypto_transactions set entry_id = null, booked_version = null, updated_at = now()
        where company_id = $1 and (id = any($2::uuid[]) or entry_id = any($3::uuid[])) returning id`,
      [ctx.companyId, shared, plan.undo.map((e) => e.id)],
    );
    // an Awaken account somebody pointed at this wallet's ledger account goes back to each wallet's own
    await tx.query(
      `update crypto_ledger_accounts set target = case when classification = 'asset' then 'wallet' end, account_id = null, mapped_by = 'default', updated_at = now()
        where company_id = $1 and account_id = any($2::uuid[])`,
      [ctx.companyId, target.ledgers],
    );
    // its accounts go with it
    await tx.query(`delete from connections where company_id = $1 and id = $2`, [ctx.companyId, connectionId]);
    await tx.query(`update accounts set is_active = false where company_id = $1 and id = any($2::uuid[])`, [ctx.companyId, target.ledgers]);

    await audit(ctx, 'wallet.deleted', 'wallet', connectionId, {
      name: target.name, ledgerAccounts: target.ledgers, transactions: preview.transactions, reversals: preview.entries, files: preview.files,
    }, tx);
    await emit(tx, ctx.companyId, 'wallet.deleted', { name: target.name, actor: ctx.actor.label, channel: ctx.actor.channel });
    await bookCrypto({ ...ctx, db: tx }, unbooked.map((u) => u.id));
    return { deleted: preview, storageKeys: keys.map((k) => k.storage_key), posted };
  });
  for (const p of done.posted) ctx.onEntryPosted?.(p.id, p.type);
  return { deleted: done.deleted, storageKeys: done.storageKeys };
}
