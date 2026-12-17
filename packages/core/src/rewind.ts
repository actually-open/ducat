import { createHash, randomUUID } from 'node:crypto';
import { type Ctx, requireHumanAdmin, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { ledgerImpact, type LedgerImpact } from './impact';

/**
 * Carrying out a change to what is already posted, all at once: entries to reverse, entries to post again, and
 * what points at them. Restoring the books to a moment and undoing one change both work out a plan and hand it here.
 */

export interface RestoreTransactionChange {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  /** The category now and the one it goes back to; null when it is waiting for review. */
  from: string | null;
  to: string | null;
}

/** What a plan would do, shown before it is carried out. */
export interface BooksChange extends LedgerImpact {
  /** Hand this back to do exactly what was previewed; it stops matching once the books change. */
  revision: string;
  nothing: boolean;
  reversals: number;
  reposts: number;
  transactionsChanged: number;
  backToReview: number;
  /** Bank transactions that arrived since and are left alone. */
  keptTransactions: number;
  /** The largest changed transactions, up to 100. */
  transactions: RestoreTransactionChange[];
  /** Closed months it would change. While there are any it cannot be applied. */
  closedMonths: string[];
}

export const MICROS = (column: string) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const POINT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const ROWS = 1000;

/** A signed-in person, or an agent connected over MCP that shows the preview first. Not a text message. */
export function requireRewind(ctx: Ctx): void {
  if (ctx.actor.kind !== 'agent' || ctx.actor.channel !== 'mcp') requireHumanAdmin(ctx);
  requireRead(ctx);
  requirePost(ctx);
}

export interface PlannedEntry {
  id: string;
  number: number;
  sourceType: string;
  sourceId: string | null;
  memo: string;
  /** The date the reversal or the repost carries. */
  date: string;
}

export interface TransactionTarget {
  id: string;
  status: string;
  /** The entry it pointed at then; the repost of it when that one has been reversed since. */
  entryId: string | null;
}

export interface Plan {
  undo: PlannedEntry[];
  redo: PlannedEntry[];
  /** An entry that stood then, and the identical one standing now that takes its place. */
  same: Map<string, string>;
  transactions: TransactionTarget[];
  schedules: { id: string; status: string }[];
  links: { transactionId: string; row: Record<string, any> | null }[];
  imports: { id: string; undone: boolean }[];
  kept: number;
  closedMonths: string[];
  revision: string;
}

/** How the reversals of a deleted wallet's entries say why (see delete-wallet.ts). */
export const WALLET_DELETED = 'Deleted wallet · ';

/**
 * Which of these entries belonged to a crypto wallet that has been deleted: reversed with it, or on its ledger
 * account. Its transactions are gone, so posting one again would book a wallet that is no longer there, and twice
 * over if it has been added again.
 */
export async function entriesOfDeletedWallets(ctx: Ctx, db: Db, entryIds: string[]): Promise<Set<string>> {
  if (!entryIds.length) return new Set();
  const rows = await db.query<{ id: string }>(
    `with retired as (
       select a.value::uuid as id from audit_events d cross join lateral jsonb_array_elements_text(d.detail->'ledgerAccounts') as a(value)
        where d.company_id = $1 and d.object_type = 'wallet' and d.action = 'wallet.deleted'
     )
     select l.entry_id as id from entry_lines l where l.company_id = $1 and l.entry_id = any($2::uuid[]) and l.account_id in (select id from retired)
     union
     select r.reverses_entry_id from journal_entries r
      where r.company_id = $1 and r.reverses_entry_id = any($2::uuid[]) and r.explanation like '${WALLET_DELETED}%'`,
    [ctx.companyId, entryIds],
  );
  return new Set(rows.map((r) => r.id));
}

export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What carrying a plan out would do to the books, for a person to read first. */
export async function describe(ctx: Ctx, db: Db, plan: Plan): Promise<BooksChange> {
  const accounts = await db.query<Record<string, any>>(
    `select a.id, a.code, a.name, a.type, a.subtype,
            sum((l.debit - l.credit) * case when l.entry_id = any($2::uuid[]) then -1 else 1 end) as net
       from entry_lines l join accounts a on a.company_id = l.company_id and a.id = l.account_id
      where l.company_id = $1 and (l.entry_id = any($2::uuid[]) or l.entry_id = any($3::uuid[]))
      group by a.id having sum((l.debit - l.credit) * case when l.entry_id = any($2::uuid[]) then -1 else 1 end) <> 0
      order by a.code`,
    [ctx.companyId, plan.undo.map((e) => e.id), plan.redo.map((e) => e.id)],
  );
  const sample = plan.transactions.length
    ? await db.query<Record<string, any>>(
        `select t.id, t.posted_date::text as date, coalesce(nullif(t.merchant_name, ''), t.description) as description, t.amount,
                ${categoryOf('t.entry_id')} as now, ${categoryOf('w.entry_id')} as then
           from unnest($2::uuid[], $3::uuid[]) as w(id, entry_id)
           join source_transactions t on t.company_id = $1 and t.id = w.id
           join source_accounts sa on sa.id = t.source_account_id
          order by abs(t.amount) desc, t.id limit 100`,
        [ctx.companyId, plan.transactions.map((t) => t.id), plan.transactions.map((t) => t.entryId)],
      )
    : [];
  return {
    revision: plan.revision,
    nothing: !plan.undo.length && !plan.redo.length && !plan.transactions.length && !plan.schedules.length,
    reversals: plan.undo.length,
    reposts: plan.redo.length,
    transactionsChanged: plan.transactions.length,
    backToReview: plan.transactions.filter((t) => t.status === 'needs_review').length,
    keptTransactions: plan.kept,
    ...ledgerImpact(accounts as Parameters<typeof ledgerImpact>[0]),
    transactions: sample.map((t) => ({
      transactionId: t.id, date: t.date, description: t.description, amount: Number(t.amount), from: t.now ?? null, to: t.then ?? null,
    })),
    closedMonths: plan.closedMonths,
  };
}

const categoryOf = (entry: string) => `(select string_agg(distinct a.name, ', ') from entry_lines l join accounts a on a.id = l.account_id
                   where l.entry_id = ${entry} and l.account_id <> sa.ledger_account_id)`;


/**
 * Reverse, post again and point everything where the plan says. The caller holds the locks and has checked that the
 * plan is the one that was previewed. Gives back the entries posted.
 */
export async function applyPlan(ctx: Ctx, tx: Db, plan: Plan, explanation: string): Promise<{ id: string; type: string }[]> {
  const rows = [
    ...plan.undo.map((e) => ({
      id: randomUUID(), of: e.id, flip: true, date: e.date, memo: `Reversal of #${e.number}: ${e.memo}`.trim(), type: 'reversal', source: e.id, reverses: e.id, explanation,
    })),
    ...plan.redo.map((e) => ({
      id: randomUUID(), of: e.id, flip: false, date: e.date, memo: e.memo, type: e.sourceType, source: e.sourceId, reverses: null,
      explanation: `${explanation} · Restores entry #${e.number}`,
    })),
  ];
  await insertEntries(ctx, tx, rows);
  const repostOf = new Map(rows.filter((r) => !r.flip).map((r) => [r.of, r.id]));
  const current = (id: string | null) => (id ? (repostOf.get(id) ?? id) : null);

  // marked as looked at, so the assistant does not set about redoing what was just taken back
  await tx.query(
    `update source_transactions t
        set status = w.status, entry_id = w.entry_id, categorized_at = coalesce(t.categorized_at, now()), heal_checked_at = now()
       from unnest($2::uuid[], $3::text[], $4::uuid[]) as w(id, status, entry_id)
      where t.company_id = $1 and t.id = w.id`,
    [ctx.companyId, plan.transactions.map((t) => t.id), plan.transactions.map((t) => t.status), plan.transactions.map((t) => current(t.entryId))],
  );
  await tx.query(
    `update proposals set status = 'superseded', updated_at = now()
      where company_id = $1 and status = 'open' and source_transaction_id = any($2::uuid[])`,
    [ctx.companyId, plan.transactions.map((t) => t.id)],
  );
  // undone ones first: a payment has one active schedule at a time
  for (const status of ['undone', 'active']) {
    await tx.query(
      `update amortization_schedules set status = $3, undone_at = case when $3 = 'undone' then now() end
        where company_id = $1 and id = any($2::uuid[])`,
      [ctx.companyId, plan.schedules.filter((s) => s.status === status).map((s) => s.id), status],
    );
  }
  if (plan.links.length) {
    await tx.query(`delete from quickbooks_links where company_id = $1 and transaction_id = any($2::uuid[])`, [
      ctx.companyId,
      plan.links.map((l) => l.transactionId),
    ]);
    const back = plan.links.flatMap((l) => (l.row ? [{ ...l.row, entry_id: current(l.row.entry_id) }] : []));
    await tx.query(
      `insert into quickbooks_links select * from jsonb_populate_recordset(null::quickbooks_links, $1::jsonb) on conflict do nothing`,
      [JSON.stringify(back)],
    );
  }
  for (const undone of [true, false]) {
    await tx.query(
      `update quickbooks_runs set undone_at = case when $3::boolean then now() end where company_id = $1 and id = any($2::uuid[])`,
      [ctx.companyId, plan.imports.filter((r) => r.undone === undone).map((r) => r.id), undone],
    );
  }
  return rows.map((r) => ({ id: r.id, type: r.type }));
}

interface NewRow {
  id: string;
  /** The entry whose lines it carries, swapped when flip is set. */
  of: string;
  flip: boolean;
  date: string;
  memo: string;
  type: string;
  source: string | null;
  reverses: string | null;
  explanation: string;
}

async function insertEntries(ctx: Ctx, tx: Db, rows: NewRow[]): Promise<void> {
  if (!rows.length) return;
  const [numbered] = await tx.query<{ n: number }>(
    `update companies set next_entry_number = next_entry_number + $2 where id = $1 returning next_entry_number - $2 as n`,
    [ctx.companyId, rows.length],
  );
  const first = Number(numbered!.n);
  for (let at = 0; at < rows.length; at += ROWS) {
    const chunk = rows.slice(at, at + ROWS).map((r, i) => ({ ...r, number: first + at + i }));
    const body = JSON.stringify(chunk);
    const shape = `jsonb_to_recordset($2::jsonb) as r(id uuid, "of" uuid, flip boolean, number bigint, date date, memo text, type text, source uuid, reverses uuid, explanation text)`;
    await tx.query(
      `insert into journal_entries (id, company_id, entry_number, entry_date, memo, source_type, source_id, reverses_entry_id,
                                    actor_kind, actor_id, actor_label, channel, explanation)
       select r.id, $1, r.number, r.date, r.memo, r.type, r.source, r.reverses, $3, $4, $5, $6, r.explanation from ${shape} order by r.number`,
      [ctx.companyId, body, ctx.actor.kind, ctx.actor.id ?? null, ctx.actor.label, ctx.actor.channel],
    );
    await tx.query(
      `insert into entry_lines (company_id, entry_id, line_no, account_id, debit, credit, currency, contact_id, memo, tags, class_id, department_id)
       select l.company_id, r.id, l.line_no, l.account_id, case when r.flip then l.credit else l.debit end,
              case when r.flip then l.debit else l.credit end, l.currency, l.contact_id, l.memo, l.tags, l.class_id, l.department_id
         from ${shape} join entry_lines l on l.company_id = $1 and l.entry_id = r."of"`,
      [ctx.companyId, body],
    );
    await tx.query(
      `insert into audit_events (company_id, actor_kind, actor_id, actor_label, channel, action, object_type, object_id, detail)
       select $1, $3, $4, $5, $6, case when r.reverses is null then 'entry.posted' else 'entry.reversed' end, 'entry', r.id::text,
              jsonb_build_object('entryNumber', r.number, 'date', r.date, 'sourceType', r.type, 'restore', true)
         from ${shape}`,
      [ctx.companyId, body, ctx.actor.kind, ctx.actor.id ?? null, ctx.actor.label, ctx.actor.channel],
    );
  }
}
