import { audit, emit } from './audit';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { firstOpenDay, monthName } from './periods';
import type { RestorePoint } from './restore';
import { relinkCryptoIn } from './crypto-ledger';
import { applyPlan, type BooksChange, describe, digest, entriesOfDeletedWallets, MICROS, type Plan, type PlannedEntry, POINT, requireRewind, type TransactionTarget, WALLET_DELETED } from './rewind';

/**
 * What changed the books, and taking any one change back.
 *
 * Undoing a change reverses the entries it posted and posts again the ones it reversed, and leaves everything done
 * since alone. It is worked out from the ledger itself, which keeps every entry and what each one reversed, so it
 * works for changes made before versions were kept. A change that was changed again since has nothing of its own
 * left to take back; the later one has to be undone first.
 */

export interface HistoryItem {
  key: string;
  kind: 'change' | 'import' | 'restore' | 'undo' | 'save_point';
  title: string;
  actorKind: string;
  actorLabel: string;
  channel: string;
  startedAt: string;
  endedAt: string;
  /** Entries posted and reversed in it; both zero for a save point. */
  posted: number;
  reversed: number;
  /** The separate changes in it, and how many of them can still be taken back on their own. */
  changes: number;
  undoable: number;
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

export interface SavePoint {
  id: string;
  name: string;
  actorLabel: string;
  createdAt: string;
  point: RestorePoint;
}

/** Changes by one actor closer together than this are one step in the history. */
const STEP_GAP = '10 minutes';

/** Every step of the history with the entries in it: one row of "step" for each database transaction that posted. */
const STEPS = `with posting as (
       -- one database transaction at a time: everything in it carries the same created_at
       select e.created_at, e.actor_kind, e.actor_label, e.channel, min(p.change_set) as change_set,
              count(*) filter (where reverses_entry_id is null)::int as posted,
              count(*) filter (where reverses_entry_id is not null)::int as reversed,
              case when bool_or(explanation like 'Restore · %') then 'restore'
                   when bool_or(explanation like 'Undo · %') then 'undo'
                   when bool_or(explanation like 'QuickBooks · %') then 'import' else 'change' end as kind,
              min(regexp_replace(substr(explanation, 8), ' · Restores entry #\\d+$', '')) filter (where explanation like 'Undo · %') as undone,
              min(explanation) filter (where explanation like '${WALLET_DELETED}%') as deleted,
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
                        or lag(kind) over w is distinct from kind or kind in ('restore', 'undo')
                        or deleted is not null or lag(deleted) over w is not null
                        or created_at - lag(created_at) over w > interval '${STEP_GAP}' then 1 else 0 end as starts
         from sized window w as (order by created_at, first_number)
     ), step as (
       select *, sum(starts) over (order by created_at, first_number) as n from marked
     )`;

/** What changed the books, newest first: each run of entries one actor posted, restores and save points. */
export async function bookHistory(ctx: Ctx, opts: { before?: string; limit?: number } = {}): Promise<BookHistory> {
  requireRead(ctx);
  if (opts.before && !POINT.test(opts.before)) fail('validation', 'before must be a time such as 2026-12-15T09:30:00Z.');
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const rows = await ctx.db.query<Record<string, any>>(
    `${STEPS}, item as (
       select 'step-' || min(first_number) as key, min(kind) as kind, coalesce(min(undone), min(deleted), min(change_set)) as name, min(actor_kind) as actor_kind,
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
  const steps = await loadSteps(ctx, ctx.db, page.filter((r) => r.kind !== 'save_point').map((r) => r.key));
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
      changes: steps.get(r.key)?.length ?? 0,
      undoable: steps.get(r.key)?.filter((u) => !u.blocked).length ?? 0,
      point: r.can ? r.point : null,
    })),
    next: rows.length > limit ? page[page.length - 1]!.point : null,
  };
}

/** Undoing an undo does the change again, so it says so rather than stacking up. */
const undoneTitle = (of: string): string => (of.startsWith('Undid: ') ? `Redid: ${of.slice(7)}` : `Undid: ${of.replace(/^Redid: /, '')}`);

function titleOf(r: Record<string, any>): string {
  if (r.kind === 'save_point') return r.name;
  if (r.kind === 'restore') return 'Restored an earlier version';
  if (r.kind === 'undo') return undoneTitle(r.name);
  if (r.kind === 'import') return 'QuickBooks import';
  if (r.name?.startsWith(WALLET_DELETED)) return `Deleted ${r.name.slice(WALLET_DELETED.length)}`;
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

// ------------------------------------------------------------------ undoing one change

/** One thing a step did: to a bank transaction, the two sides of a transfer, or a journal entry of its own. */
export interface HistoryChange {
  /** Pass to undo only this one. */
  id: string;
  transactionId: string | null;
  entryId: string;
  date: string;
  description: string;
  amount: number;
  /** What it was booked to before and after; null when it was waiting for review, or was not there. */
  from: string | null;
  to: string | null;
  /** Why it cannot be undone on its own, or null. */
  blocked: string | null;
}

export interface UndoPreview extends BooksChange {
  key: string;
  title: string;
  /** Changes taken back, and the ones left as they are because they cannot be. */
  changes: number;
  skipped: { reason: string; count: number }[];
  /** The month corrections to closed months are dated in, when there are any. */
  postedIn: string | null;
}

interface StepEntry {
  id: string;
  number: number;
  date: string;
  memo: string;
  sourceType: string;
  sourceId: string | null;
  reverses: string | null;
  /** The entry that reversed it, if any. */
  reversedBy: string | null;
  reversedWhy: string | null;
}

interface Txn {
  id: string;
  status: string;
  entry_id: string | null;
  date: string;
  description: string;
  amount: number;
  ledger: string;
}

interface Unit {
  id: string;
  /** What it posted that stood when it was done, and what it reversed. */
  created: StepEntry[];
  removed: { entry: StepEntry; on: string }[];
  /** The entries standing now for what it posted: the same ones, or the copies a later undo or restore put back. */
  now: StepEntry[];
  transactions: Txn[];
  targets: TransactionTarget[];
  schedules: { id: string; status: string }[];
  blocked: string | null;
}

const ENTRY = `e.id, e.entry_number as number, e.entry_date::text as date, e.memo, e.source_type as "sourceType", e.source_id as "sourceId",
       e.reverses_entry_id as reverses, r.id as "reversedBy", r.explanation as "reversedWhy"`;
const ENTRY_FROM = `journal_entries e left join journal_entries r on r.company_id = e.company_id and r.reverses_entry_id = e.id`;
const toEntry = (r: StepEntry): StepEntry => ({ ...r, number: Number(r.number) });

/** The changes in each of these steps, and whether each can be taken back as the books stand. */
async function loadSteps(ctx: Ctx, db: Db, keys: string[]): Promise<Map<string, Unit[]>> {
  if (!keys.length) return new Map();
  const rows = await db.query<StepEntry & { key: string }>(
    `${STEPS}, keyed as (select *, 'step-' || min(first_number) over (partition by n) as key from step)
     select k.key, ${ENTRY}
       from keyed k join ${ENTRY_FROM} on true
      where k.key = any($2::text[]) and e.company_id = $1 and e.created_at = k.created_at and e.actor_kind = k.actor_kind
        and e.actor_label = k.actor_label and e.channel = k.channel
      order by e.entry_number`,
    [ctx.companyId, keys],
  );
  const entries = new Map(rows.map((r) => [r.id, toEntry(r)]));
  const missing = [...new Set(rows.flatMap((r) => (r.reverses && !entries.has(r.reverses) ? [r.reverses] : [])))];
  // an undo or a restore posts a copy that names the entry it brings back
  const copies = await db.query<StepEntry & { of: string }>(
    `select ${ENTRY}, substring(e.explanation from 'Restores entry #(\\d+)$') as of
       from ${ENTRY_FROM} where e.company_id = $1 and e.explanation like '%Restores entry #%' order by e.entry_number`,
    [ctx.companyId],
  );
  const originals = await db.query<StepEntry>(`select ${ENTRY} from ${ENTRY_FROM} where e.company_id = $1 and e.id = any($2::uuid[])`, [ctx.companyId, missing]);
  for (const r of [...originals, ...copies]) entries.set(r.id, toEntry(r));
  const copiesOf = new Map<number, StepEntry[]>();
  for (const c of copies) if (c.of) copiesOf.set(Number(c.of), [toEntry(c), ...(copiesOf.get(Number(c.of)) ?? [])]);
  /** The entry that stands for this one now: itself, or the latest copy of it. */
  const standing = (e: StepEntry): StepEntry | null => {
    if (!e.reversedBy) return e;
    for (const c of copiesOf.get(e.number) ?? []) {
      const s = c.number > e.number ? standing(c) : null;
      if (s) return s;
    }
    return null;
  };

  const all = [...entries.values()];
  const walletGone = await entriesOfDeletedWallets(ctx, db, all.map((e) => e.id));
  const bookings = await db.query<{ id: string; entry_id: string }>(
    `select id, entry_id from source_transactions where company_id = $1 and entry_id = any($2::uuid[])
     union select object_id, (state->>'entry_id')::uuid from book_versions
            where company_id = $1 and kind = 'transaction' and (state->>'entry_id')::uuid = any($2::uuid[])`,
    [ctx.companyId, all.map((e) => e.id)],
  );
  const bookedBy = new Map<string, Set<string>>();
  for (const b of bookings) bookedBy.set(b.entry_id, (bookedBy.get(b.entry_id) ?? new Set()).add(b.id));
  const schedules = new Map(
    (
      await db.query<{ id: string; status: string; transaction_id: string }>(
        `select id, status, transaction_id from amortization_schedules where company_id = $1`,
        [ctx.companyId],
      )
    ).map((s) => [s.id, s]),
  );
  /** The bank transactions an entry books. */
  const booked = (e: StepEntry): string[] =>
    e.sourceType === 'bank' ? [...new Set([...(e.sourceId ? [e.sourceId] : []), ...(bookedBy.get(e.id) ?? [])])] : [];
  const ownerOf = (e: StepEntry): string[] => {
    const schedule = e.sourceType === 'amortization' && e.sourceId ? schedules.get(e.sourceId) : undefined;
    if (schedule) return [schedule.transaction_id];
    const ids = booked(e);
    return ids.length ? ids : [e.id];
  };
  const txnIds = [...new Set(all.flatMap((e) => ownerOf(e)))];
  const txns = new Map(
    (
      await db.query<Txn>(
        `select t.id, t.status, t.entry_id, t.posted_date::text as date, coalesce(nullif(t.merchant_name, ''), t.description) as description,
                t.amount, sa.ledger_account_id as ledger
           from source_transactions t join source_accounts sa on sa.id = t.source_account_id
          where t.company_id = $1 and t.id = any($2::uuid[])`,
        [ctx.companyId, txnIds],
      )
    ).map((t) => [t.id, { ...t, amount: Number(t.amount) }]),
  );

  const steps = new Map<string, Unit[]>();
  for (const key of keys) {
    const own = rows.filter((r) => r.key === key);
    const ids = new Set(own.map((r) => r.id));
    const reversals = own.filter((r) => r.reverses);
    const reversedHere = new Set(reversals.map((r) => r.reverses!));
    const created = own.filter((r) => !r.reverses && !reversedHere.has(r.id)).map((r) => entries.get(r.id)!);
    const removed = reversals.filter((r) => !ids.has(r.reverses!)).map((r) => ({ entry: entries.get(r.reverses!)!, on: r.date }));

    // what touched the same bank transaction, or either side of a transfer, is one change
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      const up = parent.get(id);
      if (up === undefined || up === id) return id;
      const top = find(up);
      parent.set(id, top);
      return top;
    };
    for (const e of [...created, ...removed.map((r) => r.entry)]) {
      const [first, ...others] = ownerOf(e).map(find);
      for (const o of others) parent.set(o, first!);
    }
    const units = new Map<string, Unit>();
    const unitOf = (e: StepEntry): Unit => {
      const id = find(ownerOf(e)[0]!);
      const unit = units.get(id) ?? { id, created: [], removed: [], now: [], transactions: [], targets: [], schedules: [], blocked: null };
      units.set(id, unit);
      return unit;
    };
    for (const e of created) unitOf(e).created.push(e);
    for (const r of removed) unitOf(r.entry).removed.push(r);
    for (const unit of units.values()) judge(unit);
    steps.set(key, [...units.values()]);
  }
  await findFarSides(ctx, db, [...steps.values()].flat(), txns);
  return steps;

  /** Work out what taking a change back leaves each transaction at, or why it cannot be. */
  function judge(unit: Unit): void {
    const entriesIn = [...unit.created, ...unit.removed.map((r) => r.entry)];
    unit.transactions = [...new Set(entriesIn.flatMap(ownerOf))].flatMap((id) => txns.get(id) ?? []);
    if (entriesIn.some((e) => e.sourceType === 'opening')) {
      unit.blocked = 'Opening balances come from the bank';
      return;
    }
    if (entriesIn.some((e) => walletGone.has(e.id))) {
      unit.blocked = 'Its wallet was deleted';
      return;
    }
    for (const e of unit.created) {
      const s = standing(e);
      if (s) unit.now.push(s);
    }
    const gone = unit.created.length - unit.now.length;
    const back = unit.removed.filter((r) => standing(r.entry)).length;
    if (gone || (!unit.created.length && back)) {
      const undone = unit.created.every((e) => !e.reversedBy || /^(Undo|Restore) /.test(e.reversedWhy ?? '')) && (gone === unit.created.length);
      unit.blocked = undone ? 'Already undone' : 'Changed again since';
      return;
    }
    // a copy knows both sides of a transfer when the first one only names the side it was paid from
    const known = new Set(unit.transactions.map((t) => t.id));
    for (const id of unit.now.flatMap(ownerOf)) if (!known.has(id) && txns.has(id)) unit.transactions.push(txns.get(id)!);
    const now = new Set(unit.now.map((e) => e.id));
    const schedulesOf = (es: StepEntry[]) => new Set(es.flatMap((e) => (e.sourceType === 'amortization' && e.sourceId ? [e.sourceId] : [])));
    for (const id of schedulesOf(unit.created)) unit.schedules.push({ id, status: 'undone' });
    for (const id of schedulesOf(unit.removed.map((r) => r.entry))) unit.schedules.push({ id, status: 'active' });
    const taken = new Set(unit.schedules.filter((s) => s.status === 'undone').map((s) => s.id));
    for (const t of unit.transactions) {
      const free = !t.entry_id && (t.status === 'needs_review' || t.status === 'proposed');
      const spread = [...schedules.values()].some((s) => s.transaction_id === t.id && s.status === 'active' && !taken.has(s.id));
      if ((!free && !(t.entry_id && now.has(t.entry_id))) || spread) {
        unit.blocked = 'Changed again since';
        return;
      }
      const before = unit.removed.find((r) => booked(r.entry).includes(t.id));
      if (before) unit.targets.push({ id: t.id, status: 'posted', entryId: before.entry.id });
      else if (t.entry_id) unit.targets.push({ id: t.id, status: 'needs_review', entryId: null });
    }
  }
}

/**
 * A transfer that was taken apart names only the side that was paid from. Posting it again has to book both, so the
 * other side is looked for: the one unbooked transaction of the opposite amount in the other account.
 */
async function findFarSides(ctx: Ctx, db: Db, units: Unit[], txns: Map<string, Txn>): Promise<void> {
  const open = units.flatMap((unit) =>
    unit.blocked
      ? []
      : unit.removed
          .filter((r) => r.entry.sourceType === 'bank' && r.entry.memo.startsWith('Transfer from ') && unit.targets.filter((t) => t.entryId === r.entry.id).length === 1)
          .map((r) => ({ unit, entry: r.entry, near: txns.get(unit.targets.find((t) => t.entryId === r.entry.id)!.id)! })),
  );
  if (!open.length) return;
  const found = await db.query<{ entry_id: string; ids: string[] }>(
    `select w.entry_id, array_agg(t.id) as ids
       from unnest($2::uuid[], $3::uuid[], $4::bigint[]) as w(entry_id, ledger, amount)
       join journal_entries e on e.company_id = $1 and e.id = w.entry_id
       join entry_lines l on l.company_id = $1 and l.entry_id = w.entry_id and l.account_id <> w.ledger
       join source_accounts sa on sa.ledger_account_id = l.account_id
       join source_transactions t on t.company_id = $1 and t.source_account_id = sa.id and t.amount = -w.amount and t.entry_id is null
            and t.status in ('needs_review', 'proposed') and t.posted_date between e.entry_date - 10 and e.entry_date
      group by w.entry_id`,
    [ctx.companyId, open.map((o) => o.entry.id), open.map((o) => o.near.ledger), open.map((o) => o.near.amount)],
  );
  const far = new Map(found.map((f) => [f.entry_id, f.ids]));
  for (const { unit, entry } of open) {
    const ids = far.get(entry.id) ?? [];
    if (ids.length === 1) unit.targets.push({ id: ids[0]!, status: 'posted', entryId: entry.id });
    else unit.blocked = 'The other side of this transfer was changed since; match the two again instead';
  }
}

async function stepOf(ctx: Ctx, db: Db, key: string, only?: string[]): Promise<{ title: string; kind: string; units: Unit[]; whole: boolean }> {
  const [row] = /^step-\d+$/.test(key ?? '')
    ? await db.query<Record<string, any>>(
        `${STEPS}, keyed as (select *, 'step-' || min(first_number) over (partition by n) as key from step)
         select min(kind) as kind, coalesce(min(undone), min(deleted), min(change_set)) as name, sum(posted)::int as posted, sum(reversed)::int as reversed,
                (array_agg(memo order by created_at, first_number))[1] as memo
           from keyed where key = $2 having count(*) > 0`,
        [ctx.companyId, key],
      )
    : [];
  if (!row) fail('not_found', 'No such change in the history.');
  const all = (await loadSteps(ctx, db, [key])).get(key)!;
  if (!only?.length) return { title: titleOf(row!), kind: row!.kind, units: all, whole: true };
  const units = all.filter((u) => only.includes(u.id));
  if (units.length !== new Set(only).size) fail('not_found', 'That change is not part of this step of the history.');
  const name = units.length === 1 ? nameOf(units[0]!) : `${units.length} changes of ${titleOf(row!)}`;
  // Chosen one by one, even when that is all of them, it is not the whole step: what it did without posting stays.
  return { title: units.length === all.length && all.length > 1 ? titleOf(row!) : name, kind: row!.kind, units, whole: false };
}

const nameOf = (u: Unit): string =>
  (u.transactions[0]?.description || u.created[0]?.memo || u.removed[0]?.entry.memo || 'an entry').replace(/\s+/g, ' ').slice(0, 80);

/** The separate changes in one step of the history, the largest first. */
export async function historyChanges(ctx: Ctx, key: string, limit = 300): Promise<HistoryChange[]> {
  requireRead(ctx);
  const { units } = await stepOf(ctx, ctx.db, key);
  const bank = (u: Unit) => new Set(u.transactions.map((t) => t.ledger));
  const ids = units.flatMap((u) => [...u.created, ...u.removed.map((r) => r.entry)].filter((e) => e.sourceType !== 'amortization').map((e) => e.id));
  const lines = await ctx.db.query<{ entry_id: string; account_id: string; name: string; debit: number }>(
    `select l.entry_id, l.account_id, a.name, l.debit from entry_lines l join accounts a on a.id = l.account_id
      where l.company_id = $1 and l.entry_id = any($2::uuid[]) order by l.line_no`,
    [ctx.companyId, ids],
  );
  const byEntry = new Map<string, typeof lines>();
  for (const l of lines) byEntry.set(l.entry_id, [...(byEntry.get(l.entry_id) ?? []), l]);
  const said = (u: Unit, entries: StepEntry[]): string | null => {
    const months = entries.filter((e) => e.sourceType === 'amortization').length;
    if (months) return `Spread over ${months} months`;
    if (entries.some((e) => e.memo.startsWith('Transfer from '))) return 'Transfer';
    const own = bank(u);
    const names = entries.flatMap((e) => (byEntry.get(e.id) ?? []).filter((l) => !own.has(l.account_id)).map((l) => l.name));
    return [...new Set(names)].join(', ') || null;
  };
  return units
    .map((u): HistoryChange => {
      const entry = u.created[0] ?? u.removed[0]!.entry;
      const total = (byEntry.get(entry.id) ?? []).reduce((sum, l) => sum + Number(l.debit), 0);
      return {
        id: u.id, transactionId: u.transactions[0]?.id ?? null, entryId: entry.id,
        date: u.transactions[0]?.date ?? entry.date, description: nameOf(u), amount: u.transactions[0]?.amount ?? total,
        from: said(u, u.removed.map((r) => r.entry)), to: said(u, u.created), blocked: u.blocked,
      };
    })
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

interface UndoPlan {
  plan: Plan;
  title: string;
  changes: number;
  skipped: UndoPreview['skipped'];
  postedIn: string | null;
}

async function planUndo(ctx: Ctx, db: Db, key: string, only?: string[]): Promise<UndoPlan> {
  const { title, kind, units, whole } = await stepOf(ctx, db, key, only);
  const able = units.filter((u) => !u.blocked);
  const skipped = new Map<string, number>();
  for (const u of units) if (u.blocked) skipped.set(u.blocked, (skipped.get(u.blocked) ?? 0) + 1);

  // A closed month stays as it was closed: what would change it is dated in the first open one, like any correction.
  const open = await firstOpenDay(ctx, db);
  let forward = false;
  const dated = (date: string): string => {
    if (!open || date >= open) return date;
    forward = true;
    return open;
  };
  const planned = (e: StepEntry, date: string): PlannedEntry => ({ id: e.id, number: e.number, sourceType: e.sourceType, sourceId: e.sourceId, memo: e.memo, date: dated(date) });
  const undo = able.flatMap((u) => u.now.map((e) => planned(e, e.date)));
  const redo = able.flatMap((u) => u.removed.map((r) => planned(r.entry, r.on)));
  const { links, imports } = await planLinks(ctx, db, { kind, units, able, whole });
  const transactions = able.flatMap((u) => u.targets);
  if (['restore', 'undo'].includes(kind) && whole) {
    // a restore, or undoing one, also changes what is excluded from the books, which posts nothing
    transactions.push(
      ...(await db.query<TransactionTarget>(
        `select t.id, b.state->>'status' as status, null as "entryId"
           from journal_entries e
           join book_versions v on v.company_id = e.company_id and v.kind = 'transaction' and v.at = e.created_at
           join source_transactions t on t.company_id = e.company_id and t.id = v.object_id and t.status = v.state->>'status' and t.entry_id is null
           join lateral (select state from book_versions p where p.company_id = e.company_id and p.kind = 'transaction'
                          and p.object_id = v.object_id and p.at < v.at order by p.at desc, p.id desc limit 1) b on true
          where e.company_id = $1 and e.id = $2 and b.state->>'entry_id' is null and 'excluded' in (b.state->>'status', t.status)
            and b.state->>'status' in ('excluded', 'needs_review') and b.state->>'status' <> t.status
          order by t.id`,
        [ctx.companyId, await anEntryOf(ctx, db, key)],
      )),
    );
  }
  const schedules = able.flatMap((u) => u.schedules);
  return {
    plan: {
      undo, redo, same: new Map(), transactions, schedules, links, imports, kept: 0, closedMonths: [],
      revision: digest([key, [...(only ?? [])].sort(), undo.map((e) => [e.id, e.date]), redo.map((e) => [e.id, e.date]), transactions, schedules, links, imports]),
    },
    title,
    changes: able.length,
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    postedIn: forward ? monthName(`${open!.slice(0, 7)}-01`) : null,
  };
}

/** The first entry a step posted: all of a restore is written at the same moment. */
const anEntryOf = async (ctx: Ctx, db: Db, key: string): Promise<string | null> =>
  (await db.query<{ id: string }>(`select id from journal_entries where company_id = $1 and entry_number = $2`, [ctx.companyId, Number(key.slice(5))]))[0]?.id ?? null;

/** What the QuickBooks links and imports a change made go back to, so a payment taken back can be matched again. */
async function planLinks(
  ctx: Ctx, db: Db, step: { kind: string; units: Unit[]; able: Unit[]; whole: boolean },
): Promise<Pick<Plan, 'links' | 'imports'>> {
  const able = new Set(step.able.flatMap((u) => u.transactions.map((t) => t.id)));
  const removed = new Set(step.able.flatMap((u) => u.removed.map((r) => r.entry.id)));
  const current = new Map(
    (await db.query<Record<string, any>>(`select to_jsonb(q) as row from quickbooks_links q where company_id = $1`, [ctx.companyId])).map((q) => [q.row.transaction_id as string, q.row as Record<string, any>]),
  );
  const links = new Map<string, Record<string, any> | null>();
  let imports: Plan['imports'] = [];
  const posted = step.units.flatMap((u) => u.created.map((e) => e.id));
  if (step.kind === 'import') {
    // the batches that posted these entries, and with the whole import the ones that only linked
    const runs = await db.query<{ id: string; receipt: { changes: Record<string, any>[] } }>(
      `with own as (select r.id, r.receipt->>'scan' as scan from quickbooks_runs r
                     where r.company_id = $1 and r.undone_at is null
                       and r.applied_at in (select created_at from journal_entries where company_id = $1 and id = any($2::uuid[])))
       select r.id, r.receipt from quickbooks_runs r
        where r.company_id = $1 and r.undone_at is null and r.receipt is not null
          and (r.id in (select id from own) or ($3 and r.receipt->>'scan' in (select scan from own)
               and not jsonb_path_exists(r.receipt, '$.changes[*] ? (@.posted == true)')))`,
      [ctx.companyId, posted, step.whole],
    );
    for (const run of runs) {
      for (const c of run.receipt.changes) {
        if (current.get(c.transactionId)?.run_id !== run.id || !(step.whole || able.has(c.transactionId))) continue;
        const prior = c.prior && (c.prior.entryId === c.entryId || removed.has(c.prior.entryId)) ? c.prior : null;
        links.set(c.transactionId, prior && {
          company_id: ctx.companyId, source_key: prior.sourceKey, transaction_id: prior.transactionId, run_id: prior.runId,
          entry_id: prior.entryId, payee_id: prior.payeeId, fingerprint: prior.fingerprint,
        });
      }
    }
    if (step.whole) imports = runs.map((r) => ({ id: r.id, undone: true }));
  } else {
    // anything else that moved links: an import undone, a restore, an undo. What they were is in the versions.
    const changed = await db.query<{ kind: string; id: string; before: any; after: any }>(
      `with at as (select distinct e.created_at from journal_entries e
                    where e.company_id = $1 and (e.id = any($2::uuid[]) or e.reverses_entry_id = any($3::uuid[])) and e.created_at > (select versions_since from companies where id = $1)),
            moved as (select kind, object_id, min(at) as first, max(at) as last from book_versions
                       where company_id = $1 and kind in ('link', 'import') and at in (select created_at from at) group by 1, 2)
       select m.kind, m.object_id as id,
              (select state from book_versions v where v.company_id = $1 and v.kind = m.kind and v.object_id = m.object_id and v.at < m.first order by v.at desc, v.id desc limit 1) as before,
              (select state from book_versions v where v.company_id = $1 and v.kind = m.kind and v.object_id = m.object_id and v.at = m.last order by v.id desc limit 1) as after
         from moved m`,
      [ctx.companyId, posted, step.units.flatMap((u) => u.removed.map((r) => r.entry.id))],
    );
    const stuck = new Set(step.units.filter((u) => u.blocked).flatMap((u) => u.transactions.map((t) => t.id)));
    const undone = new Map(
      (await db.query<{ id: string; undone: boolean }>(`select id, undone_at is not null as undone from quickbooks_runs where company_id = $1 and applied_at is not null`, [ctx.companyId])).map((r) => [r.id, r.undone]),
    );
    const same = (a: unknown, b: unknown) => digest(a ? Object.entries(a).sort() : null) === digest(b ? Object.entries(b).sort() : null);
    for (const c of changed) {
      if (c.kind === 'import') {
        if (step.whole && c.after && undone.get(c.id) === c.after.undone && c.before?.undone !== c.after.undone) imports.push({ id: c.id, undone: c.before ? c.before.undone : true });
      } else if ((able.has(c.id) || (step.whole && !stuck.has(c.id))) && same(current.get(c.id), c.after) && !same(c.before, c.after)) {
        links.set(c.id, c.before ?? null);
      }
    }
  }
  // a link to an entry that is posted again moves on to the new one
  for (const id of able) {
    const row = current.get(id);
    if (row && !links.has(id) && removed.has(row.entry_id)) links.set(id, row);
  }
  return { links: [...links].map(([transactionId, row]) => ({ transactionId, row })).sort((a, b) => a.transactionId.localeCompare(b.transactionId)), imports: imports.sort((a, b) => a.id.localeCompare(b.id)) };
}

const preview = async (ctx: Ctx, db: Db, key: string, p: UndoPlan): Promise<UndoPreview> => ({
  key, title: p.title, changes: p.changes, skipped: p.skipped, postedIn: p.postedIn, ...(await describe(ctx, db, p.plan)),
});

/** What undoing one step of the history would change, or with `only` some of the changes in it. Nothing is written. */
export async function previewUndo(ctx: Ctx, key: string, only?: string[]): Promise<UndoPreview> {
  requireRewind(ctx);
  return preview(ctx, ctx.db, key, await planUndo(ctx, ctx.db, key, only));
}

/** Undo it, exactly as previewed or not at all. What was done since stays, and the undo can be undone. */
export async function undoChange(ctx: Ctx, key: string, revision: string, only?: string[]): Promise<UndoPreview> {
  requireRewind(ctx);
  let posted: { id: string; type: string }[] = [];
  const done = await ctx.db.tx(async (tx) => {
    // the same order restoring takes them in: everything that posts waits here
    await tx.query(`select id from source_transactions where company_id = $1 order by id for update`, [ctx.companyId]);
    await tx.query(`select id from companies where id = $1 for update`, [ctx.companyId]);
    const p = await planUndo(ctx, tx, key, only);
    if (p.plan.revision !== revision) fail('conflict', 'The books changed since this was previewed. Look at the preview again before undoing.');
    if (!p.changes) fail('conflict', `There is nothing left to undo here. ${p.skipped.map((s) => s.reason).join('. ')}.`);
    const result = await preview(ctx, tx, key, p);
    posted = await applyPlan(ctx, tx, p.plan, `Undo · ${p.title}`);
    await relinkCryptoIn(ctx, tx, [...p.plan.undo, ...p.plan.redo].map((e) => e.id));
    const detail = { key, title: p.title, changes: p.changes, reversals: result.reversals, reposts: result.reposts, netIncomeChange: result.netIncomeChange };
    await audit(ctx, 'change.undone', 'company', ctx.companyId, detail, tx);
    await emit(tx, ctx.companyId, 'books.restored', { ...detail, actor: ctx.actor.label, channel: ctx.actor.channel });
    return result;
  });
  for (const e of posted) ctx.onEntryPosted?.(e.id, e.type);
  return done;
}
