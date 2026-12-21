import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ALL_SCOPES,
  applyTabularMapping,
  connect,
  createCompany,
  type Ctx,
  type Db,
  FlorinError,
  importCsv,
  listTransactions,
  migrate,
  parsedRowsToIncoming,
  signUp,
  type TransactionFileParser,
} from '../src';

let db: Db;
let n = 0;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

async function makeCtx(): Promise<Ctx> {
  const email = `file-import-${Date.now()}-${++n}@example.com`;
  const user = await signUp(db, { email, name: 'Test User', password: 'password1234' });
  const company = await createCompany(db, user.id, { name: `Import Co ${n}` });
  return {
    db,
    companyId: company.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
  };
}

describe('AI auto-parsing for arbitrary transaction files', () => {
  it('keeps standard CSV deterministic without calling the AI parser', async () => {
    const ctx = await makeCtx();
    const parser = vi.fn<TransactionFileParser>();
    const csv = ['Date,Description,Amount', '2026-12-01,COFFEE SHOP,-4.50', '2026-12-02,STRIPE PAYOUT,1200.00'].join('\n');

    const res = await importCsv(ctx, { accountName: 'Checking', csv }, { parser });
    expect(res.imported).toBe(2);
    expect(res.parsedByAi).toBe(false);
    expect(parser).not.toHaveBeenCalled();
  });

  it('auto-parses arbitrary non-standard CSV layouts via AI column mapping', async () => {
    const ctx = await makeCtx();
    const weirdCsv = [
      'Export generated for ACME Corp',
      'Account: 4242',
      'Buchungstag;Empfaenger;Verwendungszweck;Betrag_EUR;Ref',
      '05.12.2026;AWS EMEA;Cloud hosting;125.50;INV-101',
      '06.12.2026;Customer Payment;Invoice 99;-2500.00;INV-102',
    ].join('\n');

    const parser = vi.fn<TransactionFileParser>(async (req) => {
      expect(req.textSample).toContain('Buchungstag;Empfaenger');
      return {
        mode: 'mapping',
        mapping: {
          delimiter: ';',
          headerRowIndex: 2,
          dateColumn: 0,
          descriptionColumns: [1, 2],
          amountColumn: 3,
          debitColumn: null,
          creditColumn: null,
          invertSign: true,
          idColumn: 4,
          dateOrder: 'dmy',
        },
      };
    });

    const res = await importCsv(
      ctx,
      { accountName: 'EU Card', kind: 'credit_card', csv: weirdCsv, fileName: 'eu-card.csv' },
      { parser },
    );
    expect(res.imported).toBe(2);
    expect(res.parsedByAi).toBe(true);
    expect(parser).toHaveBeenCalledTimes(1);

    const { transactions: txns } = await listTransactions(ctx, { sourceAccountId: res.sourceAccountId });
    expect(txns).toHaveLength(2);
    const aws = txns.find((t) => t.description.includes('AWS EMEA'));
    const customer = txns.find((t) => t.description.includes('Customer Payment'));
    expect(aws?.date).toBe('2026-12-05');
    expect(aws?.amount).toBe(-12550);
    expect(aws?.externalId).toBeTruthy();
    expect(customer?.date).toBe('2026-12-06');
    expect(customer?.amount).toBe(250000);

    // Re-importing the same non-standard CSV skips duplicates cleanly
    const again = await importCsv(
      ctx,
      { accountName: 'EU Card', kind: 'credit_card', csv: weirdCsv, fileName: 'eu-card.csv' },
      { parser },
    );
    expect(again.imported).toBe(0);
    expect(again.duplicates).toBe(2);
  });

  it('auto-parses non-tabular text statements (e.g. OFX/QBO) via AI extracted rows', async () => {
    const ctx = await makeCtx();
    const ofx = '<OFX><STMTTRN><DTPOSTED>20261210<TRNAMT>-42.00<NAME>FIGMA INC</STMTTRN></OFX>';

    const parser = vi.fn<TransactionFileParser>(async () => ({
      mode: 'transactions',
      transactions: [
        {
          postedDate: '2026-12-10',
          description: 'FIGMA INC',
          amount: -42,
          externalId: 'ofx-1',
        },
      ],
    }));

    const res = await importCsv(ctx, { accountName: 'Amex', kind: 'credit_card', csv: ofx, fileName: 'statement.ofx' }, { parser });
    expect(res.imported).toBe(1);
    expect(res.parsedByAi).toBe(true);
    const { transactions: txns } = await listTransactions(ctx, { sourceAccountId: res.sourceAccountId });
    expect(txns[0]?.description).toBe('FIGMA INC');
    expect(txns[0]?.amount).toBe(-4200);
  });

  it('auto-parses PDF statements via fileData and requires a configured AI parser', async () => {
    const ctx = await makeCtx();
    const fakePdfBase64 = Buffer.from('%PDF-1.4 sample statement').toString('base64');

    await expect(
      importCsv(ctx, { accountName: 'Chase PDF', fileData: fakePdfBase64, mediaType: 'application/pdf', fileName: 'dec.pdf' }),
    ).rejects.toThrow(FlorinError);

    const parser = vi.fn<TransactionFileParser>(async (req) => {
      expect(req.fileBase64).toBe(fakePdfBase64);
      expect(req.mediaType).toBe('application/pdf');
      return {
        mode: 'transactions',
        transactions: [
          { postedDate: '2026-12-03', description: 'LINEAR APP', amount: -16 },
          { postedDate: '2026-12-04', description: 'WIRE IN', amount: 5000 },
        ],
      };
    });

    const res = await importCsv(
      ctx,
      { accountName: 'Chase PDF', kind: 'checking', fileData: fakePdfBase64, mediaType: 'application/pdf', fileName: 'dec.pdf' },
      { parser },
    );
    expect(res.imported).toBe(2);
    expect(res.parsedByAi).toBe(true);
    expect(parser).toHaveBeenCalledTimes(1);
  });

  it('supports type-column debit/credit keywords in applyTabularMapping', () => {
    const tsv = [
      'Posted\tMerchant\tNote\tDirection\tValue',
      'Dec 7, 2026\tVercel\tPro plan\tDebit\t20.00',
      'Dec 8, 2026\tStripe\tPayout\tCredit\t450.00',
    ].join('\n');

    const rows = applyTabularMapping(tsv, {
      delimiter: '\t',
      headerRowIndex: 0,
      dateColumn: 0,
      descriptionColumns: [1, 2],
      amountColumn: 4,
      debitColumn: null,
      creditColumn: null,
      typeColumn: 3,
      debitKeywords: ['debit'],
      creditKeywords: ['credit'],
      merchantColumn: 1,
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      postedDate: '2026-12-07',
      description: 'Vercel — Pro plan',
      merchantName: 'Vercel',
      amount: -2000,
    });
    expect(rows[1]).toMatchObject({
      postedDate: '2026-12-08',
      description: 'Stripe — Payout',
      amount: 45000,
    });
  });

  it('handles European decimal commas and exact half-up rounding without float drift', () => {
    const euroCsv = [
      'Datum;Text;Betrag',
      '05.12.2026;Cafe;-12,34',
      '06.12.2026;Client;1.234,56',
      '07.12.2026;FX fee;-1.005',
      '08.12.2026;Micro fee;-.50',
    ].join('\n');

    const mapped = applyTabularMapping(euroCsv, {
      delimiter: ';',
      headerRowIndex: 0,
      dateColumn: 0,
      descriptionColumns: [1],
      amountColumn: 2,
      debitColumn: null,
      creditColumn: null,
      dateOrder: 'dmy',
    });
    expect(mapped.map((r) => r.amount)).toEqual([-1234, 123456, -101, -50]);

    const extracted = parsedRowsToIncoming([
      { postedDate: '2026-12-07', description: 'FX fee', amount: '1.005' },
      { postedDate: '2026-12-08', description: 'Neg FX fee', amount: -1.005 },
      { postedDate: '2026-12-09', description: 'Unsafe huge', amount: 1e20 },
    ]);
    expect(extracted.map((r) => r.amount)).toEqual([101, -101]);
  });

  it('infers consistent day-first date order across standard-header CSV rows', async () => {
    const ctx = await makeCtx();
    const dmyCsv = ['Date,Description,Amount', '05.12.2026,CAFE,-5.00', '15.12.2026,RENT,-1200.00'].join('\n');
    const res = await importCsv(ctx, { accountName: 'EU Checking', csv: dmyCsv });
    const { transactions } = await listTransactions(ctx, { sourceAccountId: res.sourceAccountId });
    expect(transactions.map((t) => t.date).sort()).toEqual(['2026-12-05', '2026-12-15']);
  });

  it('never silently imports only a prefix of long non-tabular statements', async () => {
    const ctx = await makeCtx();
    const hugeOfx = '<OFX>' + '<STMTTRN><DTPOSTED>20261201<TRNAMT>-1.00<NAME>ITEM</STMTTRN>'.repeat(1000) + '</OFX>';
    const parser = vi.fn<TransactionFileParser>(async () => ({
      mode: 'transactions',
      transactions: [{ postedDate: '2026-12-01', description: 'ITEM', amount: -1 }],
    }));

    await expect(
      importCsv(ctx, { accountName: 'Huge OFX', csv: hugeOfx, fileName: 'huge.ofx' }, { parser }),
    ).rejects.toThrow(/too large/i);
  });
});
