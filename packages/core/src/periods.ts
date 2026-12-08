import { audit, emit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requireRead } from './ctx';
import { addMonths, assertDate, endOfMonth, isoDate, startOfMonth } from './money';

export type PeriodStatus = 'open' | 'soft_closed' | 'locked';

export interface Period {
  /** YYYY-MM */
  month: string;
  start: string;
  end: string;
  status: PeriodStatus;
  lockedAt: string | null;
  entryCount: number;
}

/** Every month from the first entry to today, with its close status. */
export async function listPeriods(ctx: Ctx): Promise<Period[]> {
  requireRead(ctx);
  const [range] = await ctx.db.query<{ first: string | null }>(
    `select min(entry_date) as first from journal_entries where company_id = $1`,
    [ctx.companyId],
  );
  const stored = await ctx.db.query<Record<string, any>>(`select * from periods where company_id = $1`, [ctx.companyId]);
  const counts = await ctx.db.query<{ month: string; n: number }>(
    `select to_char(entry_date, 'YYYY-MM') as month, count(*) as n
       from journal_entries where company_id = $1 group by month`,
    [ctx.companyId],
  );
  const byStart = new Map(stored.map((p) => [p.start_date as string, p]));
  const countBy = new Map(counts.map((c) => [c.month, c.n]));
  const today = isoDate();
  const periods: Period[] = [];
  for (let m = startOfMonth(range?.first ?? today); m <= today; m = addMonths(m, 1)) {
    const p = byStart.get(m);
    periods.push({
      month: m.slice(0, 7),
      start: m,
      end: endOfMonth(m),
      status: (p?.status as PeriodStatus) ?? 'open',
      lockedAt: p?.locked_at ? new Date(p.locked_at).toISOString() : null,
      entryCount: countBy.get(m.slice(0, 7)) ?? 0,
    });
  }
  return periods.reverse();
}

/** Lock, soft-close or reopen a month. People only: agents can never do this. */
export async function setPeriodStatus(ctx: Ctx, month: string, status: PeriodStatus): Promise<Period> {
  requireHumanAdmin(ctx);
  if (!/^\d{4}-\d{2}$/.test(month)) fail('validation', 'month must be in YYYY-MM form.');
  const start = assertDate(`${month}-01`, 'month');
  const end = endOfMonth(start);
  if (status === 'locked' && end >= isoDate()) fail('validation', 'A month can only be locked after it has ended.');
  await ctx.db.query(
    `insert into periods (company_id, start_date, end_date, status, locked_at, locked_by)
     values ($1, $2, $3, $4, case when $4 = 'locked' then now() end, $5)
     on conflict (company_id, start_date)
     do update set status = excluded.status, locked_at = excluded.locked_at, locked_by = excluded.locked_by`,
    [ctx.companyId, start, end, status, ctx.userId ?? null],
  );
  await audit(ctx, `period.${status}`, 'period', month, { status });
  if (status === 'locked') await emit(ctx.db, ctx.companyId, 'period.locked', { month, by: ctx.actor.label });
  const periods = await listPeriods(ctx);
  return periods.find((p) => p.month === month) ?? { month, start, end, status, lockedAt: null, entryCount: 0 };
}

export interface CloseStep {
  key: string;
  title: string;
  done: boolean;
  detail: string;
  /** Whether an agent may do this step as proposals, or it needs a person. */
  owner: 'agent' | 'person';
}

/** The month-end checklist and what blocks each step. */
export async function closeStatus(ctx: Ctx, month: string): Promise<{ month: string; status: PeriodStatus; steps: CloseStep[] }> {
  requireRead(ctx);
  if (!/^\d{4}-\d{2}$/.test(month)) fail('validation', 'month must be in YYYY-MM form.');
  const start = `${month}-01`;
  const end = endOfMonth(start);
  const [queue] = await ctx.db.query<{ n: number }>(
    `select count(*) as n from source_transactions
      where company_id = $1 and posted_date between $2::date and $3::date
        and status in ('needs_review', 'proposed', 'pending')`,
    [ctx.companyId, start, end],
  );
  const [broken] = await ctx.db.query<{ n: number }>(
    `select count(*) as n from connections where company_id = $1 and status = 'error'`,
    [ctx.companyId],
  );
  const [stale] = await ctx.db.query<{ n: number }>(
    `select count(*) as n from connections
      where company_id = $1 and status = 'active' and provider not in ('csv')
        and (last_synced_at is null or last_synced_at < $2::date)`,
    [ctx.companyId, end],
  );
  const [proposals] = await ctx.db.query<{ n: number }>(
    `select count(*) as n from proposals where company_id = $1 and status = 'open'`,
    [ctx.companyId],
  );
  const [suspense] = await ctx.db.query<{ n: number }>(
    `select coalesce(sum(l.debit) - sum(l.credit), 0) as n
       from entry_lines l
       join journal_entries e on e.id = l.entry_id
       join accounts a on a.id = l.account_id
      where l.company_id = $1 and e.entry_date <= $2::date
        and a.code in ('1290', '4990', '6990')`,
    [ctx.companyId, end],
  );
  const [period] = await ctx.db.query<{ status: PeriodStatus }>(
    `select status from periods where company_id = $1 and start_date = $2::date`,
    [ctx.companyId, start],
  );
  const status = period?.status ?? 'open';
  const steps: CloseStep[] = [
    {
      key: 'feeds',
      title: 'All feeds synced through month end',
      done: (broken?.n ?? 0) === 0 && (stale?.n ?? 0) === 0,
      detail:
        (broken?.n ?? 0) > 0
          ? `${broken!.n} ${broken!.n === 1 ? 'connection needs' : 'connections need'} re-linking.`
          : (stale?.n ?? 0) > 0
            ? `${stale!.n} ${stale!.n === 1 ? 'connection has' : 'connections have'} not synced past ${end}.`
            : 'Every connection is healthy and current.',
      owner: 'person',
    },
    {
      key: 'review_queue',
      title: 'Review queue empty for the month',
      done: (queue?.n ?? 0) === 0,
      detail: (queue?.n ?? 0) === 0 ? 'Nothing waiting.' : `${queue!.n} ${queue!.n === 1 ? 'transaction still needs' : 'transactions still need'} a category.`,
      owner: 'agent',
    },
    {
      key: 'proposals',
      title: 'No open proposals',
      done: (proposals?.n ?? 0) === 0,
      detail: (proposals?.n ?? 0) === 0 ? 'Nothing waiting.' : `${proposals!.n} ${proposals!.n === 1 ? 'proposal awaits' : 'proposals await'} a decision.`,
      owner: 'person',
    },
    {
      key: 'suspense',
      title: 'Suspense accounts at zero',
      done: (suspense?.n ?? 0) === 0,
      detail:
        (suspense?.n ?? 0) === 0
          ? 'Transfers in transit and uncategorized accounts are clear.'
          : 'Transfers in transit or uncategorized accounts still hold a balance.',
      owner: 'agent',
    },
    {
      key: 'lock',
      title: 'Lock the period',
      done: status === 'locked',
      detail: status === 'locked' ? 'Locked.' : 'Lock once the steps above are done.',
      owner: 'person',
    },
  ];
  return { month, status, steps };
}
