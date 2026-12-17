import { audit, emit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requirePost, requireRead } from './ctx';
import type { AccountType } from './accounts';
import { ensureContact, getEntries, getEntry, postEntryIn, reverseEntryIn, type Entry, type EntryLine, type LineInput } from './entries';
import { addDays } from './money';
import { closedThrough } from './periods';
import { qbDigest, type QbRow, type QbSource } from './quickbooks-source';
import { linesForCategorization, type TxnStatus } from './transactions';

export interface QbMapping {
  bank: string;
  sourceAccountId: string;
  categories: { name: string; id: string }[];
  tracking: { name: string; kind: 'class' | 'department'; id: string }[];
}

export interface QbAllocation {
  accountId: string;
  amount: number;
  classId?: string | null;
  departmentId?: string | null;
}

export interface QbCandidate {
  id: string;
  date: string;
  description: string;
  merchant: string;
  reference: string;
  status: TxnStatus;
  entryId: string | null;
  contact: string;
  memo: string;
  current: QbAllocation[];
  blocked?: string;
  changed?: string;
  /** Why using QuickBooks here would misstate profit on its own. Never chosen without asking. */
  caution?: string;
  same: boolean;
  /** Safe to choose without asking: the only match both ways, with the payee or reference to prove it. */
  suggested: boolean;
  /** The only match both ways by amount and date, with nothing else to prove it. */
  sole: boolean;
  /** Everything about this pairing that an approval relies on. Applying checks it has not changed. */
  revision: string;
}

export interface QbReview {
  rows: { row: QbRow; target: QbAllocation[]; candidates: QbCandidate[]; issue?: string }[];
  unmatched: { id: string; date: string; name: string; amount: number }[];
}

export interface QbDecision {
  key: string;
  transactionId: string;
  action: 'apply' | 'keep';
  usePayee: boolean;
  useMemo: boolean;
  revision: string;
}

export interface QbLink {
  sourceKey: string;
  transactionId: string;
  runId: string;
  fingerprint: string;
  entryId: string;
  payeeId: string | null;
}

export interface QbReceipt {
  mapping: QbMapping;
  decisions: QbDecision[];
  actor: string;
  /** The scan this came from. A long history is applied in batches, each with its own receipt, under one scan. */
  scan?: string;
  changes: {
    transactionId: string;
    name: string;
    date: string;
    amount: number;
    before: QbAllocation[];
    after: QbAllocation[];
    beforeId: string | null;
    entryId: string;
    reversalId?: string;
    prior?: QbLink;
    posted: boolean;
  }[];
}

export interface QbRun {
  id: string;
  source: QbSource;
  receipt: QbReceipt | null;
  undone: boolean;
}

export interface QbStatus {
  configured: boolean;
  connection: { id: string; name: string; realm: string; environment: string } | null;
  /** One per scan, with what was undone listed apart from what still stands. `batches` are the imports applied from it, oldest first; a scan still open has none. */
  runs: { id: string; label: string; created: string; applied: boolean; undone: boolean; batches: string[]; matches: number }[];
  mappings: QbMapping[];
  /** The latest ask for the Ducat team to do the import, within 90 days. */
  help?: MigrationRequest | null;
}

/** A signed-in owner or accountant, or a client they connected over MCP and granted ledger:post. Never a text message. */
export function requireQbUser(ctx: Ctx) {
  if (ctx.actor.kind !== 'agent' || ctx.actor.channel !== 'mcp') requireHumanAdmin(ctx);
  requireRead(ctx);
  requirePost(ctx);
  if (!ctx.userId) fail('forbidden', 'Sign in to import transactions.');
}

export async function quickBooksHistory(ctx: Ctx): Promise<Pick<QbStatus, 'runs' | 'mappings'>> {
  requireQbUser(ctx);
  const [runs, mappings] = await Promise.all([
    ctx.db.query<QbStatus['runs'][number]>(
      `select coalesce(receipt->>'scan', id::text) as id, min(source->>'label') as label, min(created_at) as created,
              receipt is not null as applied, undone_at is not null as undone,
              coalesce(array_agg(id::text order by created_at, id) filter (where receipt is not null), '{}') as batches,
              coalesce(sum(jsonb_array_length(receipt->'changes')), 0)::int as matches
         from quickbooks_runs where company_id = $1 and (receipt is not null or
           (user_id = $2 and created_at > now() - interval '24 hours'))
         group by 1, receipt is not null, undone_at is not null order by 3 desc limit 30`, [ctx.companyId, ctx.userId],
    ),
    // the latest choices for each QuickBooks account, however many batches it took
    ctx.db.query<{ mapping: QbMapping }>(
      `select distinct on (receipt->'mapping'->>'bank') receipt->'mapping' as mapping
         from quickbooks_runs where company_id = $1 and receipt is not null and undone_at is null
         order by receipt->'mapping'->>'bank', created_at desc`, [ctx.companyId],
    ),
  ]);
  return { runs, mappings: mappings.map(r => r.mapping) };
}

const MAX_SOURCE_BYTES = 16_000_000;
const MAX_ROWS = 20_000;
const MAX_BANK_ROWS = 50_000;
const DAYS_APART = 3;
const MAX_EQUAL = 25;

export async function stageQuickBooks(ctx: Ctx, source: QbSource): Promise<QbRun> {
  requireQbUser(ctx);
  if (!source.rows.length) fail('validation', 'No purchases or deposits found for this period.');
  if (source.rows.length > MAX_ROWS || Buffer.byteLength(JSON.stringify(source)) > MAX_SOURCE_BYTES) {
    fail('validation', 'That is more than 20,000 payments at once. Import a few years at a time.');
  }
  await ctx.db.query(`delete from quickbooks_runs where company_id = $1 and receipt is null
    and created_at < now() - interval '24 hours'`, [ctx.companyId]);
  const [r] = await ctx.db.query<{ id: string }>(
    `insert into quickbooks_runs (company_id, user_id, source) values ($1, $2, $3::jsonb) returning id`,
    [ctx.companyId, ctx.userId, JSON.stringify(source)],
  );
  return quickBooksRun(ctx, r!.id);
}

export async function quickBooksRun(ctx: Ctx, id: string, lock = false): Promise<QbRun> {
  requireQbUser(ctx);
  const [run] = await ctx.db.query<QbRun>(
    `select id, source, receipt, undone_at is not null as undone from quickbooks_runs
      where company_id = $1 and id = $2 and (receipt is not null or
        (user_id = $3 and created_at > now() - interval '24 hours')) ${lock ? 'for update' : ''}`,
    [ctx.companyId, id, ctx.userId],
  );
  if (!run) fail('not_found', 'Import missing or expired. Start a new scan.');
  return run;
}

type BankRow = {
  id: string; amount: number; date: string; description: string; merchant: string; reference: string;
  status: TxnStatus; entryId: string | null; pending: boolean; transfer: boolean; shared: boolean;
  scheduled: boolean; proposal: boolean;
};

async function bankContext(ctx: Ctx, id: string, lock: boolean): Promise<Bank> {
  const [bank] = await ctx.db.query<{ ledger: string; kind: string; signed: string | null }>(
    `select a.id as ledger, s.kind,
            (select max(statement_date)::text from reconciliations where company_id = s.company_id and account_id = a.id) as signed
       from source_accounts s join accounts a on s.ledger_account_id = a.id
       join companies c on c.id = s.company_id join connections p on p.id = s.connection_id
      where s.company_id = $1 and s.id = $2 and a.is_active and p.status <> 'disconnected'
        and s.kind in ('checking','savings','credit_card','other') and s.currency = 'USD' and c.base_currency = 'USD'
      ${lock ? 'for update of a, s' : ''}`, [ctx.companyId, id],
  );
  if (!bank) fail('validation', 'Choose an active USD bank, card or treasury account in this company.');
  if (lock) {
    // Re-read after taking the same account lock as statement sign-off.
    return bankContext(ctx, id, false);
  }
  return { ...bank, closed: await closedThrough(ctx) };
}
type Bank = { ledger: string; kind: string; signed: string | null; closed: string | null };

async function bankRows(ctx: Ctx, sourceId: string, from: string, to: string, ids?: string[]): Promise<BankRow[]> {
  return ctx.db.query<BankRow>(
    `select t.id, t.amount, t.posted_date::text as date, t.description, coalesce(t.merchant_name, '') as merchant,
        t.external_id as reference, t.status, t.entry_id as "entryId", t.pending,
        coalesce(t.raw->>'_ownTransfer','') = 'true' or t.suggestion->>'method' = 'transfer' as transfer,
        exists(select 1 from source_transactions x where x.company_id=t.company_id and x.entry_id=t.entry_id and x.id<>t.id) as shared,
        exists(select 1 from amortization_schedules s where s.company_id=t.company_id and s.transaction_id=t.id and s.status='active') as scheduled,
        exists(select 1 from proposals p where p.company_id=t.company_id and p.status='open' and
          (p.source_transaction_id=t.id or p.payload->>'transactionIdA'=t.id::text or
           p.payload->>'transactionIdB'=t.id::text or p.payload->>'entryId'=t.entry_id::text)) as proposal
       from source_transactions t where t.company_id=$1 and t.source_account_id=$2 and t.currency='USD'
       and (($5::uuid[] is null and t.posted_date between $3 and $4) or t.id=any($5::uuid[]))
       order by t.posted_date, t.id limit ${MAX_BANK_ROWS + 1}`, [ctx.companyId, sourceId, from, to, ids ?? null],
  );
}

function guard(bank: Bank, t: BankRow, e: Entry | undefined, accounts: Chart): string | undefined {
  if (t.pending || t.status === 'pending') return 'Pending settlement';
  if (t.status === 'excluded') return 'Excluded';
  if (t.shared || t.transfer) return 'Transfer or shared entry';
  if (t.scheduled) return 'Active amortization';
  if (t.proposal || t.status === 'proposed') return 'Resolve the open proposal first';
  if (bank.closed && t.date <= bank.closed) return 'Closed period';
  if (bank.signed && t.date <= bank.signed) return 'Signed statement';
  if (t.entryId && (!e || e.sourceType !== 'bank' || e.sourceId !== t.id || e.reversedByEntryId || e.date !== t.date)) {
    return 'Separate journal or date correction';
  }
  if (e) {
    const lines = e.lines.filter(l => l.accountId === bank.ledger);
    if (lines.length !== 1 || lines[0]!.debit - lines[0]!.credit !== t.amount ||
        e.lines.some(l => l.accountId !== bank.ledger && (!accounts.has(l.accountId) || (l.credit - l.debit) * Math.sign(t.amount) <= 0))) {
      return 'Transfer, inactive account or mixed posting';
    }
    if (new Set(e.lines.map(l => l.contactId)).size > 1) return 'Multiple contacts';
  }
}

type Chart = Map<string, { name: string; type: AccountType; subtype: string | null }>;

// QuickBooks settles these with journal entries (payroll, prepaid and accrual schedules), which an import does not read.
// Moving only the payment there takes the cost or income off the profit and loss for good.
const JOURNALED = new Set(['payroll_liability', 'current_liability', 'current_asset', 'accounts_payable', 'accounts_receivable']);

function cautionFor(current: QbAllocation[], target: QbAllocation[], accounts: Chart): string | undefined {
  const moved = target.map(l => ({ id: l.accountId, account: accounts.get(l.accountId) }))
    .find(({ id, account }) => account && JOURNALED.has(account.subtype ?? '') && !current.some(l => l.accountId === id));
  return moved && `QuickBooks uses journal entries for ${moved.account!.name}, and those are not imported`;
}

async function chart(ctx: Ctx): Promise<Chart> {
  return new Map((await ctx.db.query<{ id: string; name: string; type: AccountType; subtype: string | null }>(
    `select a.id, a.name, a.type, a.subtype from accounts a where company_id=$1 and is_active
       and coalesce(subtype,'') not in ('bank','credit_card','clearing','processor')
       and not exists(select 1 from source_accounts s where s.ledger_account_id=a.id)`, [ctx.companyId],
  )).map(a => [a.id, a]));
}

async function linksFor(ctx: Ctx, keys: string[], ids: string[]): Promise<QbLink[]> {
  return ctx.db.query<QbLink>(
    `select source_key as "sourceKey", transaction_id as "transactionId", run_id as "runId", entry_id as "entryId",
            payee_id as "payeeId", fingerprint
       from quickbooks_links where company_id=$1 and (source_key=any($2::text[]) or transaction_id=any($3::uuid[]))
       order by source_key`, [ctx.companyId, keys, ids],
  );
}

const normalize = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
const categoryLines = (e: Entry | undefined, bank: Bank) => e?.lines.filter(l => l.accountId !== bank.ledger) ?? [];
const allocation = (l: EntryLine): QbAllocation => ({
  accountId: l.accountId, amount: l.debit + l.credit, classId: l.classId, departmentId: l.departmentId,
});

// Carry metadata only where the allocation is unambiguous. Never silently discard a local tag.
function pairLines(old: EntryLine[], next: QbAllocation[]): (EntryLine | undefined)[] | null {
  const left = [...old];
  const paired = next.map(n => {
    const i = left.findIndex(l => l.debit + l.credit === n.amount && l.accountId === n.accountId);
    return i === -1 ? undefined : left.splice(i, 1)[0];
  });
  for (const [i, n] of next.entries()) {
    if (paired[i]) continue;
    const matches = left.filter(l => l.debit + l.credit === n.amount);
    if (matches.length === 1) paired[i] = left.splice(left.indexOf(matches[0]!), 1)[0];
  }
  return left.some(l => l.tags.length || l.memo || l.classId || l.departmentId) ? null : paired;
}

function sameLines(old: QbAllocation[], next: QbAllocation[]): boolean {
  const sorted = (a: QbAllocation[]) => a.map(l => [l.accountId, l.amount, l.classId, l.departmentId].join('/')).sort();
  return JSON.stringify(sorted(old)) === JSON.stringify(sorted(next));
}

const fingerprint = (row: QbRow, target: QbAllocation[]) => qbDigest([row, target]);

/** `only` narrows it to the rows being applied. What a pairing's revision covers does not depend on the rest. */
async function inspect(ctx: Ctx, run: QbRun, mapping: QbMapping, only?: Set<string>) {
  const lock = !!only;
  if (run.receipt) fail('conflict', 'This import has already been applied.');
  const source = run.source.rows.filter(r => r.bank === mapping.bank && (!only || only.has(r.key)));
  if (!source.length) fail('validation', 'Select a QuickBooks account from this scan.');
  const bank = await bankContext(ctx, mapping.sourceAccountId, lock);
  const dates = source.map(r => r.date).sort();
  const from = dates[0]!, to = dates[dates.length - 1]!;
  const rows = await bankRows(ctx, mapping.sourceAccountId, addDays(from, -DAYS_APART), addDays(to, DAYS_APART));
  if (rows.length > MAX_BANK_ROWS) fail('validation', 'Too many bank records. Choose a shorter period.');
  const accounts = await chart(ctx);
  const categories = new Map(mapping.categories.map(c => [c.name, c.id]));
  if (mapping.categories.some(c => !accounts.has(c.id))) fail('validation', 'Select active category accounts in this company.');
  const available = await ctx.db.query<{ id: string; kind: string }>(
    'select id, kind from tracking_categories where company_id=$1 and is_active', [ctx.companyId],
  );
  const tracking = new Map<string, string>();
  for (const t of mapping.tracking) {
    if (!available.some(a => a.id === t.id && a.kind === t.kind)) fail('validation', 'Select active tracking categories in this company.');
    tracking.set(t.kind + ':' + t.name, t.id);
  }
  const links = await linksFor(ctx, source.map(r => r.key), rows.map(t => t.id));
  const byKey = new Map(links.map(l => [l.sourceKey, l]));
  const byTxn = new Map(links.map(l => [l.transactionId, l]));
  const candidates = new Map<string, BankRow[]>();
  const competition = new Map<string, number>();
  const crowded = new Set<string>();
  const byAmount = new Map<number, BankRow[]>();
  for (const t of rows) {
    const equal = byAmount.get(t.amount);
    if (equal) equal.push(t);
    else byAmount.set(t.amount, [t]);
  }
  for (const row of source) {
    const link = byKey.get(row.key);
    const hits = (byAmount.get(row.amount) ?? []).filter(t => Math.abs(Date.parse(t.date) - Date.parse(row.date)) <= DAYS_APART * 86400000 &&
      (!link || link.transactionId === t.id));
    // dozens of equal payments within a few days cannot be told apart by anyone: leave the row out, not the whole import
    if (hits.length > MAX_EQUAL) crowded.add(row.key);
    candidates.set(row.key, hits.length > MAX_EQUAL ? [] : hits);
    for (const t of hits) competition.set(t.id, (competition.get(t.id) ?? 0) + 1);
  }
  const entries = new Map((await getEntries(ctx, rows.flatMap(t => t.entryId && competition.has(t.id) ? [t.entryId] : []))).map(e => [e.id, e]));
  const items: QbReview['rows'] = source.map(row => {
    const link = byKey.get(row.key);
    const hits = candidates.get(row.key)!;
    let issue = row.issue;
    if (row.bankKind && (bank.kind === 'credit_card') !== (row.bankKind === 'credit_card')) issue = 'Bank and card account types differ';
    if (crowded.has(row.key)) issue = 'Too many equal payments that week';
    if (link && !hits.length) issue = 'Linked amount, date or account changed';
    const target: QbAllocation[] = row.lines.map(l => ({
      accountId: categories.get(l.category) ?? '', amount: l.amount,
      classId: l.className ? tracking.get('class:' + l.className) : undefined,
      departmentId: l.department ? tracking.get('department:' + l.department) : undefined,
    }));
    if (!issue && target.some((l, i) => !l.accountId || (row.lines[i]!.className && !l.classId) || (row.lines[i]!.department && !l.departmentId))) {
      issue = 'Missing category or tracking mapping';
    }
    if (!issue && (!target.length || target.some(l => !Number.isSafeInteger(l.amount) || l.amount <= 0) ||
        target.reduce((sum,l) => sum + l.amount, 0) !== Math.abs(row.amount))) issue = 'Unbalanced allocation';
    const match = (t: BankRow): QbCandidate => {
      const e = entries.get(t.entryId ?? '');
      const old = categoryLines(e, bank);
      const paired = pairLines(old, target);
      const current = old.map(allocation);
      const same = !!paired && sameLines(current, target.map((l,i) => ({
        ...l, classId: l.classId ?? paired[i]?.classId, departmentId: l.departmentId ?? paired[i]?.departmentId,
      })));
      let blocked = guard(bank, t, e, accounts);
      if (!paired) blocked = 'Split would lose local details';
      if (!link && byTxn.has(t.id)) blocked = 'Already linked to another source';
      let changed: string | undefined;
      if (link) {
        if (link.entryId !== t.entryId) changed = 'Ducat changed since import';
        else if (link.fingerprint !== fingerprint(row, target)) changed = 'Source or mapping changed';
        else blocked = 'Already reviewed';
      }
      const payee = normalize(row.name);
      const strong = (payee && t.date === row.date && [t.merchant, t.description, e?.lines[0]?.contactName ?? ''].some(s => normalize(s) === payee)) ||
        (row.reference === t.reference && !/^Row \d+$/.test(row.reference));
      const caution = same ? undefined : cautionFor(current, target, accounts);
      const sole = !issue && !blocked && !changed && !caution && hits.length === 1 && competition.get(t.id) === 1 &&
        (!e || same || e.actorKind !== 'user') && t.date.slice(0,7) === row.date.slice(0,7);
      const candidate = {
        id: t.id, date: t.date, description: t.description, merchant: t.merchant, reference: t.reference, status: t.status,
        entryId: t.entryId, contact: e?.lines[0]?.contactName ?? '', memo: e?.memo ?? '', current, blocked, changed, caution, same,
      };
      return {
        ...candidate, sole, suggested: sole && !!strong,
        revision: qbDigest([run.id, mapping.sourceAccountId, bank, row, target, issue ?? null, candidate]),
      };
    };
    return { row, target, candidates: hits.map(match), issue };
  });
  const unmatched = rows.filter(t => t.date >= from && t.date <= to && !competition.has(t.id))
    .map(t => ({ id: t.id, date: t.date, name: t.merchant || t.description, amount: t.amount }));
  const review: QbReview = { rows: items, unmatched };
  return { review, bank, byKey, entries };
}

export async function previewQuickBooks(ctx: Ctx, runId: string, mapping: QbMapping): Promise<QbReview> {
  return (await inspect(ctx, await quickBooksRun(ctx, runId), mapping)).review;
}

async function lockSelection(ctx: Ctx, ids: string[]) {
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length) {
    fail('validation', 'Choose 1–100 distinct bank transactions.');
  }
  const members = await ctx.db.query(
    `select 1 from memberships where company_id=$1 and user_id=$2 and role in ('owner','accountant') for share`,
    [ctx.companyId, ctx.userId],
  );
  if (!members.length) fail('forbidden', 'You no longer have access to change these books.');
  const locked = await ctx.db.query(
    `select id from source_transactions where company_id=$1 and id=any($2::uuid[]) order by id for update`, [ctx.companyId, ids],
  );
  if (locked.length !== ids.length) fail('conflict', 'A bank transaction is no longer available.');
  await ctx.db.query('select id from companies where id=$1 for update', [ctx.companyId]);
}

async function setPosted(ctx: Ctx, transactionId: string, entryId: string) {
  await ctx.db.query(
    `update source_transactions set status='posted', entry_id=$3 where company_id=$1 and id=$2`, [ctx.companyId, transactionId, entryId],
  );
  await emit(ctx.db, ctx.companyId, 'transaction.posted', { transactionId, entryId, actor: ctx.actor.label });
}

async function saveLink(ctx: Ctx, link: QbLink) {
  await ctx.db.query(
    `insert into quickbooks_links(company_id,source_key,transaction_id,run_id,entry_id,fingerprint,payee_id)
      values($1,$2,$3,$4,$5,$6,$7)
      on conflict(company_id,source_key) do update set run_id=excluded.run_id, entry_id=excluded.entry_id,
        fingerprint=excluded.fingerprint, payee_id=excluded.payee_id`,
    [ctx.companyId, link.sourceKey, link.transactionId, link.runId, link.entryId, link.fingerprint, link.payeeId],
  );
}

/**
 * Apply up to 100 approved matches from a scan as one batch: all of them, or none. The scan stays open, so a long
 * history goes in batch after batch, and each batch is undone on its own. `batch` is the caller's id for this one,
 * so sending it twice applies it once.
 */
export async function applyQuickBooks(ctx: Ctx, id: string, batch: string, mapping: QbMapping, decisions: QbDecision[]): Promise<QbRun> {
  requireQbUser(ctx);
  return ctx.db.tx(async db => {
    const c = { ...ctx, db };
    const run = await quickBooksRun(c, id, true);
    if (run.receipt) fail('conflict', 'This import has already been applied.');
    const [done] = await db.query<QbRun>(`select id, source, receipt, undone_at is not null as undone
      from quickbooks_runs where company_id=$1 and id=$2`, [c.companyId, batch]);
    if (done) {
      if (done.receipt?.scan === id && !done.undone && qbDigest(decisions.map(d => [d.key, d.revision, d.action, d.usePayee, d.useMemo])) ===
          qbDigest(done.receipt.decisions.map(d => [d.key, d.revision, d.action, d.usePayee, d.useMemo]))) return done;
      fail('conflict', 'This import has already been applied.');
    }
    const keys = new Set(decisions.map(d => d.key));
    if (keys.size !== decisions.length) fail('validation', 'Select a document only once.');
    await lockSelection(c, decisions.map(d => d.transactionId));
    if (run.source.online && !(await db.query('select id from quickbooks_connections where company_id=$1 and id=$2 for share',
      [c.companyId, run.source.online.connectionId])).length) fail('conflict', 'The QuickBooks connection changed.');
    const { review, bank, byKey, entries } = await inspect(c, run, mapping, keys);
    const applied: QbSource = { ...run.source, warnings: [], rows: review.rows.map(r => r.row) };
    await db.query(`insert into quickbooks_runs (id, company_id, user_id, source) values ($1,$2,$3,$4::jsonb)`,
      [batch, c.companyId, c.userId, JSON.stringify(applied)]);
    const receipt: QbReceipt = {
      mapping, decisions, actor: c.actor.label, scan: id, changes: [],
    };
    for (const decision of decisions) {
      const item = review.rows.find(r => r.row.key === decision.key);
      const t = item?.candidates.find(t => t.id === decision.transactionId);
      if (!item || item.issue || !t || t.blocked || t.revision !== decision.revision) {
        fail('conflict', 'The books or matches changed. Find matches again before applying.');
      }
      const { row, target } = item;
      const old = entries.get(t.entryId ?? '');
      const keep = decision.action === 'keep';
      if (keep && (!old || decision.usePayee || decision.useMemo)) fail('validation', 'Only posted entries can be linked without changes.');
      const replaceContact = decision.usePayee && !!row.name && row.name !== t.contact;
      const replaceMemo = decision.useMemo && !!row.memo && row.memo !== t.memo;
      const posted = !keep && (!t.same || replaceContact || replaceMemo);
      let entryId = t.entryId;
      const prior = byKey.get(row.key);
      let payeeId = prior && prior.entryId === entryId ? prior.payeeId : null;
      let reversalId: string | undefined;
      if (posted) {
        const contactName = replaceContact ? row.name : old ? '' : t.merchant;
        const contactId = contactName ? await ensureContact(db, c.companyId, contactName, row.amount > 0 ? 'customer' : 'vendor')
          : old?.lines[0]?.contactId ?? null;
        if (replaceContact) payeeId = contactId;
        const lines = linesForCategorization({ amount: row.amount, ledgerAccountId: bank.ledger }, { splits: target }, contactId);
        const paired = pairLines(categoryLines(old, bank), target)!;
        for (const [i, line] of lines.entries()) {
          const original = i === 0 ? old?.lines.find(l => l.accountId === bank.ledger) : paired[i - 1];
          if (original) {
            line.tags = original.tags;
            line.memo = original.memo;
            line.classId ??= original.classId;
            line.departmentId ??= original.departmentId;
          }
        }
        if (old) reversalId = await reverseEntryIn(c, db, old.id);
        entryId = await postEntryIn(c, db, {
          date: t.date, memo: replaceMemo ? row.memo : old?.memo ?? (t.merchant || t.description),
          sourceType: 'bank', sourceId: t.id, lines,
          explanation: `QuickBooks · ${run.source.label} · ${row.reference} · ${row.date}`,
        });
        await setPosted(c, t.id, entryId);
      }
      if (!entryId) fail('validation', 'A link must point to a posted entry.');
      await saveLink(c, { sourceKey: row.key, transactionId: t.id, runId: batch, entryId, payeeId, fingerprint: fingerprint(row, target) });
      receipt.changes.push({
        transactionId: t.id, name: row.name || t.merchant || t.description, date: t.date, amount: row.amount,
        before: t.current, after: posted ? target : t.current, beforeId: t.entryId, entryId,
        reversalId, prior, posted,
      });
    }
    await db.query('update quickbooks_runs set receipt=$3::jsonb, applied_at=now() where company_id=$1 and id=$2',
      [c.companyId, batch, JSON.stringify(receipt)]);
    await audit(c, 'quickbooks.applied', 'quickbooks_run', batch, { changes: receipt.changes });
    return { id: batch, source: applied, receipt, undone: false };
  });
}

export async function undoQuickBooks(ctx: Ctx, id: string): Promise<QbRun> {
  requireQbUser(ctx);
  return ctx.db.tx(async db => {
    const c = { ...ctx, db };
    const run = await quickBooksRun(c, id, true);
    if (run.undone) return run;
    if (!run.receipt) fail('conflict', 'This import has not been applied.');
    const { changes, mapping } = run.receipt;
    const ids = changes.map(change => change.transactionId);
    await lockSelection(c, ids);
    const bank = await bankContext(c, mapping.sourceAccountId, true);
    const txns = await bankRows(c, mapping.sourceAccountId, '1900-01-01', '2200-12-31', ids);
    const links = await linksFor(c, [], ids);
    const accounts = await chart(c);
    const restored = [];
    for (const change of changes) {
      const t = txns.find(t => t.id === change.transactionId);
      const link = links.find(l => l.transactionId === change.transactionId);
      if (!t || link?.runId !== id || t.entryId !== change.entryId || t.amount !== change.amount || t.date !== change.date) {
        fail('conflict', 'A transaction changed after import. No changes were undone.');
      }
      let entryId: string | null = t.entryId;
      if (change.posted) {
        const blocked = guard(bank, t, await getEntry(c, change.entryId), accounts);
        if (blocked) fail('conflict', `Cannot undo this import. ${blocked}.`);
        const reversed = await reverseEntryIn(c, db, change.entryId);
        entryId = null;
        if (change.beforeId) {
          const old = await getEntry(c, change.beforeId);
          const lines: LineInput[] = old.lines;
          entryId = await postEntryIn(c, db, {
            date: old.date, memo: old.memo, sourceType: 'bank', sourceId: t.id, lines,
            explanation: `Undo QuickBooks import · Restores entry #${old.entryNumber}`,
          });
          await setPosted(c, t.id, entryId);
        }
        restored.push({ transactionId: t.id, reversed, entryId });
      }
      await db.query('delete from quickbooks_links where company_id=$1 and transaction_id=$2', [c.companyId, t.id]);
      if (change.prior) {
        await saveLink(c, { ...change.prior, entryId: change.prior.entryId === change.beforeId && entryId ? entryId : change.prior.entryId });
      }
    }
    await db.query('update quickbooks_runs set undone_at=now() where company_id=$1 and id=$2', [c.companyId, id]);
    await audit(c, 'quickbooks.undone', 'quickbooks_run', id, { restored });
    return { ...run, undone: true };
  });
}

/** A company's ask for the Ducat team to bring its QuickBooks books over for it. */
export interface MigrationRequest {
  id: string;
  created: string;
  note: string | null;
}

/** What the team needs to pick a request up: who asked, for which books, and what is connected so far. */
export interface MigrationRequestDetail extends MigrationRequest {
  company: { id: string; name: string };
  requester: { name: string; email: string } | null;
  quickBooks: { name: string; realm: string; environment: string } | null;
  feeds: number;
  transactions: number;
  /** True when this request is the one that let the team in. */
  allowedSupport: boolean;
}

/** The company's latest request, if it made one in the last 90 days. */
export async function migrationRequest(ctx: Ctx): Promise<MigrationRequest | null> {
  requireRead(ctx);
  const [row] = await ctx.db.query<{ id: string; created_at: Date; note: string | null }>(
    `select id, created_at, note from migration_requests
      where company_id = $1 and source = 'quickbooks' and created_at > now() - interval '90 days'
      order by created_at desc limit 1`,
    [ctx.companyId],
  );
  return row ? { id: row.id, created: new Date(row.created_at).toISOString(), note: row.note } : null;
}

/**
 * Asks the Ducat team to do the QuickBooks import. The team can only help with books it can see, so this also
 * allows support access, which the owner can take back in Settings at any time.
 */
export async function requestMigration(ctx: Ctx, note: string | null): Promise<MigrationRequestDetail> {
  requireHumanAdmin(ctx);
  requireRead(ctx);
  if (!ctx.userId) fail('forbidden', 'Sign in to ask for help.');
  const text = note?.trim().slice(0, 2000) || null;
  return ctx.db.tx(async db => {
    const [company] = await db.query<{ name: string; support_access: boolean }>(
      `select name, support_access from companies where id = $1 for update`, [ctx.companyId]);
    const [row] = await db.query<{ id: string; created_at: Date }>(
      `insert into migration_requests (company_id, requested_by, source, note) values ($1, $2, 'quickbooks', $3) returning id, created_at`,
      [ctx.companyId, ctx.userId, text],
    );
    const allowedSupport = !company!.support_access;
    if (allowedSupport) {
      await db.query(`update companies set support_access = true where id = $1`, [ctx.companyId]);
      await audit(ctx, 'support.access_allowed', 'company', ctx.companyId, { reason: 'migration_request' }, db);
    }
    await audit(ctx, 'migration.requested', 'migration_request', row!.id, { source: 'quickbooks' }, db);
    const [user] = await db.query<{ name: string; email: string }>(`select name, email from users where id = $1`, [ctx.userId]);
    const [qb] = await db.query<{ name: string; realm: string; environment: string }>(
      `select name, realm, environment from quickbooks_connections where company_id = $1`, [ctx.companyId]);
    const [counts] = await db.query<{ feeds: string; transactions: string }>(
      `select (select count(*) from source_accounts sa join connections c on c.id = sa.connection_id
                where sa.company_id = $1 and c.status <> 'disconnected') as feeds,
              (select count(*) from source_transactions where company_id = $1) as transactions`,
      [ctx.companyId],
    );
    return {
      id: row!.id, created: new Date(row!.created_at).toISOString(), note: text,
      company: { id: ctx.companyId, name: company!.name },
      requester: user ?? null,
      quickBooks: qb ?? null,
      feeds: Number(counts!.feeds), transactions: Number(counts!.transactions),
      allowedSupport,
    };
  });
}
