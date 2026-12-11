import { SYSTEM } from './accounts';
import { balanceCheck } from './connections';
import { type Ctx, fail, requirePost, requirePropose, requireRead } from './ctx';
import { emit } from './audit';
import { approveProposal } from './proposals';
import { findTransferCandidates } from './transactions';

/**
 * Finding and fixing what is wrong in the books.
 *
 * The checks here are plain queries: a bank account that does not agree with the bank, a credit card the
 * company is owed money on, money parked in Uncategorized, transfers never matched, a review queue left to
 * age. They say what is wrong and give the figures; they change nothing.
 *
 * A fix run hands them to the assistant, which looks into each one and proposes corrections as one change
 * set, each with its reason. The person who started the run can post, so the set is applied for them; what
 * only a person can do (connect a card, upload a statement) is reported, not papered over.
 */

export type ProblemCode = 'bank_mismatch' | 'card_debit_balance' | 'negative_cash' | 'uncategorized' | 'unmatched_transfers' | 'old_review';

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

/** What is wrong with the books now, worst first. Reads only. */
export async function checkBooks(ctx: Ctx): Promise<Problem[]> {
  requireRead(ctx);
  const problems: Problem[] = [];

  // a connected account whose ledger does not agree with what the bank says
  for (const b of await balanceCheck(ctx)) {
    if (b.difference == null || Math.abs(b.difference) < 100) continue;
    problems.push({
      code: 'bank_mismatch',
      severity: 'high',
      title: `${b.name} is ${dollars(Math.abs(b.difference))} ${b.difference > 0 ? 'under' : 'over'} what the bank reports`,
      detail: `The bank says ${dollars(b.reported!)}; the ledger has ${dollars(b.ledger)} and ${dollars(b.unposted)} is still waiting for review.`,
      facts: { sourceAccountId: b.sourceAccountId, kind: b.kind, reported: b.reported, ledger: b.ledger, unposted: b.unposted, difference: b.difference },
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
  for (const a of balances.filter((r) => r.type === 'liability' && r.subtype === 'credit_card')) {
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
  for (const a of balances.filter((r) => r.type === 'asset' && r.subtype === 'bank')) {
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

  // what was posted without a real category
  for (const code of [SYSTEM.uncategorizedExpense, SYSTEM.uncategorizedIncome]) {
    const a = balances.find((r) => r.code === code);
    if (!a || Number(a.lines) === 0 || Math.abs(Number(a.net_debit)) < 100) continue;
    problems.push({
      code: 'uncategorized',
      severity: 'medium',
      title: `${dollars(Math.abs(Number(a.net_debit)))} is in ${a.name}`,
      detail: `${a.lines} lines were posted there without a real category, so the profit and loss cannot say what they were.`,
      facts: { accountId: a.id, code: a.code, balance: Math.abs(Number(a.net_debit)), lines: Number(a.lines) },
    });
  }

  const transfers = await findTransferCandidates(ctx);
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
       from source_transactions where company_id = $1 and status = 'needs_review' and posted_date < current_date - 30`,
    [ctx.companyId],
  );
  if (Number(old!.n) > 0) {
    problems.push({
      code: 'old_review',
      severity: Number(old!.n) > 50 ? 'medium' : 'low',
      title: `${Number(old!.n).toLocaleString('en-US')} transactions over a month old are still waiting for review`,
      detail: `Going back to ${old!.oldest}. Until they are categorized the reports leave out ${dollars(Number(old!.total))} of activity.`,
      facts: { count: Number(old!.n), total: Number(old!.total), oldest: old!.oldest },
    });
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
  proposed: r.proposed,
  applied: r.applied,
  error: r.status === 'running' && r.stale ? 'The run stopped part way, most likely because the server restarted. Start it again.' : r.error,
  startedBy: r.started_by,
  startedAt: new Date(r.started_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
});

const RUN_COLUMNS = `*, status = 'running' and started_at < now() - ($2::int * interval '1 minute') as stale`;

/** Start a fix run: the problems as they are now, and a change set for what is done about them. */
export async function startFixRun(ctx: Ctx): Promise<FixRun> {
  // the fixes are applied for whoever starts the run when they may post; otherwise they wait as proposals
  requirePropose(ctx);
  const [running] = await ctx.db.query<Record<string, any>>(
    `select ${RUN_COLUMNS} from fix_runs where company_id = $1 and status = 'running' order by started_at desc limit 1`,
    [ctx.companyId, STALE_MINUTES],
  );
  if (running && !running.stale) fail('conflict', 'The books are already being fixed. This one will finish first.');
  const problems = await checkBooks(ctx);
  const changeSet = `fix-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into fix_runs (company_id, status, problems, change_set, started_by)
     values ($1, $2, $3::jsonb, $4, $5) returning *, false as stale`,
    [ctx.companyId, problems.length ? 'running' : 'done', JSON.stringify(problems), changeSet, ctx.actor.label],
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
 * Apply what a fix run proposed, oldest first (an account it created comes before what is posted to it).
 * Each is applied on its own: one that no longer fits, because the transaction moved on, is left open with
 * the reason instead of stopping the rest.
 */
export async function applyFixRun(ctx: Ctx, changeSet: string): Promise<{ proposed: number; applied: number; failed: { id: string; error: string }[] }> {
  requirePost(ctx);
  const open = await ctx.db.query<{ id: string }>(
    `select id from proposals where company_id = $1 and change_set = $2 and status = 'open' order by created_at, id`,
    [ctx.companyId, changeSet],
  );
  let applied = 0;
  const failed: { id: string; error: string }[] = [];
  for (const p of open) {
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
