import { createHash, randomUUID } from 'node:crypto';
import { audit, emit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { ledgerImpact, type LedgerImpact } from './impact';
import { closedThrough, monthName } from './periods';

/**
 * Putting the books back to how they were at an earlier moment.
 *
 * Nothing is deleted. What was posted since is reversed, what was reversed since is posted again, and each bank
 * transaction goes back to the entry or the review queue it had, all in one database transaction. A restore is
 * therefore a change like any other: the history shows it, and restoring to just before it undoes it.
 *
 * Bank activity that arrived after the moment stays as it is, with its categories and opening balances: it is
 * what the bank says happened, not a change someone made to the books. Rules, account names and settings are not
 * touched either. A closed month is never changed; the restore is refused until it is reopened.
 */

/** A moment, to the microsecond as the database wrote it. The books go back to everything strictly before it. */
export type RestorePoint = string;

export interface HistoryItem {
  key: string;
  kind: 'change' | 'import' | 'restore' | 'save_point';
  title: string;
  actorKind: string;
  actorLabel: string;
  channel: string;
  startedAt: string;
  endedAt: string;
  /** Entries posted and reversed in it; both zero for a save point. */
  posted: number;
  reversed: number;
  /** Restoring here puts the books back to just before it, or to the save point itself. Null when it is too old. */
  point: RestorePoint | null;
}

export interface BookHistory {
  /** The earliest moment the books can go back to. */
  since: string;
  items: HistoryItem[];
  /** Pass as `before` for older ones; null at the end. */
  next: string | null;
}

export interface RestoreTransactionChange {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  /** The category now and the one it goes back to; null when it is waiting for review. */
  from: string | null;
  to: string | null;
}

export interface RestorePreview extends LedgerImpact {
  point: RestorePoint;
  /** Hand this back to restore exactly what was previewed; it stops matching once the books change. */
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

export interface SavePoint {
  id: string;
  name: string;
  actorLabel: string;
  createdAt: string;
  point: RestorePoint;
}

const MICROS = (column: string) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const POINT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
/** Changes by one actor closer together than this are one step in the history. */
const STEP_GAP = '10 minutes';
const ROWS = 1000;

/** A signed-in person, or an agent connected over MCP that shows the preview first. Not a text message. */
function requireRestore(ctx: Ctx): void {
  if (ctx.actor.kind !== 'agent' || ctx.actor.channel !== 'mcp') requireHumanAdmin(ctx);
  requireRead(ctx);
  requirePost(ctx);
}

// ------------------------------------------------------------------ the history

/** What changed the books, newest first: each run of entries one actor posted, restores and save points. */
export async function bookHistory(ctx: Ctx, opts: { before?: string; limit?: number } = {}): Promise<BookHistory> {
  requireRead(ctx);
  if (opts.before && !POINT.test(opts.before)) fail('validation', 'before must be a time such as 2026-12-15T09:30:00Z.');
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const rows = await ctx.db.query<Record<string, any>>(
    `with posting as (
       -- one database transaction at a time: everything in it carries the same created_at
       select e.created_at, e.actor_kind, e.actor_label, e.channel, min(p.change_set) as change_set,
              count(*) filter (where reverses_entry_id is null)::int as posted,
              count(*) filter (where reverses_entry_id is not null)::int as reversed,
              case when bool_or(explanation like 'Restore · %') then 'restore'
                   when bool_or(explanation like 'QuickBooks · %') then 'import' else 'change' end as kind,
              min(entry_number) as first_number,
              (array_agg(e.memo order by entry_number) filter (where reverses_entry_id is null))[1] as memo
         from journal_entries e
         left join proposals p on p.company_id = e.company_id and p.resulting_entry_id = e.id
        where e.company_id = $1
        group by e.created_at, e.actor_kind, e.actor_label, e.channel
     ), sized as (
       -- A correction posts two entries. More than that at once was done as one thing, a change set or a schedule,
       -- and is its own step, so it can be taken back without what was done around it. An import is many batches.
       select *, kind = 'change' and posted + reversed > 2 as bulk from posting
     ), marked as (
       select *, case when bulk or lag(bulk) over w or lag(change_set) over w is distinct from change_set or lag(actor_label) over w is distinct from actor_label or lag(channel) over w is distinct from channel
                        or lag(kind) over w is distinct from kind or kind = 'restore'
                        or created_at - lag(created_at) over w > interval '${STEP_GAP}' then 1 else 0 end as starts
         from sized window w as (order by created_at, first_number)
     ), step as (
       select *, sum(starts) over (order by created_at, first_number) as n from marked
     ), item as (
       select 'step-' || min(first_number) as key, min(kind) as kind, min(change_set) as name, min(actor_kind) as actor_kind,
              min(actor_label) as actor_label, min(channel) as channel, min(created_at) as started, max(created_at) as ended,
              sum(posted)::int as posted, sum(reversed)::int as reversed,
              (array_agg(memo order by created_at, first_number))[1] as memo
         from step group by n
       union all
       select id::text, 'save_point', name, 'user', actor_label, 'web', created_at, created_at, 0, 0, null
         from save_points where company_id = $1
     )
     select i.*, ${MICROS('i.started')} as point, i.started > c.versions_since as can, ${MICROS('c.versions_since')} as since
       from item i join companies c on c.id = $1
      where $2::timestamptz is null or i.started < $2::timestamptz
      order by i.started desc, i.key desc limit $3`,
    [ctx.companyId, opts.before ?? null, limit + 1],
  );
  const [company] = await ctx.db.query<{ since: string }>(
    `select ${MICROS('versions_since')} as since from companies where id = $1`,
    [ctx.companyId],
  );
  const page = rows.slice(0, limit);
  return {
    since: company!.since,
    items: page.map((r) => ({
      key: r.key,
      kind: r.kind,
      title: titleOf(r),
      actorKind: r.actor_kind,
      actorLabel: r.actor_label,
      channel: r.channel,
      startedAt: new Date(r.started).toISOString(),
      endedAt: new Date(r.ended).toISOString(),
      posted: r.posted,
      reversed: r.reversed,
      point: r.can ? r.point : null,
    })),
    next: rows.length > limit ? page[page.length - 1]!.point : null,
  };
}

function titleOf(r: Record<string, any>): string {
  if (r.kind === 'save_point') return r.name;
  if (r.kind === 'restore') return 'Restored an earlier version';
  if (r.kind === 'import') return 'QuickBooks import';
  if (r.name) return `Change set: ${r.name}`;
  const n = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'entry' : 'entries'}`;
  // a correction is a reversal and the entry that replaces it, so as many of each is that many changes
  if (r.posted === 1 && r.reversed === 0) return r.memo || 'Posted an entry';
  if (r.posted > 0 && r.posted === r.reversed) return `Changed ${n(r.posted)}`;
  if (r.posted === 0) return `Reversed ${n(r.reversed)}`;
  return r.reversed ? `Posted ${n(r.posted)}, reversed ${r.reversed.toLocaleString('en-US')}` : `Posted ${n(r.posted)}`;
}

/** Name this moment, so it can be found again in the history. */
export async function createSavePoint(ctx: Ctx, name: string): Promise<SavePoint> {
  requirePost(ctx);
  const trimmed = name?.trim();
  if (!trimmed || trimmed.length > 120) fail('validation', 'Give the save point a name of up to 120 characters.');
  return ctx.db.tx(async (tx) => {
    const [row] = await tx.query<{ id: string; created_at: string; point: string }>(
      `insert into save_points (company_id, name, actor_label) values ($1, $2, $3)
       returning id, created_at, ${MICROS('created_at')} as point`,
      [ctx.companyId, trimmed, ctx.actor.label],
    );
    await audit(ctx, 'save_point.created', 'save_point', row!.id, { name: trimmed }, tx);
    return { id: row!.id, name: trimmed, actorLabel: ctx.actor.label, createdAt: new Date(row!.created_at).toISOString(), point: row!.point };
  });
}

// ------------------------------------------------------------------ working out the way back

interface PlannedEntry {
  id: string;
  number: number;
  sourceType: string;
  sourceId: string | null;
  memo: string;
  /** The date the reversal or the repost carries. */
  date: string;
}

interface TransactionTarget {
  id: string;
  status: string;
  /** The entry it pointed at then; the repost of it when that one has been reversed since. */
  entryId: string | null;
}

interface Plan {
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

async function checkPoint(ctx: Ctx, db: Db, point: string): Promise<void> {
  if (!POINT.test(point ?? '')) fail('validation', 'Choose a moment to go back to, such as 2026-12-15T09:30:00Z.');
  const [row] = await db
    .query<{ early: boolean; future: boolean; since: string }>(
      `select $2::timestamptz <= versions_since as early, $2::timestamptz > now() as future, ${MICROS('versions_since')} as since
         from companies where id = $1`,
      [ctx.companyId, point],
    )
    .catch(() => fail('validation', 'That is not a real date and time.'));
  if (!row) fail('not_found', 'Company not found.');
  if (row!.future) fail('validation', 'That moment has not happened yet.');
  if (row!.early) {
    fail('validation', `Ducat has kept versions of these books since ${row!.since.slice(0, 16).replace('T', ' ')} UTC, and cannot go back further.`);
  }
}

/** The latest recorded value of each object of one kind before the moment. */
const asOf = (kind: string) => `
  select distinct on (object_id) object_id, state from book_versions
   where company_id = $1 and kind = '${kind}' and at < $2::timestamptz
   order by object_id, at desc, id desc`;

async function planRestore(ctx: Ctx, db: Db, point: string): Promise<Plan> {
  const at = [ctx.companyId, point];
  // entries standing now that were not then, and the other way round
  const entries = await db.query<Record<string, any>>(
    `select e.id, e.entry_number, e.source_type, e.source_id, e.memo, e.entry_date::text as entry_date,
            r.entry_date::text as reversed_on, r.id is null as stands
       from journal_entries e
       left join journal_entries r on r.company_id = e.company_id and r.reverses_entry_id = e.id
      where e.company_id = $1 and e.reverses_entry_id is null and e.source_type <> 'opening'
        and (e.created_at < $2::timestamptz and (r.id is null or r.created_at >= $2::timestamptz)) <> (r.id is null)
      order by e.entry_number`,
    at,
  );
  const txns = await db.query<{ id: string; status: string; entry_id: string | null; then: { status: string; entry_id: string | null } | null }>(
    `select t.id, t.status, t.entry_id, v.state as then
       from source_transactions t left join (${asOf('transaction')}) v on v.object_id = t.id
      where t.company_id = $1`,
    at,
  );
  const schedules = await db.query<{ id: string; status: string; transaction_id: string; then: { status: string } | null }>(
    `select s.id, s.status, s.transaction_id, v.state as then
       from amortization_schedules s left join (${asOf('schedule')}) v on v.object_id = s.id
      where s.company_id = $1`,
    at,
  );
  const links = await db.query<{ transaction_id: string; now: Record<string, any> | null; then: Record<string, any> | null }>(
    `select coalesce(q.transaction_id, v.object_id) as transaction_id, to_jsonb(q) as now, v.state as then
       from (select * from quickbooks_links where company_id = $1) q
       full join (${asOf('link')}) v on v.object_id = q.transaction_id`,
    at,
  );
  const imports = await db.query<{ id: string; undone: boolean; then: { undone: boolean } | null }>(
    `select r.id, r.undone_at is not null as undone, v.state as then
       from quickbooks_runs r left join (${asOf('import')}) v on v.object_id = r.id
      where r.company_id = $1 and r.applied_at is not null`,
    at,
  );

  // an authorization that had not settled yet counts as not having arrived
  const arrived = new Set(txns.filter((t) => t.then && t.then.status !== 'pending').map((t) => t.id));
  const bookedBy = new Map<string, string[]>();
  for (const t of txns) if (t.entry_id) bookedBy.set(t.entry_id, [...(bookedBy.get(t.entry_id) ?? []), t.id]);
  const scheduleTxn = new Map(schedules.map((s) => [s.id, s.transaction_id]));
  const belongsToNewActivity = (e: Record<string, any>): boolean => {
    const owners =
      e.source_type === 'amortization' && scheduleTxn.has(e.source_id) ? [scheduleTxn.get(e.source_id)!] : (bookedBy.get(e.id) ?? []);
    return owners.length > 0 && owners.every((id) => !arrived.has(id));
  };

  const planned = (e: Record<string, any>, date: string): PlannedEntry => ({
    id: e.id,
    number: Number(e.entry_number),
    sourceType: e.source_type,
    sourceId: e.source_id,
    memo: e.memo,
    date,
  });
  let undo = entries.filter((e) => e.stands && !belongsToNewActivity(e)).map((e) => planned(e, e.entry_date));
  // Reposted on the date it was reversed on, not its own: a correction made in a later month cancelled it there,
  // so that is where putting it back belongs, and every month's balance comes out as it was.
  let redo = entries.filter((e) => !e.stands).map((e) => planned(e, e.reversed_on));

  // an identical entry already standing in its place needs neither, as after an undone import
  const same = new Map<string, string>();
  if (undo.length && redo.length) {
    const prints = await fingerprints(ctx, db, [...undo, ...redo]);
    const spare = new Map<string, PlannedEntry[]>();
    for (const e of undo) spare.set(prints.get(e.id)!, [...(spare.get(prints.get(e.id)!) ?? []), e]);
    for (const e of redo) {
      const twin = spare.get(prints.get(e.id)!)?.shift();
      if (twin) same.set(e.id, twin.id);
    }
    const twins = new Set(same.values());
    undo = undo.filter((e) => !twins.has(e.id));
    redo = redo.filter((e) => !same.has(e.id));
  }

  const undone = new Set(undo.map((e) => e.id));
  const reposted = new Set(redo.map((e) => e.id));
  const standsIn = (id: string) => same.get(id) ?? id;
  const transactions: TransactionTarget[] = [];
  let kept = 0;
  for (const t of txns) {
    if (!arrived.has(t.id)) {
      kept++;
      // the other side of a transfer that is being taken back
      if (t.entry_id && undone.has(t.entry_id)) transactions.push({ id: t.id, status: 'needs_review', entryId: null });
      continue;
    }
    if (t.status === 'pending') continue;
    if (t.then!.status === 'posted') {
      const entryId = standsIn(t.then!.entry_id!);
      if (t.entry_id !== entryId || reposted.has(entryId)) transactions.push({ id: t.id, status: 'posted', entryId });
      continue;
    }
    const status = t.then!.status === 'excluded' ? 'excluded' : 'needs_review';
    if (t.status === status || (status === 'needs_review' && t.status === 'proposed')) continue;
    transactions.push({ id: t.id, status, entryId: null });
  }

  const scheduleTargets = schedules.flatMap((s) => {
    const status = s.then ? s.then.status : arrived.has(s.transaction_id) ? 'undone' : s.status;
    return status === s.status ? [] : [{ id: s.id, status }];
  });
  const linkTargets = links.flatMap((l) => {
    if (!arrived.has(l.transaction_id)) return [];
    const row = l.then ? { ...l.then, entry_id: standsIn(l.then.entry_id) } : null;
    if (!row && !l.now) return [];
    if (row && l.now && !reposted.has(row.entry_id) && digest(Object.entries(row).sort()) === digest(Object.entries(l.now).sort())) return [];
    return [{ transactionId: l.transaction_id, row }];
  });
  const importTargets = imports.flatMap((r) => {
    const want = r.then ? r.then.undone : true;
    return want === r.undone ? [] : [{ id: r.id, undone: want }];
  });

  const through = await closedThrough(ctx, db);
  const closedMonths = through
    ? [...new Set([...undo, ...redo].filter((e) => e.date <= through).map((e) => e.date.slice(0, 7)))].sort().map((m) => monthName(`${m}-01`))
    : [];
  return {
    undo, redo, same, transactions, schedules: scheduleTargets, links: linkTargets, imports: importTargets, kept, closedMonths,
    revision: digest([
      point, undo.map((e) => e.id), redo.map((e) => e.id), [...same].sort(),
      transactions.map((t) => [t.id, t.status, t.entryId]).sort(), scheduleTargets, linkTargets, importTargets,
    ]),
  };
}

const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What makes two entries the same to a reader: the date, the memo, what it came from and every line. */
async function fingerprints(ctx: Ctx, db: Db, entries: PlannedEntry[]): Promise<Map<string, string>> {
  const lines = await db.query<{ entry_id: string; body: string }>(
    `select entry_id, string_agg(concat_ws('|', account_id, debit, credit, currency, coalesce(contact_id::text, '-'), coalesce(memo, '-'),
                                  array_to_string(tags, ','), coalesce(class_id::text, '-'), coalesce(department_id::text, '-')),
                                 E'\\n' order by account_id, debit, credit, memo, class_id, department_id) as body
       from entry_lines where company_id = $1 and entry_id = any($2::uuid[]) group by entry_id`,
    [ctx.companyId, entries.map((e) => e.id)],
  );
  const body = new Map(lines.map((l) => [l.entry_id, l.body]));
  return new Map(entries.map((e) => [e.id, digest([e.date, e.memo, e.sourceType, e.sourceId, body.get(e.id)])]));
}

// ------------------------------------------------------------------ the preview

/** What going back to a moment would change. Nothing is written. */
export async function previewRestore(ctx: Ctx, point: RestorePoint): Promise<RestorePreview> {
  requireRestore(ctx);
  await checkPoint(ctx, ctx.db, point);
  return describe(ctx, ctx.db, point, await planRestore(ctx, ctx.db, point));
}

async function describe(ctx: Ctx, db: Db, point: string, plan: Plan): Promise<RestorePreview> {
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
    point,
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

// ------------------------------------------------------------------ doing it

/**
 * Put the books back to a moment, all or nothing. `revision` comes from the preview, so what happens is what was
 * shown: if the books changed in between, nothing is posted and it has to be looked at again.
 *
 * Entries go in a statement at a time rather than through postEntryIn, which takes several round trips each and
 * would hold a restore of a thousand for minutes. The database still checks every one: balance, open month and
 * append-only.
 */
export async function restoreBooks(ctx: Ctx, point: RestorePoint, revision: string): Promise<RestorePreview> {
  requireRestore(ctx);
  const posted: { id: string; type: string }[] = [];
  const done = await ctx.db.tx(async (tx) => {
    await checkPoint(ctx, tx, point);
    // Transactions first, then the company, the order posting takes them in. Everything that posts waits here, so
    // the plan below is made on books that hold still.
    await tx.query(`select id from source_transactions where company_id = $1 order by id for update`, [ctx.companyId]);
    await tx.query(`select id from companies where id = $1 for update`, [ctx.companyId]);
    const plan = await planRestore(ctx, tx, point);
    if (plan.revision !== revision) fail('conflict', 'The books changed since this was previewed. Look at the preview again before restoring.');
    if (plan.closedMonths.length) {
      fail('period_locked', `This would change ${listed(plan.closedMonths)}, which ${plan.closedMonths.length === 1 ? 'is' : 'are'} closed. Reopen first, then restore.`);
    }
    const preview = await describe(ctx, tx, point, plan);
    if (preview.nothing) fail('conflict', 'The books are already as they were then.');

    const explanation = `Restore · Books as of ${point.slice(0, 16).replace('T', ' ')} UTC`;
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
    const detail = { point, reversals: preview.reversals, reposts: preview.reposts, transactions: preview.transactionsChanged, netIncomeChange: preview.netIncomeChange };
    await audit(ctx, 'books.restored', 'company', ctx.companyId, detail, tx);
    // one event for the whole restore: an entry.posted for each would be a thousand refreshes of every open screen
    await emit(tx, ctx.companyId, 'books.restored', { ...detail, actor: ctx.actor.label, channel: ctx.actor.channel });
    for (const r of rows) posted.push({ id: r.id, type: r.type });
    return preview;
  });
  for (const p of posted) ctx.onEntryPosted?.(p.id, p.type);
  return done;
}

const listed = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? '') : names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} other months` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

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
