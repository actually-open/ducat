import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  approveProposal,
  balanceCheck,
  balanceSheet,
  cashSummary,
  categorizeTransaction,
  categorizeTransactions,
  closeStatus,
  connect,
  createCompany,
  createConnection,
  createProposal,
  createRule,
  type Ctx,
  type Db,
  demoProvider,
  findTransferCandidates,
  FlorinError,
  generalLedger,
  getEntry,
  getTransaction,
  importCsv,
  listAccounts,
  listAudit,
  listEvents,
  listPeriods,
  listProposals,
  listTransactions,
  migrate,
  postEntry,
  profitAndLoss,
  recategorizeTransaction,
  registerProvider,
  rejectProposal,
  reverseEntry,
  setPeriodStatus,
  signUp,
  syncConnection,
  trialBalance,
  updateCompany,
} from '../src';

let db: Db;
let n = 0;

async function newCompany(name = 'Acme'): Promise<{ owner: Ctx; agent: Ctx; viewer: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `user${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name });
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
  const viewer: Ctx = { ...owner, role: 'viewer' };
  const accounts = await listAccounts(owner);
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));
  return { owner, agent, viewer, acct: (code) => byCode.get(code)! };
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
  registerProvider(demoProvider);
});

afterAll(async () => {
  await db.close();
});

describe('journal entries', () => {
  it('posts a balanced entry and numbers it', async () => {
    const { owner, acct } = await newCompany();
    const entry = await postEntry(owner, {
      date: '2026-03-01',
      memo: 'Founder investment',
      lines: [
        { accountId: acct('1000'), debit: 5_000_000 },
        { accountId: acct('3000'), credit: 5_000_000 },
      ],
    });
    expect(entry.entryNumber).toBe(1);
    expect(entry.total).toBe(5_000_000);
    expect(entry.lines).toHaveLength(2);
    expect(entry.actorLabel).toMatch(/^User/);
    const second = await postEntry(owner, {
      date: '2026-03-02',
      memo: 'Rent',
      lines: [
        { accountId: acct('6500'), debit: 420_000 },
        { accountId: acct('1000'), credit: 420_000 },
      ],
    });
    expect(second.entryNumber).toBe(2);
  });

  it('refuses an unbalanced entry in the service layer', async () => {
    const { owner, acct } = await newCompany();
    await expectError(
      postEntry(owner, {
        date: '2026-03-01',
        lines: [
          { accountId: acct('1000'), debit: 100 },
          { accountId: acct('3000'), credit: 99 },
        ],
      }),
      'unbalanced',
    );
    await expectError(postEntry(owner, { date: '2026-03-01', lines: [{ accountId: acct('1000'), debit: 100 }] }), 'validation');
    await expectError(
      postEntry(owner, {
        date: '2026-03-01',
        lines: [
          { accountId: acct('1000'), debit: 100, credit: 100 },
          { accountId: acct('3000'), credit: 100 },
        ],
      }),
      'validation',
    );
  });

  it('refuses an unbalanced entry in the database itself, even bypassing the service', async () => {
    const { owner, acct } = await newCompany();
    const attempt = db.tx(async (tx) => {
      const [e] = await tx.query<{ id: string }>(
        `insert into journal_entries (company_id, entry_number, entry_date, source_type, actor_kind, actor_label, channel)
         values ($1, 999, '2026-03-01', 'manual', 'user', 'raw sql', 'api') returning id`,
        [owner.companyId],
      );
      await tx.query(
        `insert into entry_lines (company_id, entry_id, line_no, account_id, debit) values ($1, $2, 1, $3, 500)`,
        [owner.companyId, e!.id, acct('1000')],
      );
      await tx.query(
        `insert into entry_lines (company_id, entry_id, line_no, account_id, credit) values ($1, $2, 2, $3, 400)`,
        [owner.companyId, e!.id, acct('3000')],
      );
    });
    await expect(attempt).rejects.toThrow(/out of balance/);
    const tb = await trialBalance(owner);
    expect(tb.rows).toHaveLength(0);
  });

  it('never lets a posted entry be edited or deleted', async () => {
    const { owner, acct } = await newCompany();
    const entry = await postEntry(owner, {
      date: '2026-03-01',
      lines: [
        { accountId: acct('1000'), debit: 100 },
        { accountId: acct('3000'), credit: 100 },
      ],
    });
    await expect(db.query(`update journal_entries set memo = 'changed' where id = $1`, [entry.id])).rejects.toThrow(/append-only/);
    await expect(db.query(`update entry_lines set debit = 1 where entry_id = $1 and debit > 0`, [entry.id])).rejects.toThrow(/append-only/);
    await expect(db.query(`delete from entry_lines where entry_id = $1`, [entry.id])).rejects.toThrow(/append-only/);
    await expect(db.query(`delete from journal_entries where id = $1`, [entry.id])).rejects.toThrow(/append-only/);
  });

  it('corrects by reversal, once', async () => {
    const { owner, acct } = await newCompany();
    const entry = await postEntry(owner, {
      date: '2026-03-01',
      memo: 'Wrong account',
      lines: [
        { accountId: acct('6400'), debit: 42_000 },
        { accountId: acct('1000'), credit: 42_000 },
      ],
    });
    const reversal = await reverseEntry(owner, entry.id);
    expect(reversal.reversesEntryId).toBe(entry.id);
    expect(reversal.lines.find((l) => l.accountCode === '6400')!.credit).toBe(42_000);
    expect((await getEntry(owner, entry.id)).reversedByEntryId).toBe(reversal.id);
    await expectError(reverseEntry(owner, entry.id), 'conflict');
    const tb = await trialBalance(owner);
    expect(tb.rows).toHaveLength(0);
    expect(tb.balanced).toBe(true);
  });

  it('is idempotent on a key', async () => {
    const { owner, acct } = await newCompany();
    const input = {
      date: '2026-03-01',
      idempotencyKey: 'retry-1',
      lines: [
        { accountId: acct('1000'), debit: 100 },
        { accountId: acct('3000'), credit: 100 },
      ],
    };
    const a = await postEntry(owner, input);
    const b = await postEntry(owner, input);
    expect(b.id).toBe(a.id);
    const tb = await trialBalance(owner);
    expect(tb.totalDebit).toBe(100);
  });

  it('blocks entries in a locked period, in the service and in the database', async () => {
    const { owner, agent, acct } = await newCompany();
    const lines = [
      { accountId: acct('1000'), debit: 100 },
      { accountId: acct('3000'), credit: 100 },
    ];
    await postEntry(owner, { date: '2026-01-15', lines });
    await expectError(setPeriodStatus(agent, '2026-01', 'locked'), 'forbidden');
    const period = await setPeriodStatus(owner, '2026-01', 'locked');
    expect(period.status).toBe('locked');
    await expectError(postEntry(owner, { date: '2026-01-20', lines }), 'period_locked');
    await postEntry(owner, { date: '2026-02-01', lines });
    await setPeriodStatus(owner, '2026-01', 'open');
    await postEntry(owner, { date: '2026-01-20', lines });
    const periods = await listPeriods(owner);
    expect(periods.find((p) => p.month === '2026-01')!.entryCount).toBe(2);
  });

  it('keeps companies apart', async () => {
    const a = await newCompany('A');
    const b = await newCompany('B');
    const entry = await postEntry(a.owner, {
      date: '2026-03-01',
      lines: [
        { accountId: a.acct('1000'), debit: 100 },
        { accountId: a.acct('3000'), credit: 100 },
      ],
    });
    await expectError(getEntry(b.owner, entry.id), 'not_found');
    // company B cannot post to company A's accounts
    await expectError(
      postEntry(b.owner, {
        date: '2026-03-01',
        lines: [
          { accountId: a.acct('1000'), debit: 100 },
          { accountId: b.acct('3000'), credit: 100 },
        ],
      }),
      'validation',
    );
    expect((await trialBalance(b.owner)).rows).toHaveLength(0);
  });

  it('stops viewers and read-only agents from posting', async () => {
    const { viewer, agent, acct } = await newCompany();
    const input = {
      date: '2026-03-01',
      lines: [
        { accountId: acct('1000'), debit: 100 },
        { accountId: acct('3000'), credit: 100 },
      ],
    };
    await expectError(postEntry(viewer, input), 'forbidden');
    await expectError(postEntry(agent, input), 'forbidden');
  });
});

describe('feeds, categorization and reports', () => {
  it('ingests a feed, keeps the books in step with the bank, and reports', async () => {
    const { owner, acct } = await newCompany('Demo Co');
    const { id } = await createConnection(owner, {
      provider: 'demo',
      credentials: { origin: '2026-01-01', through: '2026-03-31' },
    });
    const first = await syncConnection(owner, id);
    expect(first.newTransactions).toBeGreaterThan(100);
    expect(first.posted).toHaveLength(0); // review_all: nothing posts on its own

    // syncing again is a no-op
    const again = await syncConnection(owner, id);
    expect(again.newTransactions).toBe(0);

    // nothing posted yet, so the whole gap is explained by the unposted queue
    for (const check of await balanceCheck(owner)) expect(check.difference).toBe(0);

    // transfers between own accounts are suggested as pairs, not as income and expense
    const pairs = await findTransferCandidates(owner);
    expect(pairs.length).toBeGreaterThanOrEqual(3);
    const pair = pairs[0]!;
    expect(pair.out.amount).toBe(-pair.in.amount);
    expect((await getTransaction(owner, pair.out.id)).suggestion?.method).toBe('transfer');

    // a rule, then switch to auto-posting and categorize the queue
    await createRule(owner, { name: 'Gusto is payroll', conditions: { textContains: 'gusto' }, actions: { accountId: acct('6000') } });
    await createRule(owner, { name: 'Stripe is revenue', conditions: { textContains: 'stripe', direction: 'in' }, actions: { accountId: acct('4000') } });
    await updateCompany(owner, { postingPolicy: 'auto_confident' });
    const queue = await listTransactions(owner, { status: 'needs_review', limit: 500 });
    const result = await categorizeTransactions(owner, queue.transactions.map((t) => t.id));
    expect(result.posted.length).toBeGreaterThan(20);

    const gusto = (await listTransactions(owner, { text: 'gusto', limit: 1 })).transactions[0]!;
    expect(gusto.status).toBe('posted');
    expect(gusto.category[0]!.accountCode).toBe('6000');
    const entry = await getEntry(owner, gusto.entryId!);
    expect(entry.actorKind).toBe('rule');
    expect(entry.explanation).toMatch(/Gusto is payroll/);

    // a person categorizes one by hand, then corrects it
    const figma = (await listTransactions(owner, { text: 'figma', status: 'needs_review', limit: 1 })).transactions[0]!;
    const posted = await categorizeTransaction(owner, figma.id, { accountId: acct('6300') });
    expect(posted.status).toBe('posted');
    const fixed = await recategorizeTransaction(owner, figma.id, { accountId: acct('6200') });
    expect(fixed.category[0]!.accountCode).toBe('6200');
    expect(fixed.entryId).not.toBe(posted.entryId);
    expect((await getEntry(owner, posted.entryId!)).reversedByEntryId).toBeTruthy();

    // history now knows Figma: the next one is suggested without a rule
    const nextFigma = (await listTransactions(owner, { text: 'figma', status: 'needs_review', limit: 5 })).transactions;
    await categorizeTransaction(owner, nextFigma[0]!.id, { accountId: acct('6200') });
    const res = await categorizeTransactions(owner, [nextFigma[1]!.id]);
    expect(res.posted.concat(res.queued)).toContain(nextFigma[1]!.id);
    const suggested = await getTransaction(owner, nextFigma[1]!.id);
    expect(suggested.suggestion?.method ?? 'history').toBe('history');

    // books still agree with the bank, to the cent, for every account
    for (const check of await balanceCheck(owner)) expect(check.difference).toBe(0);

    const tb = await trialBalance(owner, { asOf: '2026-03-31' });
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebit).toBeGreaterThan(0);

    const pl = await profitAndLoss(owner, { from: '2026-01-01', to: '2026-03-31', byMonth: true, compare: 'previous_period' });
    expect(pl.months).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(pl.sections.find((s) => s.key === 'income')!.total).toBeGreaterThan(0);
    expect(pl.netIncomeByMonth!.reduce((s, v) => s + v, 0)).toBe(pl.netIncome);

    const bs = await balanceSheet(owner, { asOf: '2026-03-31' });
    expect(bs.difference).toBe(0);
    const netIncomeRow = bs.sections[2]!.rows.find((r) => r.name.startsWith('Net income'));
    expect(netIncomeRow!.amount).toBe(pl.netIncome);

    const gl = await generalLedger(owner, { from: '2026-01-01', to: '2026-03-31', accountId: acct('6000') });
    expect(gl.accounts[0]!.closingBalance).toBe(gl.accounts[0]!.totalDebit - gl.accounts[0]!.totalCredit);

    const cash = await cashSummary(owner, { asOf: '2026-03-31' });
    expect(cash.trend).toHaveLength(90);
    expect(cash.trend.at(-1)!.cash).toBe(cash.totalCash);
    expect(cash.accounts.length).toBe(2);

    const close = await closeStatus(owner, '2026-02');
    expect(close.steps.find((s) => s.key === 'lock')!.done).toBe(false);

    const events = await listEvents(db, owner.companyId, 0, 5000);
    expect(events.some((e) => e.type === 'transaction.new')).toBe(true);
    expect(events.some((e) => e.type === 'entry.posted')).toBe(true);
    expect((await listAudit(owner, { limit: 5 })).length).toBe(5);
  });

  it('imports a CSV once, however many times it is uploaded', async () => {
    const { owner } = await newCompany();
    const csv = [
      'Date,Description,Amount',
      '03/01/2026,"ACME, INC. PAYMENT",1250.00',
      '03/02/2026,COFFEE SHOP,-4.50',
      '03/02/2026,COFFEE SHOP,-4.50',
      '2026-03-03,"Refund ""promo""",(20.00)',
    ].join('\r\n');
    const first = await importCsv(owner, { accountName: 'Old Bank', csv });
    expect(first.imported).toBe(4);
    const second = await importCsv(owner, { accountName: 'Old Bank', csv });
    expect(second.imported).toBe(0);
    expect(second.duplicates).toBe(4);
    const { transactions } = await listTransactions(owner, {});
    expect(transactions.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-2000, -450, -450, 125000]);
    expect(transactions.find((t) => t.amount === -2000)!.description).toBe('Refund "promo"');
  });
});

describe('proposals', () => {
  it('lets an agent propose but only a person approve', async () => {
    const { owner, agent, acct } = await newCompany();
    await importCsv(owner, { accountName: 'Bank', csv: 'Date,Description,Amount\n2026-03-05,DELTA AIR LINES,-420.18' });
    const txn = (await listTransactions(owner, {})).transactions[0]!;

    // the agent cannot post directly
    await expectError(categorizeTransaction(agent, txn.id, { accountId: acct('6400') }), 'forbidden');

    const proposal = await createProposal(agent, {
      kind: 'categorize',
      payload: { transactionId: txn.id, accountId: acct('6400') },
      summary: 'Delta $420.18 is travel',
      reasoning: 'Airline ticket',
      confidence: 0.9,
      changeSet: 'march-cleanup',
    });
    expect(proposal.status).toBe('open');
    expect(proposal.preview).toHaveLength(2);
    expect(proposal.preview.find((l) => l.accountCode === '6400')!.debit).toBe(42018);
    expect((await getTransaction(owner, txn.id)).status).toBe('proposed');
    expect((await trialBalance(owner)).rows).toHaveLength(0); // nothing in the ledger yet

    await expectError(approveProposal(agent, proposal.id), 'forbidden');

    const approved = await approveProposal(owner, proposal.id, { comment: 'Looks right' });
    expect(approved.status).toBe('approved');
    expect(approved.comments).toHaveLength(1);
    const entry = await getEntry(owner, approved.resultingEntryId!);
    expect(entry.explanation).toMatch(/Proposed by Claude .* approved by User/);
    expect((await getTransaction(owner, txn.id)).status).toBe('posted');
    await expectError(approveProposal(owner, proposal.id), 'conflict');
  });

  it('validates a proposal when it is made, and returns a rejected one to the queue', async () => {
    const { owner, agent, acct } = await newCompany();
    await expectError(
      createProposal(agent, {
        kind: 'journal_entry',
        payload: {
          date: '2026-03-31',
          memo: 'Accrue rent',
          lines: [
            { accountId: acct('6500'), debit: 1000 },
            { accountId: acct('2000'), credit: 900 },
          ],
        },
        summary: 'Accrue rent',
      }),
      'unbalanced',
    );
    const good = await createProposal(agent, {
      kind: 'journal_entry',
      payload: {
        date: '2026-03-31',
        memo: 'Accrue rent',
        lines: [
          { accountId: acct('6500'), debit: 1000 },
          { accountId: acct('2000'), credit: 1000, contactName: 'WeWork' },
        ],
      },
      summary: 'Accrue March rent',
    });
    const rejected = await rejectProposal(owner, good.id, { comment: 'Already booked' });
    expect(rejected.status).toBe('rejected');
    expect(await listProposals(owner, { status: 'open' })).toHaveLength(0);

    const again = await createProposal(agent, {
      kind: 'journal_entry',
      payload: good.payload,
      summary: 'Accrue March rent',
    });
    const approved = await approveProposal(owner, again.id);
    const entry = await getEntry(owner, approved.resultingEntryId!);
    expect(entry.sourceType).toBe('proposal');
    expect(entry.lines.find((l) => l.accountCode === '2000')!.contactName).toBe('WeWork');
  });
});
