import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES, amortizationForTransaction, amortizeTransaction, bookHistory, categorizeTransaction, closeThrough, connect, createCompany, type Ctx, type Db,
  excludeTransaction, getEntry, getTransaction, historyChanges, importCsv, listAccounts, listTransactions, matchTransfer, migrate, postEntry, previewRestore,
  previewUndo, recategorizeTransaction, restoreBooks, restoreTransaction, reverseEntry, signUp, undoAmortization, undoChange,
} from '../src';

/** Taking one change back and leaving the rest, whenever it was made. */
let db: Db;
let n = 0;

async function newCompany() {
  n += 1;
  const user = await signUp(db, { email: `history${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Acme ${n}`, postingPolicy: 'review_all' });
  const owner: Ctx = {
    db, companyId: company.id, actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' }, userId: user.id, role: 'owner', scopes: new Set(ALL_SCOPES),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, acct: (code: string) => byCode.get(code)! };
}
/** Someone else, so what they do is a step of its own. */
const as = (ctx: Ctx, label: string): Ctx => ({ ...ctx, actor: { ...ctx.actor, label } });

async function feed(owner: Ctx, accountName: string, rows: [string, string, string][]) {
  await importCsv(owner, { accountName, csv: `Date,Description,Amount\n${rows.map((r) => r.join(',')).join('\n')}` });
  const all = (await listTransactions(owner, { limit: 500 })).transactions;
  return { all, by: (d: string) => all.find((t) => t.description === d)!.id };
}
const last = async (ctx: Ctx) => (await bookHistory(ctx)).items[0]!;
async function undo(ctx: Ctx, key: string, only?: string[]) {
  const p = await previewUndo(ctx, key, only);
  return undoChange(ctx, key, p.revision, only);
}
async function snapshot(owner: Ctx) {
  const balances = await db.query(
    `select a.code, to_char(e.entry_date, 'YYYY-MM') as month, sum(l.debit - l.credit) as net
       from entry_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
      where l.company_id = $1 group by 1, 2 having sum(l.debit - l.credit) <> 0 order by 1, 2`, [owner.companyId]);
  const transactions = await db.query(
    `select t.id, case when t.status = 'proposed' then 'needs_review' else t.status end as status,
            (select string_agg(l.account_id || ':' || l.debit || ':' || l.credit || ':' || coalesce(l.contact_id::text, '') || ':' || coalesce(l.memo, ''), ',' order by l.line_no)
               from entry_lines l where l.entry_id = t.entry_id) as lines,
            (select s.months from amortization_schedules s where s.transaction_id = t.id and s.status = 'active') as months
       from source_transactions t where t.company_id = $1 order by t.id`, [owner.companyId]);
  return { balances, transactions };
}
const code = async (ctx: Ctx, id: string) => (await getTransaction(ctx, id)).category[0]?.accountCode ?? null;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});
afterAll(async () => {
  await db.close();
});

describe('undoing one change', () => {
  it('takes back an old change, keeps what came after, and does it again', async () => {
    const { owner, acct } = await newCompany();
    const { by } = await feed(owner, 'Checking', [['2026-01-05', 'AWS', '-100.00'], ['2026-01-06', 'FIGMA', '-40.00']]);
    await categorizeTransaction(owner, by('AWS'), { accountId: acct('5100') });
    await recategorizeTransaction(as(owner, 'Bob'), by('AWS'), { accountId: acct('1500') });
    const mistake = await last(owner);
    await categorizeTransaction(as(owner, 'Cat'), by('FIGMA'), { accountId: acct('6200') });
    // made long before versions were kept: there is no moment to go back to, and it can still be undone
    await db.query(`update companies set versions_since = now() + interval '1 second' where id = $1`, [owner.companyId]);
    await db.query(`delete from book_versions where company_id = $1`, [owner.companyId]);
    const listed = (await bookHistory(owner)).items.find((i) => i.key === mistake.key)!;
    expect(listed).toMatchObject({ point: null, changes: 1, undoable: 1 });
    expect(await historyChanges(owner, mistake.key)).toMatchObject([{ description: 'AWS', amount: -10000, from: 'Hosting and Infrastructure', to: 'Equipment', blocked: null }]);

    const preview = await previewUndo(owner, mistake.key);
    expect(preview).toMatchObject({ changes: 1, reversals: 1, reposts: 1, netIncomeChange: -10000, bankChange: 0, skipped: [], postedIn: null });
    expect(await code(owner, by('AWS'))).toBe('1500');
    await undoChange(owner, mistake.key, preview.revision);
    expect([await code(owner, by('AWS')), await code(owner, by('FIGMA'))]).toEqual(['5100', '6200']);
    const step = await last(owner);
    expect(step).toMatchObject({ kind: 'undo', title: 'Undid: Changed 1 entry', undoable: 1 });
    await expect(previewUndo(owner, mistake.key)).resolves.toMatchObject({ changes: 0, skipped: [{ reason: 'Already undone', count: 1 }] });
    await expect(undo(owner, mistake.key)).rejects.toThrow(/nothing left to undo.*Already undone/);

    await undo(owner, step.key);
    expect(await code(owner, by('AWS'))).toBe('1500');
    expect((await last(owner)).title).toBe('Redid: Changed 1 entry');
    // and the first one can be taken back once more, through the copy that stands for it now
    await undo(owner, mistake.key);
    expect(await code(owner, by('AWS'))).toBe('5100');
  });

  it('undoes one of several changes, and leaves one that was changed again', async () => {
    const { owner, acct } = await newCompany();
    const { by } = await feed(owner, 'Checking', [['2026-01-05', 'A', '-10.00'], ['2026-01-06', 'B', '-20.00'], ['2026-01-07', 'C', '-30.00']]);
    for (const d of ['A', 'B', 'C']) await categorizeTransaction(owner, by(d), { accountId: acct('5100') });
    const step = await last(owner);
    expect(step).toMatchObject({ changes: 3, undoable: 3 });
    await recategorizeTransaction(as(owner, 'Bob'), by('C'), { accountId: acct('6200') });
    const parts = await historyChanges(owner, step.key);
    expect(parts.map((p) => [p.description, p.blocked])).toEqual([['C', 'Changed again since'], ['B', null], ['A', null]]);

    await undo(owner, step.key, [parts[1]!.id]);
    expect((await last(owner)).title).toBe('Undid: B');
    expect((await getTransaction(owner, by('B'))).status).toBe('needs_review');
    expect(await code(owner, by('A'))).toBe('5100');
    const rest = await undo(owner, step.key);
    expect(rest).toMatchObject({ changes: 1, skipped: expect.arrayContaining([{ reason: 'Changed again since', count: 1 }, { reason: 'Already undone', count: 1 }]) });
    expect(await code(owner, by('C'))).toBe('6200');
    await expect(previewUndo(owner, step.key, ['00000000-0000-0000-0000-000000000000'])).rejects.toMatchObject({ code: 'not_found' });
    await expect(previewUndo(owner, 'step-999999')).rejects.toMatchObject({ code: 'not_found' });
    await expect(previewUndo({ ...owner, role: 'viewer' }, step.key)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('handles journal entries, reversals, transfers and schedules', async () => {
    const { owner, acct } = await newCompany();
    await feed(owner, 'Checking', [['2026-02-01', 'TO SAVINGS', '-250.00'], ['2026-02-03', 'ANNUAL', '-1200.00']]);
    const { by } = await feed(owner, 'Savings', [['2026-02-02', 'FROM CHECKING', '250.00']]);
    const entry = await postEntry(as(owner, 'J'), { date: '2026-02-05', memo: 'Accrual', lines: [{ accountId: acct('6200'), debit: 700 }, { accountId: acct('3000'), credit: 700 }] });
    const posted = await last(owner);
    const withEntry = await snapshot(owner);
    await reverseEntry(as(owner, 'R'), entry.id);
    const reversed = await last(owner);
    expect((await previewUndo(owner, posted.key)).changes).toBe(0);
    await undo(owner, reversed.key);
    expect(await snapshot(owner)).toEqual(withEntry);
    expect((await previewUndo(owner, reversed.key)).skipped).toEqual([{ reason: 'Already undone', count: 1 }]);

    await matchTransfer(as(owner, 'T'), by('TO SAVINGS'), by('FROM CHECKING'));
    const transfer = await last(owner);
    const matched = await snapshot(owner);
    await recategorizeTransaction(as(owner, 'W'), by('TO SAVINGS'), { accountId: acct('6200') });
    const wrong = await last(owner);
    expect((await previewUndo(owner, transfer.key)).changes).toBe(0);
    // both sides go back to the transfer, even without a record of which the other side was
    await db.query(`delete from book_versions where company_id = $1`, [owner.companyId]);
    await undo(owner, wrong.key);
    expect(await snapshot(owner)).toEqual(matched);
    await undo(owner, transfer.key);
    expect((await getTransaction(owner, by('FROM CHECKING'))).status).toBe('needs_review');

    await categorizeTransaction(as(owner, 'X'), by('ANNUAL'), { accountId: acct('6200') });
    const plain = await snapshot(owner);
    await amortizeTransaction(as(owner, 'S'), by('ANNUAL'), { months: 12, startDate: '2026-02-01', expenseAccountId: acct('6200') });
    const spread = await snapshot(owner);
    const schedule = await last(owner);
    expect((await historyChanges(owner, schedule.key))[0]).toMatchObject({ description: 'ANNUAL', from: 'Software and Subscriptions', to: 'Spread over 12 months' });
    await undo(owner, schedule.key);
    expect(await snapshot(owner)).toEqual(plain);
    await undo(owner, (await last(owner)).key);
    expect(await snapshot(owner)).toEqual(spread);
    expect((await amortizationForTransaction(owner, by('ANNUAL')))!.entries).toHaveLength(12);
  });

  it('dates a correction to a closed month in the first open one', async () => {
    const { owner, acct } = await newCompany();
    const { by } = await feed(owner, 'Checking', [['2026-01-05', 'AWS', '-100.00']]);
    await categorizeTransaction(owner, by('AWS'), { accountId: acct('5100') });
    await recategorizeTransaction(as(owner, 'Bob'), by('AWS'), { accountId: acct('6200') });
    const step = await last(owner);
    await closeThrough(owner, '2026-01', { note: 'test' });
    const january = (await snapshot(owner)).balances.filter((b: any) => b.month === '2026-01');
    expect(await previewUndo(owner, step.key)).toMatchObject({ changes: 1, postedIn: 'February 2026', netIncomeChange: 0, closedMonths: [] });
    await undo(owner, step.key);
    expect((await snapshot(owner)).balances.filter((b: any) => b.month === '2026-01')).toEqual(january);
    expect(await code(owner, by('AWS'))).toBe('5100');
    expect((await getEntry(owner, (await getTransaction(owner, by('AWS'))).entryId!)).date).toBe('2026-02-01');
  });

  it.each([1, 2, 3])('undoes the latest change exactly and an older one alone, whatever was done (%i)', async (start) => {
    let seed = start * 104729;
    const rand = (max: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) % max;
    };
    const { owner, acct } = await newCompany();
    const rows = (sign: string): [string, string, string][] => Array.from({ length: 8 }, (_, i) => [`2026-0${1 + (i % 6)}-1${i}`, `ITEM ${sign}${i}`, `${sign}${100 + i}.00`]);
    await feed(owner, 'Checking', rows('-'));
    const { all: txns } = await feed(owner, 'Savings', rows(''));
    const codes = ['5100', '6200', '6300', '4000'];
    let undone = 0;
    let older = 0;
    for (let i = 0; i < 60; i++) {
      const ctx = as(owner, `Op ${i}`);
      const before = await snapshot(owner);
      const was = await last(owner);
      const t = await getTransaction(owner, txns[rand(txns.length)]!.id);
      const accountId = acct(codes[rand(codes.length)]!);
      const act = async () => {
        switch (rand(8)) {
          case 0: case 1: case 2: return categorizeTransaction(ctx, t.id, { accountId, contactName: `Vendor ${rand(4)}` });
          case 3: return recategorizeTransaction(ctx, t.id, { accountId, memo: `m${rand(3)}` });
          case 4: return reverseEntry(ctx, t.entryId ?? '00000000-0000-0000-0000-000000000000');
          case 5: return matchTransfer(ctx, t.id, txns.find((o) => o.amount === -t.amount)!.id, { rebookPosted: rand(2) === 0 });
          case 6: {
            if (rand(4)) return t.status === 'excluded' ? restoreTransaction(ctx, t.id) : excludeTransaction(ctx, t.id, 'test');
            const point = (await bookHistory(owner)).items[rand(8)]?.point;
            return point ? restoreBooks(ctx, point, (await previewRestore(ctx, point)).revision) : undefined;
          }
          default: {
            const s = await amortizationForTransaction(owner, t.id);
            return s ? undoAmortization(ctx, s.id) : amortizeTransaction(ctx, t.id, { months: 3, startDate: '2026-03-01', expenseAccountId: acct('6200') });
          }
        }
      };
      if (!(await act().then(() => true, () => false))) continue;
      const step = await last(owner);
      if (!step || step.key === was?.key || !step.undoable) continue;
      const after = await snapshot(owner);
      await undo(as(owner, `Undo ${i}`), step.key);
      expect(await snapshot(owner)).toEqual(before);
      await undo(as(owner, `Redo ${i}`), (await last(owner)).key);
      expect(await snapshot(owner)).toEqual(after);
      undone++;

      // an older one: only what it touched moves, and undoing that undo puts it all back
      const items = (await bookHistory(owner, { limit: 100 })).items.filter((s) => s.undoable);
      const old = items[rand(items.length)]!;
      const preview = await previewUndo(owner, old.key);
      const touched = new Set((await historyChanges(owner, old.key)).filter((c) => !c.blocked).map((c) => c.transactionId));
      await undoChange(as(owner, `Old ${i}`), old.key, preview.revision);
      const moved = await snapshot(owner);
      if (old.kind !== 'restore') {
        for (const [k, row] of moved.transactions.entries()) {
          const t = row as { id: string };
          if (!touched.has(t.id) && !preview.transactions.some((p) => p.transactionId === t.id)) expect(row).toEqual(after.transactions[k]);
        }
      }
      await undo(as(owner, `Back ${i}`), (await last(owner)).key);
      expect(await snapshot(owner)).toEqual(after);
      older++;
    }
    expect(undone).toBeGreaterThan(10);
    expect(older).toBe(undone);
  }, 180_000);
});
