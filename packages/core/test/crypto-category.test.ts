import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  ALL_SCOPES, bookHistory, categorizeCrypto, connect, createCompany, createConnection, createProposal, type CryptoImport, type Ctx, type Db, getCryptoTransaction,
  getEntry, listAccounts, listTransactions, migrate, previewUndo, recategorizeTransaction, registerProvider, signUp, syncConnection, undoChange,
} from '../src';

let db: Db;
beforeAll(async () => {
  process.env.FLORIN_ENCRYPTION_KEY = 'b'.repeat(64);
  db = await connect({});
  await migrate(db);
});
afterAll(() => db.close());

const W = 'solana:wwww';
const chart: CryptoImport['ledgerAccounts'] = [
  { awakenId: 'sol', name: 'Coins', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
  { awakenId: 'sales', name: 'Sale of Assets', classification: 'revenue', type: 'income', subType: 'investments' },
  { awakenId: 'cogs', name: 'Cost of Goods Sold', classification: 'expense', type: 'cost_of_goods_sold', subType: null },
  { awakenId: 'fees', name: 'Transfer Fees', classification: 'expense', type: 'expense', subType: 'transfer_fees' },
  { awakenId: 'dist', name: 'Distributions', classification: 'equity', type: 'equity', subType: 'distributions' },
];
const line = (id: string, debit: number, credit: number, symbol: string | null = null, amount: string | null = null) => ({
  awakenLedgerAccountId: id, wallet: id === 'sol' ? W : null, debit, credit, assetSymbol: symbol, amount, lots: [],
});
const base = { chain: 'solana', label: null, excluded: false, transfers: [] };
// 0.1 SOL worth $7.49 sent, that cost $9.10, with a cent of fee: as Awaken books it, the coins and the fee each sold on their own
const send = (basis: number, version: string): CryptoImport['transactions'][number] => ({
  ...base, awakenKey: 'send', awakenId: 'a1', txHash: 'h1', occurredAt: '2026-07-14T10:00:00Z', title: 'System_program', ledgerVersion: version,
  rows: [{ accountExternalId: W, externalId: 'solana:h1' }, { accountExternalId: W, externalId: 'solana:h1:fee' }],
  lines: [
    line('sol', 0, basis, 'SOL', '0.1'), line('sol', 0, 1, 'SOL', '0.00008'), line('sales', 0, 749, 'SOL', '0'), line('sales', 0, 1, 'SOL', '0'),
    line('cogs', basis, 0, 'SOL', '0'), line('cogs', 1, 0, 'SOL', '0'), line('dist', 749, 0), line('fees', 1, 0, 'SOL', '0'),
  ],
});
const swap: CryptoImport['transactions'][number] = {
  ...base, awakenKey: 'swap', awakenId: 'a2', txHash: 'h2', occurredAt: '2026-07-15T10:00:00Z', title: 'Swap', ledgerVersion: 'v1',
  rows: [{ accountExternalId: W, externalId: 'solana:h2' }],
  lines: [line('sol', 1_000, 0, 'USDC', '10'), line('sales', 0, 1_000), line('cogs', 1_001, 0), line('sol', 0, 1_001, 'SOL', '0.1')],
};

it('adds up a crypto entry to one line an account, and books what a send was for', async () => {
  let crypto: CryptoImport = { ledgerAccounts: chart, transactions: [send(910, 'v1'), swap], removedKeys: [] };
  registerProvider({
    id: 'wallet',
    connect: async () => ({ displayName: 'Solana wallet', externalId: W, accounts: [W] }),
    sync: async () => ({
      accounts: [{ externalId: W, name: 'Solana wallet', kind: 'wallet' as const, balance: 0 }],
      transactions: [
        { accountExternalId: W, transaction: { externalId: 'solana:h1', postedDate: '2026-07-14', amount: -910, description: 'Sent 0.1 SOL' } },
        { accountExternalId: W, transaction: { externalId: 'solana:h1:fee', postedDate: '2026-07-14', amount: -1, description: 'Solana network fee' } },
        { accountExternalId: W, transaction: { externalId: 'solana:h2', postedDate: '2026-07-15', amount: -1, description: 'Swapped 0.1 SOL for 10 USDC' } },
      ],
      crypto,
      cursor: 'c',
    }),
  });
  const user = await signUp(db, { email: 'crypto-category@example.com', name: 'Owner', password: 'correct horse battery' });
  const { id: companyId } = await createCompany(db, user.id, { name: 'Crypto Category Co', postingPolicy: 'review_all' });
  const owner: Ctx = { db, companyId, actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' }, role: 'owner', scopes: new Set(ALL_SCOPES) };
  const conn = await createConnection(owner, { provider: 'wallet', credentials: { address: 'wwww' } });
  await syncConnection(owner, conn.id);
  const code = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  const rows = async () => (await listTransactions(owner, { limit: 50 })).transactions;
  const row = async (ext: string) => (await rows()).find((t) => t.externalId === ext)!;
  const lines = async (id: string) => {
    const e = await getEntry(owner, (await getCryptoTransaction(owner, id)).entryId!);
    return Object.fromEntries(e.lines.map((l) => [`${l.accountCode} ${l.memo}`, l.debit - l.credit]));
  };
  const sent = (await row('solana:h1')).cryptoTransactionId!;

  // four lines, not eight: what left, the loss on it, what was sent, and the fee
  const { ledgerAccountId } = await row('solana:h1');
  const wallet = (await listAccounts(owner)).find((a) => a.id === ledgerAccountId)!.code;
  expect(await lines(sent)).toEqual({ [`${wallet} Coins: 0.10008 SOL`]: -911, '7300 Loss': 161, '1490 Distributions': 749, '6820 Transfer Fees': 1 });
  expect((await getCryptoTransaction(owner, sent)).lines).toHaveLength(4);
  expect((await getCryptoTransaction(owner, sent)).payment).toMatchObject({ direction: 'sent', amount: 749, chosen: false, account: { code: '1490' } });
  // a swap keeps a line for each coin, and has nothing to say a purpose for
  const swapped = await row('solana:h2');
  expect(await lines(swapped.cryptoTransactionId!)).toEqual({ [`${wallet} Coins: 10 USDC`]: 1_000, [`${wallet} Coins: 0.1 SOL`]: -1_001, '7300 Loss': 1 });
  expect(swapped.cryptoPayment).toBe(false);
  await expect(recategorizeTransaction(owner, swapped.id, { accountId: code.get('6300') })).rejects.toThrow('outside your wallets');
  // each row shows its own part
  expect((await row('solana:h1')).category.map((c) => c.accountCode)).toEqual(['1490']);
  expect((await row('solana:h1:fee')).category.map((c) => c.accountCode)).toEqual(['6820']);
  await expect(recategorizeTransaction(owner, (await row('solana:h1:fee')).id, { accountId: code.get('6300') })).rejects.toThrow('Network fees');
  // an account with a feed of its own would count it twice
  await expect(categorizeCrypto(owner, sent, ledgerAccountId)).rejects.toThrow('its own feed');
  await expect(createProposal(owner, { kind: 'recategorize', payload: { transactionId: (await row('solana:h1')).id, accountId: code.get('6300')! }, summary: 'x', reasoning: 'x' })).rejects.toThrow('categorize_crypto_transaction');

  // it was for marketing: only that side moves, from the list like any other transaction
  const before = (await getCryptoTransaction(owner, sent)).entryId!;
  const done = await recategorizeTransaction(owner, (await row('solana:h1')).id, { accountId: code.get('6300') });
  expect(done).toMatchObject({ status: 'posted', cryptoPayment: true, category: [{ accountCode: '6300' }] });
  expect((await getEntry(owner, before)).reversedByEntryId).toBeTruthy();
  expect(await lines(sent)).toEqual({ [`${wallet} Coins: 0.10008 SOL`]: -911, '7300 Loss': 161, '6300 Distributions': 749, '6820 Transfer Fees': 1 });
  expect((await getCryptoTransaction(owner, sent)).payment).toMatchObject({ chosen: true, account: { code: '6300' } });

  // undone, the old entry is back, and the transaction, its rows and its category say so
  const change = (await bookHistory(owner)).items[0]!;
  const preview = await previewUndo(owner, change.key);
  await undoChange(owner, change.key, preview.revision);
  const back = await getCryptoTransaction(owner, sent);
  expect(back.payment).toMatchObject({ chosen: false, account: { code: '1490' } });
  expect((await row('solana:h1')).entryId).toBe(back.entryId);
  expect((await getEntry(owner, back.entryId!)).reversedByEntryId).toBeNull();

  // chosen again, it holds when the cost is recalculated
  await categorizeCrypto(owner, sent, code.get('6300')!);
  crypto = { ...crypto, transactions: [send(800, 'v2'), swap] };
  await syncConnection(owner, conn.id);
  expect(await lines(sent)).toEqual({ [`${wallet} Coins: 0.10008 SOL`]: -801, '7300 Loss': 51, '6300 Distributions': 749, '6820 Transfer Fees': 1 });
  // and null puts it back
  expect((await categorizeCrypto(owner, sent, null)).payment).toMatchObject({ chosen: false, account: { code: '1490' } });
});
