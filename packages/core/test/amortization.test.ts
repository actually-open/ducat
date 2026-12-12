import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  callTool,
  amortizationForTransaction,
  amortizationPlan,
  amortizeTransaction,
  approveProposal,
  categorizeTransaction,
  closeThrough,
  connect,
  createCompany,
  createProposal,
  type Ctx,
  type Db,
  FlorinError,
  getEntry,
  getTransaction,
  importCsv,
  listAccounts,
  listTransactions,
  migrate,
  recategorizeTransaction,
  rejectProposal,
  reverseEntry,
  signUp,
  undoAmortization,
} from '../src';

/**
 * Spreading a payment over the months it pays for: the payment waits in Prepaid Expenses and an equal share
 * moves into the expense each month, so each month's books carry exactly its part.
 */
let db: Db;
let n = 0;

async function newCompany(): Promise<{ owner: Ctx; agent: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `amortize${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Acme ${n}`, postingPolicy: 'review_all' });
  const owner: Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
  const agent: Ctx = {
    ...owner,
    actor: { kind: 'agent', id: 'token-1', label: 'Claude (for User)', channel: 'mcp' },
    scopes: new Set(['ledger:read', 'ledger:propose']),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, agent, acct: (code) => byCode.get(code)! };
}

/** One payment out of a bank account, waiting for review. */
async function payment(owner: Ctx, amount = '-1200.00', date = '2026-01-15', description = 'FIGMA ANNUAL') {
  await importCsv(owner, { accountName: `Checking ${date}${amount}`, csv: `Date,Description,Amount\n${date},${description},${amount}` });
  const txns = (await listTransactions(owner, {})).transactions;
  return txns.find((t) => t.description === description && t.date === date)!;
}

/** What an account moved by, debits less credits, between two dates. */
async function movement(owner: Ctx, accountId: string, from: string, to: string): Promise<number> {
  const [row] = await db.query<{ n: string | null }>(
    `select sum(l.debit - l.credit)::text as n from entry_lines l join journal_entries j on j.id = l.entry_id
      where j.company_id = $1 and l.account_id = $2 and j.entry_date between $3 and $4`,
    [owner.companyId, accountId, from, to],
  );
  return Number(row?.n ?? 0);
}

async function expectError(promise: Promise<unknown>, code: string, message?: RegExp): Promise<void> {
  const err = await promise.then(
    () => null,
    (e) => e,
  );
  expect(err, `expected a ${code} error`).toBeInstanceOf(FlorinError);
  expect((err as FlorinError).code).toBe(code);
  if (message) expect((err as FlorinError).message).toMatch(message);
}

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

describe('the plan', () => {
  it('dates each month on its last day and puts the odd cents on the last', () => {
    expect(amortizationPlan(120000, 12, '2026-01-15').map((m) => m.amount)).toEqual(Array(12).fill(10000));
    const plan = amortizationPlan(100000, 3, '2026-11-03');
    expect(plan).toEqual([
      { date: '2026-11-30', amount: 33333 },
      { date: '2026-12-31', amount: 33333 },
      { date: '2027-01-31', amount: 33334 },
    ]);
    expect(amortizationPlan(60000, 6, '2028-01-31')[1]!.date).toBe('2028-02-29');
  });

  it('refuses month counts out of range and amounts too small to split', () => {
    expect(() => amortizationPlan(120000, 1, '2026-01-01')).toThrow(/2 to 120/);
    expect(() => amortizationPlan(120000, 121, '2026-01-01')).toThrow(/2 to 120/);
    expect(() => amortizationPlan(5, 12, '2026-01-01')).toThrow(/too small/);
  });
});

describe('amortizing a payment', () => {
  it('books $1,200 to prepaid and moves $100 into the expense each month', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner);
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-01-15' });

    expect(schedule).toMatchObject({ months: 12, total: 120000, startMonth: '2026-01-01', status: 'active', prepaidAccountName: 'Prepaid Expenses' });
    expect(schedule.entries.map((e) => e.date)).toEqual([
      '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30',
      '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31',
    ]);
    expect(schedule.entries.every((e) => e.amount === 10000)).toBe(true);

    // the payment itself went to prepaid, not to the expense
    const posted = await getTransaction(owner, txn.id);
    expect(posted.status).toBe('posted');
    expect(posted.category.map((c) => c.accountCode)).toEqual(['1200']);

    // each month carries exactly its share, and the asset runs down to nothing
    expect(await movement(owner, acct('6200'), '2026-01-01', '2026-01-31')).toBe(10000);
    expect(await movement(owner, acct('6200'), '2026-07-01', '2026-07-31')).toBe(10000);
    expect(await movement(owner, acct('6200'), '2026-01-01', '2026-12-31')).toBe(120000);
    expect(await movement(owner, acct('1200'), '2026-01-01', '2026-01-31')).toBe(110000);
    expect(await movement(owner, acct('1200'), '2026-01-01', '2026-12-31')).toBe(0);

    const first = await getEntry(owner, schedule.entries[0]!.entryId);
    expect(first.sourceType).toBe('amortization');
    expect(first.memo).toBe('FIGMA ANNUAL · month 1 of 12');
    expect((await amortizationForTransaction(owner, txn.id))!.id).toBe(schedule.id);
  });

  it('spreads a payment that was already posted to an expense, reversing that entry first', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner, '-600.00', '2026-03-10', 'INSURANCE');
    await categorizeTransaction(owner, txn.id, { accountId: acct('6200') });
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 6, startDate: '2026-03-10' });
    expect(schedule.entries).toHaveLength(6);
    // only its share lands in March, not the whole payment
    expect(await movement(owner, acct('6200'), '2026-03-01', '2026-03-31')).toBe(10000);
    expect(await movement(owner, acct('6200'), '2026-03-01', '2026-08-31')).toBe(60000);
  });

  it('starts in a later month when asked', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner, '-300.00', '2026-01-20', 'PAID AHEAD');
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 3, startDate: '2026-04-01' });
    expect(schedule.entries.map((e) => e.date)).toEqual(['2026-04-30', '2026-05-31', '2026-06-30']);
    expect(await movement(owner, acct('1200'), '2026-01-01', '2026-03-31')).toBe(30000);
  });

  it('refuses money in, a non-expense account, and a second schedule', async () => {
    const { owner, acct } = await newCompany();
    const refund = await payment(owner, '250.00', '2026-02-01', 'REFUND');
    await expectError(amortizeTransaction(owner, refund.id, { expenseAccountId: acct('6200'), months: 3, startDate: '2026-02-01' }), 'validation', /money going out/);

    const txn = await payment(owner, '-900.00', '2026-02-01', 'ANNUAL');
    await expectError(amortizeTransaction(owner, txn.id, { expenseAccountId: acct('1000'), months: 3, startDate: '2026-02-01' }), 'validation', /not an expense/);
    await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 3, startDate: '2026-02-01' });
    await expectError(amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 6, startDate: '2026-02-01' }), 'conflict', /already spread/);
  });

  it('keeps the payment and its months together until the schedule is undone', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-05-01', 'LOCKED TOGETHER');
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-05-01' });
    await expectError(recategorizeTransaction(owner, txn.id, { accountId: acct('6300') }), 'conflict', /Undo the amortization/);
    await expectError(reverseEntry(owner, schedule.entries[3]!.entryId), 'conflict', /Undo the amortization/);
    await expectError(reverseEntry(owner, (await getTransaction(owner, txn.id)).entryId!), 'conflict', /Undo the amortization/);
  });

  it('undoes a schedule: the months come out and the payment goes straight to the expense', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-06-01', 'CHANGED MY MIND');
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-06-01' });
    const after = await undoAmortization(owner, schedule.id);
    expect(after.category.map((c) => c.accountCode)).toEqual(['6200']);
    expect(await amortizationForTransaction(owner, txn.id)).toBeNull();
    // the whole payment is June's again, and prepaid is untouched overall
    expect(await movement(owner, acct('6200'), '2026-06-01', '2026-06-30')).toBe(120000);
    expect(await movement(owner, acct('6200'), '2026-07-01', '2027-12-31')).toBe(0);
    expect(await movement(owner, acct('1200'), '2026-01-01', '2027-12-31')).toBe(0);
    await expectError(undoAmortization(owner, schedule.id), 'conflict', /already undone/);
    // and it can be spread again, another way
    const again = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 6, startDate: '2026-06-01' });
    expect(again.entries).toHaveLength(6);
  });

  it('respects closed months', async () => {
    const { owner, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-01-10', 'BEFORE THE CLOSE');
    await closeThrough(owner, '2026-02');
    // no month can be expensed in a closed month
    await expectError(amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-01-01' }), 'period_locked');
    // starting in the first open month works, and the payment is booked to prepaid on the first open day
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 10, startDate: '2026-03-01' });
    expect(schedule.entries[0]!.date).toBe('2026-03-31');
    const entry = await getEntry(owner, (await getTransaction(owner, txn.id)).entryId!);
    expect(entry.date).toBe('2026-03-01');
  });
});

describe('an agent proposing it', () => {
  it('proposes, and a person approves it into a schedule', async () => {
    const { owner, agent, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-04-02', 'AGENT SPREADS');
    await expectError(amortizeTransaction(agent, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-04-02' }), 'forbidden');
    const proposal = await createProposal(agent, {
      kind: 'amortize',
      payload: { transactionId: txn.id, expenseAccountId: acct('6200'), months: 12, startDate: '2026-04-02' },
      summary: 'Spread the annual plan over 12 months',
    });
    expect((await getTransaction(owner, txn.id)).status).toBe('proposed');
    // the preview shows the payment going to prepaid and the first month moving out of it
    const preview = proposal.preview.map((l) => [l.accountCode, l.debit, l.credit]);
    expect(preview[0]!.slice(1)).toEqual([0, 120000]);
    expect(preview.slice(1)).toEqual([
      ['1200', 120000, 0],
      ['6200', 10000, 0],
      ['1200', 0, 10000],
    ]);

    const approved = await approveProposal(owner, proposal.id);
    expect(approved.status).toBe('approved');
    const schedule = (await amortizationForTransaction(owner, txn.id))!;
    expect(schedule.entries).toHaveLength(12);
    expect(approved.resultingEntryId).toBe((await getTransaction(owner, txn.id)).entryId);
  });

  it('puts the transaction back for review when the proposal is rejected', async () => {
    const { owner, agent, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-04-03', 'AGENT REJECTED');
    const proposal = await createProposal(agent, {
      kind: 'amortize',
      payload: { transactionId: txn.id, expenseAccountId: acct('6200'), months: 12, startDate: '2026-04-03' },
      summary: 'Spread it',
    });
    await rejectProposal(owner, proposal.id);
    expect((await getTransaction(owner, txn.id)).status).toBe('needs_review');
  });

  it('proposes undoing a schedule, and approval books the payment straight to the expense', async () => {
    const { owner, agent, acct } = await newCompany();
    const txn = await payment(owner, '-1200.00', '2026-04-04', 'AGENT UNDOES');
    const schedule = await amortizeTransaction(owner, txn.id, { expenseAccountId: acct('6200'), months: 12, startDate: '2026-04-04' });
    const proposal = await createProposal(agent, {
      kind: 'unamortize',
      payload: { scheduleId: schedule.id, transactionId: txn.id, expenseAccountId: acct('6200') },
      summary: 'Stop spreading it',
    });
    expect(proposal.preview.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['6200', 120000, 0],
      ['1200', 0, 120000],
    ]);
    await approveProposal(owner, proposal.id);
    expect(await amortizationForTransaction(owner, txn.id)).toBeNull();
    expect((await getTransaction(owner, txn.id)).category.map((c) => c.accountCode)).toEqual(['6200']);
    expect(await movement(owner, acct('6200'), '2026-04-01', '2026-04-30')).toBe(120000);
  });
});

describe('the agent tools', () => {
  const env = { webUrl: 'http://web.test' };

  it('reads a schedule, proposes undoing it, and spreads straight away with a token that can post', async () => {
    const { owner, agent, acct } = await newCompany();
    const txn = await payment(owner, '-600.00', '2026-05-05', 'TOOLS');

    const none = await callTool(agent, env, 'get_amortization', { transaction_id: txn.id });
    expect(none).toEqual({ ok: true, result: { amortized: false, transaction_id: txn.id } });
    // an agent that can only propose cannot spread it directly
    expect((await callTool(agent, env, 'amortize_transaction', { transaction_id: txn.id, expense_account_id: acct('6200'), months: 6, start_date: '2026-05-05' })).ok).toBe(false);

    const made = await callTool(owner, env, 'amortize_transaction', { transaction_id: txn.id, expense_account_id: acct('6200'), months: 6, start_date: '2026-05-05' });
    expect(made.ok).toBe(true);
    const got = await callTool(agent, env, 'get_amortization', { transaction_id: txn.id });
    const view = (got as any).result;
    expect(view).toMatchObject({ amortized: true, total: '600.00', months: 6, first_month: '2026-05', expense_account: { name: 'Software and Subscriptions' } });
    expect(view.entries.map((e: any) => [e.date, e.amount])[0]).toEqual(['2026-05-31', '100.00']);

    const proposed = await callTool(agent, env, 'propose_undo_amortization', { schedule_id: view.schedule_id, reasoning: 'It was a one-off fee' });
    expect(proposed.ok).toBe(true);
    const undone = await callTool(owner, env, 'undo_amortization', { schedule_id: view.schedule_id });
    expect(undone.ok).toBe(true);
    // the proposal can no longer be approved: there is nothing left to undo
    const proposalId = (proposed as any).result.id as string;
    expect(proposalId).toMatch(/^[0-9a-f-]{36}$/);
    await expectError(approveProposal(owner, proposalId), 'conflict', /already undone/);
  });
});
