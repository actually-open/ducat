import { audit, emit } from './audit';
import { type Ctx, fail } from './ctx';
import type { Db } from './db';
import { closedThrough, monthName } from './periods';
import { relinkCryptoIn } from './crypto-ledger';
import { applyPlan, type BooksChange, describe, digest, entriesOfDeletedWallets, MICROS, type Plan, type PlannedEntry, POINT, requireRewind, type TransactionTarget } from './rewind';

/**
 * Putting the books back to how they were at an earlier moment.
 *
 * Nothing is deleted. What was posted since is reversed, what was reversed since is posted again, and each bank
 * transaction goes back to the entry or the review queue it had, all in one database transaction. A restore is
 * therefore a change like any other: the history shows it, and restoring to just before it undoes it.
 *
 * Bank activity that arrived after the moment stays as it is, with its categories and opening balances: it is
 * what the bank says happened, not a change someone made to the books. Rules, account names and settings are not
 * touched either. A wallet deleted since stays deleted, with its entries reversed. A closed month is never changed; the restore is refused until it is reopened.
 */

/** A moment, to the microsecond as the database wrote it. The books go back to everything strictly before it. */
export type RestorePoint = string;

export interface RestorePreview extends BooksChange {
  point: RestorePoint;
}


// ------------------------------------------------------------------ working out the way back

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
  const walletGone = await entriesOfDeletedWallets(ctx, db, entries.filter((e) => !e.stands).map((e) => e.id));
  let redo = entries.filter((e) => !e.stands && !walletGone.has(e.id)).map((e) => planned(e, e.reversed_on));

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
    if (t.then!.status === 'posted' && walletGone.has(t.then!.entry_id!)) {
      // it was matched to a wallet that is gone: what it has been booked to since is taken back, and it waits for review
      if (t.entry_id && undone.has(t.entry_id)) transactions.push({ id: t.id, status: 'needs_review', entryId: null });
      continue;
    }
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
    const row = l.then && !walletGone.has(l.then.entry_id) ? { ...l.then, entry_id: standsIn(l.then.entry_id) } : null;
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
  requireRewind(ctx);
  await checkPoint(ctx, ctx.db, point);
  return { point, ...(await describe(ctx, ctx.db, await planRestore(ctx, ctx.db, point))) };
}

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
  requireRewind(ctx);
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
    const preview = { point, ...(await describe(ctx, tx, plan)) };
    if (preview.nothing) fail('conflict', 'The books are already as they were then.');

    posted.push(...(await applyPlan(ctx, tx, plan, `Restore · Books as of ${point.slice(0, 16).replace('T', ' ')} UTC`)));
    await relinkCryptoIn(ctx, tx, [...plan.undo, ...plan.redo].map((e) => e.id));
    const detail = { point, reversals: preview.reversals, reposts: preview.reposts, transactions: preview.transactionsChanged, netIncomeChange: preview.netIncomeChange };
    await audit(ctx, 'books.restored', 'company', ctx.companyId, detail, tx);
    // one event for the whole restore: an entry.posted for each would be a thousand refreshes of every open screen
    await emit(tx, ctx.companyId, 'books.restored', { ...detail, actor: ctx.actor.label, channel: ctx.actor.channel });
    return preview;
  });
  for (const p of posted) ctx.onEntryPosted?.(p.id, p.type);
  return done;
}

const listed = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? '') : names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} other months` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
