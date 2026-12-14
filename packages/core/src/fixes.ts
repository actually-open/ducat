import { randomBytes } from 'node:crypto';
import { SYSTEM } from './accounts';
import { balanceCheck } from './connections';
import { type Ctx, fail, requirePost, requirePropose, requireRead } from './ctx';
import { emit } from './audit';
import { addMonths, endOfMonth, startOfMonth } from './money';
import { closedThrough, longDate, monthName } from './periods';
import { approveProposal } from './proposals';
import { findTransferCandidates } from './transactions';

/**
 * Finding and fixing what is wrong in the books.
 *
 * The checks here are plain queries: a bank account that does not agree with the bank, a credit card the
 * company is owed money on, a bank line left on a reversed entry or an entry no bank line points at, money
 * parked in Uncategorized, transfers never matched, a review queue left to age. They say what is wrong and give the figures; they change nothing.
 *
 * A fix run hands them to the assistant, which looks into each one and proposes corrections as one change
 * set, each with its reason. The person who started the run can post, so the set is applied for them; what
 * only a person can do (connect a card, upload a statement) is reported, not papered over.
 */

export type ProblemCode =
  | 'bank_mismatch'
  | 'bank_line_on_reversed_entry'
  | 'bank_entry_without_line'
  | 'card_debit_balance'
  | 'negative_cash'
  | 'uncategorized'
  | 'unmatched_transfers'
  | 'old_review'
  | 'after_close';

/** Problems only a person can resolve: a fix run leaves them alone. */
export const FOR_A_PERSON: ProblemCode[] = ['after_close'];

export interface Problem {
  code: ProblemCode;
  /** high: the reports are wrong because of it. medium: something is out of place. low: housekeeping. */
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  /** The figures behind it, in minor units, and the ids a fix needs. */
  facts: Record<string, unknown>;
}

const dollars = (minor: number) =>
  (minor < 0 ? '-$' : '$') + (Math.abs(minor) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * What is wrong with the books now, worst first. Reads only. Closed months are final, so what is in them is
 * not a problem to fix: everything is measured from the day after the close. With a month, only what is
 * dated in it (and in any open month before it), for the fix pass before closing it.
 */
export async function checkBooks(ctx: Ctx, opts: { month?: string } = {}): Promise<Problem[]> {
  requireRead(ctx);
  const problems: Problem[] = [];
  const through = await closedThrough(ctx);
  const after = through ?? '0001-01-01';
  const monthEnd = opts.month ? endOfMonth(`${opts.month}-01`) : null;
  const until = monthEnd ?? '9999-12-31';
  if (monthEnd && through && monthEnd <= through) fail('conflict', `${monthName(monthEnd)} is closed.`);

  // a connected account whose ledger does not agree with what the bank says (today's balances: not for a month)
  for (const b of monthEnd ? [] : await balanceCheck(ctx)) {
    if (b.difference == null || Math.abs(b.difference) < 100) continue;
    problems.push({
      code: 'bank_mismatch',
      severity: 'high',
      title: `${b.name} is ${dollars(Math.abs(b.difference))} ${b.difference > 0 ? 'under' : 'over'} what the bank reports`,
      detail: `The bank says ${dollars(b.reported!)}; the ledger has ${dollars(b.ledger)} and ${dollars(b.unposted)} is still waiting for review.`,
      facts: { sourceAccountId: b.sourceAccountId, kind: b.kind, reported: b.reported, ledger: b.ledger, unposted: b.unposted, difference: b.difference },
    });
  }

  // a bank line marked posted whose entry was reversed (or is gone): nothing books it and it is not waiting for
  // review either, so its account stops agreeing with the bank without anything saying why
  const orphaned = await ctx.db.query<{ id: string; posted_date: string; amount: number; description: string; account: string; entry_id: string | null; entry_number: number | null }>(
    `select t.id, t.posted_date::text, t.amount, t.description, sa.name as account, t.entry_id, e.entry_number
       from source_transactions t
       join source_accounts sa on sa.id = t.source_account_id
       left join journal_entries e on e.company_id = t.company_id and e.id = t.entry_id
      where t.company_id = $1 and t.status = 'posted' and t.posted_date <= $2::date
        and (e.id is null
             or exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_entry_id = e.id))
      order by t.posted_date, t.id`,
    [ctx.companyId, until],
  );
  if (orphaned.length) {
    const total = orphaned.reduce((sum, t) => sum + Number(t.amount), 0);
    problems.push({
      code: 'bank_line_on_reversed_entry',
      severity: 'high',
      title: `${orphaned.length} bank line${orphaned.length === 1 ? ' is' : 's are'} marked posted on a reversed entry`,
      detail: `Their entries were reversed and nothing replaced them, so ${dollars(Math.abs(total))} of bank activity is booked nowhere. Each needs categorizing (or matching) again.`,
      facts: {
        transactions: orphaned.slice(0, 50).map((t) => ({
          transactionId: t.id,
          date: t.posted_date,
          amount: Number(t.amount),
          description: t.description,
          account: t.account,
          entryId: t.entry_id,
          entryNumber: t.entry_number,
        })),
      },
    });
  }

  // an entry posted from a bank line that no line points at: a second entry for one line, or one left behind
  const stray = await ctx.db.query<{ id: string; entry_number: number; entry_date: string; memo: string; source_id: string | null; total: number }>(
    `select e.id, e.entry_number, e.entry_date::text, e.memo, e.source_id,
            (select coalesce(sum(l.debit), 0) from entry_lines l where l.company_id = e.company_id and l.entry_id = e.id) as total
       from journal_entries e
      where e.company_id = $1 and e.source_type = 'bank' and e.reverses_entry_id is null and e.entry_date <= $2::date
        and not exists (select 1 from journal_entries r where r.company_id = e.company_id and r.reverses_entry_id = e.id)
        and not exists (select 1 from source_transactions t where t.company_id = e.company_id and t.entry_id = e.id)
      order by e.entry_number`,
    [ctx.companyId, until],
  );
  if (stray.length) {
    problems.push({
      code: 'bank_entry_without_line',
      severity: 'high',
      title: `${stray.length} entr${stray.length === 1 ? 'y was' : 'ies were'} posted from a bank line that no longer points at ${stray.length === 1 ? 'it' : 'them'}`,
      detail: 'Usually a second entry for one bank line, which counts the money twice. Reverse the extra one.',
      facts: {
        entries: stray.slice(0, 50).map((e) => ({
          entryId: e.id,
          entryNumber: e.entry_number,
          date: e.entry_date,
          memo: e.memo,
          total: Number(e.total),
          sourceTransactionId: e.source_id,
        })),
      },
    });
  }

  const balances = await ctx.db.query<{
    id: string;
    code: string;
    name: string;
    type: string;
    subtype: string | null;
    net_debit: string;
    lines: string;
    fed: boolean;
  }>(
    `select a.id, a.code, a.name, a.type, a.subtype,
            coalesce(sum(l.debit) - sum(l.credit), 0) as net_debit, count(l.*) as lines,
            exists (select 1 from source_accounts sa where sa.company_id = a.company_id and sa.ledger_account_id = a.id) as fed
       from accounts a
       left join entry_lines l on l.company_id = a.company_id and l.account_id = a.id
      where a.company_id = $1
      group by a.id`,
    [ctx.companyId],
  );

  // a card the company is owed money on: payments are booked and the charges they paid for are not
  for (const a of balances.filter((r) => !monthEnd && r.type === 'liability' && r.subtype === 'credit_card')) {
    const owedToUs = Number(a.net_debit);
    if (owedToUs < 100) continue;
    const [payments] = await ctx.db.query<{ n: string; total: string; first: string | null; last: string | null }>(
      `select count(*) as n, coalesce(sum(l.debit), 0) as total, min(e.entry_date)::text as first, max(e.entry_date)::text as last
         from entry_lines l join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
        where l.company_id = $1 and l.account_id = $2 and l.debit > 0`,
      [ctx.companyId, a.id],
    );
    problems.push({
      code: 'card_debit_balance',
      severity: 'high',
      title: `${a.name} shows the card owing you ${dollars(owedToUs)}`,
      detail: a.fed
        ? 'Card payments are booked but not as many charges: some charges are missing or were booked elsewhere.'
        : `${payments!.n} card payments (${dollars(Number(payments!.total))}) are booked against it, but no card feed is connected, so the charges they paid for are not in the books.`,
      facts: {
        accountId: a.id,
        code: a.code,
        balanceOwedToCompany: owedToUs,
        cardFeedConnected: a.fed,
        payments: Number(payments!.n),
        paymentsTotal: Number(payments!.total),
        firstPayment: payments!.first,
        lastPayment: payments!.last,
      },
    });
  }

  // a bank account below zero in the ledger
  for (const a of balances.filter((r) => !monthEnd && r.type === 'asset' && r.subtype === 'bank')) {
    const balance = Number(a.net_debit);
    if (balance > -100) continue;
    problems.push({
      code: 'negative_cash',
      severity: 'high',
      title: `${a.name} is overdrawn in the books by ${dollars(-balance)}`,
      detail: 'A bank account below zero usually means money in was missed or money out was booked twice.',
      facts: { accountId: a.id, code: a.code, balance },
    });
  }

  // what was posted without a real category, since the close
  const parked = await ctx.db.query<{ id: string; code: string; name: string; net_debit: string; lines: string }>(
    `select a.id, a.code, a.name, coalesce(sum(l.debit) - sum(l.credit), 0) as net_debit, count(l.*) as lines
       from accounts a
       join entry_lines l on l.company_id = a.company_id and l.account_id = a.id
       join journal_entries e on e.company_id = l.company_id and e.id = l.entry_id
      where a.company_id = $1 and a.code = any($2::text[]) and e.entry_date > $3::date and e.entry_date <= $4::date
      group by a.id`,
    [ctx.companyId, [SYSTEM.uncategorizedExpense, SYSTEM.uncategorizedIncome], after, until],
  );
  for (const a of parked) {
    if (Number(a.lines) === 0 || Math.abs(Number(a.net_debit)) < 100) continue;
    problems.push({
      code: 'uncategorized',
      severity: 'medium',
      title: `${dollars(Math.abs(Number(a.net_debit)))} is in ${a.name}${through ? ` since ${through}` : ''}`,
      detail: `${a.lines} lines were posted there without a real category, so the profit and loss cannot say what they were.`,
      facts: { accountId: a.id, code: a.code, balance: Math.abs(Number(a.net_debit)), lines: Number(a.lines), after: through, until: monthEnd },
    });
  }

  const transfers = (await findTransferCandidates(ctx)).filter((t) => !monthEnd || t.out.date <= monthEnd || t.in.date <= monthEnd);
  if (transfers.length) {
    problems.push({
      code: 'unmatched_transfers',
      severity: 'medium',
      title: `${transfers.length} transfer${transfers.length === 1 ? '' : 's'} between your accounts not matched`,
      detail: 'Money leaving one account and arriving in another looks like spending and income until the two sides are matched.',
      facts: { pairs: transfers.slice(0, 25).map((t) => ({ outId: t.out.id, inId: t.in.id, amount: Math.abs(t.out.amount), date: t.out.date })) },
    });
  }

  const [old] = await ctx.db.query<{ n: string; total: string; oldest: string | null }>(
    `select count(*) as n, coalesce(sum(abs(amount)), 0) as total, min(posted_date)::text as oldest
       from source_transactions
      where company_id = $1 and status = 'needs_review' and posted_date > $2::date
        and posted_date <= least($3::date, current_date - 30)`,
    [ctx.companyId, after, until],
  );
  if (Number(old!.n) > 0) {
    problems.push({
      code: 'old_review',
      severity: Number(old!.n) > 50 ? 'medium' : 'low',
      title: monthEnd
        ? `${Number(old!.n).toLocaleString('en-US')} transactions through ${monthName(monthEnd)} are still waiting for review`
        : `${Number(old!.n).toLocaleString('en-US')} transactions over a month old are still waiting for review`,
      detail: `Going back to ${old!.oldest}. Until they are categorized the reports leave out ${dollars(Number(old!.total))} of activity.`,
      facts: { count: Number(old!.n), total: Number(old!.total), oldest: old!.oldest },
    });
  }

  // dated in a closed month and never posted: it arrived after the close, or was left when it closed
  if (through && !monthEnd) {
    const [late] = await ctx.db.query<{ n: string; total: string }>(
      `select count(*) as n, coalesce(sum(abs(amount)), 0) as total from source_transactions
        where company_id = $1 and status in ('needs_review', 'proposed') and posted_date <= $2::date`,
      [ctx.companyId, through],
    );
    if (Number(late!.n) > 0) {
      problems.push({
        code: 'after_close',
        severity: 'medium',
        title: `${Number(late!.n).toLocaleString('en-US')} transaction${Number(late!.n) === 1 ? ' is' : 's are'} dated in a closed month`,
        detail: `They arrived after the books were closed through ${longDate(through)}, or were left when it closed. Post them in ${monthName(addMonths(startOfMonth(through), 1))}, or reopen the month.`,
        facts: { count: Number(late!.n), total: Number(late!.total), closedThrough: through },
      });
    }
  }

  const rank = { high: 0, medium: 1, low: 2 };
  return problems.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// ------------------------------------------------------------------ fix runs

export type FixRunStatus = 'running' | 'done' | 'failed';

export interface FixRun {
  id: string;
  status: FixRunStatus;
  problems: Problem[];
  /** The assistant's report, in light markdown: what it fixed and what needs a person. */
  summary: string | null;
  /** The change set the run's proposals are in. */
  changeSet: string;
  /** YYYY-MM when the run was the fix pass before closing that month; null for the whole books. */
  month: string | null;
  proposed: number;
  applied: number;
  error: string | null;
  startedBy: string;
  startedAt: string;
  finishedAt: string | null;
}

/** A run left running this long died with the process that ran it. */
const STALE_MINUTES = 30;

const runOf = (r: Record<string, any>): FixRun => ({
  id: r.id,
  status: r.status === 'running' && r.stale ? 'failed' : r.status,
  problems: r.problems ?? [],
  summary: r.summary,
  changeSet: r.change_set,
  month: r.month ?? null,
  proposed: r.proposed,
  applied: r.applied,
  error: r.status === 'running' && r.stale ? 'The run stopped part way, most likely because the server restarted. Start it again.' : r.error,
  startedBy: r.started_by,
  startedAt: new Date(r.started_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
});

const RUN_COLUMNS = `*, status = 'running' and started_at < now() - ($2::int * interval '1 minute') as stale`;

/** Start a fix run: the problems as they are now, and a change set for what is done about them. */
export async function startFixRun(ctx: Ctx, opts: { month?: string } = {}): Promise<FixRun> {
  // the fixes are applied for whoever starts the run when they may post; otherwise they wait as proposals
  requirePropose(ctx);
  const [running] = await ctx.db.query<Record<string, any>>(
    `select ${RUN_COLUMNS} from fix_runs where company_id = $1 and status = 'running' order by started_at desc limit 1`,
    [ctx.companyId, STALE_MINUTES],
  );
  if (running && !running.stale) fail('conflict', 'The books are already being fixed. This one will finish first.');
  if (opts.month !== undefined && !/^\d{4}-\d{2}$/.test(opts.month)) fail('validation', 'month must be in YYYY-MM form.');
  // what only a person can do is shown to them, never handed to the fixer
  const problems = (await checkBooks(ctx, { month: opts.month })).filter((p) => !FOR_A_PERSON.includes(p.code));
  // the random part keeps anyone else from filing proposals under a run's name for it to apply
  const changeSet = `fix-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}-${randomBytes(4).toString('hex')}`;
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into fix_runs (company_id, status, problems, change_set, started_by, month)
     values ($1, $2, $3::jsonb, $4, $5, $6) returning *, false as stale`,
    [ctx.companyId, problems.length ? 'running' : 'done', JSON.stringify(problems), changeSet, ctx.actor.label, opts.month ?? null],
  );
  if (!problems.length) {
    await ctx.db.query(`update fix_runs set summary = $2, finished_at = now() where id = $1`, [row!.id, 'Nothing needed fixing.']);
    return { ...runOf(row!), summary: 'Nothing needed fixing.', finishedAt: new Date().toISOString() };
  }
  return runOf(row!);
}

export async function finishFixRun(
  ctx: Ctx,
  id: string,
  result: { status: 'done' | 'failed'; summary?: string | null; proposed?: number; applied?: number; error?: string | null },
): Promise<void> {
  await ctx.db.query(
    `update fix_runs set status = $3, summary = $4, proposed = $5, applied = $6, error = $7, finished_at = now()
      where company_id = $1 and id = $2`,
    [ctx.companyId, id, result.status, result.summary ?? null, result.proposed ?? 0, result.applied ?? 0, result.error ?? null],
  );
  // one message when a run ends; what it proposed along the way is not announced one by one
  await emit(ctx.db, ctx.companyId, 'fix.finished', {
    runId: id,
    status: result.status,
    proposed: result.proposed ?? 0,
    applied: result.applied ?? 0,
    channel: ctx.actor.channel,
  });
}

export async function listFixRuns(ctx: Ctx, opts: { limit?: number } = {}): Promise<FixRun[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select ${RUN_COLUMNS} from fix_runs where company_id = $1 order by started_at desc limit $3`,
    [ctx.companyId, STALE_MINUTES, Math.min(Math.max(opts.limit ?? 10, 1), 50)],
  );
  return rows.map(runOf);
}

export async function getFixRun(ctx: Ctx, id: string): Promise<FixRun> {
  requireRead(ctx);
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail('not_found', 'No such fix run.');
  const [row] = await ctx.db.query<Record<string, any>>(`select ${RUN_COLUMNS} from fix_runs where company_id = $1 and id = $3`, [
    ctx.companyId,
    STALE_MINUTES,
    id,
  ]);
  if (!row) fail('not_found', 'No such fix run.');
  return runOf(row!);
}

/**
 * Apply what a fix run proposed, oldest first. Only what the assistant proposed for this person during the
 * run: a proposal someone else filed under the same change set waits for a person like any other. (an account it created comes before what is posted to it).
 * Each is applied on its own: one that no longer fits, because the transaction moved on, is left open with
 * the reason instead of stopping the rest.
 */
export async function applyFixRun(ctx: Ctx, changeSet: string, beforeChange?: () => Promise<void>): Promise<{ proposed: number; applied: number; failed: { id: string; error: string }[] }> {
  requirePost(ctx);
  const open = await ctx.db.query<{ id: string }>(
    `select p.id from proposals p
       join fix_runs r on r.company_id = p.company_id and r.change_set = p.change_set
      where p.company_id = $1 and p.change_set = $2 and p.status = 'open'
        and p.actor_kind = 'agent' and p.actor_id = $3 and p.created_at >= r.started_at
      order by p.created_at, p.id`,
    [ctx.companyId, changeSet, ctx.actor.id ?? null],
  );
  let applied = 0;
  const failed: { id: string; error: string }[] = [];
  for (const p of open) {
    await beforeChange?.();
    try {
      await approveProposal(ctx, p.id, { comment: 'Applied by a fix run.' });
      applied++;
    } catch (err) {
      failed.push({ id: p.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { proposed: open.length, applied, failed };
}

/** Whether whoever is in ctx may post, so a fix run can apply its changes for them. */
export function mayPost(ctx: Ctx): boolean {
  try {
    requirePost(ctx);
    return true;
  } catch {
    return false;
  }
}
