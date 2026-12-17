import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES, bookHistory, categorizeTransaction, closeThrough, connect, createCompany, createConnection, createSavePoint, type CryptoImport, type CryptoTransactionIn, type Ctx, type Db,
  deleteWallet, disconnect, getCryptoTransaction, getEntry, getTransaction, importCsv, historyChanges, type IncomingTransaction, listAccounts, listConnections, listTransactions, matchTransfer,
  migrate, postEntry, previewRestore, previewWalletDeletion, proposeDigitalAssetRevaluation, registerProvider, reopenPeriod, restoreBooks, signUp, syncConnection, trialBalance,
} from '../src';

/** Deleting a crypto wallet, and adding it again as if for the first time. */
let db: Db;
let n = 0;
beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});
afterAll(async () => {
  await db.close();
});

async function newCompany() {
  n += 1;
  const user = await signUp(db, { email: `wallet${n}@example.com`, name: 'Ann', password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Wallets ${n}`, postingPolicy: 'review_all' });
  const owner: Ctx = {
    db, companyId: company.id, actor: { kind: 'user', id: user.id, label: 'Ann', channel: 'web' }, userId: user.id, role: 'owner', scopes: new Set(ALL_SCOPES),
  };
  return owner;
}

const CHART: CryptoImport['ledgerAccounts'] = [
  { awakenId: 'usdc', name: 'USD Coin', classification: 'asset', type: 'asset', subType: 'stablecoin' },
  { awakenId: 'eth', name: 'Ether', classification: 'asset', type: 'asset', subType: 'crypto_asset' },
  { awakenId: 'sales', name: 'Sale of Assets', classification: 'revenue', type: 'income', subType: 'sales' },
  { awakenId: 'cogs', name: 'Cost of Goods Sold', classification: 'expense', type: 'cost_of_goods_sold', subType: null },
];
const line = (awakenLedgerAccountId: string, wallet: string | null, debit: number, credit: number) =>
  ({ awakenLedgerAccountId, wallet, debit, credit, assetSymbol: null, amount: null, lots: [] });
const crypto = (key: string, day: string, over: Partial<CryptoTransactionIn>): CryptoTransactionIn => ({
  awakenKey: key, awakenId: key, chain: 'solana', txHash: key, occurredAt: `${day}T10:00:00Z`, label: null, title: key, ledgerVersion: 'v1', excluded: false, rows: [], transfers: [], lines: [], ...over,
});
const row = (wallet: string, externalId: string, postedDate: string, amount: number, description: string) =>
  ({ accountExternalId: wallet, transaction: { externalId, postedDate, amount, description } as IncomingTransaction });

/** A wallet provider that answers with whatever each address has now. */
const answers = new Map<string, { transactions: ReturnType<typeof row>[]; crypto?: CryptoTransactionIn[]; balance?: number }>();
const useWallets = () =>
  registerProvider({
    id: 'wallet',
    connect: async (c) => ({ displayName: `Wallet ${c.address}`, externalId: c.address!, accounts: [c.address!] }),
    sync: async (c) => {
      const a = answers.get(c.address!)!;
      return {
        accounts: [{ externalId: c.address!, name: `Wallet ${c.address}`, kind: 'wallet' as const, balance: a.balance ?? 0 }],
        transactions: a.transactions,
        ...(a.crypto ? { crypto: { ledgerAccounts: CHART, transactions: a.crypto, removedKeys: [] } } : {}),
        cursor: 'c',
      };
    },
  });
const add = async (owner: Ctx, address: string) => {
  const { id } = await createConnection(owner, { provider: 'wallet', credentials: { address } });
  await syncConnection(owner, id);
  return id;
};
const remove = async (owner: Ctx, id: string) => deleteWallet(owner, id, (await previewWalletDeletion(owner, id)).revision);
/** What every account comes to, by code, leaving out the ones at nothing. */
const balances = async (owner: Ctx) => {
  const tb = await trialBalance(owner, { asOf: '2026-12-31' });
  return Object.fromEntries(tb.rows.filter((r) => r.debit !== r.credit).map((r) => [r.code, r.debit - r.credit]));
};
const codeOf = async (owner: Ctx, name: string) => (await listAccounts(owner)).filter((a) => a.name.startsWith(name) && a.isActive).map((a) => a.code);

describe('deleting a wallet', () => {
  it('reverses what it booked, and adding it again books its gain', async () => {
    useWallets();
    const owner = await newCompany();
    const acct = async (code: string) => (await listAccounts(owner)).find((a) => a.code === code)!.id;
    // as it was before Awaken's ledger: rows only, a swap put in one category and a deposit matched to the bank
    answers.set('w1', {
      transactions: [row('w1', 'swap', '2026-07-04', -1_082, 'Swapped 10 USDC for 10 JupUSD'), row('w1', 'in', '2026-07-02', 5_000, 'Received 50 USDC'), row('w1', 'open', '2026-07-05', 100, 'Received 1 USDC')],
      balance: 9_000,
    });
    const wallet = await add(owner, 'w1');
    const bank = await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2026-07-02,COINBASE,-50.00\n2026-07-03,LUNCH,-20.00' });
    expect(bank).toBeTruthy();
    const all = (await listTransactions(owner, { limit: 50 })).transactions;
    const by = (text: string) => all.find((t) => t.description.includes(text))!.id;
    await categorizeTransaction(owner, by('Swapped'), { accountId: await acct('1400') });
    await categorizeTransaction(owner, by('LUNCH'), { accountId: await acct('6200') });
    await matchTransfer(owner, by('Received 50'), by('COINBASE'));
    const [ledgerCode] = await codeOf(owner, 'Wallet w1');
    const ledger = await acct(ledgerCode!);
    await postEntry(owner, { date: '2026-08-01', memo: 'By hand', lines: [{ accountId: ledger, debit: 300 }, { accountId: await acct('7310'), credit: 300 }] });
    const open = await proposeDigitalAssetRevaluation(owner, { date: '2026-08-31' });
    const before = await createSavePoint(owner, 'Before');

    const preview = await previewWalletDeletion(owner, wallet);
    expect(preview).toMatchObject({
      name: 'Wallet w1', transactions: 3, entries: 3, byHand: 3, otherEntryCount: 1, otherEntries: [{ memo: 'By hand' }], backToReview: 1, files: 0, closedMonths: [], netIncomeChange: -300,
    });
    // only what was shown is done, only for a person who runs the company, and only to a wallet
    await expect(deleteWallet(owner, wallet, 'something else')).rejects.toMatchObject({ code: 'conflict' });
    await expect(previewWalletDeletion({ ...owner, role: 'viewer' }, wallet)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(previewWalletDeletion({ ...owner, actor: { kind: 'agent', label: 'A', channel: 'mcp' } }, wallet)).rejects.toMatchObject({ code: 'forbidden' });
    const csv = (await listConnections(owner)).find((c) => c.provider === 'csv')!;
    await expect(previewWalletDeletion(owner, csv.id)).rejects.toMatchObject({ code: 'validation' });

    await deleteWallet(owner, wallet, preview.revision);
    const left = await balances(owner);
    expect(left[ledgerCode!]).toBeUndefined();
    expect(left['1400']).toBeUndefined();
    expect(left['7310']).toBeUndefined();
    expect(left['6200']).toBe(2_000);
    expect((await listConnections(owner)).map((c) => c.provider)).toEqual(['csv']);
    expect((await listTransactions(owner, { limit: 50 })).transactions.map((t) => t.description).sort()).toEqual(['COINBASE', 'LUNCH']);
    // the bank's side of the transfer waits again, and the revaluation of a wallet that is gone cannot be approved
    expect(await getTransaction(owner, by('COINBASE'))).toMatchObject({ status: 'needs_review', entryId: null });
    const [proposal] = await db.query<{ status: string }>(`select status from proposals where id = $1`, [open.proposal!.id]);
    expect(proposal!.status).toBe('superseded');
    expect((await listAccounts(owner)).some((a) => a.id === ledger)).toBe(false);

    // the history names it; it cannot be undone, and a restore leaves it out
    const step = (await bookHistory(owner)).items[0]!;
    expect(step).toMatchObject({ title: 'Deleted Wallet w1', reversed: 3, undoable: 0 });
    expect((await historyChanges(owner, step.key)).every((c) => c.blocked === 'Its wallet was deleted')).toBe(true);
    expect(await previewRestore(owner, before.point)).toMatchObject({ nothing: true, reposts: 0 });

    // added again, now with Awaken's lines: the same swap, with a small loss
    const swap = crypto('swap', '2026-07-04', {
      rows: [{ accountExternalId: 'w1', externalId: 'swap' }],
      lines: [line('usdc', 'w1', 1_000, 0), line('sales', null, 0, 1_000), line('cogs', null, 1_003, 0), line('usdc', 'w1', 0, 1_003)],
    });
    answers.set('w1', { ...answers.get('w1')!, crypto: [swap] });
    for (let round = 0; round < 2; round++) {
      const again = await add(owner, 'w1');
      const [code] = await codeOf(owner, 'Wallet w1');
      expect(await balances(owner)).toMatchObject({ [code!]: -3, '7300': 3 });
      const booked = (await listTransactions(owner, { text: 'Swapped' })).transactions;
      expect(booked).toHaveLength(1);
      expect(booked[0]).toMatchObject({ status: 'posted' });
      expect((await getEntry(owner, booked[0]!.entryId!)).reversedByEntryId).toBeNull();
      // and the whole thing works a second time
      await remove(owner, again);
      expect((await balances(owner))['7300']).toBeUndefined();
    }
  });

  it('keeps a transaction shared with another wallet, and joins the two again when it comes back', async () => {
    useWallets();
    const owner = await newCompany();
    const moved = crypto('a-to-b', '2026-05-01', {
      rows: [{ accountExternalId: 'a', externalId: 'x' }, { accountExternalId: 'b', externalId: 'x' }],
      transfers: [{ kind: 'transfer', direction: 'internal', fromWallet: 'a', toWallet: 'b', assetSymbol: 'USDC', assetName: null, assetLogo: null, amount: '5', value: 500, basis: 500, proceeds: null, gain: null, income: null }],
      lines: [line('usdc', 'b', 500, 0), line('usdc', 'a', 0, 500)],
    });
    answers.set('a', { transactions: [row('a', 'x', '2026-05-01', -500, 'Sent 5 USDC')], crypto: [moved] });
    answers.set('b', { transactions: [row('b', 'x', '2026-05-01', 500, 'Received 5 USDC')], crypto: [moved] });
    const a = await add(owner, 'a');
    await add(owner, 'b');
    const [codeA] = await codeOf(owner, 'Wallet a');
    const [codeB] = await codeOf(owner, 'Wallet b');
    expect(await balances(owner)).toEqual({ [codeA!]: -500, [codeB!]: 500 });

    await remove(owner, a);
    expect(await balances(owner)).toEqual({ '1490': -500, [codeB!]: 500 });
    const kept = (await listTransactions(owner, { limit: 10 })).transactions;
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ description: 'Received 5 USDC', status: 'posted' });
    expect((await getCryptoTransaction(owner, kept[0]!.cryptoTransactionId!)).transfers[0]).toMatchObject({ from: null, to: { name: 'Wallet b' } });

    await add(owner, 'a');
    const [newA] = await codeOf(owner, 'Wallet a');
    expect(newA).not.toBe(codeA);
    expect(await balances(owner)).toEqual({ [newA!]: -500, [codeB!]: 500 });
  });

  it('is refused while it would change a closed month', async () => {
    useWallets();
    const owner = await newCompany();
    answers.set('c', { transactions: [row('c', 'x', '2026-01-10', 900, 'Received 9 USDC')] });
    const id = await add(owner, 'c');
    const t = (await listTransactions(owner, {})).transactions[0]!;
    await categorizeTransaction(owner, t.id, { accountId: (await listAccounts(owner)).find((a) => a.code === '4990')!.id });
    await closeThrough(owner, '2026-01');
    const preview = await previewWalletDeletion(owner, id);
    expect(preview.closedMonths).toEqual(['January 2026']);
    await expect(deleteWallet(owner, id, preview.revision)).rejects.toMatchObject({ code: 'period_locked' });
    expect((await getTransaction(owner, t.id)).status).toBe('posted');
    await reopenPeriod(owner, '2026-01', 'Fixing the wallet');
    await remove(owner, id);
    expect(await balances(owner)).toEqual({});
  });

  it('leaves a bank transfer waiting when the books are restored to before the wallet was deleted', async () => {
    useWallets();
    const owner = await newCompany();
    answers.set('d', { transactions: [row('d', 'in', '2026-03-02', 5_000, 'Received 50 USDC')] });
    const id = await add(owner, 'd');
    await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2026-03-02,COINBASE,-50.00' });
    const all = (await listTransactions(owner, {})).transactions;
    const bank = all.find((t) => t.description === 'COINBASE')!.id;
    await matchTransfer(owner, bank, all.find((t) => t.id !== bank)!.id);
    const before = await createSavePoint(owner, 'Before');
    await remove(owner, id);
    await categorizeTransaction(owner, bank, { accountId: (await listAccounts(owner)).find((a) => a.code === '6200')!.id });
    const preview = await previewRestore(owner, before.point);
    expect(preview).toMatchObject({ reversals: 1, reposts: 0 });
    await restoreBooks(owner, before.point, preview.revision);
    expect(await getTransaction(owner, bank)).toMatchObject({ status: 'needs_review', entryId: null });
    // a disconnected wallet can still be deleted
    const again = await add(owner, 'd');
    await disconnect(owner, again);
    expect((await remove(owner, again)).deleted.transactions).toBe(1);
  });
});
