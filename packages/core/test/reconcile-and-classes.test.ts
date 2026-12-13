import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  categorizeTransaction,
  closeStatus,
  closeThrough,
  connect,
  createCompany,
  createTrackingCategory,
  type Ctx,
  type Db,
  deleteReconciliation,
  deleteTrackingCategory,
  FlorinError,
  getEntry,
  importCsv,
  listAccounts,
  listReconciliations,
  listTrackingCategories,
  listTransactions,
  migrate,
  postEntry,
  previewReconciliation,
  profitAndLoss,
  reconcileAccounts,
  recategorizeTransaction,
  reopenPeriod,
  reverseEntry,
  saveReconciliation,
  signUp,
  updateTrackingCategory,
} from '../src';

let db: Db;
let n = 0;

async function newCompany() {
  n += 1;
  const user = await signUp(db, { email: `recon${n}@example.com`, name: `Recon ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: 'Acme', postingPolicy: 'review_all' });
  const owner: Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
  const agent: Ctx = { ...owner, actor: { kind: 'agent', id: 'token-1', label: 'Claude', channel: 'mcp' } };
  const accounts = await listAccounts(owner);
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));
  return { owner, agent, acct: (code: string) => byCode.get(code)! };
}

async function expectError(promise: Promise<unknown>, code: string): Promise<void> {
  const err = await promise.then(
    () => null,
    (e) => e,
  );
  expect(err, `expected a ${code} error`).toBeInstanceOf(FlorinError);
  expect((err as FlorinError).code).toBe(code);
}

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

describe('reconciliations', () => {
  it('signs an account off against its statement, notices later changes, and joins the close checklist', async () => {
    const { owner, agent, acct } = await newCompany();
    await importCsv(owner, {
      accountName: 'Checking',
      csv: 'Date,Description,Amount\n2026-01-02,OWNER DEPOSIT,1000.00\n2026-01-20,FIGMA,-45.00\n2026-02-03,NOTION,-10.00',
    });
    const bank = (await reconcileAccounts(owner)).find((a) => a.name.includes('Checking'))!;
    expect(bank.last).toBeNull();

    // nothing categorized yet: the ledger holds the opening balance only, and the rest is in review
    const before = await previewReconciliation(owner, bank.accountId, '2026-01-31');
    expect(before.inReviewCount).toBe(2);
    expect(before.ledgerBalance + before.inReview).toBe(95500);

    const txns = (await listTransactions(owner, {})).transactions;
    const deposit = txns.find((t) => t.amount === 100000)!;
    const figma = txns.find((t) => t.amount === -4500)!;
    await categorizeTransaction(owner, deposit.id, { accountId: acct('3000') });
    await categorizeTransaction(owner, figma.id, { accountId: acct('6200') });

    // a gap needs a note; agents never sign off
    await expectError(saveReconciliation(owner, { accountId: bank.accountId, statementDate: '2026-01-31', statementBalance: 95000 }), 'validation');
    await expectError(saveReconciliation(agent, { accountId: bank.accountId, statementDate: '2026-01-31', statementBalance: 95500 }), 'forbidden');
    await expectError(saveReconciliation(owner, { accountId: acct('6200'), statementDate: '2026-01-31', statementBalance: 0 }), 'not_found');

    let status = await closeStatus(owner, '2026-01');
    expect(status.steps.find((s) => s.key === 'reconcile')!.done).toBe(false);
    // the step names the account to reconcile, and the month's statements know it is needed
    expect(status.steps.find((s) => s.key === 'reconcile')!.items!.map((i) => i.accountId)).toContain(bank.accountId);
    expect(status.reconcileNeeded).toContain(bank.accountId);

    const saved = await saveReconciliation(owner, { accountId: bank.accountId, statementDate: '2026-01-31', statementBalance: 95500 });
    expect(saved.difference).toBe(0);
    expect(saved.inReview).toBe(0);
    expect(saved.changedSince).toBe(0);
    status = await closeStatus(owner, '2026-01');
    expect(status.steps.find((s) => s.key === 'reconcile')!.done).toBe(true);

    // a change dated before the statement shows as drift, and the checklist asks for it again
    await postEntry(owner, { date: '2026-01-25', lines: [{ accountId: bank.accountId, credit: 500 }, { accountId: acct('6200'), debit: 500 }] });
    const [drifted] = await listReconciliations(owner, { accountId: bank.accountId });
    expect(drifted!.changedSince).toBe(-500);
    status = await closeStatus(owner, '2026-01');
    expect(status.steps.find((s) => s.key === 'reconcile')!.detail).toMatch(/changed after/);

    // money parked in Uncategorized shows as its own line with the amount and how many lines make it up
    expect(status.steps.find((s) => s.key === 'suspense')!.done).toBe(true);
    await postEntry(owner, { date: '2026-01-20', lines: [{ accountId: acct('6990'), debit: 1200 }, { accountId: acct('3000'), credit: 1200 }] });
    status = await closeStatus(owner, '2026-01');
    const suspense = status.steps.find((s) => s.key === 'suspense')!;
    expect(suspense.done).toBe(false);
    expect(suspense.items).toEqual([expect.objectContaining({ accountId: acct('6990'), amount: 1200, lines: 1 })]);

    // signing off again on the same date replaces it, with a note for the gap
    const again = await saveReconciliation(owner, { accountId: bank.accountId, statementDate: '2026-01-31', statementBalance: 95500, note: 'Fee posted twice; fixing in February' });
    expect(again.id).toBe(saved.id);
    expect(again.difference).toBe(500);
    expect((await listReconciliations(owner)).length).toBe(1);

    // once the month is closed the sign-off is final
    await closeThrough(owner, '2026-01');
    expect((await listReconciliations(owner))[0]!.final).toBe(true);
    await expectError(deleteReconciliation(owner, saved.id), 'period_locked');
    await expectError(saveReconciliation(owner, { accountId: bank.accountId, statementDate: '2026-01-31', statementBalance: 95000 }), 'period_locked');
    // a new sign-off in a closed month is a record only, so it may still be added
    await saveReconciliation(owner, { accountId: bank.accountId, statementDate: '2026-01-15', statementBalance: 100000, note: 'Mid-month check' });

    await reopenPeriod(owner, '2026-01', 'Redo the reconciliation');
    await deleteReconciliation(owner, saved.id);
    expect((await listReconciliations(owner)).map((r) => r.statementDate)).toEqual(['2026-01-15']);
  });
});

describe('classes and departments', () => {
  it('are kept per company, carried on lines and reversals, and split the profit and loss', async () => {
    const { owner, agent, acct } = await newCompany();
    expect(await listTrackingCategories(owner)).toEqual([]);
    await expectError(createTrackingCategory(agent, { kind: 'class', name: 'Austin' }), 'forbidden');
    const austin = await createTrackingCategory(owner, { kind: 'class', name: 'Austin' });
    const denver = await createTrackingCategory(owner, { kind: 'class', name: ' Denver ' });
    const eng = await createTrackingCategory(owner, { kind: 'department', name: 'Engineering' });
    expect(denver.name).toBe('Denver');
    await expectError(createTrackingCategory(owner, { kind: 'class', name: 'austin' }), 'conflict');

    // the kind must match
    await expectError(
      postEntry(owner, { date: '2026-03-01', lines: [{ accountId: acct('6200'), debit: 100, classId: eng.id }, { accountId: acct('1000'), credit: 100 }] }),
      'validation',
    );

    const entry = await postEntry(owner, {
      date: '2026-03-01',
      lines: [
        { accountId: acct('6200'), debit: 3000, classId: austin.id, departmentId: eng.id },
        { accountId: acct('6200'), debit: 1000, classId: denver.id },
        { accountId: acct('6200'), debit: 500 },
        { accountId: acct('1000'), credit: 4500 },
      ],
    });
    expect(entry.lines[0]!.className).toBe('Austin');
    expect(entry.lines[0]!.departmentName).toBe('Engineering');

    const byClass = await profitAndLoss(owner, { from: '2026-03-01', to: '2026-03-31', by: 'class' });
    expect(byClass.segments!.map((s) => s.name)).toEqual(['Austin', 'Denver', 'No class']);
    const software = byClass.sections.find((s) => s.key === 'expense')!.rows[0]!;
    expect(software.columns).toEqual([3000, 1000, 500]);
    expect(byClass.netIncomeBySegment).toEqual([-3000, -1000, -500]);

    const onlyAustin = await profitAndLoss(owner, { from: '2026-03-01', to: '2026-03-31', classId: austin.id });
    expect(onlyAustin.netIncome).toBe(-3000);
    const noClass = await profitAndLoss(owner, { from: '2026-03-01', to: '2026-03-31', classId: 'none' });
    expect(noClass.netIncome).toBe(-500);
    const eng2 = await profitAndLoss(owner, { from: '2026-03-01', to: '2026-03-31', departmentId: eng.id, byMonth: true });
    expect(eng2.netIncome).toBe(-3000);
    expect(eng2.netIncomeByMonth).toEqual([-3000]);

    // a retired class is offered no more, but a reversal still carries it
    await updateTrackingCategory(owner, austin.id, { isActive: false });
    await expectError(
      postEntry(owner, { date: '2026-03-02', lines: [{ accountId: acct('6200'), debit: 100, classId: austin.id }, { accountId: acct('1000'), credit: 100 }] }),
      'validation',
    );
    const reversal = await reverseEntry(owner, entry.id);
    expect(reversal.lines.find((l) => l.credit === 3000)!.classId).toBe(austin.id);
    expect((await profitAndLoss(owner, { from: '2026-03-01', to: '2026-03-31', classId: austin.id })).netIncome).toBe(0);

    // one in use stays; one never used can go
    await expectError(deleteTrackingCategory(owner, denver.id), 'conflict');
    const spare = await createTrackingCategory(owner, { kind: 'department', name: 'Sales' });
    await deleteTrackingCategory(owner, spare.id);
    expect((await listTrackingCategories(owner, { includeInactive: true })).map((t) => t.name)).toEqual(['Austin', 'Denver', 'Engineering']);
  });

  it('puts a class on the category side of a bank transaction, and a recategorize changes it', async () => {
    const { owner, acct } = await newCompany();
    const austin = await createTrackingCategory(owner, { kind: 'class', name: 'Austin' });
    const denver = await createTrackingCategory(owner, { kind: 'class', name: 'Denver' });
    await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2026-04-02,FIGMA,-45.00' });
    const [txn] = (await listTransactions(owner, {})).transactions;
    const posted = await categorizeTransaction(owner, txn!.id, { accountId: acct('6200'), classId: austin.id });
    const lines = (await getEntry(owner, posted.entryId!)).lines;
    expect(lines.find((l) => l.accountId === acct('6200'))!.classId).toBe(austin.id);
    // the bank side carries none
    expect(lines.find((l) => l.accountId !== acct('6200'))!.classId).toBeNull();

    const moved = await recategorizeTransaction(owner, txn!.id, { accountId: acct('6200'), classId: denver.id });
    const after = (await getEntry(owner, moved.entryId!)).lines.find((l) => l.accountId === acct('6200'))!;
    expect(after.className).toBe('Denver');
    const split = await profitAndLoss(owner, { from: '2026-04-01', to: '2026-04-30', by: 'class' });
    // Austin nets to zero across the entry and its reversal, so only Denver has the expense
    const row = split.sections.find((s) => s.key === 'expense')!.rows[0]!;
    expect(row.columns![split.segments!.findIndex((s) => s.name === 'Denver')]).toBe(4500);
    expect(row.columns![split.segments!.findIndex((s) => s.name === 'Austin')]).toBe(0);
  });
});
