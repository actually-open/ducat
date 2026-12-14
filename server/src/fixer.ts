import * as core from '@florin/core';
import { type Ask, canAsk } from './model';

/**
 * The fixer: someone asks for the books to be fixed, the checks say what is wrong, and the assistant looks
 * into each problem and proposes corrections in one change set. Because the person who asked may post,
 * the set is then applied for them; each change keeps its reason and can be reversed like any other.
 *
 * The assistant only proposes, through the same tools as always: it cannot post, delete or reach past
 * the company. What it cannot fix from the books, such as a card whose charges were never connected, it
 * reports under "Needs you" instead of booking a figure to make a total look right.
 */

const BRIEF = `You are fixing the books. The checks below found problems; fix what can be fixed from the books.

How to work:
- Look into each problem with the tools before changing anything: read the transactions, entries and accounts behind it.
- Make every change with the propose_ tools and pass change_set exactly as given below, with reasoning that says what was wrong and why this is right. The person who asked will have the whole set applied, so propose only what you are sure of.
- Prefer correcting the specific transactions (propose_recategorize, propose_categorization, propose_transfer) over a journal entry. Never post a journal entry just to make a balance come out right: only one that books something real you can point to, such as a missing opening balance the bank's figures prove.
- Uncategorized: move what you can identify to the right account, merchant by merchant; a rule (propose_rule) for a merchant that keeps coming is good. Leave what you cannot identify.
- Unmatched transfers: match the pairs that are clearly the same money moving.
- Review queue: categorize what you can tell with confidence; the rest can wait.
- A card the company is owed money on, with no card feed connected: the charges are missing. Do not move the payments to an expense to hide it; say under "Needs you" which card to connect and where (the Accounts page).
- A bank account that does not agree with the bank: find why (missing or doubled transactions, a wrong opening balance) and fix that cause.
- Stay within these problems. Do not reverse what a person posted unless it is plainly wrong, and say why.

When you are done, reply with a short report in light markdown, figures from the tools only:
## Fixed
one line per fix, with the amount
## Needs you
one line per thing only a person can do, or "Nothing." if there is none
Keep it brief: no preamble, no links.`;

export interface FixerDeps {
  ask: Ask | null;
  beforeChange?: () => Promise<void>;
}

/**
 * Start fixing the books for the person in ctx. Returns at once with the run; the work goes on in this
 * process and the run says when it is done.
 */
export async function startFix(deps: FixerDeps, ctx: core.Ctx, opts: { month?: string } = {}): Promise<core.FixRun> {
  if (!(await canAsk(deps.ask, ctx.companyId))) {
    core.fail('conflict', 'Ducat has no model to fix the books with. An owner can connect Claude, ChatGPT or OpenRouter in Settings, under AI Integrations.');
  }
  const run = await core.startFixRun(ctx, opts);
  if (run.status !== 'running') return run;
  void fix(deps.ask!, ctx, run, deps.beforeChange);
  return run;
}

async function fix(ask: Ask, ctx: core.Ctx, run: core.FixRun, beforeChange?: () => Promise<void>): Promise<void> {
  try {
    const through = await core.closedThrough(ctx);
    const scope = [
      through
        ? `The books are closed through ${through}. Those months are final: do not look into or propose anything dated on or before it, even to fix a problem.`
        : '',
      run.month ? `This is the pass before closing ${run.month}: only work on what is dated in ${run.month} or earlier.` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const report = await ask(
      ctx,
      `${BRIEF}${scope ? `\n\n${scope}` : ''}\n\nchange_set: ${run.changeSet}\n\nProblems found:\n${JSON.stringify(run.problems, null, 1)}`,
      { style: 'markdown', maxIterations: 40, effort: 'high', beforeChange },
    );
    let outcome: { proposed: number; applied: number; failed: { id: string; error: string }[] };
    let note = '';
    if (core.mayPost(ctx)) {
      outcome = await core.applyFixRun(ctx, run.changeSet, beforeChange);
      if (outcome.failed.length) {
        note = `\n\n${outcome.failed.length} change${outcome.failed.length === 1 ? '' : 's'} could not be applied and ${outcome.failed.length === 1 ? 'is' : 'are'} left open under Proposals.`;
      }
    } else {
      // started by someone, or a key, that may only propose: the changes wait for a person to approve them
      const [row] = await ctx.db.query<{ n: string }>(
        `select count(*) as n from proposals where company_id = $1 and change_set = $2 and status = 'open'`,
        [ctx.companyId, run.changeSet],
      );
      outcome = { proposed: Number(row!.n), applied: 0, failed: [] };
      if (outcome.proposed) note = `\n\n${outcome.proposed} change${outcome.proposed === 1 ? ' is' : 's are'} waiting for approval under Proposals, as the set ${run.changeSet}.`;
    }
    await core.finishFixRun(ctx, run.id, { status: 'done', summary: report + note, proposed: outcome.proposed, applied: outcome.applied });
    await core.audit(ctx, 'books.fixed', 'fix_run', run.id, { changeSet: run.changeSet, proposed: outcome.proposed, applied: outcome.applied });
  } catch (err) {
    console.error('fix run failed', err);
    await core
      .finishFixRun(ctx, run.id, { status: 'failed', error: err instanceof Error ? err.message : String(err) })
      .catch((e) => console.error('could not record the failed fix run', e));
  }
}
