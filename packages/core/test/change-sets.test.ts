import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  ALL_SCOPES, approveChangeSet, bookHistory, categorizeTransaction, changeSetImpact, connect, createCompany, createProposal, type Ctx, type Db,
  getEntry, getTransaction, importCsv, listAccounts, listProposals, listTransactions, matchTransfer, migrate, previewRestore, proposeBulkChange,
  rejectChangeSet, restoreBooks, signUp,
} from '../src';

/** One change across many posted transactions, reviewed as a set, with what it adds up to. */
let db: Db;
let owner: Ctx;
let agent: Ctx;
let acct: (code: string) => string;
let id: (description: string) => string;

const balance = async (code: string) =>
  Number((await db.query<{ n: number }>(`select coalesce(sum(debit - credit), 0) as n from entry_lines where company_id = $1 and account_id = $2`, [owner.companyId, acct(code)]))[0]!.n);

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
  const user = await signUp(db, { email: 'changesets@example.com', name: 'Owner', password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: 'Acme', postingPolicy: 'review_all' });
  owner = { db, companyId: company.id, actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' }, userId: user.id, role: 'owner', scopes: new Set(ALL_SCOPES) };
  agent = { ...owner, actor: { kind: 'agent', id: 't', label: 'Claude', channel: 'mcp' }, scopes: new Set(['ledger:read', 'ledger:propose']) };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  acct = (code) => byCode.get(code)!;
  await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2026-01-05,GITHUB A,-100.00\n2026-01-06,GITHUB B,-40.00\n2026-01-07,GITHUB SPLIT,-30.00\n2026-01-08,TO SAVINGS GITHUB,-5.00\n2026-01-09,AWS,-70.00' });
  await importCsv(owner, { accountName: 'Savings', csv: 'Date,Description,Amount\n2026-01-08,FROM CHECKING,5.00' });
  const txns = (await listTransactions(owner, {})).transactions;
  id = (d) => txns.find((t) => t.description === d)!.id;
  await categorizeTransaction(owner, id('GITHUB A'), { accountId: acct('5100'), contactName: 'Github' });
  await categorizeTransaction(owner, id('GITHUB B'), { accountId: acct('5100'), contactName: 'Github', memo: 'seats', tags: ['eng'] });
  await categorizeTransaction(owner, id('GITHUB SPLIT'), {
    contactName: 'Github', splits: [{ accountId: acct('5100'), amount: 2000, memo: 'ci' }, { accountId: acct('6300'), amount: 1000 }],
  });
  await categorizeTransaction(owner, id('AWS'), { accountId: acct('5100'), contactName: 'AWS' });
  await matchTransfer(owner, id('TO SAVINGS GITHUB'), id('FROM CHECKING'));
});
afterAll(async () => {
  await db.close();
});

it('proposes, previews, rejects, approves and takes back a change across many posted transactions', async () => {
  const hosting = await balance('5100');
  const propose = () =>
    proposeBulkChange(agent, { text: 'github' }, { vendor: 'GitHub Inc', accountId: undefined }, { changeSet: 'rename', reasoning: 'Legal name' });
  expect(await propose()).toMatchObject({ matched: 4, proposed: 3, totalAmount: 17000, skipped: [{ reason: 'a transfer between your own accounts', count: 1 }] });
  // a vendor change moves no money
  const rename = await changeSetImpact(owner, 'rename');
  expect(rename).toMatchObject({ open: 3, netIncomeChange: 0, bankChange: 0, accounts: [] });
  expect(rename.moves.map((m) => m.to)).toContain('Hosting and Infrastructure · GitHub Inc');
  await expect(rejectChangeSet(agent, 'rename')).rejects.toMatchObject({ code: 'forbidden' });
  expect(await rejectChangeSet(owner, 'rename')).toBe(3);
  await expect(changeSetImpact(owner, 'rename')).rejects.toMatchObject({ code: 'not_found' });

  // by vendor and account: only the hosting part of the split moves, and everything else about it stays
  const move = await proposeBulkChange(
    agent, { vendor: 'github', fromAccountId: acct('5100') }, { accountId: acct('6200'), vendor: 'GitHub Inc' }, { changeSet: 'to-software' },
  );
  expect(move).toMatchObject({ matched: 3, proposed: 3, skipped: [] });
  await createProposal(agent, { kind: 'account_change', payload: { op: 'rename', accountId: acct('6200'), name: 'Software' }, summary: 'Rename Software', changeSet: 'to-software' });
  const impact = await changeSetImpact(owner, 'to-software');
  expect(impact).toMatchObject({ open: 4, netIncomeChange: 0, bankChange: 0, other: ['Rename Software'] });
  expect(Object.fromEntries(impact.accounts.map((a) => [a.code, a.change]))).toEqual({ '5100': -16000, '6200': 16000 });
  expect(await balance('5100')).toBe(hosting);

  await approveChangeSet(owner, 'to-software');
  expect(await balance('5100')).toBe(hosting - 16000);
  const split = await getEntry(owner, (await getTransaction(owner, id('GITHUB SPLIT'))).entryId!);
  expect(split.lines.slice(1).map((l) => [l.accountCode, l.debit, l.memo, l.contactName])).toEqual([['6200', 2000, 'ci', 'GitHub Inc'], ['6300', 1000, null, 'GitHub Inc']]);
  const b = await getEntry(owner, (await getTransaction(owner, id('GITHUB B'))).entryId!);
  expect(b).toMatchObject({ memo: 'seats' });
  expect(b.lines[1]!.tags).toEqual(['eng']);
  // asked again, there is nothing left to change
  expect(await proposeBulkChange(agent, { vendor: 'GitHub Inc' }, { vendor: 'GitHub Inc' }, { changeSet: 'again' })).toMatchObject({ proposed: 0, skipped: [{ reason: 'already that way', count: 3 }] });
  expect(await listProposals(owner, { changeSet: 'again' })).toEqual([]);

  // the whole set is one step in the history
  const step = (await bookHistory(owner)).items[0]!;
  expect(step).toMatchObject({ kind: 'change', title: 'Change set: to-software', posted: 3, reversed: 3 });
  const back = await previewRestore(owner, step.point!);
  await restoreBooks(owner, step.point!, back.revision);
  expect(await balance('5100')).toBe(hosting);
});

it('counts what leaves the profit and loss, and asks for a filter and a change', async () => {
  await proposeBulkChange(agent, { vendor: 'AWS' }, { accountId: acct('1200') }, { changeSet: 'prepay' });
  expect(await changeSetImpact(owner, 'prepay')).toMatchObject({ netIncomeChange: 7000, bankChange: 0 });
  await expect(proposeBulkChange(agent, {}, { vendor: 'X' }, { changeSet: 'x' })).rejects.toThrow(/which transactions/);
  await expect(proposeBulkChange(agent, { vendor: 'AWS' }, {}, { changeSet: 'x' })).rejects.toThrow(/what to change/);
  await expect(proposeBulkChange({ ...agent, role: 'viewer' }, { vendor: 'AWS' }, { vendor: 'X' }, { changeSet: 'x' })).rejects.toMatchObject({ code: 'forbidden' });
});
