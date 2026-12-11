import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  approveProposal,
  balanceCheck,
  categorizeTransaction,
  checkBooks,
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
  matchTransfer,
  migrate,
  recategorizeTransaction,
  reverseEntry,
  signUp,
} from '../src';

/**
 * A bank line and the entry that books it must stay in step. These cover two ways they came apart: a reversed
 * entry left its bank line marked posted, and a transfer matched again posted a second entry for one line.
 */

let db: Db;
let n = 0;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

async function newCompany(): Promise<{ owner: Ctx; agent: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `links${n}@example.com`, name: `Links ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: 'Links Co', postingPolicy: 'review_all' });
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
    actor: { kind: 'agent', id: 'token-1', label: 'Claude (for Links)', channel: 'mcp' },
    scopes: new Set(['ledger:read', 'ledger:propose']),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, agent, acct: (code) => byCode.get(code)! };
}

/** A card payment: $5,000 out of checking and into the card, as two bank lines waiting for review. */
async function cardPayment(owner: Ctx): Promise<{ out: string; inn: string }> {
  await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2025-05-03,BREX PAYMENT,-5000.00' });
  await importCsv(owner, { accountName: 'Brex', kind: 'credit_card', csv: 'Date,Description,Amount\n2025-05-03,Payment received,5000.00' });
  const { transactions } = await listTransactions(owner, {});
  return {
    out: transactions.find((t) => t.amount < 0)!.id,
    inn: transactions.find((t) => t.amount > 0)!.id,
  };
}

async function entryCount(ctx: Ctx): Promise<number> {
  const [row] = await ctx.db.query<{ n: number }>(`select count(*)::int as n from journal_entries where company_id = $1`, [ctx.companyId]);
  return row!.n;
}

/** Puts a bank line in the state the broken code left behind, for the checks to find. */
async function setLink(ctx: Ctx, txnId: string, status: string, entryId: string | null): Promise<void> {
  await ctx.db.query(`update source_transactions set status = $3, entry_id = $4 where company_id = $1 and id = $2`, [
    ctx.companyId,
    txnId,
    status,
    entryId,
  ]);
}

describe('reversing an entry a bank line points at', () => {
  it('sends both sides of a transfer back for review when the transfer is reversed by proposal', async () => {
    const { owner, agent } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const { entryId } = await matchTransfer(owner, out, inn);

    const proposal = await createProposal(agent, { kind: 'reverse', payload: { entryId }, summary: 'Not a transfer' });
    await approveProposal(owner, proposal.id);

    for (const id of [out, inn]) {
      const t = await getTransaction(owner, id);
      expect(t.status).toBe('needs_review');
      expect(t.entryId).toBeNull();
    }
  });

  it('sends the other side of a transfer back for review when one side is recategorized', async () => {
    const { owner, acct } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const { entryId } = await matchTransfer(owner, out, inn);

    // the checking side was really a payment to a vendor, so the transfer entry is reversed and replaced
    await recategorizeTransaction(owner, out, { accountId: acct('6400') });
    expect((await getEntry(owner, entryId)).reversedByEntryId).not.toBeNull();

    const card = await getTransaction(owner, inn);
    expect(card.status).toBe('needs_review');
    expect(card.entryId).toBeNull();
    expect((await checkBooks(owner)).map((p) => p.code)).not.toContain('bank_line_on_reversed_entry');
  });

  it('reports a bank line still posted on a reversed entry', async () => {
    const { owner, acct } = await newCompany();
    await importCsv(owner, { accountName: 'Checking', csv: 'Date,Description,Amount\n2025-04-17,SPHERE,-15000.00' });
    const [txn] = (await listTransactions(owner, {})).transactions;
    const posted = await categorizeTransaction(owner, txn!.id, { accountId: acct('6400') });
    await reverseEntry(owner, posted.entryId!);
    // what the old code left: the line still posted, still pointing at the entry that was reversed
    await setLink(owner, txn!.id, 'posted', posted.entryId);

    const problem = (await checkBooks(owner)).find((p) => p.code === 'bank_line_on_reversed_entry');
    expect(problem?.severity).toBe('high');
    expect(problem?.facts.transactions).toEqual([
      expect.objectContaining({ transactionId: txn!.id, entryId: posted.entryId, amount: -1_500_000, date: '2025-04-17' }),
    ]);

    const checking = (await balanceCheck(owner)).find((b) => b.name === 'Checking')!;
    expect(checking.onReversedEntries).toEqual({ count: 1, total: -1_500_000 });
  });
});

describe('matching a transfer', () => {
  it('gives back the same entry when the same pair is matched again', async () => {
    const { owner } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const first = await matchTransfer(owner, out, inn);
    const before = await entryCount(owner);

    const again = await matchTransfer(owner, inn, out);
    expect(again.entryId).toBe(first.entryId);
    expect(await entryCount(owner)).toBe(before);
  });

  it('matched twice at once, posts one entry', async () => {
    const { owner } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const results = await Promise.all([matchTransfer(owner, out, inn), matchTransfer(owner, out, inn)]);
    expect(results[0].entryId).toBe(results[1].entryId);
    expect(await entryCount(owner)).toBe(1);
  });

  it('does not post a second entry for a line whose transfer entry is still in the books', async () => {
    const { owner } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const { entryId } = await matchTransfer(owner, out, inn);
    // the lines lost their link while the entry stayed: what let a second match post entry #1874 after #1873
    await setLink(owner, out, 'needs_review', null);
    await setLink(owner, inn, 'needs_review', null);

    const stray = (await checkBooks(owner)).find((p) => p.code === 'bank_entry_without_line');
    expect(stray?.facts.entries).toEqual([expect.objectContaining({ entryId })]);

    const again = await matchTransfer(owner, out, inn);
    expect(again.entryId).toBe(entryId);
    expect(await entryCount(owner)).toBe(1);
    for (const id of [out, inn]) {
      const t = await getTransaction(owner, id);
      expect(t.status).toBe('posted');
      expect(t.entryId).toBe(entryId);
    }
    expect((await checkBooks(owner)).map((p) => p.code)).not.toContain('bank_entry_without_line');
  });

  it('refuses to match a line that is already booked by another entry', async () => {
    const { owner, acct } = await newCompany();
    const { out, inn } = await cardPayment(owner);
    const posted = await categorizeTransaction(owner, out, { accountId: acct('6400') });
    // the line lost its link, its categorization still stands
    await setLink(owner, out, 'needs_review', null);

    const err = await matchTransfer(owner, out, inn).then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(FlorinError);
    expect((err as FlorinError).code).toBe('conflict');
    expect((err as FlorinError).message).toContain(`#${(await getEntry(owner, posted.entryId!)).entryNumber}`);
    expect(await entryCount(owner)).toBe(1);
  });
});
