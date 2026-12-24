import { audit, emit, listAudit, type AuditEvent } from './audit';
import { type Ctx, fail, FlorinError, requirePost, requireRead } from './ctx';
import { pgError, type Db } from './db';
import { assertDate } from './money';
import { assertOpenDates } from './periods';
import { assertTracking } from './tracking';

export type SourceType = 'manual' | 'bank' | 'import' | 'proposal' | 'reversal' | 'opening' | 'system' | 'amortization' | 'crypto';

export interface LineInput {
  accountId: string;
  /** Minor units. Exactly one of debit and credit is greater than zero. */
  debit?: number;
  credit?: number;
  contactId?: string | null;
  memo?: string | null;
  tags?: string[];
  /** A class and a department, for a company that keeps them. */
  classId?: string | null;
  departmentId?: string | null;
}

export interface EntryInput {
  date: string;
  memo?: string;
  lines: LineInput[];
  sourceType?: SourceType;
  sourceId?: string | null;
  reversesEntryId?: string | null;
  explanation?: string | null;
  idempotencyKey?: string | null;
}

export interface EntryLine {
  id: string;
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  contactId: string | null;
  contactName: string | null;
  memo: string | null;
  tags: string[];
  classId: string | null;
  className: string | null;
  departmentId: string | null;
  departmentName: string | null;
}

export interface Entry {
  id: string;
  entryNumber: number;
  date: string;
  memo: string;
  sourceType: SourceType;
  sourceId: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  actorKind: string;
  actorLabel: string;
  channel: string;
  explanation: string | null;
  createdAt: string;
  total: number;
  lines: EntryLine[];
}

/** Checks an entry the same way the database will, with messages a person or agent can act on. */
export function validateLines(lines: LineInput[]): { debit: number; credit: number } {
  if (!Array.isArray(lines) || lines.length < 2) {
    fail('validation', 'A journal entry needs at least two lines.');
  }
  let debit = 0;
  let credit = 0;
  lines.forEach((line, i) => {
    const d = line.debit ?? 0;
    const c = line.credit ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0) {
      fail('validation', `Line ${i + 1}: amounts must be whole, non-negative minor units.`);
    }
    if ((d > 0) === (c > 0)) {
      fail('validation', `Line ${i + 1}: set exactly one of debit or credit to an amount above zero.`);
    }
    debit += d;
    credit += c;
  });
  if (debit !== credit) {
    throw new FlorinError(
      'unbalanced',
      `Entry is out of balance: debits ${(debit / 100).toFixed(2)}, credits ${(credit / 100).toFixed(2)}.`,
    );
  }
  return { debit, credit };
}

/** Translate the database's own refusals into the same errors validateLines gives. */
function translate(err: unknown): never {
  if (err instanceof FlorinError) throw err;
  const e = pgError(err);
  if (e.constraint === 'period_locked' || /period containing .* is locked/.test(e.message)) {
    throw new FlorinError('period_locked', e.message.replace(/^.*the period/, 'The period'));
  }
  if (e.constraint === 'entry_balanced' || /out of balance/.test(e.message)) {
    throw new FlorinError('unbalanced', e.message);
  }
  if (e.constraint === 'entry_min_lines') throw new FlorinError('validation', e.message);
  if (e.code === '23503') throw new FlorinError('validation', 'An account or contact on this entry does not exist.');
  throw err;
}

/**
 * Post one balanced journal entry. This is the only way anything reaches the
 * ledger. It does not check ctx permissions beyond requirePost; callers that
 * post on behalf of a workflow (categorizing a bank transaction, approving a
 * proposal) call postEntryIn inside their own transaction.
 */
export async function postEntry(ctx: Ctx, input: EntryInput): Promise<Entry> {
  requirePost(ctx);
  try {
    const id = await ctx.db.tx((tx) => postEntryIn(ctx, tx, input));
    return await getEntry(ctx, id);
  } catch (err) {
    return translate(err);
  }
}

export async function postEntryIn(ctx: Ctx, tx: Db, input: EntryInput): Promise<string> {
  assertDate(input.date);
  // the database refuses it too; this says which month is closed and what to do instead
  await assertOpenDates(ctx, [input.date], tx);
  const totals = validateLines(input.lines);

  if (input.idempotencyKey) {
    const [existing] = await tx.query<{ id: string }>(
      `select id from journal_entries where company_id = $1 and idempotency_key = $2`,
      [ctx.companyId, input.idempotencyKey],
    );
    if (existing) return existing.id;
  }

  const accountIds = [...new Set(input.lines.map((l) => l.accountId))];
  const accounts = await tx.query<{ id: string; is_active: boolean; name: string }>(
    `select id, is_active, name from accounts where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, accountIds],
  );
  if (accounts.length !== accountIds.length) {
    const known = new Set(accounts.map((a) => a.id));
    const missing = accountIds.filter((id) => !known.has(id));
    fail('validation', `Unknown account id(s): ${missing.join(', ')}. Use list_accounts to find valid ids.`);
  }
  const inactive = accounts.find((a) => !a.is_active);
  if (inactive) fail('validation', `Account "${inactive.name}" is inactive.`);
  // a reversal carries the original's classes as they were, retired or not
  await assertTracking(ctx, tx, input.lines, { allowRetired: !!input.reversesEntryId });

  const [numbered] = await tx.query<{ n: number }>(
    `update companies set next_entry_number = next_entry_number + 1
      where id = $1 returning next_entry_number - 1 as n`,
    [ctx.companyId],
  );
  if (!numbered) fail('not_found', 'Company not found.');

  try {
    const [entry] = await tx.query<{ id: string }>(
      `insert into journal_entries
         (company_id, entry_number, entry_date, memo, source_type, source_id, reverses_entry_id,
          actor_kind, actor_id, actor_label, channel, explanation, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       returning id`,
      [
        ctx.companyId,
        numbered!.n,
        input.date,
        input.memo ?? '',
        input.sourceType ?? 'manual',
        input.sourceId ?? null,
        input.reversesEntryId ?? null,
        ctx.actor.kind,
        ctx.actor.id ?? null,
        ctx.actor.label,
        ctx.actor.channel,
        input.explanation ?? null,
        input.idempotencyKey ?? null,
      ],
    );
    const entryId = entry!.id;
    // one statement for every line: a line each cost a round trip to the database
    const params: unknown[] = [ctx.companyId, entryId];
    const rows = input.lines.map((line, i) => {
      const at = params.length;
      params.push(
        i + 1,
        line.accountId,
        line.debit ?? 0,
        line.credit ?? 0,
        line.contactId ?? null,
        line.memo ?? null,
        line.tags ?? [],
        line.classId ?? null,
        line.departmentId ?? null,
      );
      return `($1, $2, $${at + 1}, $${at + 2}, $${at + 3}, $${at + 4}, $${at + 5}, $${at + 6}, $${at + 7}::text[], $${at + 8}::uuid, $${at + 9}::uuid)`;
    });
    await tx.query(
      `insert into entry_lines (company_id, entry_id, line_no, account_id, debit, credit, contact_id, memo, tags, class_id, department_id)
       values ${rows.join(', ')}`,
      params,
    );
    await audit(
      ctx,
      input.reversesEntryId ? 'entry.reversed' : 'entry.posted',
      'entry',
      entryId,
      { entryNumber: numbered!.n, date: input.date, total: totals.debit, sourceType: input.sourceType ?? 'manual' },
      tx,
    );
    await emit(tx, ctx.companyId, 'entry.posted', {
      entryId,
      entryNumber: numbered!.n,
      date: input.date,
      memo: input.memo ?? '',
      total: totals.debit,
      actor: ctx.actor.label,
      channel: ctx.actor.channel,
    });
    ctx.onEntryPosted?.(entryId, input.sourceType ?? 'manual');
    return entryId;
  } catch (err) {
    return translate(err);
  }
}

/**
 * Refuse to undo a schedule's work piecemeal: the payment's own entry and the monthly entries move together,
 * through undoing the schedule. Called before a recategorize or a reversal.
 */
export async function assertNotAmortized(ctx: Pick<Ctx, 'companyId'>, db: Db, by: { transactionId?: string; entryId?: string }): Promise<void> {
  const [row] = await db.query<{ id: string }>(
    `select s.id from amortization_schedules s
       join source_transactions t on t.id = s.transaction_id
      where s.company_id = $1 and s.status = 'active'
        and (t.id = $2 or t.entry_id = $3
             or exists (select 1 from journal_entries j where j.id = $3 and j.source_type = 'amortization' and j.source_id = s.id))
      limit 1`,
    [ctx.companyId, by.transactionId ?? null, by.entryId ?? null],
  );
  if (row) {
    fail(
      'conflict',
      'This payment is spread over several months. Undo the amortization on its transaction first; that takes the monthly entries back out with it.',
    );
  }
}

/**
 * Post the mirror image of an entry. The original is left untouched.
 *
 * Every bank line the entry booked goes back to the review queue, unlinked: a line left posted on a reversed
 * entry is booked by nothing, and its account stops agreeing with the bank. Both sides of a transfer go back,
 * not only the one being corrected. A caller that books a line again (a recategorize) does so after this.
 */
export async function reverseEntryIn(
  ctx: Ctx,
  tx: Db,
  entryId: string,
  opts: { date?: string; memo?: string } = {},
): Promise<string> {
  const original = await getEntry({ ...ctx, db: tx }, entryId);
  await assertNotAmortized(ctx, tx, { entryId });
  if (original.reversedByEntryId) fail('conflict', `Entry #${original.entryNumber} has already been reversed.`);
  if (original.reversesEntryId) fail('validation', 'A reversing entry cannot itself be reversed; post a new entry.');
  await tx.query(
    `update source_transactions set status = 'needs_review', entry_id = null
      where company_id = $1 and entry_id = $2`,
    [ctx.companyId, original.id],
  );
  return postEntryIn(ctx, tx, {
    date: opts.date ?? original.date,
    memo: opts.memo ?? `Reversal of #${original.entryNumber}: ${original.memo}`.trim(),
    sourceType: 'reversal',
    sourceId: original.id,
    reversesEntryId: original.id,
    lines: original.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.credit,
      credit: l.debit,
      contactId: l.contactId,
      memo: l.memo,
      tags: l.tags,
      classId: l.classId,
      departmentId: l.departmentId,
    })),
  });
}

export async function reverseEntry(ctx: Ctx, entryId: string, opts: { date?: string; memo?: string } = {}): Promise<Entry> {
  requirePost(ctx);
  try {
    const id = await ctx.db.tx(async (tx) => {
      // a bank transaction whose entry was reversed goes back to the review queue
      return reverseEntryIn(ctx, tx, entryId, opts);
    });
    return await getEntry(ctx, id);
  } catch (err) {
    return translate(err);
  }
}

const ENTRY_SELECT = `
  select e.*, r.id as reversed_by_entry_id
    from journal_entries e
    left join journal_entries r on r.reverses_entry_id = e.id`;

async function loadLines(db: Db, companyId: string, entryIds: string[]): Promise<Map<string, EntryLine[]>> {
  const byEntry = new Map<string, EntryLine[]>();
  if (entryIds.length === 0) return byEntry;
  const rows = await db.query<Record<string, any>>(
    `select l.*, a.code as account_code, a.name as account_name, c.id as contact_id, c.name as contact_name,
            tc.name as class_name, td.name as department_name
       from entry_lines l
       join accounts a on a.id = l.account_id
       left join contacts c0 on c0.id = l.contact_id
       left join contacts c on c.id = coalesce(c0.merged_into, c0.id)
       left join tracking_categories tc on tc.id = l.class_id
       left join tracking_categories td on td.id = l.department_id
      where l.company_id = $1 and l.entry_id = any($2::uuid[])
      order by l.entry_id, l.line_no`,
    [companyId, entryIds],
  );
  for (const r of rows) {
    const list = byEntry.get(r.entry_id) ?? [];
    list.push({
      id: r.id,
      lineNo: r.line_no,
      accountId: r.account_id,
      accountCode: r.account_code,
      accountName: r.account_name,
      debit: r.debit,
      credit: r.credit,
      contactId: r.contact_id,
      contactName: r.contact_name,
      memo: r.memo,
      tags: r.tags ?? [],
      classId: r.class_id ?? null,
      className: r.class_name ?? null,
      departmentId: r.department_id ?? null,
      departmentName: r.department_name ?? null,
    });
    byEntry.set(r.entry_id, list);
  }
  return byEntry;
}

function toEntry(r: Record<string, any>, lines: EntryLine[]): Entry {
  return {
    id: r.id,
    entryNumber: r.entry_number,
    date: r.entry_date,
    memo: r.memo,
    sourceType: r.source_type,
    sourceId: r.source_id,
    reversesEntryId: r.reverses_entry_id,
    reversedByEntryId: r.reversed_by_entry_id ?? null,
    actorKind: r.actor_kind,
    actorLabel: r.actor_label,
    channel: r.channel,
    explanation: r.explanation,
    createdAt: new Date(r.created_at).toISOString(),
    total: lines.reduce((sum, l) => sum + l.debit, 0),
    lines,
  };
}

export async function getEntries(ctx: Ctx, ids: string[]): Promise<Entry[]> {
  requireRead(ctx);
  if (!ids.length) return [];
  const entries = await ctx.db.query<Record<string, any>>(
    `${ENTRY_SELECT} where e.company_id = $1 and e.id = any($2::uuid[])`, [ctx.companyId, ids],
  );
  const lines = await loadLines(ctx.db, ctx.companyId, ids);
  return entries.map((e) => toEntry(e, lines.get(e.id) ?? []));
}

export async function getEntry(ctx: Ctx, id: string): Promise<Entry> {
  requireRead(ctx);
  const [row] = await ctx.db.query<Record<string, any>>(`${ENTRY_SELECT} where e.company_id = $1 and e.id = $2`, [
    ctx.companyId,
    id,
  ]);
  if (!row) fail('not_found', `No journal entry ${id} in this company.`);
  const lines = await loadLines(ctx.db, ctx.companyId, [id]);
  return toEntry(row!, lines.get(id) ?? []);
}

export async function getEntryHistory(ctx: Ctx, id: string): Promise<AuditEvent[]> {
  return listAudit(ctx, { objectType: 'entry', objectId: id });
}

export interface EntrySearch {
  from?: string;
  to?: string;
  accountId?: string;
  contactId?: string;
  text?: string;
  tag?: string;
  actorKind?: string;
  sourceType?: SourceType;
  limit?: number;
  offset?: number;
}

export async function searchEntries(ctx: Ctx, f: EntrySearch = {}): Promise<{ entries: Entry[]; total: number }> {
  requireRead(ctx);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const where = `
     e.company_id = $1
     and ($2::date is null or e.entry_date >= $2::date)
     and ($3::date is null or e.entry_date <= $3::date)
     and ($4::text is null or e.memo ilike '%' || $4 || '%' or e.explanation ilike '%' || $4 || '%'
          or exists (select 1 from entry_lines l2 where l2.entry_id = e.id and l2.memo ilike '%' || $4 || '%'))
     and ($5::text is null or e.actor_kind = $5)
     and ($6::text is null or e.source_type = $6)
     and ($7::uuid is null or exists (select 1 from entry_lines l3 where l3.entry_id = e.id and l3.account_id = $7::uuid))
     and ($8::uuid is null or exists (select 1 from entry_lines l4 where l4.entry_id = e.id
            and l4.contact_id in (select k.id from contacts k where k.id = $8::uuid or k.merged_into = $8::uuid)))
     and ($9::text is null or exists (select 1 from entry_lines l5 where l5.entry_id = e.id and $9 = any(l5.tags)))`;
  const params = [
    ctx.companyId,
    f.from ?? null,
    f.to ?? null,
    f.text?.trim() || null,
    f.actorKind ?? null,
    f.sourceType ?? null,
    f.accountId ?? null,
    f.contactId ?? null,
    f.tag ?? null,
  ];
  const [count] = await ctx.db.query<{ n: number }>(`select count(*) as n from journal_entries e where ${where}`, params);
  const rows = await ctx.db.query<Record<string, any>>(
    `${ENTRY_SELECT} where ${where} order by e.entry_date desc, e.entry_number desc limit $10 offset $11`,
    [...params, limit, f.offset ?? 0],
  );
  const lines = await loadLines(
    ctx.db,
    ctx.companyId,
    rows.map((r) => r.id),
  );
  return { entries: rows.map((r) => toEntry(r, lines.get(r.id) ?? [])), total: count?.n ?? 0 };
}

/** Find or create a customer or vendor by name. A name merged into another vendor finds the vendor kept. */
export async function ensureContact(db: Db, companyId: string, name: string, kind = 'vendor'): Promise<string> {
  const trimmed = name.trim();
  const find = async () => {
    const [existing] = await db.query<{ id: string }>(
      `select coalesce(merged_into, id) as id from contacts where company_id = $1 and lower(name) = lower($2)`,
      [companyId, trimmed],
    );
    return existing?.id;
  };
  const found = await find();
  if (found) return found;
  const [row] = await db.query<{ id: string }>(
    `insert into contacts (company_id, name, kind) values ($1, $2, $3) on conflict do nothing returning id`,
    [companyId, trimmed, kind],
  );
  if (row) return row.id;
  return (await find())!;
}

export async function listContacts(ctx: Ctx): Promise<{ id: string; name: string; kind: string; entryCount: number }[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select c.id, c.name, c.kind, count(distinct l.entry_id) as entry_count
       from contacts c
       left join contacts m on m.company_id = c.company_id and (m.id = c.id or m.merged_into = c.id)
       left join entry_lines l on l.company_id = c.company_id and l.contact_id = m.id
      where c.company_id = $1 and c.merged_into is null group by c.id order by c.name`,
    [ctx.companyId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, entryCount: r.entry_count }));
}
