import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  AUTO_POST_CONFIDENCE,
  approveChangeSet,
  approveProposal,
  balanceCheck,
  balanceSheet,
  cashSummary,
  categorizeTransaction,
  categorizeTransactions,
  closeStatus,
  closedThrough,
  closeThrough,
  connect,
  createCompany,
  createConnection,
  createProposal,
  createRule,
  previewRule,
  ruleMatches,
  type Ctx,
  type Db,
  demoProvider,
  findTransferCandidates,
  FlorinError,
  generalLedger,
  getEntry,
  getProposal,
  getTransaction,
  HISTORY_FROM,
  hourIn,
  importCsv,
  ingestTransactions,
  isQuiet,
  knownMerchant,
  getCryptoTransaction,
  listCryptoAccounts,
  mapCryptoAccount,
  type CryptoImport,
  proposeDigitalAssetRevaluation,
  merchantLogo,
  listAccounts,
  listAudit,
  listConnections,
  listEvents,
  listPeriods,
  listProposals,
  listRules,
  listTransactions,
  migrate,
  openChangeSets,
  postEntry,
  profitAndLoss,
  recategorizeTransaction,
  recategorizeWaiting,
  reconnectConnection,
  decryptCredentials,
  registerProvider,
  rejectProposal,
  renameConnection,
  renameSourceAccount,
  reopenPeriod,
  reverseEntry,
  setPeriodStatus,
  setTransactionOnchain,
  signUp,
  suggestForSimilar,
  syncConnection,
  trialBalance,
  updateCompany,
  withMask,
} from '../src';

let db: Db;
let n = 0;

async function newCompany(name = 'Acme'): Promise<{ owner: Ctx; agent: Ctx; viewer: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `user${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  // these tests are about what waits for a person, so they start from the strictest choice, not the default
  const company = await createCompany(db, user.id, { name, postingPolicy: 'review_all' });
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

    // the model suggests for what rules and history leave; when it later fails, the run says why and keeps those suggestions
    const waiting = (await listTransactions(owner, { status: 'needs_review', limit: 500 })).transactions.map((t) => t.id);
    const answering = {
      suggest: async (r: { transactions: { id: string }[] }) =>
        r.transactions.map((t) => ({ transactionId: t.id, accountId: acct('6200'), confidence: 0.7, reason: 'Looks like software.' })),
    };
    const modelRun = await categorizeTransactions(owner, waiting, { model: answering, quiet: true });
    expect(modelRun.modelError).toBeUndefined();
    const fromModel = [];
    for (const id of waiting) if ((await getTransaction(owner, id)).suggestion?.method === 'model') fromModel.push(id);
    expect(fromModel.length).toBeGreaterThan(0);
    const failing = { suggest: async () => Promise.reject(new Error('402 Insufficient credits')) };
    const broken = await categorizeTransactions(owner, fromModel, { model: failing, quiet: true });
    expect(broken.modelError).toMatch(/Insufficient credits/);
    expect((await getTransaction(owner, fromModel[0]!)).suggestion?.method).toBe('model');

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

  it('shows a new company the cash its banks hold before anything is categorized', async () => {
    const { owner } = await newCompany('Fresh Co');
    const { id } = await createConnection(owner, {
      provider: 'demo',
      credentials: { origin: '2026-01-01', through: '2026-03-31' },
    });
    await syncConnection(owner, id);

    // nothing is posted, so the ledger says zero; cash is still what the banks report
    const banks = (await balanceCheck(owner)).filter((b) => b.kind !== 'credit_card');
    const reported = banks.reduce((sum, b) => sum + b.reported!, 0);
    const cash = await cashSummary(owner, { asOf: '2026-03-31' });
    expect(reported).toBeGreaterThan(0);
    expect(cash.totalCash).toBe(reported);
    expect(cash.cashNotYetPosted).toBe(reported);
    expect(cash.cashTransactionsInReview).toBeGreaterThan(10);
    expect(cash.accounts.reduce((sum, a) => sum + a.balance, 0)).toBe(reported);
    expect(cash.trend.at(-1)!.cash).toBe(reported);
    expect(cash.trend[0]!.cash).toBeGreaterThan(0);
    expect(cash.thisMonth.moneyIn).toBeGreaterThan(0);
    // the round that was raised is cash, but it is not earnings: the burn rate leaves it out
    const wire = (await listTransactions(owner, { text: 'seed financing', limit: 1 })).transactions[0]!;
    expect(wire.suggestion).toMatchObject({ method: 'merchant' });
    expect(wire.suggestion!.accountName).toBe('Additional Paid-in Capital');
    // the demo company earns more than it spends, so there is no runway to count down
    expect(cash.averageMonthlyNet).toBeGreaterThan(0);
    expect(cash.averageMonthlyNet).toBeLessThan(85000000);
    expect(cash.runwayMonths).toBeNull();
    // moving money to savings is not spending: it is in neither figure
    const toSavings = (await listTransactions(owner, { text: 'transfer to savings', from: '2026-03-01', to: '2026-03-31' })).transactions[0]!;
    const others = (await listTransactions(owner, { from: '2026-03-01', to: '2026-03-31', limit: 500 })).transactions.filter(
      (t) => t.sourceAccountKind !== 'credit_card' && t.amount < 0 && t.id !== toSavings.id,
    );
    expect(cash.thisMonth.moneyOut).toBe(others.reduce((sum, t) => sum - t.amount, 0));

    // categorizing does not change it: the money was already counted
    const stripe = (await listTransactions(owner, { text: 'stripe', status: 'needs_review', limit: 1 })).transactions[0]!;
    await categorizeTransaction(owner, stripe.id, { accountId: stripe.suggestion!.accountId! });
    const after = await cashSummary(owner, { asOf: '2026-03-31' });
    expect(after.totalCash).toBe(reported);
    expect(after.cashNotYetPosted).toBe(reported - stripe.amount);
  });

  it('lists connections and their accounts by what they are worth, highest first', async () => {
    const banks: Record<string, { externalId: string; name: string; kind: 'checking' | 'savings' | 'credit_card'; balance: number | null }[]> = {
      small: [{ externalId: 's1', name: 'Petty', kind: 'checking', balance: 5_000 }],
      big: [
        { externalId: 'b1', name: 'Card', kind: 'credit_card', balance: 90_000 },
        { externalId: 'b2', name: 'Savings', kind: 'savings', balance: 400_000 },
        { externalId: 'b3', name: 'Checking', kind: 'checking', balance: 100_000 },
        { externalId: 'b4', name: 'New', kind: 'checking', balance: null },
      ],
      unread: [{ externalId: 'u1', name: 'Pending', kind: 'checking', balance: null }],
    };
    registerProvider({
      id: 'brex',
      connect: async (c) => ({ displayName: c.which!, externalId: c.which! }),
      sync: async (c) => ({ accounts: banks[c.which!]!, transactions: [], cursor: 'done' }),
    });
    const { owner } = await newCompany('Sorted Co');
    // made smallest first, so the order is not the order they were connected in
    for (const which of ['unread', 'small', 'big']) {
      const { id } = await createConnection(owner, { provider: 'brex', credentials: { which } });
      await syncConnection(owner, id);
    }
    const listed = await listConnections(owner);
    expect(listed.map((c) => c.displayName)).toEqual(['big', 'small', 'unread']);
    // a card is owed, so it counts against and comes after the accounts holding money; one not read yet is last
    expect(listed[0]!.accounts.map((a) => a.name)).toEqual(['Savings', 'Checking', 'Card', 'New']);
  });

  it('starts a connected account from what it held before its history begins', async () => {
    // a bank that hands over only its recent history: the balance is not the sum of what it sent
    registerProvider({
      id: 'mercury',
      connect: async () => ({ displayName: 'Midlife Bank' }),
      sync: async (_credentials, cursor) => ({
        accounts: [
          { externalId: 'chk', name: 'Checking', kind: 'checking', balance: 1_000_000 },
          { externalId: 'card', name: 'Card', kind: 'credit_card', balance: 50_000 },
        ],
        transactions: cursor
          ? []
          : [
              { accountExternalId: 'chk', transaction: { externalId: 'c1', postedDate: '2026-03-10', amount: -400_000, description: 'RENT' } },
              { accountExternalId: 'chk', transaction: { externalId: 'c2', postedDate: '2026-03-12', amount: 100_000, description: 'CUSTOMER PAYMENT' } },
              { accountExternalId: 'card', transaction: { externalId: 'k1', postedDate: '2026-03-11', amount: -20_000, description: 'SOFTWARE' } },
            ],
        cursor: 'done',
      }),
    });
    const { owner } = await newCompany('Midlife Co');
    const { id } = await createConnection(owner, { provider: 'mercury', credentials: { token: 'x' } });
    await syncConnection(owner, id);

    // the books agree with the bank from the first sync, with nothing categorized yet
    const checks = await balanceCheck(owner);
    expect(checks.map((b) => b.difference)).toEqual([0, 0]);
    // checking held 1,300,000 before the rent went out; the card owed 30,000 before the software
    expect(checks.find((b) => b.kind === 'checking')!.ledger).toBe(1_300_000);
    expect(checks.find((b) => b.kind === 'credit_card')!.ledger).toBe(30_000);

    const cash = await cashSummary(owner, { asOf: '2026-03-31' });
    expect(cash.totalCash).toBe(1_000_000);
    expect(cash.creditCardsOwed).toBe(50_000);
    expect(cash.trend.find((t) => t.date === '2026-03-09')!.cash).toBe(1_300_000);
    expect(cash.trend.find((t) => t.date === '2026-03-08')!.cash).toBe(0);
    // looking from two years on, the trend still reaches back to the first movement, every day of it
    const later = await cashSummary(owner, { asOf: '2028-03-31' });
    expect(later.trend[0]!.date <= '2026-03-09').toBe(true);
    expect(later.trend.at(-1)).toEqual({ date: '2028-03-31', cash: 1_000_000 });
    expect(later.trend.find((t) => t.date === '2026-03-09')!.cash).toBe(1_300_000);
    // what the account already held is cash, but it is not money that came in this month
    expect(cash.thisMonth).toMatchObject({ moneyIn: 100_000, moneyOut: 400_000 });

    // syncing again does not post it twice
    await syncConnection(owner, id);
    expect((await balanceCheck(owner)).map((b) => b.ledger)).toEqual([1_300_000, 30_000]);
    expect((await cashSummary(owner, { asOf: '2026-03-31' })).totalCash).toBe(1_000_000);
  });

  it('reads a wallet through one connection only, and takes no opening balance from what it is worth today', async () => {
    // stands in for the wallet provider: a single wallet, or a portfolio of addresses
    registerProvider({
      id: 'wallet',
      connect: async (c) =>
        c.addresses != null
          ? { displayName: 'Portfolio', externalId: `portfolio:${c.addresses}`, accounts: c.addresses.split('\n').map((a) => `base:${a}`) }
          : { displayName: `Base wallet ${c.address}`, externalId: `base:${c.address}`, accounts: [`base:${c.address}`] },
      sync: async (c) => {
        const addresses = c.addresses != null ? c.addresses.split('\n') : [c.address!];
        return {
          accounts: addresses.map((a) => ({ externalId: `base:${a}`, name: 'Base wallet', mask: a.slice(-4), kind: 'wallet' as const, balance: 150_000, holdings: [{ token: 'native', symbol: 'ETH', amount: 0.05, value: 150_000 }] })),
          transactions: addresses.map((a) => ({
            accountExternalId: `base:${a}`,
            transaction: { externalId: `base:${a}:in`, postedDate: '2026-03-10', amount: 100_000, description: `Received 0.05 ETH (${a})` },
          })),
          cursor: 'done',
        };
      },
    });
    const { owner } = await newCompany('Wallet Co');
    const single = await createConnection(owner, { provider: 'wallet', credentials: { address: 'aaaa' } });
    await syncConnection(owner, single.id);
    // the ETH that came in for $1,000 is worth $1,500 now: that is a gain, not an opening balance
    const [check] = await balanceCheck(owner);
    expect(check).toMatchObject({ kind: 'wallet', reported: 150_000 });
    // it is an investment at what it is worth today, and not cash
    const summary = await cashSummary(owner);
    expect(summary.totalCash).toBe(0);
    expect(summary.investments).toMatchObject({ total: 150_000, accounts: [{ balance: 150_000 }] });
    // never what the books say went in: not for a wallet nobody could read, nor one no longer connected
    await db.query(`update source_accounts set reported_balance = null where connection_id = $1`, [single.id]);
    expect((await cashSummary(owner)).investments).toEqual({ total: 0, accounts: [] });
    await db.query(`update source_accounts set reported_balance = 150000 where connection_id = $1`, [single.id]);
    await db.query(`update connections set status = 'disconnected' where id = $1`, [single.id]);
    expect((await cashSummary(owner)).investments.total).toBe(0);
    await db.query(`update connections set status = 'active' where id = $1`, [single.id]);
    expect(await db.query(`select 1 from journal_entries where company_id = $1 and source_type = 'opening'`, [owner.companyId])).toHaveLength(0);
    // a wallet links to its address on the chain's explorer, but only when the address fits the chain
    const walletAccount = async () => (await listConnections(owner)).find((c) => c.id === single.id)!.accounts[0]!;
    expect((await walletAccount()).explorer).toBeNull();
    expect((await walletAccount()).holdings).toEqual([{ token: 'native', symbol: 'ETH', amount: 0.05, value: 150_000 }]);
    const real = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
    await db.query(`update source_accounts set external_id = $2 where connection_id = $1`, [single.id, `base:${real}`]);
    expect((await walletAccount()).explorer).toEqual({ url: `https://basescan.org/address/${real}`, name: 'BaseScan' });
    await db.query(`update source_accounts set external_id = 'base:aaaa' where connection_id = $1`, [single.id]);

    // a portfolio that holds the same address is refused while the wallet is connected on its own
    await expectError(createConnection(owner, { provider: 'wallet', credentials: { addresses: 'aaaa\nbbbb' } }), 'conflict');
    // one that does not is connected; a wallet it later finds another connection holds stays with that one
    const portfolio = await createConnection(owner, { provider: 'wallet', credentials: { addresses: 'bbbb' } });
    await db.query(`update connections set credentials = (select credentials from connections where id = $2) where id = $1`, [portfolio.id, single.id]);
    await syncConnection(owner, portfolio.id);
    const held = await db.query<{ connection_id: string }>(`select connection_id from source_accounts where company_id = $1 and external_id = 'base:aaaa'`, [owner.companyId]);
    expect(held.map((r) => r.connection_id)).toEqual([single.id]);
    // and a single wallet already in a portfolio is refused the same way
    const holdsB = await createConnection(owner, { provider: 'wallet', credentials: { addresses: 'cccc' } });
    await syncConnection(owner, holdsB.id);
    await expectError(createConnection(owner, { provider: 'wallet', credentials: { address: 'cccc' } }), 'conflict');
  });

  it("books a wallet from Awaken's own lines, gives every account a place, waits on one taken away, and books again when Awaken recalculates", async () => {
    const W = 'base:ffff';
    const chart: CryptoImport['ledgerAccounts'] = [
      { awakenId: 'eth', name: 'ETH', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
      { awakenId: 'usdc', name: 'USDC', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
      // as Awaken sends it: 'investments', not 'sales'
      { awakenId: 'sales', name: 'Sale of Assets', classification: 'revenue', type: 'income', subType: 'investments' },
      { awakenId: 'cogs', name: 'Cost of Goods Sold', classification: 'expense', type: 'cost_of_goods_sold', subType: null },
      { awakenId: 'gas', name: 'Gas Fees', classification: 'expense', type: 'expense', subType: 'transfer_fees' },
      { awakenId: 'loan', name: 'Loans', classification: 'liability', type: 'other_liability', subType: 'loan_liabilities' },
    ];
    const line = (awakenLedgerAccountId: string, debit: number, credit: number, wallet: string | null = W) => ({ awakenLedgerAccountId, wallet, debit, credit, assetSymbol: null, amount: null, lots: [] });
    // a sale of 1 ETH that cost $2,000 for $3,000 of USDC, with 50 cents of gas
    const sale = (basis: number, version: string): CryptoImport['transactions'][number] => ({
      awakenKey: 'base:sale', awakenId: 'a1', chain: 'base', txHash: '0xs1', occurredAt: '2026-04-02T10:00:00Z', label: null, title: 'Swap',
      ledgerVersion: version, excluded: false, rows: [{ accountExternalId: W, externalId: 'base:0xs1' }],
      transfers: [{ kind: 'transfer', direction: 'sent', fromWallet: W, toWallet: null, assetSymbol: 'ETH', assetName: 'Ether', assetLogo: null, amount: '1', value: 300_000, basis, proceeds: 300_000, gain: 300_000 - basis, income: null }],
      lines: [line('usdc', 300_000, 0), line('sales', 0, 300_000, null), line('cogs', basis, 0, null), line('eth', 0, basis), line('gas', 50, 0, null), line('eth', 0, 50)],
    });
    const borrow: CryptoImport['transactions'][number] = {
      awakenKey: 'base:borrow', awakenId: 'a2', chain: 'base', txHash: '0xs2', occurredAt: '2026-04-03T10:00:00Z', label: null, title: 'Borrow',
      ledgerVersion: 'v1', excluded: false, rows: [{ accountExternalId: W, externalId: 'base:0xs2' }], transfers: [],
      lines: [line('eth', 1_000, 0), line('loan', 0, 1_000, null)],
    };
    let crypto: CryptoImport = { ledgerAccounts: chart, transactions: [sale(200_000, 'v1'), borrow], removedKeys: [] };
    registerProvider({
      id: 'wallet',
      connect: async (c) => ({ displayName: `Base wallet ${c.address}`, externalId: `base:${c.address}`, accounts: [`base:${c.address}`] }),
      sync: async (_c, _cursor, o) => ({
        accounts: [{ externalId: W, name: 'Base wallet', kind: 'wallet' as const, balance: 0 }],
        transactions: [
          { accountExternalId: W, transaction: { externalId: 'base:0xs1', postedDate: '2026-04-02', amount: -50, description: 'Swapped 1 ETH for 3,000 USDC', raw: { legs: [
            { symbol: 'ETH', amount: -0.4, usd: -1_200.2 }, { symbol: 'ETH', amount: -0.6, usd: -1_800.3 }, { symbol: 'ETH', amount: 0.1, usd: 300 }, { symbol: 'USDC', amount: 3_000 },
          ] } } },
          { accountExternalId: W, transaction: { externalId: 'base:0xs2', postedDate: '2026-04-03', amount: 1_000, description: 'Received 0.0003 ETH' } },
        ],
        // a Sync ledger reads everything again
        crypto: o?.resyncLedger ? { ...crypto, refresh: true } : crypto,
        cursor: 'c',
      }),
    });
    const { owner } = await newCompany('Awaken Ledger Co');
    const conn = await createConnection(owner, { provider: 'wallet', credentials: { address: 'ffff' } });
    await syncConnection(owner, conn.id);

    const codes = new Map((await listAccounts(owner)).map((a) => [a.code, a]));
    const feed = async (ext: string) => (await db.query<{ status: string; entry_id: string | null; crypto_transaction_id: string }>(
      `select status, entry_id, crypto_transaction_id from source_transactions where company_id = $1 and external_id = $2`, [owner.companyId, ext]))[0]!;
    // the sale is booked from Awaken's lines: proceeds and cost both to Realized Gain (Loss), gas to network fees
    const s1 = await feed('base:0xs1');
    expect(s1.status).toBe('posted');
    // its tokens: pieces of one token added up, out and in kept apart, a missing value left unknown
    const [swapped] = (await listTransactions(owner, { text: 'Swapped 1 ETH' })).transactions;
    expect(swapped!.tokens).toEqual([
      { symbol: 'ETH', amount: -1, value: -300_050 },
      { symbol: 'ETH', amount: 0.1, value: 30_000 },
      { symbol: 'USDC', amount: 3_000, value: null },
    ]);
    const view = await getCryptoTransaction(owner, s1.crypto_transaction_id);
    expect(view.status).toBe('booked');
    expect(view.transfers[0]).toMatchObject({ assetSymbol: 'ETH', basis: 200_000, gain: 100_000 });
    const entry = await getEntry(owner, view.entryId!);
    const by = (code: string) => entry.lines.filter((l) => l.accountId === codes.get(code)!.id).reduce((n, l) => n + l.debit - l.credit, 0);
    expect(by('7300')).toBe(-100_000);
    expect(by('6820')).toBe(50);
    // the loan account has a place by default too, so the borrowing is booked
    expect((await feed('base:0xs2')).status).toBe('posted');
    expect((await listCryptoAccounts(owner)).find((a) => a.awakenId === 'loan')).toMatchObject({ target: 'account', accountCode: '2500', mappedBy: 'default' });
    // one read before its account had a default, or cut off before it was booked, is booked by the next sync
    const borrowed = (await feed('base:0xs2')).crypto_transaction_id;
    const booked = (await getCryptoTransaction(owner, borrowed)).entryId!;
    await reverseEntry(owner, booked, { memo: 'test' });
    await db.query(`update crypto_transactions set status = 'needs_mapping', entry_id = null, booked_version = null where id = $1`, [borrowed]);
    await db.query(`update source_transactions set status = 'excluded', entry_id = null where crypto_transaction_id = $1`, [borrowed]);
    await db.query(`update crypto_ledger_accounts set target = null, account_id = null where company_id = $1 and awaken_id = 'loan'`, [owner.companyId]);
    const both = crypto;
    crypto = { ledgerAccounts: [], transactions: [], removedKeys: [] };
    await syncConnection(owner, conn.id);
    crypto = both;
    expect((await feed('base:0xs2')).status).toBe('posted');
    // a person can take its place away: then it waits, and its row is not categorized meanwhile
    await mapCryptoAccount(owner, (await listCryptoAccounts(owner)).find((a) => a.awakenId === 'loan')!.id, { target: null });
    const s2 = await feed('base:0xs2');
    expect(s2.status).toBe('excluded');
    expect((await getCryptoTransaction(owner, s2.crypto_transaction_id)).status).toBe('needs_mapping');
    const loan = (await listCryptoAccounts(owner)).find((a) => a.awakenId === 'loan')!;
    expect(loan).toMatchObject({ target: null, waiting: 1 });
    expect((await listCryptoAccounts(owner)).find((a) => a.awakenId === 'cogs')).toMatchObject({ target: 'account', accountCode: '7300' });

    // sales and their cost moved together: booked again once, with the gain in the new account
    const gains = (await listCryptoAccounts(owner)).filter((a) => ['cogs', 'sales'].includes(a.awakenId));
    const move = (code: string) => mapCryptoAccount(owner, gains[0]!.id, { target: 'account', accountId: codes.get(code)!.id }, [gains[1]!.id]);
    expect(await move('7100')).toMatchObject({ rebooked: 1, waiting: 0 });
    const moved = await getEntry(owner, (await getCryptoTransaction(owner, s1.crypto_transaction_id)).entryId!);
    expect(moved.lines.filter((l) => l.accountId === codes.get('7100')!.id).reduce((n, l) => n + l.debit - l.credit, 0)).toBe(-100_000);
    await move('7300');
    view.entryId = (await getCryptoTransaction(owner, s1.crypto_transaction_id)).entryId;

    // mapped once, it is booked
    const liability = (await listAccounts(owner)).find((a) => a.type === 'liability')!;
    const mapped = await mapCryptoAccount(owner, loan.id, { target: 'account', accountId: liability.id });
    expect(mapped).toMatchObject({ booked: 1, waiting: 0 });
    expect((await feed('base:0xs2')).status).toBe('posted');

    // Awaken recalculates: the ETH cost $2,500, not $2,000. What was booked is reversed and booked again
    crypto = { ledgerAccounts: chart, transactions: [sale(250_000, 'v2')], removedKeys: [] };
    await syncConnection(owner, conn.id);
    const again = await getCryptoTransaction(owner, s1.crypto_transaction_id);
    expect(again.entryId).not.toBe(view.entryId);
    expect((await getEntry(owner, view.entryId!)).reversedByEntryId).toBeTruthy();
    const rebooked = await getEntry(owner, again.entryId!);
    expect(rebooked.lines.filter((l) => l.accountId === codes.get('7300')!.id).reduce((n, l) => n + l.debit - l.credit, 0)).toBe(-50_000);
    expect((await feed('base:0xs1')).entry_id).toBe(again.entryId);
    // the same version again changes nothing
    await syncConnection(owner, conn.id);
    expect((await getCryptoTransaction(owner, s1.crypto_transaction_id)).entryId).toBe(again.entryId);

    // Sync ledger stores Awaken's lines again even at the same version, and books nothing twice
    await db.query(`delete from crypto_ledger_lines where crypto_transaction_id = $1`, [s1.crypto_transaction_id]);
    const resynced = await syncConnection(owner, conn.id, { resyncLedger: true });
    expect(resynced.ledger).toMatchObject({ read: 1, removed: 0, rebooked: 0 });
    const restored = await getCryptoTransaction(owner, s1.crypto_transaction_id);
    expect(restored.lines).toHaveLength(again.lines.length);
    expect(restored.entryId).toBe(again.entryId);
    // only a wallet has a ledger to sync
    const bank = await createConnection(owner, { provider: 'demo', credentials: { origin: 'http://demo.invalid' } });
    await expect(syncConnection(owner, bank.id, { resyncLedger: true })).rejects.toThrow(/crypto wallet/);

    // Awaken removed the borrowing: it comes out of the books
    crypto = { ledgerAccounts: chart, transactions: [], removedKeys: ['base:borrow'] };
    await syncConnection(owner, conn.id);
    expect((await getCryptoTransaction(owner, s2.crypto_transaction_id)).status).toBe('excluded');
    expect((await feed('base:0xs2')).status).toBe('excluded');
  });

  it('keeps crypto at fair value: a wallet brings its accounts, and a revaluation books what it gained', async () => {
    registerProvider({
      id: 'wallet',
      connect: async (c) => ({ displayName: `Base wallet ${c.address}`, externalId: `base:${c.address}`, accounts: [`base:${c.address}`] }),
      sync: async (c) => ({
        accounts: [{ externalId: `base:${c.address}`, name: 'Base wallet', kind: 'wallet' as const, balance: 150_000 }],
        transactions: [
          { accountExternalId: `base:${c.address}`, transaction: { externalId: 'base:0x1', postedDate: '2026-03-10', amount: 100_000, description: 'Received 0.05 ETH' } },
          { accountExternalId: `base:${c.address}`, transaction: { externalId: 'base:0x1:fee', postedDate: '2026-03-10', amount: -40, description: 'Base network fee: 0.00001 ETH', merchantName: 'Base network fee' } },
        ],
        cursor: 'done',
      }),
    });
    const { owner } = await newCompany('Fair Value Co');
    const conn = await createConnection(owner, { provider: 'wallet', credentials: { address: 'dddd' } });
    await syncConnection(owner, conn.id);
    const codes = new Map((await listAccounts(owner)).map((a) => [a.code, a]));
    expect(['1400', '6820', '7200', '7310'].map((c) => codes.get(c)?.name)).toEqual([
      'Digital Assets', 'Blockchain Network Fees', 'Crypto Income', 'Unrealized Gain (Loss) on Digital Assets',
    ]);
    expect(knownMerchant({ merchantName: 'Base network fee', description: 'Base network fee: 0.00001 ETH', amount: -40 })).toMatchObject({ code: '6820' });
    expect(knownMerchant({ merchantName: 'Crypto income', description: 'Crypto income: received 0.01 ETH', amount: 3_000 })).toMatchObject({ code: '7200' });

    // $999.60 came in at that day's value (waiting for review counts as booked); it is worth $1,500 now
    const first = await proposeDigitalAssetRevaluation(owner, { date: '2026-03-31' });
    expect(first).toMatchObject({ total: 50_040, lines: [{ reported: 150_000, booked: 99_960, change: 50_040 }] });
    const lines = first.proposal!.payload as { lines: { accountId: string; debit?: number; credit?: number }[] };
    expect(lines.lines).toEqual([
      expect.objectContaining({ debit: 50_040 }),
      expect.objectContaining({ accountId: codes.get('7310')!.id, credit: 50_040 }),
    ]);
    // asked again, it is the same proposal
    expect((await proposeDigitalAssetRevaluation(owner, { date: '2026-03-31' })).proposal!.id).toBe(first.proposal!.id);
    await approveProposal(owner, first.proposal!.id);
    const [check] = await balanceCheck(owner);
    expect(check!.difference).toBe(0);
    expect((await proposeDigitalAssetRevaluation(owner, { date: '2026-03-31' })).proposal).toBeNull();
  });

  it('reconnects a connection in place: a new key is checked first, and its accounts stay', async () => {
    registerProvider({
      id: 'meow',
      connect: async (credentials) => {
        if (credentials.token === 'short') throw new Error('This token is missing a permission.');
        return { displayName: 'Meow', externalId: credentials.org ?? null };
      },
      sync: async () => ({
        accounts: [{ externalId: 'meow-chk', name: 'Checking', kind: 'checking', balance: 0 }],
        transactions: [{ accountExternalId: 'meow-chk', transaction: { externalId: 'm1', postedDate: '2026-04-01', amount: -9_900, description: 'LINEAR' } }],
        cursor: 'c',
      }),
    });
    const { owner } = await newCompany('Reconnect Co');
    const { id } = await createConnection(owner, { provider: 'meow', credentials: { token: 'old', org: 'org-1' } });
    await syncConnection(owner, id);
    const accounts = async () => db.query(`select id, connection_id from source_accounts where company_id = $1`, [owner.companyId]);
    const before = await accounts();
    await db.query(`update connections set status = 'error', last_error = 'Bad request' where id = $1`, [id]);
    const stored = async () =>
      (await db.query<{ status: string; credentials: string }>(`select status, credentials from connections where id = $1`, [id]))[0]!;

    // a key the provider refuses changes nothing
    await expect(reconnectConnection(owner, id, { token: 'short', org: 'org-1' })).rejects.toThrow('missing a permission');
    expect((await stored()).status).toBe('error');
    expect(decryptCredentials((await stored()).credentials).token).toBe('old');
    // nor does a key for another login, which would bring someone else's accounts in under these
    await expectError(reconnectConnection(owner, id, { token: 'new', org: 'org-2' }), 'validation');
    // a provider that takes a key needs one
    await expectError(reconnectConnection(owner, id, null), 'validation');

    const connection = await reconnectConnection(owner, id, { token: 'new', org: 'org-1' });
    expect(connection).toMatchObject({ id, status: 'active', lastError: null });
    expect(decryptCredentials((await stored()).credentials).token).toBe('new');
    await syncConnection(owner, id);
    expect(await accounts()).toEqual(before);
    expect((await listTransactions(owner, { text: 'linear', limit: 5 })).transactions).toHaveLength(1);
  });

  it('never stores a bank transaction twice: reconnecting, a second login, or two syncs at once', async () => {
    let sent = 0;
    registerProvider({
      id: 'ramp',
      connect: async (credentials) => ({ displayName: 'Twice Bank', externalId: credentials.org ?? null }),
      sync: async () => {
        sent += 1;
        return {
          accounts: [{ externalId: 'twice-chk', name: 'Checking', kind: 'checking', balance: 0 }],
          transactions: [
            { accountExternalId: 'twice-chk', transaction: { externalId: 't1', postedDate: '2026-04-01', amount: -12_500, description: 'FIGMA' } },
            { accountExternalId: 'twice-chk', transaction: { externalId: 't2', postedDate: '2026-04-02', amount: 12_500, description: 'REFUND' } },
          ],
          cursor: `c${sent}`,
        };
      },
    });
    const { owner, acct } = await newCompany('Twice Co');
    const count = async () =>
      Number((await db.query<{ n: string }>(`select count(*) as n from source_transactions where company_id = $1`, [owner.companyId]))[0]!.n);
    const accounts = async () =>
      (await db.query<{ id: string; connection_id: string }>(`select id, connection_id from source_accounts where company_id = $1`, [owner.companyId]));

    const first = await createConnection(owner, { provider: 'ramp', credentials: { org: 'org-1' } });
    await syncConnection(owner, first.id);
    expect(await count()).toBe(2);
    const [account] = await accounts();

    // two syncs at once store each transaction once, and neither fails
    await Promise.all([syncConnection(owner, first.id), syncConnection(owner, first.id)]);
    expect(await count()).toBe(2);

    // the same login while it works is refused
    await expectError(createConnection(owner, { provider: 'ramp', credentials: { org: 'org-1' } }), 'conflict');

    // once it has stopped working, connecting it again replaces it and keeps the same account and history
    await db.query(`update connections set status = 'error' where id = $1`, [first.id]);
    const second = await createConnection(owner, { provider: 'ramp', credentials: { org: 'org-1' } });
    expect((await db.query<{ status: string }>(`select status from connections where id = $1`, [first.id]))[0]!.status).toBe('disconnected');
    await syncConnection(owner, second.id);
    expect(await count()).toBe(2);
    expect(await accounts()).toEqual([{ id: account!.id, connection_id: second.id }]);

    // a provider that names no login: disconnected and connected again, the account still moves over
    await db.query(`update connections set status = 'disconnected' where id = $1`, [second.id]);
    const third = await createConnection(owner, { provider: 'ramp', credentials: {} });
    await syncConnection(owner, third.id);
    expect(await count()).toBe(2);
    expect(await accounts()).toEqual([{ id: account!.id, connection_id: third.id }]);

    // two people categorizing the same transaction at once: one entry, and the other is told it is posted
    const figma = (await listTransactions(owner, { text: 'figma', limit: 1 })).transactions[0]!;
    const results = await Promise.allSettled([
      categorizeTransaction(owner, figma.id, { accountId: acct('6300') }),
      categorizeTransaction(owner, figma.id, { accountId: acct('6300') }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const entries = await db.query(
      `select 1 from entry_lines l join journal_entries e on e.id = l.entry_id where e.company_id = $1 and l.account_id = $2`,
      [owner.companyId, acct('6300')],
    );
    expect(entries).toHaveLength(1);
  });

  it('lets a passing provider failure go by quietly, and marks a refused one broken once', async () => {
    let failure: (Error & { retryable?: boolean }) | null = null;
    registerProvider({
      id: 'brex',
      connect: async () => ({ displayName: 'Flaky Bank' }),
      sync: async () => {
        if (failure) throw failure;
        return { accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 0 }], transactions: [], cursor: 'c' };
      },
    });
    const { owner } = await newCompany('Flaky Co');
    const { id } = await createConnection(owner, { provider: 'brex', credentials: { token: 'x' } });
    await syncConnection(owner, id);
    const state = async () => (await listConnections(owner)).find((c) => c.id === id)!;
    const alerts = async () => (await listEvents(db, owner.companyId, 0, 5000)).filter((e) => e.type === 'connection.error');

    // the bank did not answer in time: it is tried again later, with no text about reconnecting
    failure = Object.assign(new Error('Flaky Bank did not answer in time. Try again later.'), { retryable: true });
    await expect(syncConnection(owner, id)).rejects.toThrow(/did not answer/);
    expect(await state()).toMatchObject({ status: 'active', lastError: 'Flaky Bank did not answer in time. Try again later.' });
    expect(await alerts()).toHaveLength(0);

    // the key was refused: that needs a person, and they hear about it once
    failure = new Error('Flaky Bank did not accept these credentials.');
    await expect(syncConnection(owner, id)).rejects.toThrow();
    await expect(syncConnection(owner, id)).rejects.toThrow();
    expect((await state()).status).toBe('error');
    expect(await alerts()).toHaveLength(1);

    // and it heals on the next sync that works
    failure = null;
    await syncConnection(owner, id);
    expect(await state()).toMatchObject({ status: 'active', lastError: null });
  });

  it('reads a connection\'s full history once after its first year, moving the opening balance back', async () => {
    const calls: (string | undefined)[] = [];
    const recent = [
      { externalId: 'r1', postedDate: '2026-06-01', amount: 50_000, description: 'CUSTOMER PAYMENT' },
      { externalId: 'r2', postedDate: '2026-07-01', amount: -20_000, description: 'RENT' },
    ];
    const old = { externalId: 'o1', postedDate: '2025-03-01', amount: 30_000, description: 'OLD CUSTOMER PAYMENT' };
    registerProvider({
      id: 'meow',
      history: true,
      connect: async () => ({ displayName: 'Deep Bank' }),
      sync: async (_credentials, _cursor, opts) => {
        calls.push(opts?.from);
        return {
          accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 100_000 }],
          // the full read returns the recent ones again; they are already in and are not doubled
          transactions: (opts?.from ? [old, ...recent] : recent).map((transaction) => ({ accountExternalId: 'chk', transaction })),
          cursor: 'c',
        };
      },
    });
    const { owner } = await newCompany('Deep History Co');
    const { id } = await createConnection(owner, { provider: 'meow', credentials: { token: 'x' } });
    const opening = async () =>
      (
        await db.query<{ date: string; amount: number }>(
          `select to_char(e.entry_date, 'YYYY-MM-DD') as date, sum(l.debit) as amount
             from journal_entries e join entry_lines l on l.entry_id = e.id
            where e.company_id = $1 and e.source_type = 'opening'
              and not exists (select 1 from journal_entries r where r.reverses_entry_id = e.id)
            group by e.id, e.entry_date`,
          [owner.companyId],
        )
      ).map((r) => ({ date: r.date, amount: Number(r.amount) }));
    const gap = async () => (await balanceCheck(owner)).find((b) => b.name === 'Checking')!.difference;

    // the first year: the account held 1,000 - 500 + 200 = 700 before it
    await syncConnection(owner, id);
    expect(calls).toEqual([undefined]);
    expect(await opening()).toEqual([{ date: '2026-05-31', amount: 70_000 }]);
    expect(await gap()).toBe(0);
    const before = (await listEvents(db, owner.companyId, 0, 5000)).length;

    // the next sync asks for everything, once
    await syncConnection(owner, id);
    expect(calls).toEqual([undefined, HISTORY_FROM]);
    const all = await listTransactions(owner, { limit: 10 });
    expect(all.transactions.map((t) => t.date).sort()).toEqual(['2025-03-01', '2026-06-01', '2026-07-01']);
    // 300 of the 700 came in on 2025-03-01: the opening moves to the day before, at 400, and the books still agree
    expect(await opening()).toEqual([{ date: '2025-02-28', amount: 40_000 }]);
    expect(await gap()).toBe(0);
    // an old payment is not news
    const since = (await listEvents(db, owner.companyId, 0, 5000)).slice(before);
    expect(since.filter((e) => e.type === 'transaction.new' || e.type === 'transaction.needs_input')).toHaveLength(0);

    await syncConnection(owner, id);
    expect(calls).toEqual([undefined, HISTORY_FROM, undefined]);
  });

  it('gives a wallet no opening balance when its older history arrives', async () => {
    const line = (externalId: string, postedDate: string) => ({ accountExternalId: 'btc', transaction: { externalId, postedDate, amount: 50_000, description: 'Received 0.01 BTC' } });
    registerProvider({
      id: 'coinbase',
      history: true,
      connect: async () => ({ displayName: 'Coinbase' }),
      sync: async (_credentials, _cursor, opts) => ({
        accounts: [{ externalId: 'btc', name: 'Coinbase BTC', kind: 'wallet', balance: 180_000 }],
        transactions: opts?.from ? [line('old', '2025-03-01'), line('new', '2026-06-01')] : [line('new', '2026-06-01')],
        cursor: 'c',
      }),
    });
    const { owner } = await newCompany('Coinbase Co');
    const { id } = await createConnection(owner, { provider: 'coinbase', credentials: { keyName: 'x' } });
    await syncConnection(owner, id);
    // once something is in the ledger for it, older lines would move an opening balance
    const [first] = (await listTransactions(owner, { limit: 10 })).transactions;
    const sales = (await listAccounts(owner)).find((a) => a.code === '4000')!;
    if (first!.status !== 'posted') await categorizeTransaction(owner, first!.id, { accountId: sales.id });
    await syncConnection(owner, id);
    expect((await listTransactions(owner, { limit: 10 })).transactions).toHaveLength(2);
    expect(await db.query(`select 1 from journal_entries where company_id = $1 and source_type = 'opening'`, [owner.companyId])).toHaveLength(0);
  });

  it('marks history as read for a provider that cannot go further back', async () => {
    const calls: (string | undefined)[] = [];
    registerProvider({
      id: 'ramp',
      connect: async () => ({ displayName: 'Shallow Bank' }),
      sync: async (_credentials, _cursor, opts) => {
        calls.push(opts?.from);
        return { accounts: [], transactions: [], cursor: 'c' };
      },
    });
    const { owner } = await newCompany('Shallow Co');
    const { id } = await createConnection(owner, { provider: 'ramp', credentials: { token: 'x' } });
    await syncConnection(owner, id);
    await syncConnection(owner, id);
    expect(calls).toEqual([undefined, undefined]);
    const [row] = await db.query<{ history_synced_at: string | null }>(`select history_synced_at from connections where id = $1`, [id]);
    expect(row!.history_synced_at).not.toBeNull();
  });

  it('suggests categories with no rule, history or model, and learns from one decision', async () => {
    const { owner, acct } = await newCompany('Fresh Co');
    const { id } = await createConnection(owner, {
      provider: 'demo',
      credentials: { origin: '2026-01-01', through: '2026-03-31' },
    });
    const first = await syncConnection(owner, id);

    // well-known vendors arrive with a suggestion, never confident enough to post on its own
    expect(first.needsInput.length).toBeLessThan(first.queued.length / 4);
    const slack = (await listTransactions(owner, { text: 'slack', status: 'needs_review', limit: 1 })).transactions[0]!;
    expect(slack.suggestion).toMatchObject({ method: 'merchant', accountId: acct('6200') });
    expect(slack.suggestion!.confidence).toBeLessThan(AUTO_POST_CONFIDENCE);
    expect(knownMerchant({ merchantName: 'Uber Eats', description: 'UBER EATS', amount: -1 })?.code).toBe('6410');
    expect(knownMerchant({ merchantName: 'Uber', description: 'UBER', amount: -1 })?.code).toBe('6400');
    expect(knownMerchant({ merchantName: 'Gusto', description: 'GUSTO TAX', amount: -1 })?.code).toBe('6010');
    expect(knownMerchant({ merchantName: 'Stripe', description: 'STRIPE TRANSFER', amount: 1 })?.code).toBe('4000');
    expect(knownMerchant({ merchantName: 'Stripe', description: 'STRIPE TRANSFER', amount: -1 })).toBeNull();
    expect(knownMerchant({ merchantName: 'Corner Hardware', description: 'POS 4471', amount: -1 })).toBeNull();

    // a logo: the bank's own when it sent one, else the website of a business Ducat knows
    expect(merchantLogo({ merchantName: 'STRIPE', description: 'STRIPE; TRANSFER' })).toEqual({ url: null, domain: 'stripe.com' });
    expect(merchantLogo({ merchantName: 'UNITED HEALTHCARE', description: 'UNITED HEALTHCARE' })?.domain).toBe('uhc.com');
    // internet, rideshare and payments, the specific before the general
    const site = (line: string) => merchantLogo({ merchantName: null, description: line })?.domain ?? null;
    expect(site('FTR*FRONTIER COMM 800-921-8101')).toBe('frontier.com');
    expect(site('FRONTIER AIRLINES 4224')).toBe('flyfrontier.com');
    expect(site('GOOGLE FIBER INC')).toBe('fiber.google.com');
    expect(site('GOOGLE *WORKSPACE')).toBe('google.com');
    expect(site('SPECTRUM 855-707-7328')).toBe('spectrum.com');
    expect(site('SPECTRUM HEALTH GRAND RAPIDS')).toBeNull();
    expect(site('OPTIMUM NUTRITION')).toBeNull();
    expect(site('WAYMO LLC')).toBe('waymo.com');
    expect(site('VENMO PAYMENT 1032')).toBe('venmo.com');
    expect(site('CASH APP*JANE DOE')).toBe('cash.app');
    expect(site('SQ *BLUE BOTTLE COFFEE')).toBeNull();
    expect(site('Zelle payment to John')).toBe('zellepay.com');
    expect(site('Fee posted: Mercury Treasury')).toBe('mercury.com');
    // xAI and Slack always show the logo kept in the repository, even over one the bank sent; ngrok is not Grok
    expect(merchantLogo({ merchantName: 'xAI', description: 'GROK XAI', raw: { logo_url: 'https://cdn.example.com/xai-old.png' } })).toEqual({ url: null, domain: 'x.ai' });
    expect(site('X.AI LLC')).toBe('x.ai');
    expect(site('NGROK FC3HAJYCZSD-0008')).toBeNull();
    expect(merchantLogo({ merchantName: 'Slack', description: 'SLACK T0123', raw: { logo_url: 'https://cdn.example.com/slack-white.png' } })).toEqual({ url: null, domain: 'slack.com' });
    // OpenAI's mark is kept as a PNG: pinned whatever the bank sends
    expect(merchantLogo({ merchantName: 'OpenAI', description: 'OPENAI *CHATGPT SUBSCR', raw: { logo_url: 'https://cdn.example.com/o.svg' } })).toEqual({ url: null, domain: 'openai.com' });
    // insurers, the specific before the general
    const insurer = (description: string) => merchantLogo({ merchantName: null, description })?.domain;
    expect(insurer('ANTHEM BLUE CROSS PREMIUM')).toBe('anthem.com');
    expect(insurer('BLUE SHIELD OF CA PAYMENT')).toBe('blueshieldca.com');
    expect(insurer('BCBS OF TEXAS PREM')).toBe('bcbs.com');
    expect(insurer('UNITEDHEALTHCARE INS PREMIUM')).toBe('uhc.com');
    expect(insurer('GUARDIAN DENTAL PREM')).toBe('guardianlife.com');
    expect(insurer('AETNA HEALTH')).toBe('aetna.com');
    expect(insurer('DELTA DENTAL OF CA')).toBe('deltadental.com');
    expect(
      merchantLogo({
        merchantName: 'Corner Hardware',
        description: 'POS 4471',
        raw: { logo_url: 'https://plaid-merchant-logos.plaid.com/corner.png', website: 'www.cornerhardware.com' },
      }),
    ).toEqual({ url: 'https://plaid-merchant-logos.plaid.com/corner.png', domain: 'cornerhardware.com' });
    expect(merchantLogo({ merchantName: 'Corner Hardware', description: 'POS 4471', raw: { logo_url: 'http://x.test/a.png', website: 'http://127.0.0.1' } })).toBeNull();
    expect(merchantLogo({ merchantName: 'Corner Hardware', description: 'POS 4471' })).toBeNull();

    // one decision carries to everything else waiting from that merchant, even against the built-in guess
    const coffee = (await listTransactions(owner, { text: 'blue bottle', status: 'needs_review', limit: 100 })).transactions;
    expect(coffee.length).toBeGreaterThan(2);
    await categorizeTransaction(owner, coffee[0]!.id, { accountId: acct('6300') });
    const similar = await suggestForSimilar(owner, coffee[0]!.id);
    expect(similar!.ids).toHaveLength(coffee.length - 1);
    expect((await getTransaction(owner, coffee[1]!.id)).suggestion).toMatchObject({ method: 'history', accountId: acct('6300') });

    // a new rule goes to work on what is already waiting, without announcing old transactions as new
    const asked = async () => (await listEvents(db, owner.companyId, 0, 5000)).filter((e) => e.type === 'transaction.needs_input').length;
    const before = await asked();
    const rule = await createRule(owner, { name: 'Rides are marketing', conditions: { textContains: 'uber' }, actions: { accountId: acct('6300') } });
    const applied = await recategorizeWaiting(owner, { matching: rule.conditions });
    expect(applied.queued.length).toBeGreaterThan(0);
    const uber = (await listTransactions(owner, { text: 'uber', status: 'needs_review', limit: 1 })).transactions[0]!;
    expect(uber.suggestion).toMatchObject({ method: 'rule', ruleId: rule.id, accountId: acct('6300') });
    expect(await asked()).toBe(before);

    // taking a rule's suggestion counts as the rule matching
    await categorizeTransaction(owner, uber.id, { accountId: acct('6300') });
    expect((await listRules(owner)).find((r) => r.id === rule.id)!.matchCount).toBe(1);
  });

  it('previews a rule with exactly what it matches', async () => {
    const { owner } = await newCompany();
    const csv = ['Date,Description,Amount', '03/01/2026,STRIPE payout,100.00', '03/02/2026,Stripe fee,-5.00', '03/03/2026,stripe payout,900.00', '03/04/2026,Rent 100%,-900.00'].join('\n');
    const { sourceAccountId } = await importCsv(owner, { csv, accountName: 'Checking' });
    const all = (await listTransactions(owner, { limit: 1000 })).transactions;
    for (const c of [
      { textContains: 'stripe' },
      { textContains: 'stripe', direction: 'in' as const },
      { textContains: '0%' },
      { direction: 'out' as const, amountMin: 500 },
      { amountMin: 10000, amountMax: 90000 },
      { textContains: 'stripe', amountMax: 10000, sourceAccountId },
    ]) {
      const ids = all.filter((t) => ruleMatches(c, t)).map((t) => t.id);
      expect(ids.length).toBeGreaterThan(0);
      const preview = await previewRule(owner, c);
      expect(preview.matchCount).toBe(ids.length);
      expect(preview.sample.map((x) => x.id).sort()).toEqual([...ids].sort());
    }
  });

  it('keeps quiet hours in the phone owner\'s time zone', () => {
    const lateEveningInCalifornia = new Date('2026-12-08T07:30:00Z');
    expect(hourIn('America/Los_Angeles', lateEveningInCalifornia)).toBe(23);
    expect(hourIn('Europe/London', lateEveningInCalifornia)).toBe(7);
    expect(isQuiet({ quietStart: 22, quietEnd: 7, timeZone: 'America/Los_Angeles' }, lateEveningInCalifornia)).toBe(true);
    expect(isQuiet({ quietStart: 22, quietEnd: 7, timeZone: 'Europe/London' }, lateEveningInCalifornia)).toBe(false);
    expect(isQuiet({ paused: true }, lateEveningInCalifornia)).toBe(true);
    expect(isQuiet({ quietStart: 0, quietEnd: 0 }, lateEveningInCalifornia)).toBe(false);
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
    // nothing about these says they happened on a chain
    expect(transactions.every((t) => t.onchain === null)).toBe(true);
  });

  it('keeps the network and hash from a wallet export and links each row to its explorer', async () => {
    const { owner, viewer } = await newCompany();
    const evm = `0x${'c0ffee12'.repeat(8)}`;
    const sol = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
    const csv = [
      'Date,Description,Amount,Blockchain,Txn Hash',
      `2026-04-01,USDC from customer,5000.00,Base,${evm}`,
      `2026-04-02,Contractor payout,-1200.00,SOL,${sol}`,
      '2026-04-03,Gas top-up,-15.00,Arbitrum One,',
      '2026-04-04,Bank fee,-3.00,,',
    ].join('\n');
    const first = await importCsv(owner, { accountName: 'Treasury wallet', csv });
    expect(first.imported).toBe(4);
    const byAmount = async () => new Map((await listTransactions(owner, {})).transactions.map((t) => [t.amount, t]));
    let rows = await byAmount();
    expect(rows.get(500000)!.onchain).toEqual({
      network: 'base',
      networkName: 'Base',
      hash: evm,
      explorerUrl: `https://basescan.org/tx/${evm}`,
      explorerName: 'BaseScan',
    });
    expect(rows.get(-120000)!.onchain!.explorerUrl).toBe(`https://solscan.io/tx/${sol}`);
    expect(rows.get(-1500)!.onchain).toEqual({ network: 'arbitrum', networkName: 'Arbitrum', hash: null, explorerUrl: null, explorerName: null });
    expect(rows.get(-300)!.onchain).toBeNull();

    // the same statement again from a bank-style export with no chain columns: what is known stays known
    const plain = ['Date,Description,Amount', '2026-04-01,USDC from customer,5000.00', '2026-04-02,Contractor payout,-1200.00'].join('\n');
    const again = await importCsv(owner, { accountName: 'Treasury wallet', csv: plain });
    expect(again.imported).toBe(0);
    rows = await byAmount();
    expect(rows.get(500000)!.onchain!.explorerUrl).toBe(`https://basescan.org/tx/${evm}`);

    // and a row that came in bare picks its hash up when a later file has it
    const richer = ['Date,Description,Amount,Network,Hash', `2026-04-04,Bank fee,-3.00,ethereum,${evm}`].join('\n');
    expect((await importCsv(owner, { accountName: 'Treasury wallet', csv: richer })).imported).toBe(0);
    rows = await byAmount();
    expect(rows.get(-300)!.onchain!.explorerUrl).toBe(`https://etherscan.io/tx/${evm}`);

    // set by hand, cleared by hand, and not by someone who can only read
    const fee = rows.get(-1500)!;
    const set = await setTransactionOnchain(owner, fee.id, { network: 'arb', hash: evm });
    expect(set.onchain!.explorerUrl).toBe(`https://arbiscan.io/tx/${evm}`);
    expect((await setTransactionOnchain(owner, fee.id, null)).onchain).toBeNull();
    await expect(setTransactionOnchain(owner, fee.id, { hash: 'not a hash' })).rejects.toMatchObject({ code: 'validation' });
    await expect(setTransactionOnchain(viewer, fee.id, { network: 'base' })).rejects.toBeInstanceOf(FlorinError);
  });

  it('finds a hash in a bank description, keeps one through settlement, and lets a guess be cleared', async () => {
    const { owner } = await newCompany();
    const evm = `0x${'deadbeef'.repeat(8)}`;
    const { sourceAccountId } = await importCsv(owner, {
      accountName: 'Exchange',
      csv: `Date,Description,Amount\n2026-05-01,Withdrawal ${evm},-250.00`,
    });
    const [guessed] = (await listTransactions(owner, {})).transactions;
    expect(guessed!.onchain).toEqual({ network: null, networkName: null, hash: evm, explorerUrl: `https://blockscan.com/tx/${evm}`, explorerName: 'Blockscan' });
    // cleared means cleared: the description is not read again
    expect((await setTransactionOnchain(owner, guessed!.id, null)).onchain).toBeNull();
    expect((await getTransaction(owner, guessed!.id)).onchain).toBeNull();

    // a pending row with a hash settles from a feed that no longer mentions it
    const pending = await ingestTransactions(owner, sourceAccountId, [
      { externalId: 'card-1', postedDate: '2026-05-02', amount: -4000, description: 'Swap', pending: true, network: 'ETH', txHash: evm, raw: { id: 'card-1' } },
    ]);
    const settled = await ingestTransactions(owner, sourceAccountId, [
      { externalId: 'card-1', postedDate: '2026-05-03', amount: -4100, description: 'Swap', raw: { id: 'card-1', settled: true } },
    ]);
    expect(settled.settled).toEqual(pending.created);
    const after = await getTransaction(owner, pending.created[0]!);
    expect(after.amount).toBe(-4100);
    expect(after.onchain!.explorerUrl).toBe(`https://etherscan.io/tx/${evm}`);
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

    // a list says which transaction each is about, and where it moves it from and to
    await createProposal(agent, { kind: 'recategorize', payload: { transactionId: txn.id, accountId: acct('6300') }, summary: 'Recategorize a posted transaction' });
    const [moving] = await listProposals(owner, { status: 'open' });
    const names = new Map((await listAccounts(owner)).map((a) => [a.id, a.name]));
    expect(moving!.subject).toEqual({
      date: '2026-03-05',
      description: 'DELTA AIR LINES',
      merchantName: null,
      amount: -42018,
      accountName: 'Bank',
      from: names.get(acct('6400')),
      to: names.get(acct('6300')),
    });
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

describe('closing the books', () => {
  const lines = (acct: (code: string) => string) => [
    { accountId: acct('1000'), debit: 100 },
    { accountId: acct('3000'), credit: 100 },
  ];

  it('approves a whole change set at once and says how long each open one is', async () => {
    const { owner, agent, acct } = await newCompany();
    const rows = Array.from({ length: 6 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')},STRIPE CHARGE ${i},3000.00`).join('\n');
    await importCsv(owner, { accountName: 'Stripe', csv: `Date,Description,Amount\n${rows}` });
    const txns = (await listTransactions(owner, {})).transactions;
    for (const t of txns) await categorizeTransaction(owner, t.id, { accountId: acct('4000') });
    for (const t of txns) {
      await createProposal(agent, { kind: 'recategorize', payload: { transactionId: t.id, accountId: acct('4100') }, summary: 'Move to service revenue', changeSet: 'service-revenue' });
    }
    expect(await openChangeSets(owner)).toEqual([{ changeSet: 'service-revenue', open: 6 }]);

    const done = await approveChangeSet(owner, 'service-revenue');
    expect(done).toHaveLength(6);
    expect(done.every((p) => p.status === 'approved' && p.resultingEntryId)).toBe(true);
    expect(await openChangeSets(owner)).toEqual([]);
    expect(await listProposals(owner, { status: 'open' })).toHaveLength(0);
    for (const t of txns) expect((await getTransaction(owner, t.id)).status).toBe('posted');
    await expectError(approveChangeSet(owner, 'service-revenue'), 'not_found');
  });

  it('makes closed months final: nothing is posted or proposed in them, and open proposals are withdrawn', async () => {
    const { owner, agent, acct } = await newCompany();
    await importCsv(owner, {
      accountName: 'Bank',
      csv: 'Date,Description,Amount\n2026-01-10,DELTA AIR LINES,-420.18\n2026-03-05,FIGMA,-45.00',
    });
    const txns = (await listTransactions(owner, {})).transactions;
    const jan = txns.find((t) => t.date === '2026-01-10')!;
    const open = await createProposal(agent, {
      kind: 'categorize',
      payload: { transactionId: jan.id, accountId: acct('6400') },
      summary: 'Delta is travel',
      reasoning: 'Airline',
      confidence: 0.9,
    });

    // only a person who runs the company closes; a month that has not ended cannot be
    await expectError(closeThrough(agent, '2026-01'), 'forbidden');
    await expectError(closeThrough(owner, '2099-01'), 'validation');

    await closeThrough(owner, '2026-01', { note: 'January is done' });
    expect(await closedThrough(owner)).toBe('2026-01-31');
    const withdrawn = await getProposal(owner, open.id);
    expect(withdrawn.status).toBe('withdrawn');
    expect(withdrawn.reviewNote).toMatch(/closed/);
    expect((await getTransaction(owner, jan.id)).status).toBe('needs_review');

    // nothing lands in January, whoever asks
    await expectError(postEntry(owner, { date: '2026-01-20', lines: lines(acct) }), 'period_locked');
    await expectError(
      createProposal(agent, {
        kind: 'categorize',
        payload: { transactionId: jan.id, accountId: acct('6400') },
        summary: 'Delta is travel',
        reasoning: 'Airline',
        confidence: 0.9,
      }),
      'period_locked',
    );
    await expectError(categorizeTransaction(owner, jan.id, { accountId: acct('6400') }), 'period_locked');

    // a late arrival is posted in the first open month instead
    const posted = await categorizeTransaction(owner, jan.id, { accountId: acct('6400'), postOn: '2026-02-01' });
    expect(posted.status).toBe('posted');
    expect((await getEntry(owner, posted.entryId!)).date).toBe('2026-02-01');
    // and an agent may propose the same, dated in an open month
    const mar = txns.find((t) => t.date === '2026-03-05')!;
    const fine = await createProposal(agent, {
      kind: 'categorize',
      payload: { transactionId: mar.id, accountId: acct('6200') },
      summary: 'Figma is software',
      reasoning: 'Design tool',
      confidence: 0.9,
    });
    expect(fine.status).toBe('open');
  });

  it('closes every open month before the one named, and reopening needs a reason and opens the months after', async () => {
    const { owner, acct } = await newCompany();
    await postEntry(owner, { date: '2026-01-15', lines: lines(acct) });
    await postEntry(owner, { date: '2026-04-15', lines: lines(acct) });
    await closeThrough(owner, '2026-03');
    const status = (month: string) => listPeriods(owner).then((ps) => ps.find((p) => p.month === month)!.status);
    expect(await status('2026-01')).toBe('locked');
    expect(await status('2026-02')).toBe('locked');
    expect(await status('2026-03')).toBe('locked');
    expect(await status('2026-04')).toBe('open');

    await expectError(reopenPeriod(owner, '2026-02', '  '), 'validation');
    await reopenPeriod(owner, '2026-02', 'A missed invoice');
    expect(await status('2026-01')).toBe('locked');
    expect(await status('2026-02')).toBe('open');
    expect(await status('2026-03')).toBe('open');
    expect(await closedThrough(owner)).toBe('2026-01-31');
    const reopened = (await listPeriods(owner)).find((p) => p.month === '2026-02')!;
    expect(reopened.reopenReason).toBe('A missed invoice');
    await postEntry(owner, { date: '2026-02-10', lines: lines(acct) });
  });
});

describe('renaming connections', () => {
  it('renames a connection and an account, and the ledger account takes the new name', async () => {
    const { owner, agent } = await newCompany();
    await importCsv(owner, { accountName: 'Bank', csv: 'Date,Description,Amount\n2026-03-05,FIGMA,-45.00' });
    const [connection] = await listConnections(owner);
    const account = connection!.accounts[0]!;
    await expectError(renameConnection(agent, connection!.id, 'Ops'), 'forbidden');
    await expectError(renameSourceAccount(owner, account.id, ' '), 'validation');

    expect((await renameConnection(owner, connection!.id, 'Ops bank')).displayName).toBe('Ops bank');
    const renamed = await renameSourceAccount(owner, account.id, 'Operating');
    expect(renamed.name).toBe('Operating');
    expect(renamed.ledgerAccountName).toBe('Operating');
    expect((await listAccounts(owner)).find((a) => a.id === account.ledgerAccountId)!.name).toBe('Operating');
  });

  it('says the last digits once', () => {
    expect(withMask('Checking', '5575')).toBe('Checking ••5575');
    expect(withMask('Mercury Checking ••5575', '5575')).toBe('Mercury Checking ••5575');
    expect(withMask('Treasury', null)).toBe('Treasury');
  });
});

describe('payroll logos', () => {
  it('knows the payroll and benefits providers by their bank descriptors', () => {
    const domain = (description: string) => merchantLogo({ merchantName: null, description })?.domain ?? null;
    expect(domain('GUSTO - NET 180247')).toBe('gusto.com');
    expect(domain('ADP WAGE PAY')).toBe('adp.com');
    expect(domain('PAYLOCITY CORP DES:PAYROLL')).toBe('paylocity.com');
    expect(domain('WORKDAY INC')).toBe('workday.com');
    expect(domain('CERIDIAN HCM')).toBe('dayforce.com');
    expect(domain('Remote work stipend')).toBe(null);
    expect(domain('ADPRO SUPPLY')).toBe(null);
  });
});
