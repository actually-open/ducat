import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  amortizationForTransaction,
  amortizeTransaction,
  bookHistory,
  categorizeTransaction,
  closeThrough,
  connect,
  createCompany,
  createSavePoint,
  type Ctx,
  type Db,
  excludeTransaction,
  getTransaction,
  importCsv,
  listAccounts,
  listTransactions,
  matchTransfer,
  migrate,
  postEntry,
  previewRestore,
  recategorizeTransaction,
  restoreBooks,
  restoreTransaction,
  reverseEntry,
  signUp,
  undoAmortization,
} from '../src';

/** Putting the books back to an earlier moment: exactly as they were, nothing deleted, and undoable itself. */
let db: Db;
let n = 0;

async function newCompany() {
  n += 1;
  const user = await signUp(db, { email: `restore${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Acme ${n}`, postingPolicy: 'review_all' });
  const owner: Ctx = {
    db, companyId: company.id, actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id, role: 'owner', scopes: new Set(ALL_SCOPES),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, acct: (code: string) => byCode.get(code)! };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

async function feed(owner: Ctx, accountName: string, rows: [string, string, string][]) {
  await importCsv(owner, { accountName, csv: `Date,Description,Amount\n${rows.map((r) => r.join(',')).join('\n')}` });
  return (await listTransactions(owner, { limit: 500 })).transactions;
}

/** A moment to come back to. */
async function mark(owner: Ctx, name = 'here') {
  await tick();
  const p = await createSavePoint(owner, name);
  await tick();
  return p.point;
}

async function restore(owner: Ctx, point: string) {
  await tick();
  const preview = await previewRestore(owner, point);
  await restoreBooks(owner, point, preview.revision);
  await tick();
  return preview;
}

/** The books as a reader sees them: each account by month, and what every bank transaction is booked to. */
async function snapshot(owner: Ctx) {
  const balances = await db.query(
    `select a.code, to_char(e.entry_date, 'YYYY-MM') as month, sum(l.debit - l.credit) as net
       from entry_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.id = l.account_id
      where l.company_id = $1 group by 1, 2 having sum(l.debit - l.credit) <> 0 order by 1, 2`, [owner.companyId]);
  const transactions = await db.query(
    `select t.id, case when t.status = 'proposed' then 'needs_review' else t.status end as status,
            (select string_agg(l.account_id || ':' || l.debit || ':' || l.credit || ':' || coalesce(l.contact_id::text, '') || ':' || coalesce(l.memo, ''), ',' order by l.line_no)
               from entry_lines l where l.entry_id = t.entry_id) as lines,
            (select e.memo from journal_entries e where e.id = t.entry_id) as memo,
            (select s.months from amortization_schedules s where s.transaction_id = t.id and s.status = 'active') as months
       from source_transactions t where t.company_id = $1 order by t.id`, [owner.companyId]);
  return { balances, transactions };
}

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});
afterAll(async () => {
  await db.close();
});

describe('restoring the books', () => {
  it('previews, restores and undoes the restore', async () => {
    const { owner, acct } = await newCompany();
    const txns = await feed(owner, 'Checking', [
      ['2026-01-05', 'AWS', '-100.00'], ['2026-01-06', 'FIGMA', '-40.00'], ['2026-01-07', 'CLIENT', '500.00'],
    ]);
    const by = (d: string) => txns.find((t) => t.description === d)!.id;
    await categorizeTransaction(owner, by('AWS'), { accountId: acct('5100'), contactName: 'AWS' });
    await categorizeTransaction(owner, by('CLIENT'), { accountId: acct('4000') });
    const before = await snapshot(owner);
    const point = await mark(owner, 'Before the mess');

    await recategorizeTransaction(owner, by('AWS'), { accountId: acct('1500') });
    await categorizeTransaction(owner, by('FIGMA'), { accountId: acct('6200') });
    await postEntry(owner, { date: '2026-01-31', memo: 'Oops', lines: [{ accountId: acct('6990'), debit: 700 }, { accountId: acct('3000'), credit: 700 }] });
    const after = await snapshot(owner);

    const preview = await previewRestore(owner, point);
    expect(preview).toMatchObject({ nothing: false, reversals: 3, reposts: 1, transactionsChanged: 2, backToReview: 1, closedMonths: [] });
    // hosting comes back as a cost; Figma and the stray entry leave: 4000 + 700 - 10000
    expect(preview.netIncomeChange).toBe(4000 + 700 - 10000);
    expect(preview.transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ description: 'AWS', from: 'Equipment', to: 'Hosting and Infrastructure' }),
      expect.objectContaining({ description: 'FIGMA', to: null }),
    ]));
    expect(await snapshot(owner)).toEqual(after);

    await restoreBooks(owner, point, preview.revision);
    expect(await snapshot(owner)).toEqual(before);
    expect((await previewRestore(owner, point)).nothing).toBe(true);
    await expect(restoreBooks(owner, point, (await previewRestore(owner, point)).revision)).rejects.toThrow(/already/);

    // nothing was deleted, and the restore is a step that can be taken back
    const history = await bookHistory(owner);
    expect(history.items[0]).toMatchObject({ kind: 'restore', posted: 1, reversed: 3 });
    expect(history.items.some((i) => i.kind === 'save_point' && i.title === 'Before the mess' && i.point === point)).toBe(true);
    await restore(owner, history.items[0]!.point!);
    expect(await snapshot(owner)).toEqual(after);
  });

  it('leaves bank activity that arrived since alone, and returns the far side of a transfer', async () => {
    const { owner, acct } = await newCompany();
    const [out] = await feed(owner, 'Checking', [['2026-02-01', 'TO SAVINGS', '-250.00']]);
    const point = await mark(owner);
    const all = await feed(owner, 'Savings', [['2026-02-02', 'FROM CHECKING', '250.00'], ['2026-02-03', 'INTEREST', '1.25']]);
    const by = (d: string) => all.find((t) => t.description === d)!.id;
    await matchTransfer(owner, out!.id, by('FROM CHECKING'));
    await categorizeTransaction(owner, by('INTEREST'), { accountId: acct('7000') });

    const preview = await restore(owner, point);
    expect(preview).toMatchObject({ reversals: 1, reposts: 0, keptTransactions: 2, backToReview: 2 });
    expect((await getTransaction(owner, by('INTEREST'))).status).toBe('posted');
    expect((await getTransaction(owner, by('FROM CHECKING'))).status).toBe('needs_review');
    expect((await getTransaction(owner, out!.id)).status).toBe('needs_review');
  });

  it('takes a schedule back and brings one back that still can be undone', async () => {
    const { owner, acct } = await newCompany();
    const [t] = await feed(owner, 'Checking', [['2026-01-15', 'FIGMA ANNUAL', '-1200.00']]);
    await categorizeTransaction(owner, t!.id, { accountId: acct('6200') });
    const plain = await snapshot(owner);
    const a = await mark(owner);
    await amortizeTransaction(owner, t!.id, { months: 12, startDate: '2026-01-01', expenseAccountId: acct('6200') });
    const spread = await snapshot(owner);
    const b = await mark(owner);
    await undoAmortization(owner, (await amortizationForTransaction(owner, t!.id))!.id);

    await restore(owner, b);
    expect(await snapshot(owner)).toEqual(spread);
    expect((await amortizationForTransaction(owner, t!.id))!.entries).toHaveLength(12);
    await restore(owner, a);
    expect(await snapshot(owner)).toEqual(plain);
    await restore(owner, b);
    await undoAmortization(owner, (await amortizationForTransaction(owner, t!.id))!.id);
    expect((await snapshot(owner)).balances).toEqual(plain.balances);
  });

  it('refuses closed months, changed books, bad moments and people who may not', async () => {
    const { owner, acct } = await newCompany();
    const [t] = await feed(owner, 'Checking', [['2026-01-05', 'AWS', '-100.00']]);
    const point = await mark(owner);
    await categorizeTransaction(owner, t!.id, { accountId: acct('5100') });
    const stale = await previewRestore(owner, point);
    await recategorizeTransaction(owner, t!.id, { accountId: acct('6200') });
    await expect(restoreBooks(owner, point, stale.revision)).rejects.toMatchObject({ code: 'conflict' });

    await closeThrough(owner, '2026-01', { note: 'test' });
    const closed = await previewRestore(owner, point);
    expect(closed.closedMonths).toEqual(['January 2026']);
    await expect(restoreBooks(owner, point, closed.revision)).rejects.toMatchObject({ code: 'period_locked' });

    await expect(previewRestore(owner, '2020-01-01T00:00:00Z')).rejects.toThrow(/cannot go back further/);
    await expect(previewRestore(owner, '2999-01-01T00:00:00Z')).rejects.toThrow(/not happened/);
    await expect(previewRestore(owner, '2026-02-31T00:00:00Z')).rejects.toMatchObject({ code: 'validation' });
    await expect(previewRestore({ ...owner, role: 'viewer' }, point)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(previewRestore({ ...owner, actor: { ...owner.actor, kind: 'agent', channel: 'imessage' } }, point)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it.each([1, 2, 3, 4])('puts the books back exactly, whatever was done to them (%i)', async (start) => {
    let seed = start * 7919;
    const rand = (max: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) % max;
    };
    const { owner, acct } = await newCompany();
    const rows = (sign: string): [string, string, string][] =>
      Array.from({ length: 12 }, (_, i) => [`2026-0${1 + (i % 6)}-1${i % 9}`, `ITEM ${sign}${i}`, `${sign}${100 + i}.00`]);
    await feed(owner, 'Checking', rows('-'));
    const txns = await feed(owner, 'Savings', rows(''));
    const codes = ['5100', '6200', '6300', '6400', '4000'];
    const moments: { point: string; books: Awaited<ReturnType<typeof snapshot>> }[] = [];
    let applied = 0;
    const step = async () => {
      const t = await getTransaction(owner, txns[rand(txns.length)]!.id);
      const accountId = acct(codes[rand(codes.length)]!);
      switch (rand(7)) {
        case 0: case 1: return categorizeTransaction(owner, t.id, { accountId, contactName: `Vendor ${rand(4)}` });
        case 2: return recategorizeTransaction(owner, t.id, { accountId, memo: `m${rand(3)}` });
        case 3: return reverseEntry(owner, t.entryId ?? '00000000-0000-0000-0000-000000000000');
        case 4: return t.status === 'excluded' ? restoreTransaction(owner, t.id) : excludeTransaction(owner, t.id, 'test');
        case 5: {
          const other = txns.find((o) => o.amount === -t.amount)!;
          return matchTransfer(owner, t.id, other.id);
        }
        default: {
          const s = await amortizationForTransaction(owner, t.id);
          return s ? undoAmortization(owner, s.id) : amortizeTransaction(owner, t.id, { months: 3, startDate: '2026-03-01', expenseAccountId: acct('6200') });
        }
      }
    };
    for (let round = 0; round < 14; round++) {
      for (let i = 0; i < 14; i++) await step().then(() => applied++, () => undefined);
      const books = await snapshot(owner);
      moments.push({ point: await mark(owner, `round ${round}`), books });
      if (round % 3 === 2) {
        const target = moments[rand(moments.length)]!;
        const preview = await previewRestore(owner, target.point);
        if (!preview.nothing) await restoreBooks(owner, target.point, preview.revision);
        expect(await snapshot(owner)).toEqual(target.books);
      }
    }
    expect(applied).toBeGreaterThan(40);
    for (const m of [...moments].reverse()) {
      const preview = await previewRestore(owner, m.point);
      if (!preview.nothing) await restoreBooks(owner, m.point, preview.revision);
      expect(await snapshot(owner)).toEqual(m.books);
      await tick();
    }
  }, 120_000);
});
