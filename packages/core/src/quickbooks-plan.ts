import { randomUUID } from 'node:crypto';
import { listAccounts } from './accounts';
import { type Ctx, fail, FlorinError } from './ctx';
import {
  previewQuickBooks, quickBooksHistory, quickBooksRun, requireQbUser, undoQuickBooks,
  type QbAllocation, type QbDecision, type QbMapping, type QbReview, type QbRun,
} from './quickbooks';
import { qbDigest } from './quickbooks-source';
import { suggestQuickBooksMapping, type CategoryMatcher } from './quickbooks-suggest';

/**
 * The import as an MCP client drives it: map once, preview, then apply exactly what was previewed. The mapping and the
 * previewed batches are kept on the scan, so a client approves them by id instead of sending thousands of rows back.
 */
export interface QbBatch { batch: string; mapping: QbMapping; decisions: QbDecision[] }

type Choice = { name: string; id: string | null; by: 'saved' | 'name' | 'payments' | 'ai' | 'you' | null };
export interface QbDraft {
  banks: (Choice & { payments: number })[];
  categories: (Choice & { payments: number })[];
  tracking: (Choice & { kind: 'class' | 'department' })[];
}
interface Plan { draft: QbDraft; approval?: string; batches?: QbBatch[] }

export interface QbCorrections {
  banks?: { name: string; id: string | null }[];
  categories?: { name: string; id: string | null }[];
  tracking?: { name: string; kind: 'class' | 'department'; id: string | null }[];
}

const BATCH = 100;
const plain = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

async function readPlan(ctx: Ctx, runId: string): Promise<Plan | null> {
  const [row] = await ctx.db.query<{ plan: Plan | null }>(
    'select plan from quickbooks_runs where company_id=$1 and id=$2', [ctx.companyId, runId]);
  return row?.plan ?? null;
}

async function savePlan(ctx: Ctx, runId: string, plan: Plan) {
  await ctx.db.query('update quickbooks_runs set plan=$3::jsonb where company_id=$1 and id=$2 and receipt is null',
    [ctx.companyId, runId, JSON.stringify(plan)]);
}

async function openScan(ctx: Ctx, runId: string): Promise<QbRun> {
  requireQbUser(ctx);
  const run = await quickBooksRun(ctx, runId);
  if (run.receipt) fail('conflict', 'That is a finished import. Use the id of its scan.');
  return run;
}

async function firstDraft(ctx: Ctx, run: QbRun, matcher: CategoryMatcher | null | undefined): Promise<QbDraft> {
  const { mappings } = await quickBooksHistory(ctx);
  const accounts = (await listAccounts(ctx)).filter(a => a.isActive);
  const known = new Set(accounts.map(a => a.id));
  const tags = await ctx.db.query<{ id: string; kind: string; name: string }>(
    'select id, kind, name from tracking_categories where company_id=$1 and is_active', [ctx.companyId]);
  const banks = new Map<string, number>(), categories = new Map<string, number>();
  const tracking = new Map<string, { name: string; kind: 'class' | 'department' }>();
  for (const row of run.source.rows) {
    banks.set(row.bank, (banks.get(row.bank) ?? 0) + 1);
    if (row.issue) continue;
    for (const name of new Set(row.lines.map(l => l.category))) categories.set(name, (categories.get(name) ?? 0) + 1);
    for (const l of row.lines) {
      if (l.className) tracking.set('class:' + l.className, { name: l.className, kind: 'class' });
      if (l.department) tracking.set('department:' + l.department, { name: l.department, kind: 'department' });
    }
  }
  const draft: QbDraft = {
    banks: [...banks].map(([name, payments]) => {
      const saved = mappings.find(m => m.bank === name)?.sourceAccountId ?? null;
      return { name, payments, id: saved, by: saved ? 'saved' : null };
    }),
    categories: [...categories].map(([name, payments]) => {
      const saved = mappings.flatMap(m => m.categories).find(c => c.name === name && known.has(c.id));
      if (saved) return { name, payments, id: saved.id, by: 'saved' };
      const same = accounts.filter(a => plain(a.name) === plain(name));
      return { name, payments, id: same.length === 1 ? same[0]!.id : null, by: same.length === 1 ? 'name' : null };
    }),
    tracking: [...tracking.values()].map(t => {
      const saved = mappings.flatMap(m => m.tracking).find(x => x.name === t.name && x.kind === t.kind);
      const id = tags.find(x => x.kind === t.kind && (saved ? x.id === saved.id : plain(x.name) === plain(t.name)))?.id ?? null;
      return { ...t, id, by: id ? (saved ? 'saved' : 'name') : null };
    }),
  };
  const found = await suggestQuickBooksMapping(ctx, run.id, draft.categories.filter(c => !c.id).map(c => c.name), matcher);
  const taken = new Set(draft.banks.map(b => b.id));
  for (const b of draft.banks) {
    const match = !b.id && found.banks.find(s => s.name === b.name && !taken.has(s.sourceAccountId));
    if (match) Object.assign(b, { id: match.sourceAccountId, by: 'payments' });
  }
  for (const c of draft.categories) {
    const match = !c.id && found.categories.find(s => s.name === c.name);
    if (match) Object.assign(c, { id: match.id, by: 'ai' });
  }
  return draft;
}

/** Pair a scan's accounts and categories with Ducat's. The first call makes a draft; later ones correct it. */
export async function mapQuickBooks(
  ctx: Ctx, runId: string, corrections: QbCorrections, matcher: CategoryMatcher | null | undefined,
): Promise<QbDraft> {
  const run = await openScan(ctx, runId);
  const draft = (await readPlan(ctx, runId))?.draft ?? await firstDraft(ctx, run, matcher);
  const correct = (list: Choice[], changes: { name: string; id: string | null; kind?: string }[] | undefined, what: string) => {
    for (const change of changes ?? []) {
      const item = list.find(x => x.name === change.name && (!change.kind || (x as { kind?: string }).kind === change.kind));
      if (!item) return fail('validation', `This scan has no QuickBooks ${what} named "${change.name}". Use the full name as listed.`);
      item.id = change.id;
      item.by = 'you';
    }
  };
  correct(draft.banks, corrections.banks, 'account');
  correct(draft.categories, corrections.categories, 'category');
  correct(draft.tracking, corrections.tracking, 'class or location');
  // a changed mapping is a different import: whatever was previewed before no longer stands
  await savePlan(ctx, runId, { draft });
  return draft;
}

export interface QbPreviewOptions {
  /** Also take the only match by amount and date when the payee does not prove it. */
  includePossible?: boolean;
  /** Ducat accounts whose category stays as it is: payments in them are linked, not changed. */
  keepAccounts?: string[];
}

export interface QbPlanPreview {
  approval: string | null;
  updates: number;
  links: number;
  counts: Record<'ready' | 'possible' | 'needs_journal' | 'needs_a_choice' | 'left_out' | 'no_bank_match' | 'already_imported', number>;
  netIncome: number;
  cash: number;
  accounts: { id: string; name: string; amount: number }[];
  /** The category changes behind those totals, largest first. */
  moves: { from: string; to: string; payments: number; amount: number }[];
  held: { reason: string; payments: number; amount: number }[];
  unmatchedBank: number;
}

const groupOf = ({ candidates, issue }: QbReview['rows'][number]): keyof QbPlanPreview['counts'] => {
  if (candidates.some(c => c.blocked === 'Already reviewed')) return 'already_imported';
  if (issue) return 'left_out';
  if (!candidates.length) return 'no_bank_match';
  if (candidates.every(c => c.blocked)) return 'left_out';
  if (candidates.some(c => c.suggested)) return 'ready';
  if (candidates.every(c => c.blocked || c.caution)) return 'needs_journal';
  return candidates.some(c => c.sole) ? 'possible' : 'needs_a_choice';
};

/** Work out what the import would change, and keep exactly that for approval. Nothing posts. */
export async function planQuickBooks(ctx: Ctx, runId: string, options: QbPreviewOptions): Promise<QbPlanPreview> {
  const run = await openScan(ctx, runId);
  const draft = (await readPlan(ctx, runId))?.draft;
  if (!draft) return fail('conflict', 'Map the accounts and categories first, with quickbooks_map.');
  const paired = draft.banks.filter(b => b.id);
  if (!paired.length) fail('validation', 'Pair at least one QuickBooks bank or card with a Ducat account.');
  if (new Set(paired.map(b => b.id)).size !== paired.length) fail('validation', 'Two QuickBooks accounts are paired with the same Ducat account.');
  const chart = new Map((await listAccounts(ctx)).map(a => [a.id, a]));
  const keep = new Set(options.keepAccounts);
  for (const id of keep) if (!chart.has(id)) fail('validation', 'keep_account_ids has an account that is not in this company.');

  const preview: QbPlanPreview = {
    approval: null, updates: 0, links: 0, netIncome: 0, cash: 0, accounts: [], moves: [], held: [], unmatchedBank: 0,
    counts: { ready: 0, possible: 0, needs_journal: 0, needs_a_choice: 0, left_out: 0, no_bank_match: 0, already_imported: 0 },
  };
  const deltas = new Map<string, number>();
  const moves = new Map<string, QbPlanPreview['moves'][number]>();
  const held = new Map<string, QbPlanPreview['held'][number]>();
  const batches: QbBatch[] = [];
  const names = (lines: QbAllocation[]) => [...new Set(lines.map(l => chart.get(l.accountId)?.name ?? 'Unknown'))].join(' + ') || 'Not posted';

  for (const bank of paired) {
    const lines = run.source.rows.filter(r => r.bank === bank.name).flatMap(r => r.lines);
    const categories = new Set(lines.map(l => l.category));
    const tags = new Set(lines.flatMap(l => ['class:' + l.className, 'department:' + l.department]));
    const mapping: QbMapping = {
      bank: bank.name, sourceAccountId: bank.id!,
      categories: draft.categories.flatMap(c => c.id && categories.has(c.name) ? [{ name: c.name, id: c.id }] : []),
      tracking: draft.tracking.flatMap(t => t.id && tags.has(t.kind + ':' + t.name) ? [{ name: t.name, kind: t.kind, id: t.id }] : []),
    };
    const review = await previewQuickBooks(ctx, runId, mapping);
    preview.unmatchedBank += review.unmatched.length;
    const decided: { date: string; decision: QbDecision }[] = [];
    for (const item of review.rows) {
      const group = groupOf(item);
      preview.counts[group]++;
      const { row, target } = item;
      if (group === 'needs_journal') {
        const reason = item.candidates.find(c => c.caution)!.caution!;
        const sum = held.get(reason) ?? { reason, payments: 0, amount: 0 };
        sum.payments++;
        sum.amount += row.amount;
        held.set(reason, sum);
      }
      const t = item.candidates.find(c => c.suggested || (options.includePossible && c.sole));
      if (!t) continue;
      const kept = !t.same && !!t.entryId && t.current.length > 0 && t.current.every(l => keep.has(l.accountId));
      decided.push({ date: row.date, decision: {
        key: row.key, transactionId: t.id, action: kept ? 'keep' : 'apply', usePayee: false, useMemo: false, revision: t.revision,
      } });
      if (kept || t.same) {
        preview.links++;
        continue;
      }
      preview.updates++;
      if (!t.current.length) preview.cash += row.amount;
      for (const [allocations, sign] of [[t.current, -1], [target, 1]] as const) {
        for (const l of allocations) {
          const type = chart.get(l.accountId)?.type ?? '';
          const debit = -sign * Math.sign(row.amount) * l.amount;
          if (['expense', 'cogs', 'other_expense', 'income', 'other_income'].includes(type)) preview.netIncome -= debit;
          deltas.set(l.accountId, (deltas.get(l.accountId) ?? 0) +
            (['asset', 'expense', 'cogs', 'other_expense'].includes(type) ? debit : -debit));
        }
      }
      const from = names(t.current), to = names(target);
      const move = moves.get(from + '\n' + to) ?? { from, to, payments: 0, amount: 0 };
      move.payments++;
      move.amount += row.amount;
      moves.set(from + '\n' + to, move);
    }
    decided.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i < decided.length; i += BATCH) {
      batches.push({ batch: randomUUID(), mapping, decisions: decided.slice(i, i + BATCH).map(d => d.decision) });
    }
  }
  preview.accounts = [...deltas].filter(([, amount]) => amount)
    .map(([id, amount]) => ({ id, name: chart.get(id)?.name ?? 'Unknown', amount }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  preview.moves = [...moves.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  preview.held = [...held.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  if (batches.length) preview.approval = qbDigest(batches).slice(0, 16);
  await savePlan(ctx, runId, { draft, approval: preview.approval ?? undefined, batches });
  return preview;
}

export interface QbProgress { applied: number; remaining: number; stopped: string | null }

/**
 * Apply what was previewed, batch by batch, until it is done or the time is up. Each batch is whole or not at all and
 * carries its own id, so calling again goes on where this left off and never applies one twice.
 */
export async function applyQuickBooksPlan(
  ctx: Ctx, runId: string, approval: string, apply: (ctx: Ctx, runId: string, batch: QbBatch) => Promise<unknown>, until: number,
): Promise<QbProgress> {
  await openScan(ctx, runId);
  const plan = await readPlan(ctx, runId);
  if (!plan?.batches?.length || plan.approval !== approval) {
    return fail('conflict', 'That approval is not the latest preview. Run quickbooks_preview again and use its approval.');
  }
  const done = new Set((await ctx.db.query<{ id: string }>(
    'select id from quickbooks_runs where company_id=$1 and id=any($2::uuid[])', [ctx.companyId, plan.batches.map(b => b.batch)],
  )).map(r => r.id));
  const left = plan.batches.filter(b => !done.has(b.batch));
  let applied = 0, stopped: string | null = null;
  while (left.length && (!applied || Date.now() < until)) {
    try {
      await apply(ctx, runId, left[0]!);
    } catch (err) {
      if (!(err instanceof FlorinError) || !applied) throw err;
      stopped = err.message;
      break;
    }
    applied += left.shift()!.decisions.length;
  }
  return { applied, remaining: left.reduce((n, b) => n + b.decisions.length, 0), stopped };
}

/** Undo everything applied from a scan, newest batch first. Calling again goes on where this left off. */
export async function undoQuickBooksScan(ctx: Ctx, runId: string, until: number): Promise<{ undone: number; remaining: number; stopped: string | null }> {
  requireQbUser(ctx);
  const left = await ctx.db.query<{ id: string; matches: number }>(
    `select id, jsonb_array_length(receipt->'changes') as matches from quickbooks_runs
      where company_id=$1 and receipt->>'scan'=$2 and undone_at is null order by created_at desc, id`, [ctx.companyId, runId]);
  if (!left.length) return fail('not_found', 'Nothing from that scan is left to undo.');
  let undone = 0, stopped: string | null = null;
  while (left.length && (!undone || Date.now() < until)) {
    try {
      await undoQuickBooks(ctx, left[0]!.id);
    } catch (err) {
      if (!(err instanceof FlorinError) || !undone) throw err;
      stopped = err.message;
      break;
    }
    undone += left.shift()!.matches;
  }
  return { undone, remaining: left.reduce((n, b) => n + b.matches, 0), stopped };
}
