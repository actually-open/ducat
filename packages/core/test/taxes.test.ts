import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addTaxRdCost, ALL_SCOPES, answerTaxQuestion, approveTaxMappings, askTaxQuestion, californiaTax, charityAddBack, closeThrough, connect, createAccount, createCompany,
  creditLimit, type Ctx, type Db, decideTaxAdjustment, decideTaxRdProject, delawareTax, deleteAccount, downloadTaxPackage, federalTax, FlorinError, foreignResearchAddBack,
  getTaxYear, isoDate, listAccounts, listAudit, migrate, postEntry, prepareTaxPackage, proposeTaxAdjustment, proposeTaxMapping, rdCounted, rdEstimate, recordTaxFiling, reopenPeriod,
  revealTaxId, reviewTaxPackage, saveReconciliation, saveTaxAnswers, saveTaxDetails, saveTaxOwner, saveTaxRdProject, saveTaxReturn, setTaxEin, setTaxPreparer, signTaxPackage,
  signUp, suggestLine, suggestReturns, taxDay, taxStatus,
} from '../src';

describe('tax rules', () => {
  const d = (n: number) => n * 100;

  it('moves a due date off a weekend and off Emancipation Day', () => {
    expect(taxDay(2027, 4, 15)).toBe('2027-04-15');
    expect(taxDay(2026, 4, 15)).toBe('2026-04-15');
    expect(taxDay(2028, 4, 15)).toBe('2028-04-18'); // a Saturday, and the holiday is kept on Monday
    expect(taxDay(2022, 4, 15)).toBe('2022-04-18'); // the holiday itself is kept on Friday the 15th
    expect(taxDay(2027, 10, 15)).toBe('2027-10-15');
  });

  it('limits past losses to 80% of income and carries the rest', () => {
    const t = federalTax({ bookIncome: d(140_550), adjustments: d(40_200), losses: d(80_750), payments: d(16_000), credit: d(3_982) });
    expect(t).toMatchObject({ beforeLosses: d(180_750), lossesUsed: d(80_750), taxable: d(100_000), tax: d(21_000), credit: d(3_982), due: d(1_018), lossesLeft: 0 });
    expect(federalTax({ bookIncome: d(100), adjustments: 0, losses: d(500), payments: 0, credit: 0 })).toMatchObject({ lossesUsed: d(80), taxable: d(20), lossesLeft: d(420) });
    // a loss year owes nothing, uses nothing and adds to what carries forward
    expect(federalTax({ bookIncome: d(-300), adjustments: d(50), losses: d(10), payments: d(5), credit: d(9) })).toMatchObject({ taxable: 0, tax: 0, credit: 0, due: d(-5), lossesLeft: d(260) });
  });

  it('limits the business credit above $25,000 of tax', () => {
    expect(creditLimit(d(20_000))).toBe(d(20_000));
    expect(creditLimit(d(65_000))).toBe(d(55_000));
  });

  it('spreads foreign research over 15 years and limits gifts', () => {
    expect(foreignResearchAddBack(d(30_000))).toBe(d(29_000));
    expect(charityAddBack(2026, d(5_000), d(100_000))).toBe(d(1_000));
    expect(charityAddBack(2026, d(20_000), d(100_000))).toBe(d(11_000));
    expect(charityAddBack(2025, d(5_000), d(100_000))).toBe(0);
    expect(charityAddBack(2026, d(5_000), d(-10))).toBe(d(5_000));
  });

  it('works out the research credit and where it goes', () => {
    expect(rdCounted('contractors', d(10_000), 5_000)).toBe(d(3_250));
    expect(rdCounted('wages', d(10_000), 8_000)).toBe(d(8_000));
    const base = { year: 2026, costs: d(100_000), incomeTax: d(1_000), grossReceipts: d(900_000), firstReceiptsYear: 2023, payroll: true };
    // one earlier year had no research, so 6%
    const low = rdEstimate({ ...base, prior: [0, d(10), d(10)] });
    expect(low).toMatchObject({ rate: 0.06, gross: d(6_000), credit: d(4_740), againstIncomeTax: d(1_000), againstPayrollTax: d(3_740), carriedForward: 0 });
    const full = rdEstimate({ ...base, prior: [d(60_000), d(60_000), d(60_000)] });
    expect(full).toMatchObject({ rate: 0.14, base: d(30_000), gross: d(9_800), credit: d(7_742) });
    expect(rdEstimate({ ...base, prior: [0, 0, 0], firstReceiptsYear: 2021 })).toMatchObject({ againstPayrollTax: 0, carriedForward: d(3_740) });
    expect(rdEstimate({ ...base, prior: [0, 0, 0], firstReceiptsYear: 2022 }).payrollBlocked).toBeNull();
    expect(rdEstimate({ ...base, prior: [0, 0, 0], grossReceipts: d(5_000_000) }).payrollBlocked).toMatch(/5 million/);
  });

  it('matches Delaware’s own examples', () => {
    expect(delawareTax({ authorized: 5_000, issued: 0, par: 0, grossAssets: 0 }).tax).toBe(d(175));
    expect(delawareTax({ authorized: 10_005, issued: 0, par: 0, grossAssets: 0 }).tax).toBe(d(335));
    expect(delawareTax({ authorized: 100_000, issued: 0, par: 0, grossAssets: 0 }).tax).toBe(d(1_015));
    // 10 million shares, 8 million issued, $200,000 of assets: the second method gives the $400 minimum
    expect(delawareTax({ authorized: 10_000_000, issued: 8_000_000, par: 0.00001, grossAssets: d(200_000) })).toMatchObject({ byShares: d(85_165), tax: d(400), total: d(450) });
    // the state's worked example, with only its first class of stock: 1,000,000 x 2.061856, rounded up to 3 million
    expect(delawareTax({ authorized: 1_000_000, issued: 485_000, par: 1, grossAssets: d(1_000_000) }).byCapital).toBe(d(1_200));
  });

  it('taxes California’s share of income, and at least $800', () => {
    expect(californiaTax({ income: d(100_000), caSales: d(250), totalSales: d(1_000), firstYear: false })).toMatchObject({ shareBps: 2_500, income: d(25_000), tax: d(2_210), minimum: false });
    expect(californiaTax({ income: d(-5), caSales: 0, totalSales: 0, firstYear: false })).toMatchObject({ tax: d(800), minimum: true });
    expect(californiaTax({ income: d(-5), caSales: 0, totalSales: 0, firstYear: true }).tax).toBe(0);
  });

  it('suggests returns from where the company is and what it did there', () => {
    const states = [
      { state: 'CA', presence: false, payroll: 0, sales: d(1_000) },
      { state: 'NY', presence: true, payroll: 0, sales: 0 },
      { state: 'WY', presence: true, payroll: 0, sales: 0 },
      { state: 'TX', presence: false, payroll: d(10), sales: 0 },
    ];
    const keys = suggestReturns({ year: 2026, formationState: 'DE', states, totalSales: d(500_000), totalPayroll: d(500_000) }).map((r) => r.key);
    expect(keys).toEqual(['US', 'DE-franchise', 'NY', 'TX']);
    const small = suggestReturns({ year: 2026, formationState: 'CA', states: [], totalSales: 0, totalPayroll: 0 });
    expect(small.map((r) => [r.key, r.ours])).toEqual([['US', true], ['CA', true]]);
  });

  it('places the standard chart surely, and only guesses at a renamed account', () => {
    expect(suggestLine({ code: '6000', name: 'Payroll and Wages', type: 'expense', subtype: null })).toMatchObject({ line: '13', sure: true });
    expect(suggestLine({ code: '6000', name: 'Fines', type: 'expense', subtype: null })).toMatchObject({ line: '26-penalties', sure: false });
    expect(suggestLine({ code: '6990', name: 'Uncategorized Expense', type: 'expense', subtype: null })).toBeNull();
  });
});

let db: Db;
let n = 0;
const year = Number(isoDate().slice(0, 4)) - 1;

const person = async (name: string) => {
  n += 1;
  const user = await signUp(db, { email: `tax${n}@example.com`, name, password: 'correct horse battery' });
  await db.query(`update users set email_verified_at = now() where id = $1`, [user.id]);
  return user;
};

async function setup() {
  const user = await person('Olive Owner');
  const company = await createCompany(db, user.id, { name: 'Acme', postingPolicy: 'review_all' });
  const owner: Ctx = {
    db, companyId: company.id, actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' }, userId: user.id, role: 'owner', scopes: new Set(ALL_SCOPES),
  };
  const join = async (name: string, role: Ctx['role']): Promise<Ctx & { email: string }> => {
    const u = await person(name);
    await db.query(`insert into memberships (user_id, company_id, role) values ($1, $2, $3)`, [u.id, company.id, role]);
    return { ...owner, actor: { ...owner.actor, id: u.id, label: name }, userId: u.id, role, email: u.email };
  };
  const agent: Ctx = { ...owner, actor: { kind: 'agent', id: 'token', label: 'Claude', channel: 'mcp' } };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  const acct = (code: string) => byCode.get(code)!;
  const post = (date: string, debit: string, credit: string, amount: number) =>
    postEntry(owner, { date, memo: 'test', lines: [{ accountId: acct(debit), debit: amount, credit: 0 }, { accountId: acct(credit), debit: 0, credit: amount }] });
  return { owner, agent, acct, post, join, userId: user.id };
}

async function refused(promise: Promise<unknown>, code: string, message?: RegExp): Promise<void> {
  const err = await promise.then(() => null, (e) => e);
  expect(err, `expected a ${code} error`).toBeInstanceOf(FlorinError);
  expect((err as FlorinError).code).toBe(code);
  if (message) expect((err as FlorinError).message).toMatch(message);
}

/** A company whose books are done and whose questions are answered, with a professional waiting. */
async function ready() {
  const c = await setup();
  await c.post(`${year}-01-10`, '1000', '3000', 1_000_000);
  await c.post(`${year}-03-10`, '1000', '4000', 50_000_000);
  await c.post(`${year}-04-10`, '6000', '1000', 30_000_000);
  await c.post(`${year}-05-10`, '6410', '1000', 400_000);
  const cash = 1_000_000 + 50_000_000 - 30_000_000 - 400_000;
  await saveReconciliation(c.owner, { accountId: c.acct('1000'), statementDate: `${year}-12-31`, statementBalance: cash });
  await closeThrough(c.owner, `${year}-12`);
  await saveTaxDetails(c.owner, year, {
    legalName: 'Acme, Inc.', entityType: 'c_corp', formationState: 'DE', incorporatedOn: `${year}-01-02`, street: '1 Main St', city: 'Austin', state: 'TX', zip: '78701',
    activity: 'Software', activityCode: '513210', accountingMethod: 'accrual',
  });
  await setTaxEin(c.owner, year, '12-3454821');
  await saveTaxOwner(c.owner, year, { name: 'Olive Owner', title: 'CEO', shareBps: 10_000, usPerson: true, taxId: '123-45-6789' });
  await saveTaxAnswers(c.owner, year, {
    foreignOwners: false, soldDigitalAssets: false, relatedCompanies: false, foreignAccounts: false, ownershipChanged: false, oldSoftwareCosts: false,
    firstReturn: true, losses: 0, payments: 1_000_000, officerPay: 10_000_000, federalTaxInBooks: 0, foreignResearch: 0, claimsResearch: false, states: [],
  });
  const pro = await c.join('Pat Preparer', 'viewer');
  await setTaxPreparer(c.owner, year, { name: 'Pat Preparer', email: pro.email });
  await saveTaxReturn(c.owner, year, 'US', { handling: 'ducat' });
  await saveTaxReturn(c.owner, year, 'DE-franchise', { handling: 'ducat', answers: { oneClass: true, authorizedShares: 10_000_000, issuedShares: 8_000_000, parValue: 0.00001 } });
  return { ...c, pro };
}

const review = async (pro: Ctx) => {
  const v = await getTaxYear(pro, year);
  return reviewTaxPackage(pro, year, { packageId: v.package!.id, credential: 'ea', confirm: true, expectedDue: v.figures.federal.due });
};
const sign = async (ctx: Ctx) => {
  const v = await getTaxYear(ctx, year);
  return signTaxPackage(ctx, year, { packageId: v.package!.id, hash: v.package!.hash, name: 'Olive Owner', title: 'CEO', examined: true, authorize: true });
};

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});
afterAll(() => db.close());

describe('a year’s returns', () => {
  it('goes from closed books to an accepted return, one person at a time', async () => {
    const { owner, pro, agent, post } = await ready();
    let v = await getTaxYear(owner, year);
    expect(v.checks.filter((c) => !c.done)).toEqual([]);
    expect(v.stage).toBe('prepare');
    expect(v.figures.bookIncome).toBe(19_600_000);
    expect(v.adjustments).toMatchObject([{ id: 'auto:meals', amount: 200_000, status: 'proposed' }]);
    // 198,000 x 21%, less the 10,000 already paid
    expect(v.figures.federal).toMatchObject({ taxable: 19_800_000, tax: 4_158_000, due: 3_158_000 });
    expect(v.figures.lines.find((l) => l.key === '12')!.amount).toBe(10_000_000);
    expect(v.figures.lines.find((l) => l.key === '13')!.amount).toBe(20_000_000);
    const side = (g: string[]) => v.figures.lines.filter((l) => g.includes(l.group)).reduce((s, l) => s + l.amount, 0);
    expect(side(['asset'])).toBe(side(['liability', 'equity']));

    await prepareTaxPackage(owner, year);
    await refused(prepareTaxPackage(owner, year), 'conflict', /up to date/);
    await refused(sign(owner), 'conflict', /not approved/);
    await refused(review(owner), 'forbidden');
    await refused(review(pro), 'conflict', /Decide every adjustment/);
    await refused(decideTaxAdjustment(agent, year, 'auto:meals', { status: 'approved' }), 'forbidden');
    await decideTaxAdjustment(pro, year, 'auto:meals', { status: 'approved' });

    await askTaxQuestion(pro, year, 'Were any meals for staff?');
    await refused(review(pro), 'conflict', /question/);
    const q = (await getTaxYear(owner, year)).questions[0]!;
    await answerTaxQuestion(owner, year, q.id, 'No.');
    await review(pro);
    v = await getTaxYear(owner, year);
    // the professional's decision made a second version, and that is the one approved
    expect(v.package).toMatchObject({ version: 2, state: 'current', review: { by: 'Pat Preparer', credential: 'ea' } });
    expect(v.stage).toBe('sign');

    const filed = { status: 'filed' as const, on: isoDate(), confirmation: 'ABC123', signedForm: true };
    await refused(recordTaxFiling(pro, year, 'US', filed), 'conflict', /signature/);
    await refused(sign(agent), 'forbidden');
    await refused(sign(pro), 'forbidden');
    await sign(owner);
    await refused(sign(owner), 'conflict', /already signed/);
    await refused(recordTaxFiling(owner, year, 'US', filed), 'forbidden');
    await refused(recordTaxFiling(pro, year, 'US', { ...filed, signedForm: false }), 'validation', /8879/);
    await recordTaxFiling(pro, year, 'US', filed);
    await recordTaxFiling(pro, year, 'US', { status: 'accepted', on: isoDate(), confirmation: 'ACK1' });
    await refused(saveTaxAnswers(owner, year, { losses: 5 }), 'conflict', /amended/);
    expect((await getTaxYear(owner, year)).stage).toBe('file');
    await recordTaxFiling(owner, year, 'DE-franchise', { status: 'filed', on: isoDate(), confirmation: 'DE1' });
    expect((await getTaxYear(owner, year)).stage).toBe('done');

    // a late change to the books is pointed out, and what was filed stays on show
    const due = (await getTaxYear(owner, year)).figures.federal.due;
    await reopenPeriod(owner, `${year}-12`, 'a late invoice');
    await post(`${year}-12-20`, '6200', '1000', 50_000);
    v = await getTaxYear(owner, year);
    expect(v).toMatchObject({ stage: 'done', package: { state: 'books' }, can: { edit: false, decide: false, sign: false, pay: true } });
    expect(v.figures.federal.due).toBe(due);
    expect(v.returns.find((r) => r.key === 'US')!.amountDue).toBe(due);
  });

  it('stops a signed return when a month is reopened, and asks for everything again', async () => {
    const { owner, pro, post } = await ready();
    await prepareTaxPackage(owner, year);
    await decideTaxAdjustment(pro, year, 'auto:meals', { status: 'approved' });
    await review(pro);
    await sign(owner);
    await reopenPeriod(owner, `${year}-12`, 'a late invoice');
    const filed = { status: 'filed' as const, on: isoDate(), confirmation: 'ABC123', signedForm: true };
    expect((await getTaxYear(owner, year)).package!.state).toBe('books');
    await refused(recordTaxFiling(pro, year, 'US', filed), 'conflict');
    await post(`${year}-12-20`, '6200', '1000', 50_000);
    await saveReconciliation(owner, { accountId: (await listAccounts(owner)).find((a) => a.code === '1000')!.id, statementDate: `${year}-12-31`, statementBalance: 20_550_000 });
    await closeThrough(owner, `${year}-12`);
    const v = await getTaxYear(owner, year);
    expect(v.package!.state).toBe('books');
    expect(v.stage).toBe('prepare');
    await prepareTaxPackage(owner, year);
    expect((await getTaxYear(owner, year)).package).toMatchObject({ version: 3, review: null, signature: null });
  });

  it('keeps a frozen package as it was', async () => {
    const { owner } = await ready();
    await prepareTaxPackage(owner, year);
    const file = await downloadTaxPackage(owner, year);
    expect(JSON.stringify(file)).not.toMatch(/123454821|123456789/);
    await expect(db.query(`update tax_packages set snapshot = '{}'::jsonb where company_id = $1`, [owner.companyId])).rejects.toThrow(/frozen/);
  });

  it('asks again when the figure behind a decision moves', async () => {
    const { owner } = await ready();
    await decideTaxAdjustment(owner, year, 'auto:meals', { status: 'approved', amount: 300_000, reason: 'Some were entertainment' });
    expect((await getTaxYear(owner, year)).adjustments[0]).toMatchObject({ amount: 300_000, status: 'approved' });
    // a second decision is still made on the figure Ducat worked out
    await decideTaxAdjustment(owner, year, 'auto:meals', { status: 'approved', amount: 250_000, reason: 'Fewer than that' });
    expect((await getTaxYear(owner, year)).adjustments[0]).toMatchObject({ amount: 250_000, status: 'approved' });
    await decideTaxAdjustment(owner, year, 'auto:meals', { status: 'declined' });
    expect((await getTaxYear(owner, year)).figures.adjustments).toBe(0);
    await approveTaxMappings(owner, year, [{ accountId: (await getTaxYear(owner, year)).mappings.find((m) => m.code === '6410')!.accountId, line: '26-entertainment' }]);
    expect((await getTaxYear(owner, year)).adjustments).toMatchObject([{ id: 'auto:entertainment', amount: 400_000, status: 'proposed' }]);
  });

  it('holds back what is not ready or not ours', async () => {
    const { owner, post } = await setup();
    await post(`${year}-02-01`, '6990', '1000', 5_000);
    const v = await getTaxYear(owner, year);
    expect(v.stage).toBe('books');
    expect(v.checks.find((c) => c.key === 'sorted')).toMatchObject({ done: false });
    await refused(prepareTaxPackage(owner, year), 'conflict', /uncategorized/);
    await saveTaxDetails(owner, year, { entityType: 's_corp' });
    expect((await getTaxYear(owner, year)).outOfScope).toHaveLength(1);
    await refused(saveTaxReturn(owner, year, 'US', { handling: 'not_needed' }), 'validation');
    await refused(saveTaxReturn(owner, year, 'NY', { handling: 'ducat' }), 'validation');
  });

  it('leaves crypto that was only held out of income, and stops when some was sold', async () => {
    const { owner, post, acct } = await setup();
    const add = async (code: string, name: string) => (await createAccount(owner, { code, name, type: 'other_income' } as never)).id;
    const held = await add('7310', 'Unrealized Gain (Loss) on Digital Assets');
    const sold = await add('7300', 'Realized Gain (Loss) on Digital Assets');
    const gain = (accountId: string) =>
      postEntry(owner, { date: `${year}-06-10`, memo: 'crypto', lines: [{ accountId: acct('1000'), debit: 500_000, credit: 0 }, { accountId, debit: 0, credit: 500_000 }] });
    await post(`${year}-03-10`, '1000', '4000', 1_000_000);
    await gain(held);
    let v = await getTaxYear(owner, year);
    expect(v.figures.bookIncome).toBe(1_500_000);
    expect(v.adjustments).toMatchObject([{ id: 'auto:unrealized_crypto', amount: -500_000, status: 'proposed' }]);
    expect(v.figures.federal.beforeLosses).toBe(1_000_000);
    expect(v.outOfScope).toEqual([]);
    await gain(sold);
    v = await getTaxYear(owner, year);
    expect(v.outOfScope).toEqual(['It sold or traded digital assets during the year.']);
  });

  it('compares opening balances with last year’s return', async () => {
    const { owner, post } = await setup();
    await post(`${year - 1}-06-01`, '1000', '4000', 70_000);
    await saveTaxAnswers(owner, year, { firstReturn: false, priorTotalAssets: 70_000, priorRetainedEarnings: 60_000 });
    const check = async () => (await getTaxYear(owner, year)).checks.find((c) => c.key === 'opening')!;
    expect(await check()).toMatchObject({ done: false, detail: expect.stringMatching(/retained earnings by -\$100\.00|retained earnings by/) });
    await saveTaxAnswers(owner, year, { priorRetainedEarnings: 70_000 });
    expect((await check()).done).toBe(true);
  });

  it('lets the research credit count only decided projects', async () => {
    const { owner, agent } = await ready();
    await saveTaxAnswers(owner, year, { claimsResearch: true, priorResearch: [0, 0, 0], firstSalesYear: year, payrollCredit: false });
    await saveTaxRdProject(owner, year, { name: 'Engine', uncertainty: 'Could it be fast enough?', experiments: 'Three designs', evidence: '' });
    const id = (await getTaxYear(owner, year)).rd.projects[0]!.id;
    await addTaxRdCost(owner, year, { projectId: id, kind: 'wages', label: 'Ada', amount: 10_000_000, shareBps: 10_000, evidence: 'Time records' });
    expect((await getTaxYear(owner, year)).rd.estimate.credit).toBe(0);
    await refused(decideTaxRdProject(owner, year, id, 'qualified'), 'validation');
    await saveTaxRdProject(owner, year, { name: 'Engine', uncertainty: 'Could it be fast enough?', experiments: 'Three designs', evidence: 'GitHub' }, id);
    await refused(decideTaxRdProject(agent, year, id, 'qualified'), 'forbidden');
    await decideTaxRdProject(owner, year, id, 'qualified');
    const v = await getTaxYear(owner, year);
    expect(v.rd.estimate.credit).toBe(474_000);
    expect(v.figures.federal.credit).toBe(474_000);
  });

  it('keeps tax IDs sealed, shows them only to people working on the return, and logs it', async () => {
    const { owner, agent, pro, join } = await ready();
    const [row] = await db.query<{ ein: string }>(`select ein from tax_profiles where company_id = $1`, [owner.companyId]);
    expect(row!.ein).not.toContain('123454821');
    expect(JSON.stringify(await getTaxYear(owner, year))).not.toMatch(/123454821|123456789/);
    expect(await revealTaxId(pro, year)).toBe('123454821');
    expect((await listAudit(owner)).some((e) => e.action === 'tax.id_viewed' && e.actorLabel === 'Pat Preparer')).toBe(true);
    await refused(revealTaxId(agent, year), 'forbidden');
    const investor = await join('Ivy Investor', 'viewer');
    await refused(getTaxYear(investor, year), 'forbidden');
    await refused(revealTaxId(investor, year), 'forbidden');
    const summary = JSON.stringify(await taxStatus(agent, year));
    expect(summary).not.toMatch(/4821|Olive|6789/);
  });

  it('lets an agent suggest but never decide', async () => {
    const { owner, agent } = await ready();
    const account = await createAccount(owner, { code: '6250', name: 'Widgets', type: 'expense' } as never);
    await proposeTaxMapping(agent, { accountId: account.id, line: '14', reason: 'Repairs' });
    await refused(proposeTaxMapping(agent, { accountId: account.id, line: 'L1', reason: 'no' }), 'validation');
    await approveTaxMappings(owner, year, [{ accountId: account.id, line: '26' }]);
    await refused(proposeTaxMapping(agent, { accountId: account.id, line: '14', reason: 'Repairs' }), 'conflict');
    await refused(approveTaxMappings(agent, year, [{ accountId: account.id, line: '14' }]), 'forbidden');
    await proposeTaxAdjustment(agent, year, { label: 'Gift cards', amount: 100, reason: 'Over the limit' });
    const a = (await getTaxYear(owner, year)).adjustments.find((x) => x.label === 'Gift cards')!;
    expect(a).toMatchObject({ status: 'proposed', proposedBy: 'Claude' });
    await refused(saveTaxAnswers(agent, year, { losses: 1 }), 'forbidden');
    await refused(prepareTaxPackage(agent, year), 'forbidden');
  });

  it('refuses an admin as the professional, and another company’s professional', async () => {
    const a = await ready();
    const b = await ready();
    const [me] = await db.query<{ email: string }>(`select email from users where id = $1`, [a.userId]);
    await refused(setTaxPreparer(a.owner, year, { name: 'Me', email: me!.email }), 'validation');
    await refused(getTaxYear({ ...a.pro, companyId: b.owner.companyId }, year), 'forbidden');
  });

  it('goes with the company when its owner deletes their account', async () => {
    const { owner, userId, agent } = await ready();
    await prepareTaxPackage(owner, year);
    await proposeTaxAdjustment(agent, year, { label: 'x', amount: 1, reason: 'y' });
    await deleteAccount(db, userId);
    const [left] = await db.query<{ n: number }>(`select count(*) as n from tax_years where company_id = $1`, [owner.companyId]);
    expect(left!.n).toBe(0);
  });
});
