import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  ALL_SCOPES, bookRecalculated, connect, createCompany, createConnection, type CryptoImport, type Ctx, type Db, getCryptoTransaction, getEntry,
  linkCrypto, listTransactions, migrate, onWalletArriving, registerProvider, signUp, syncConnection, type SyncOptions, unlinkCrypto,
} from '../src';

let db: Db;
beforeAll(async () => {
  process.env.FLORIN_ENCRYPTION_KEY = 'b'.repeat(64);
  db = await connect({});
  await migrate(db);
});
afterAll(() => db.close());

const SOL = 'solana:wwww';
const BASE = 'base:0xaa';
const chart: CryptoImport['ledgerAccounts'] = [
  { awakenId: 'usdc', name: 'USDC', classification: 'asset', type: 'current_asset', subType: 'coin_asset' },
  { awakenId: 'sales', name: 'Sale of Assets', classification: 'revenue', type: 'income', subType: 'investments' },
  { awakenId: 'cogs', name: 'Cost of Goods Sold', classification: 'expense', type: 'cost_of_goods_sold', subType: null },
  { awakenId: 'dist', name: 'Distributions', classification: 'equity', type: 'equity', subType: 'distributions' },
];
const line = (id: string, wallet: string | null, debit: number, credit: number) => ({
  awakenLedgerAccountId: id, wallet, debit, credit, assetSymbol: 'USDC', amount: '100', lots: [],
});
const txn = (key: string, wallet: string, lines: CryptoImport['transactions'][number]['lines'], over: object = {}): CryptoImport['transactions'][number] => ({
  awakenKey: key, awakenId: `id-${key}`, chain: wallet.split(':')[0]!, txHash: key, occurredAt: '2026-07-14T10:00:00Z', label: null, title: null, ledgerVersion: 'v1',
  excluded: false, rows: [{ accountExternalId: wallet, externalId: key }], transfers: [], lines, ...over,
});
const out = txn('out', SOL, [line('usdc', SOL, 0, 9_000), line('sales', null, 0, 10_000), line('cogs', null, 9_000, 0), line('dist', null, 10_000, 0)]);
const into = txn('into', BASE, [line('usdc', BASE, 10_000, 0), line('dist', null, 0, 10_000)]);

it('links a send and its arrival, and books them again once the recalculation is done', async () => {
  let transactions = [out, into];
  let calls: string[] = [];
  let link: { id: string; type: string } = { id: 'bdg_1', type: 'bridge' };
  let versions = new Map<string, string>();
  registerProvider({
    id: 'wallet',
    connect: async () => ({ displayName: 'Portfolio', externalId: 'p', accounts: [SOL, BASE] }),
    sync: async (_c: unknown, _cursor: unknown, o?: SyncOptions) => {
      versions = (await o?.cryptoVersions?.()) ?? new Map();
      calls.push(o?.recalculated ? 'recalculated' : 'sync');
      return {
        accounts: [SOL, BASE].map((externalId) => ({ externalId, name: externalId, kind: 'wallet' as const, balance: 0 })),
        transactions: [
          { accountExternalId: SOL, transaction: { externalId: 'out', postedDate: '2026-07-14', amount: -10_000, description: 'Sent 100 USDC' } },
          { accountExternalId: BASE, transaction: { externalId: 'into', postedDate: '2026-07-14', amount: 10_000, description: 'Received 100 USDC' } },
        ],
        crypto: { ledgerAccounts: chart, transactions, removedKeys: [] },
        cursor: 'c',
      };
    },
    link: async ({ type, keys }) => {
      calls.push(`link ${type} ${keys.join(' ')}`);
      return link;
    },
    unlink: async (key) => void calls.push(`unlink ${key}`),
    recalculating: async () => false,
  });
  const user = await signUp(db, { email: 'crypto-links@example.com', name: 'Owner', password: 'correct horse battery' });
  const { id: companyId } = await createCompany(db, user.id, { name: 'Crypto Links Co', postingPolicy: 'review_all' });
  const owner: Ctx = { db, companyId, actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' }, role: 'owner', scopes: new Set(ALL_SCOPES) };
  const conn = await createConnection(owner, { provider: 'wallet', credentials: { addresses: 'x' } });
  await syncConnection(owner, conn.id);
  const rows = (await listTransactions(owner, { limit: 50 })).transactions;
  const idOf = (ext: string) => rows.find((t) => t.externalId === ext)!.cryptoTransactionId!;
  const [a, b] = [idOf('out'), idOf('into')];
  const before = await getCryptoTransaction(owner, a);
  expect(before).toMatchObject({ link: null, recalculating: false, payment: { direction: 'sent', amount: 10_000 } });
  calls = [];

  // refused before anything is asked of the provider
  await expect(linkCrypto(owner, [a, a])).rejects.toThrow('two different');
  await expect(linkCrypto({ ...owner, role: 'viewer' }, [a, b])).rejects.toThrow();
  await expect(unlinkCrypto(owner, a)).rejects.toThrow('not linked');
  expect(calls).toEqual([]);

  // two chains, so a bridge; what is booked stands until the recalculation is in
  const linked = await linkCrypto(owner, [a, b]);
  expect(calls).toEqual(['link bridge out into']);
  expect(linked).toMatchObject({
    entryId: before.entryId, recalculating: true,
    link: { type: 'bridge', with: { chain: 'base', sourceTransactionId: rows.find((t) => t.externalId === 'into')!.id } },
  });

  // recalculated: the send no longer counts as a sale, and the arrival has the cost the send had. Neither is asked for by its
  // old version, so one that came out with the same version is read again too
  transactions = [
    txn('out', SOL, [line('usdc', SOL, 0, 9_000), line('dist', null, 9_000, 0)], { ledgerVersion: 'v2', link }),
    txn('into', BASE, [line('usdc', BASE, 9_000, 0), line('dist', null, 0, 9_000)], { ledgerVersion: 'v1', link }),
  ];
  expect(await bookRecalculated(owner)).toEqual({ wallets: 1, failed: 0 });
  expect(calls.at(-1)).toBe('recalculated');
  expect([...versions.values()]).toEqual(['', '']);
  const after = await getCryptoTransaction(owner, a);
  expect(after).toMatchObject({ recalculating: false, link: { type: 'bridge' } });
  expect((await getEntry(owner, before.entryId!)).reversedByEntryId).toBeTruthy();
  expect((await getEntry(owner, after.entryId!)).lines.some((l) => l.accountCode === '7300')).toBe(false);
  const [gains] = await db.query<{ n: string }>(
    `select coalesce(sum(l.debit - l.credit), 0) as n from entry_lines l join accounts c on c.id = l.account_id where c.company_id = $1 and c.code = '7300'`, [companyId]);
  expect(Number(gains!.n)).toBe(0);

  // taken apart from the other side, both let go
  link = { id: 'x', type: 'bridge' };
  expect(await unlinkCrypto(owner, b)).toMatchObject({ link: null, recalculating: true });
  expect(await getCryptoTransaction(owner, a)).toMatchObject({ link: null, recalculating: true });
  expect(calls.at(-1)).toBe('unlink into');
});

it("gives each wallet its own row of one transaction that moved money in both, and waits for a wallet still being read", async () => {
  const swap = { usdc: [line('usdc', BASE, 500, 0), line('usdc', SOL, 0, 500)] }.usdc;
  const moved = (kind: 'transfer', direction: string, fromWallet: string | null, toWallet: string | null) =>
    ({ kind, direction, fromWallet, toWallet, assetSymbol: 'USDC', assetName: null, amount: '5', value: 500, gain: null, income: null });
  const merged = (rows: { accountExternalId: string; externalId: string }[]) =>
    ({ ...txn('merged', BASE, swap), title: 'Relay Cross Chain Swap', rows, transfers: [moved('transfer', 'sent', SOL, null), moved('transfer', 'received', null, BASE)] }) as CryptoImport['transactions'][number];
  const asked: string[] = [];
  let arriving = true;
  registerProvider({
    id: 'wallet',
    connect: async (c) => ({ displayName: c.address!, externalId: c.address!, accounts: [c.address!] }),
    sync: async (c: Record<string, string>, _cursor: unknown, o?: SyncOptions) => {
      const wallet = c.address!;
      const version = (await o!.cryptoVersions!()).get('merged');
      asked.push(`${wallet.split(':')[0]} ${version ?? 'unknown'}`);
      // as the wallet provider does: Base finds it, Solana only reads it when it is known and has no version
      const reads = o?.recalculated && (wallet === BASE ? version !== 'v1' : version === '');
      const row = { accountExternalId: wallet, externalId: `${wallet}-merged` };
      return {
        accounts: [{ externalId: wallet, name: wallet, kind: 'wallet' as const, balance: 0 }],
        transactions: reads ? [{ accountExternalId: wallet, transaction: { externalId: row.externalId, postedDate: '2026-07-14', amount: wallet === BASE ? 500 : -500, description: 'USDC' } }] : [],
        crypto: { ledgerAccounts: reads ? chart : [], transactions: reads ? [merged([row])] : [], removedKeys: [] },
        cursor: 'c',
        ...(arriving && !o?.recalculated ? { arriving: true } : {}),
      };
    },
  });
  const waits: string[] = [];
  onWalletArriving(async (id) => void waits.push(id));
  const user = await signUp(db, { email: 'crypto-merged@example.com', name: 'Owner', password: 'correct horse battery' });
  const { id: companyId } = await createCompany(db, user.id, { name: 'Merged Co', postingPolicy: 'review_all' });
  const owner: Ctx = { db, companyId, actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' }, role: 'owner', scopes: new Set(ALL_SCOPES) };
  for (const address of [SOL, BASE]) {
    const { id } = await createConnection(owner, { provider: 'wallet', credentials: { address } });
    // a new wallet is not called synced while it is still being read
    expect(await syncConnection(owner, id)).toMatchObject({ arriving: true, newTransactions: 0 });
  }
  const synced = async () => (await db.query(`select id from connections where company_id = $1 and last_synced_at is not null`, [companyId])).length;
  expect(waits).toEqual([companyId, companyId]);
  expect(await synced()).toBe(0);

  arriving = false;
  asked.length = 0;
  // whichever wallet is read first, both rows are there at the end
  await bookRecalculated(owner);
  expect((await listTransactions(owner, { limit: 50 })).transactions).toHaveLength(2);
  await bookRecalculated(owner);
  onWalletArriving(null);
  expect(await synced()).toBe(2);
  expect(waits).toHaveLength(2);
  expect(asked.slice(-2).sort()).toEqual(['base v1', 'solana v1']);
  const rows = (await listTransactions(owner, { limit: 50 })).transactions;
  expect(rows.map((t) => [t.amount, t.status]).sort()).toEqual([[-500, 'posted'], [500, 'posted']]);
  expect(new Set(rows.map((t) => t.entryId)).size).toBe(1);
  // shown once where everything is listed, whole, though each wallet's own list has its side
  const whole = await listTransactions(owner, { wholeCrypto: true });
  expect(whole.total).toBe(1);
  expect(whole.transactions).toMatchObject([
    {
      amount: 500,
      crypto: {
        title: 'Relay Cross Chain Swap',
        moves: [{ symbol: 'USDC', amount: -5 }, { symbol: 'USDC', amount: 5 }],
        wallets: [{ name: BASE, network: 'base', sent: false }, { name: SOL, network: 'solana', sent: true }],
      },
    },
  ]);
  const solana = rows.find((t) => t.amount < 0)!;
  expect((await listTransactions(owner, { wholeCrypto: true, sourceAccountId: solana.sourceAccountId })).transactions.map((t) => t.id)).toEqual([solana.id]);
  expect((await listTransactions(owner, { wholeCrypto: true, text: 'relay cross' })).total).toBe(2);
  const entry = await getEntry(owner, rows[0]!.entryId!);
  expect(entry.reversedByEntryId).toBeNull();
  expect(entry.lines.map((l) => [l.debit, l.credit]).sort()).toEqual([[0, 500], [500, 0]]);
});
