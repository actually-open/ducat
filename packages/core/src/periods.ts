import { audit, emit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requireRead } from './ctx';
import type { Db } from './db';
import { addMonths, assertDate, endOfMonth, isoDate, startOfMonth } from './money';
import { reconcileGaps } from './reconciliations';

export type PeriodStatus = 'open' | 'locked';

export interface Period {
  /** YYYY-MM */
  month: string;
  start: string;
  end: string;
  /** locked is shown as Closed: nothing dated in it changes. */
  status: PeriodStatus;
  lockedAt: string | null;
  entryCount: number;
  /** Why it was closed with steps left undone, when someone said. */
  closeNote: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "November 2026" for any date in it. */
export const monthName = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
/** "November 30, 2026" */
export const longDate = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}`;

/**
 * How far the books are final: the last day of the last closed month, or null when nothing is closed.
 * Closed months run without gaps from the start of the books, so this one date says it all.
 */
export async function closedThrough(ctx: Pick<Ctx, 'db' | 'companyId'>, db: Db = ctx.db): Promise<string | null> {
  const [r] = await db.query<{ d: string | null }>(
    `select max(end_date)::text as d from periods where company_id = $1 and status = 'locked'`,
    [ctx.companyId],
  );
  return r?.d ?? null;
}

/** The first day a change may be dated on: the day after the close, or null when nothing is closed. */
export async function firstOpenDay(ctx: Pick<Ctx, 'db' | 'companyId'>, db: Db = ctx.db): Promise<string | null> {
  const through = await closedThrough(ctx, db);
  return through ? addDays(through, 1) : null;
}

/**
 * Refuse a change dated in a closed month, whoever asks: the assistant, a key or a person. The message says
 * what to do instead, so the assistant can tell the person rather than try again.
 */
export async function assertOpenDates(ctx: Pick<Ctx, 'db' | 'companyId'>, dates: (string | null | undefined)[], db: Db = ctx.db): Promise<void> {
  const wanted = dates.filter((d): d is string => !!d);
  if (wanted.length === 0) return;
  const through = await closedThrough(ctx, db);
  if (!through) return;
  const closed = wanted.filter((d) => d <= through).sort()[0];
  if (closed) {
    fail(
      'period_locked',
      `${monthName(closed)} is closed: the books are final through ${longDate(through)}, so nothing dated then can change. ` +
        `A person can correct it in ${monthName(addDays(through, 1))} instead (post_on), or reopen the month.`,
    );
  }
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Every month from the first entry to today, with its close status. */
export async function listPeriods(ctx: Ctx): Promise<Period[]> {
  requireRead(ctx);
  // three independent reads at once
  const [[range], stored, counts] = await Promise.all([
    ctx.db.query<{ first: string | null }>(
      `select least((select min(entry_date) from journal_entries where company_id = $1),
                    (select min(posted_date) from source_transactions where company_id = $1))::text as first`,
      [ctx.companyId],
    ),
    ctx.db.query<Record<string, any>>(`select *, start_date::text as start_text from periods where company_id = $1`, [ctx.companyId]),
    ctx.db.query<{ month: string; n: number }>(
      `select to_char(entry_date, 'YYYY-MM') as month, count(*) as n
         from journal_entries where company_id = $1 group by month`,
      [ctx.companyId],
    ),
  ]);
  const byStart = new Map(stored.map((p) => [String(p.start_text), p]));
  const countBy = new Map(counts.map((c) => [c.month, Number(c.n)]));
  const today = isoDate();
  const firstStored = stored.map((p) => String(p.start_text)).sort()[0];
  const first = [range?.first, firstStored, today].filter((d): d is string => !!d).sort()[0]!;
  const periods: Period[] = [];
  for (let m = startOfMonth(first); m <= today; m = addMonths(m, 1)) {
    const p = byStart.get(m);
    periods.push({
      month: m.slice(0, 7),
      start: m,
      end: endOfMonth(m),
      status: p?.status === 'locked' ? 'locked' : 'open',
      lockedAt: p?.locked_at ? new Date(p.locked_at).toISOString() : null,
      entryCount: countBy.get(m.slice(0, 7)) ?? 0,
      closeNote: p?.close_note ?? null,
      reopenedAt: p?.reopened_at ? new Date(p.reopened_at).toISOString() : null,
      reopenReason: p?.reopen_reason ?? null,
    });
  }
  return periods.reverse();
}

/**
 * Proposals that would change something dated on or before $2. Kept as one piece of SQL so the close
 * checklist counts exactly what closing withdraws.
 */
const DATED_THROUGH = `(
  exists (select 1 from source_transactions t
           where t.company_id = p.company_id and t.id = p.source_transaction_id
             and coalesce((p.payload->>'postOn')::date, t.posted_date) <= $2::date)
  or (p.kind = 'journal_entry' and (p.payload->>'date')::date <= $2::date)
  or (p.kind = 'transfer' and exists (
        select 1 from source_transactions t
         where t.company_id = p.company_id and t.id in ((case when p.payload->>'transactionIdA' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (p.payload->>'transactionIdA')::uuid end), (case when p.payload->>'transactionIdB' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (p.payload->>'transactionIdB')::uuid end))
           and t.posted_date <= $2::date))
  or (p.kind = 'reverse' and coalesce((p.payload->>'date')::date,
        (select e.entry_date from journal_entries e where e.company_id = p.company_id and e.id = (case when p.payload->>'entryId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (p.payload->>'entryId')::uuid end))) <= $2::date)
)`;

/**
 * Close the books through the end of a month: it and every open month before it become final. Proposals
 * that would change them can never be approved now, so they are withdrawn with the reason. Signed-in
 * admins only; the assistant and API keys can never close.
 */
export async function closeThrough(ctx: Ctx, month: string, opts: { note?: string | null } = {}): Promise<Period[]> {
  requireHumanAdmin(ctx);
  if (!/^\d{4}-\d{2}$/.test(month)) fail('validation', 'month must be in YYYY-MM form.');
  const start = assertDate(`${month}-01`, 'month');
  const end = endOfMonth(start);
  if (end >= isoDate()) fail('validation', `${monthName(start)} has not ended yet, so it cannot be closed.`);
  const through = await closedThrough(ctx);
  if (through && end <= through) fail('conflict', `${monthName(start)} is already closed.`);
  const [running] = await ctx.db.query(
    `select 1 from fix_runs where company_id = $1 and status = 'running' and started_at > now() - interval '30 minutes'`,
    [ctx.companyId],
  );
  if (running) fail('conflict', 'The books are being fixed right now. Close once that finishes.');
  const [range] = await ctx.db.query<{ first: string | null }>(
    `select least((select min(entry_date) from journal_entries where company_id = $1),
                  (select min(posted_date) from source_transactions where company_id = $1))::text as first`,
    [ctx.companyId],
  );
  let from = through ? addMonths(startOfMonth(through), 1) : startOfMonth(range?.first ?? start);
  if (from > start) from = start;
  const note = opts.note?.trim().slice(0, 500) || null;
  const label = from === start ? monthName(start) : `${monthName(from)} to ${monthName(start)}`;

  const withdrawn = await ctx.db.tx(async (tx) => {
    // Serialize period changes with the final eligibility check for a QuickBooks import.
    await tx.query('select id from companies where id=$1 for update', [ctx.companyId]);
    for (let m = from; m <= start; m = addMonths(m, 1)) {
      await tx.query(
        `insert into periods (company_id, start_date, end_date, status, locked_at, locked_by, close_note)
         values ($1, $2, $3, 'locked', now(), $4, $5)
         on conflict (company_id, start_date)
         do update set status = 'locked', locked_at = now(), locked_by = excluded.locked_by, close_note = excluded.close_note`,
        [ctx.companyId, m, endOfMonth(m), ctx.userId ?? null, m === start ? note : null],
      );
    }
    const rows = await tx.query<{ id: string; kind: string; source_transaction_id: string | null }>(
      `update proposals p
          set status = 'withdrawn', updated_at = now(), reviewed_by = $3, reviewed_at = now(), review_note = $4
        where p.company_id = $1 and p.status = 'open' and ${DATED_THROUGH}
        returning p.id, p.kind, p.source_transaction_id`,
      [ctx.companyId, end, ctx.actor.label, `${label} was closed.`],
    );
    const waiting = rows.filter((r) => r.kind === 'categorize' && r.source_transaction_id).map((r) => r.source_transaction_id!);
    if (waiting.length) {
      await tx.query(
        `update source_transactions set status = 'needs_review' where company_id = $1 and id = any($2::uuid[]) and status = 'proposed'`,
        [ctx.companyId, waiting],
      );
    }
    return rows.length;
  });
  await audit(ctx, 'period.locked', 'period', month, { from: from.slice(0, 7), through: end, note, withdrawn });
  await emit(ctx.db, ctx.companyId, 'period.locked', { month, from: from.slice(0, 7), through: end, by: ctx.actor.label, withdrawn });
  return listPeriods(ctx);
}

/**
 * Reopen a closed month, and every closed month after it, since closed months have no gaps. A reason is
 * required and kept with the month.
 */
export async function reopenPeriod(ctx: Ctx, month: string, reason: string): Promise<Period[]> {
  requireHumanAdmin(ctx);
  if (!/^\d{4}-\d{2}$/.test(month)) fail('validation', 'month must be in YYYY-MM form.');
  const why = reason?.trim().slice(0, 500);
  if (!why) fail('validation', 'Say why the month is being reopened.');
  const start = assertDate(`${month}-01`, 'month');
  const through = await closedThrough(ctx);
  if (!through || start > through) fail('conflict', `${monthName(start)} is not closed.`);
  const reopened = await ctx.db.tx(async (tx) => {
    const rows = await tx.query<{ m: string }>(
      `update periods set status = 'open', locked_at = null, locked_by = null
        where company_id = $1 and start_date >= $2::date and status = 'locked'
        returning to_char(start_date, 'YYYY-MM') as m`,
      [ctx.companyId, start],
    );
    await tx.query(
      `update periods set reopened_at = now(), reopened_by = $3, reopen_reason = $4 where company_id = $1 and start_date = $2::date`,
      [ctx.companyId, start, ctx.userId ?? null, why],
    );
    return rows.map((r) => r.m).sort();
  });
  await audit(ctx, 'period.reopened', 'period', month, { months: reopened, reason: why });
  await emit(ctx.db, ctx.companyId, 'period.reopened', { month, months: reopened, reason: why, by: ctx.actor.label });
  return listPeriods(ctx);
}

/** Close or reopen a month, for the older route: closing closes everything before it too. */
export async function setPeriodStatus(
  ctx: Ctx,
  month: string,
  status: PeriodStatus | 'soft_closed',
  opts: { note?: string | null; reason?: string | null } = {},
): Promise<Period> {
  if (status === 'soft_closed') fail('validation', 'Soft-closing was removed: a month is open or closed.');
  const periods = status === 'locked' ? await closeThrough(ctx, month, opts) : await reopenPeriod(ctx, month, opts.reason || 'Reopened.');
  const start = `${month}-01`;
  return (
    periods.find((p) => p.month === month) ?? {
      month,
      start,
      end: endOfMonth(start),
      status: status === 'locked' ? 'locked' : 'open',
      lockedAt: null,
      entryCount: 0,
      closeNote: null,
      reopenedAt: null,
      reopenReason: null,
    }
  );
}

/** One account a checklist step is about: what is left in it, or that it needs a statement. */
export interface CloseItem {
  accountId: string;
  code: string;
  name: string;
  /** What the account holds from the month, in minor units, debit positive. */
  amount?: number;
  /** How many lines make up that amount. */
  lines?: number;
}

export interface CloseStep {
  key: string;
  title: string;
  done: boolean;
  detail: string;
  /** Whether an agent may do this step as proposals, or it needs a person. */
  owner: 'agent' | 'person';
  /** How many things are left, where counting them makes sense. */
  count?: number;
  /** The accounts that are left, for a step about accounts. */
  items?: CloseItem[];
}

/**
 * The checklist for closing a month. Closing closes every open month before it too, so each step looks at
 * everything after the last close up to this month's end.
 */
export async function closeStatus(
  ctx: Ctx,
  month: string,
): Promise<{ month: string; status: PeriodStatus; closedThrough: string | null; steps: CloseStep[]; reconcileNeeded: string[] }> {
  requireRead(ctx);
  if (!/^\d{4}-\d{2}$/.test(month)) fail('validation', 'month must be in YYYY-MM form.');
  const start = `${month}-01`;
  const end = endOfMonth(start);
  const through = await closedThrough(ctx);
  const after = through ?? '0001-01-01';
  // six independent reads at once: in turn they cost six round trips
  const [[queue], [broken], [stale], [proposals], suspense, recon] = await Promise.all([
    ctx.db.query<{ n: string }>(
      `select count(*) as n from source_transactions
        where company_id = $1 and posted_date > $2::date and posted_date <= $3::date
          and status in ('needs_review', 'proposed', 'pending')`,
      [ctx.companyId, after, end],
    ),
    ctx.db.query<{ n: string }>(
      `select count(*) as n from connections where company_id = $1 and status = 'error'`,
      [ctx.companyId],
    ),
    ctx.db.query<{ n: string }>(
      `select count(*) as n from connections
        where company_id = $1 and status = 'active' and provider not in ('csv')
          and (last_synced_at is null or last_synced_at < $2::date)`,
      [ctx.companyId, end],
    ),
    ctx.db.query<{ n: string }>(
      `select count(*) as n from proposals p where p.company_id = $1 and p.status = 'open' and ${DATED_THROUGH}`,
      [ctx.companyId, end],
    ),
    // each holding account on its own: Uncategorized income and expense could otherwise cancel out
    ctx.db.query<{ id: string; code: string; name: string; amount: string; lines: string }>(
      `select a.id, a.code, a.name, sum(l.debit) - sum(l.credit) as amount, count(*) as lines
         from entry_lines l
         join journal_entries e on e.id = l.entry_id
         join accounts a on a.id = l.account_id
        where l.company_id = $1 and e.entry_date > $2::date and e.entry_date <= $3::date
          and a.code in ('1290', '4990', '6990')
        group by a.id, a.code, a.name
       having sum(l.debit) - sum(l.credit) <> 0
        order by a.code`,
      [ctx.companyId, after, end],
    ),    reconcileGaps(ctx, month),
  ]);
  const n = (r: { n: string } | undefined) => Number(r?.n ?? 0);
  const status: PeriodStatus = through && end <= through ? 'locked' : 'open';
  const steps: CloseStep[] = [
    {
      key: 'feeds',
      title: 'All feeds synced through month end',
      done: n(broken) === 0 && n(stale) === 0,
      detail:
        n(broken) > 0
          ? `${n(broken)} ${n(broken) === 1 ? 'connection needs' : 'connections need'} re-linking.`
          : n(stale) > 0
            ? `${n(stale)} ${n(stale) === 1 ? 'connection has' : 'connections have'} not synced past ${end}.`
            : 'Every connection is healthy and current.',
      owner: 'person',
    },
    {
      key: 'review_queue',
      title: 'Nothing waiting for review',
      done: n(queue) === 0,
      detail: n(queue) === 0 ? 'Nothing waiting.' : `${n(queue)} ${n(queue) === 1 ? 'transaction still needs' : 'transactions still need'} a category.`,
      owner: 'agent',
      count: n(queue),
    },
    {
      key: 'proposals',
      title: 'No open proposals for the month',
      done: n(proposals) === 0,
      detail:
        n(proposals) === 0
          ? 'Nothing waiting.'
          : `${n(proposals)} ${n(proposals) === 1 ? 'proposal awaits' : 'proposals await'} a decision. Closing withdraws ${n(proposals) === 1 ? 'it' : 'them'}.`,
      owner: 'person',
      count: n(proposals),
    },
    {
      key: 'suspense',
      title: 'Uncategorized and Transfers in Transit at zero',
      done: suspense.length === 0,
      detail:
        suspense.length === 0
          ? 'Transfers in transit and uncategorized accounts are clear for the month.'
          : 'Money was booked here to sort out later. Give each line its real category, or match the other side of the transfer.',
      owner: 'agent',
      items: suspense.map((r) => ({ accountId: r.id, code: r.code, name: r.name, amount: Number(r.amount), lines: Number(r.lines) })),
    },
    {
      key: 'reconcile',
      title: 'Bank and card accounts reconciled to their statements',
      done: recon.missing.length === 0 && recon.drifted.length === 0,
      detail:
        recon.accounts === 0
          ? 'No bank or card account has activity yet.'
          : recon.missing.length > 0
            ? `Enter the ending balance from the ${monthName(start)} statement for ${listNames(recon.missing.map((a) => a.name))}.`
            : recon.drifted.length > 0
              ? `${listNames(recon.drifted.map((a) => a.name))} changed after ${recon.drifted.length === 1 ? 'its' : 'their'} sign-off. Reconcile again.`
              : recon.apart.length > 0
                ? `Signed off, with a difference noted for ${listNames(recon.apart.map((a) => a.name))}.`
                : 'Every account agrees with its statement.',
      owner: 'person',
      items: [...recon.missing, ...recon.drifted].map((a) => ({ accountId: a.id, code: a.code, name: a.name })),
    },
    {
      key: 'lock',
      title: 'Close the month',
      done: status === 'locked',
      detail:
        status === 'locked'
          ? 'Closed.'
          : 'Makes the month final. You can close with steps left: write a note above saying why.',
      owner: 'person',
    },
  ];
  return { month, status, closedThrough: through, steps, reconcileNeeded: recon.needed };
}

/** "Checking", "Checking and Amex", "Checking, Savings and Amex"; past four, a count. */
function listNames(names: string[]): string {
  if (names.length > 4) return `${names.length} accounts`;
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
