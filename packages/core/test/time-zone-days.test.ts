import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  categorizeTransaction,
  connect,
  createCompany,
  type Ctx,
  type Db,
  generalLedger,
  importCsv,
  listAccounts,
  listTransactions,
  migrate,
  profitAndLoss,
  signUp,
  updateCompany,
} from '../src';

/**
 * Dates in the books are UTC days and stay that way. A day asked for is that day where the company is: the
 * range is turned into the UTC time it covers there, and a sale is placed by the exact moment it happened.
 */
let db: Db;
let n = 0;

async function newCompany(): Promise<{ owner: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `zone${n}@example.com`, name: `User ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Zone ${n}`, postingPolicy: 'review_all' });
  const owner: Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, acct: (code) => byCode.get(code)! };
}

beforeAll(async () => {
  db = await connect({});
  await migrate(db);
});
afterAll(async () => {
  await db.close();
});

// Los Angeles is eight hours behind UTC in December: its December 20 runs from 08:00 UTC that day to 08:00 UTC the next
const SALES = [
  ['2026-12-20T03:08:10Z', 'the evening before', '129.35'], // 7:08 pm on the 19th in Los Angeles
  ['2026-12-20T20:21:15Z', 'midday', '3750.00'],
  ['2026-12-21T02:24:24Z', 'that evening', '319.20'], // 6:24 pm on the 20th
  ['2026-12-21T16:01:31Z', 'the morning after', '199.00'],
  // a bank's own posting date, with no time of day: it is the day the bank says
  ['2026-12-20', 'wire', '1000.00'],
] as const;

const revenue = async (owner: Ctx, from: string, to: string) =>
  (await profitAndLoss(owner, { from, to })).sections.find((s) => s.key === 'income')!.total;

describe('days in the company time zone', () => {
  it('counts a sale on the day it happened where the company is, leaving the stored dates in UTC', async () => {
    const { owner, acct } = await newCompany();
    await importCsv(owner, { accountName: 'Stripe', csv: `Date,Description,Amount\n${SALES.map((s) => s.join(',')).join('\n')}` });
    for (const t of (await listTransactions(owner, {})).transactions) await categorizeTransaction(owner, t.id, { accountId: acct('4000') });

    // with no time zone, a day is the UTC day
    expect(await revenue(owner, '2026-12-20', '2026-12-20')).toBe(12_935 + 375_000 + 100_000);
    expect((await listTransactions(owner, { from: '2026-12-20', to: '2026-12-20' })).total).toBe(3);

    await updateCompany(owner, { timeZone: 'America/Los_Angeles' });
    expect(await revenue(owner, '2026-12-20', '2026-12-20')).toBe(375_000 + 31_920 + 100_000);
    expect(await revenue(owner, '2026-12-19', '2026-12-19')).toBe(12_935);
    expect(await revenue(owner, '2026-12-21', '2026-12-21')).toBe(19_900);
    // nothing is counted twice or lost across the days
    expect(await revenue(owner, '2026-12-19', '2026-12-21')).toBe(12_935 + 375_000 + 31_920 + 19_900 + 100_000);

    const found = await listTransactions(owner, { from: '2026-12-20', to: '2026-12-20' });
    expect(found.transactions.map((t) => t.description).sort()).toEqual(['midday', 'that evening', 'wire']);
    // what is stored has not moved
    expect(found.transactions.find((t) => t.description === 'that evening')!.date).toBe('2026-12-21');

    const gl = await generalLedger(owner, { from: '2026-12-20', to: '2026-12-20', accountId: acct('4000') });
    expect(gl.accounts[0]!.lines).toHaveLength(3);
    const month = await profitAndLoss(owner, { from: '2026-12-01', to: '2026-12-31', byMonth: true });
    expect(month.sections.find((s) => s.key === 'income')!.columns).toEqual([12_935 + 375_000 + 31_920 + 19_900 + 100_000]);
  });
});
