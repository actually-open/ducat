import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  balanceCheck,
  categorizeTransaction,
  connect,
  createCompany,
  createConnection,
  type Ctx,
  type Db,
  depositsBookedAsIncome,
  generalLedger,
  getTransaction,
  type IncomingTransaction,
  listAccounts,
  listTransactions,
  matchTransfer,
  migrate,
  type ProviderAccount,
  registerProvider,
  signUp,
  syncConnection,
  categorizeTransactions,
  categorizeGroup,
  createRule,
  healAutomaticPostings,
  companiesToHeal,
  closeThrough,
  knownMerchant,
  listRules,
  recategorizeTransaction,
  reverseEntry,
  reviewCounts,
  reviewGroups,
  ruleOfferFor,
  ruleText,
  ingestTransactions,
  systemCtx,
  uncategorizedIds,
} from '../src';

/**
 * A processor connected to books whose bank feed already holds its payouts: the charges are the revenue, and
 * each payout is one transfer with its bank deposit, even a deposit already booked as revenue.
 */

let db: Db;
let n = 0;

type Line = { accountExternalId: string; transaction: IncomingTransaction };
/** What the fake bank and the fake processor hand over on their next sync. */
const feed: Record<'mercury' | 'stripe', { accounts: ProviderAccount[]; lines: Line[] }> = {
  mercury: { accounts: [], lines: [] },
  stripe: { accounts: [], lines: [] },
};

async function newCompany(postingPolicy: 'auto_all' | 'review_all') {
  n += 1;
  const user = await signUp(db, { email: `payout${n}@example.com`, name: `Payout ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Payouts ${n}`, postingPolicy });
  const owner: Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, acct: (code: string) => byCode.get(code)! };
}

const bank = (lines: [string, string, number, string][], balance: number) => {
  feed.mercury = {
    accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance }],
    lines: lines.map(([externalId, postedDate, amount, description]) => ({ accountExternalId: 'chk', transaction: { externalId, postedDate, amount, description } })),
  };
};
const stripe = (lines: [string, string, number, string, boolean?][], balance: number) => {
  feed.stripe = {
    accounts: [{ externalId: 'balance:usd', name: 'Stripe balance (USD)', kind: 'processor', balance }],
    lines: lines.map(([externalId, postedDate, amount, description, ownTransfer]) => ({
      accountExternalId: 'balance:usd',
      transaction: { externalId, postedDate, amount, description, ...(ownTransfer ? { ownTransfer } : {}) },
    })),
  };
};

const byExternal = async (owner: Ctx, externalId: string) =>
  (await listTransactions(owner, { limit: 500 })).transactions.find((t) => t.externalId === externalId)!;
/** An account's balance over the year, as the ledger reports it: revenue as a positive number. */
const credited = async (owner: Ctx, accountId: string) => {
  const gl = await generalLedger(owner, { from: '2026-01-01', to: '2026-12-31', accountId });
  return (gl.accounts[0]?.closingBalance ?? 0) + 0;
};

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
  for (const id of ['mercury', 'stripe'] as const) {
    registerProvider({
      id,
      connect: async () => ({ displayName: id }),
      sync: async () => ({ accounts: feed[id].accounts, transactions: feed[id].lines, cursor: 'c' }),
    });
  }
  // Shopify Payments is a processor like Stripe: it reads the same fake processor feed
  registerProvider({
    id: 'shopify',
    connect: async () => ({ displayName: 'shopify' }),
    sync: async () => ({ accounts: feed.stripe.accounts, transactions: feed.stripe.lines, cursor: 'c' }),
  });
});

afterAll(async () => {
  await db.close();
});

describe('processor payouts', () => {
  it('rebooks a deposit already booked as revenue as the transfer from Stripe, so revenue is the charges once', async () => {
    const { owner, acct } = await newCompany('auto_all');
    // the bank feed came first, and booked the Stripe deposit as revenue on its own
    bank([['d1', '2026-11-12', 50_000, 'STRIPE TRANSFER ACME']], 50_000);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const deposit = await byExternal(owner, 'd1');
    expect(deposit.status).toBe('posted');
    expect(deposit.category.map((c) => c.accountId)).toEqual([acct('4000')]);
    expect(await depositsBookedAsIncome(owner, 'stripe')).toEqual({ count: 1, total: 50_000 });

    // then Stripe: the charge, its fee, and the payout that is that deposit
    stripe(
      [
        ['ch', '2026-11-09', 52_000, 'Stripe charge: Invoice 7'],
        ['ch:fee', '2026-11-09', -2_000, 'Stripe processing fees on charge'],
        ['po', '2026-11-10', -50_000, 'Stripe payout po_1', true],
      ],
      0,
    );
    const processor = await createConnection(owner, { provider: 'stripe' });
    await syncConnection(owner, processor.id);

    const payout = await byExternal(owner, 'po');
    const rebooked = await getTransaction(owner, deposit.id);
    expect(payout.status).toBe('posted');
    expect(rebooked.status).toBe('posted');
    expect(rebooked.entryId).toBe(payout.entryId);
    // revenue is the charge alone, not the charge and the deposit
    expect(await credited(owner, acct('4000'))).toBe(52_000);
    expect(await depositsBookedAsIncome(owner, 'stripe')).toEqual({ count: 0, total: 0 });
    // and the books still agree with the bank and with Stripe
    expect((await balanceCheck(owner)).map((b) => b.difference)).toEqual([0, 0]);
  });

  it('does the same for Shopify Payments: the store\'s orders are the revenue and its payout deposit becomes a transfer', async () => {
    const { owner, acct } = await newCompany('auto_all');
    bank([['d1', '2026-11-12', 50_000, 'SHOPIFY TRANSFER ST-A1B2']], 50_000);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const deposit = await byExternal(owner, 'd1');
    expect(deposit.category.map((c) => c.accountId)).toEqual([acct('4000')]);
    expect(await depositsBookedAsIncome(owner, 'shopify')).toEqual({ count: 1, total: 50_000 });
    expect(await depositsBookedAsIncome(owner, 'stripe')).toEqual({ count: 0, total: 0 });

    stripe(
      [
        ['ch', '2026-11-09', 52_000, 'Shopify Payments charge 9001'],
        ['ch:fee', '2026-11-09', -2_000, 'Shopify Payments fee on charge 9001'],
        ['po', '2026-11-10', -50_000, 'Shopify Payments payout', true],
      ],
      0,
    );
    const processor = await createConnection(owner, { provider: 'shopify' });
    await syncConnection(owner, processor.id);

    expect((await getTransaction(owner, deposit.id)).entryId).toBe((await byExternal(owner, 'po')).entryId);
    expect(await credited(owner, acct('4000'))).toBe(52_000);
    expect(await depositsBookedAsIncome(owner, 'shopify')).toEqual({ count: 0, total: 0 });
    expect((await balanceCheck(owner)).map((b) => b.difference)).toEqual([0, 0]);
  });

  it('holds a payout that arrives before its deposit instead of posting it to a guess, then matches it', async () => {
    const { owner, acct } = await newCompany('auto_all');
    stripe(
      [
        ['ch', '2026-11-09', 30_000, 'Stripe charge'],
        ['po', '2026-11-10', -30_000, 'Stripe payout po_2', true],
      ],
      0,
    );
    const processor = await createConnection(owner, { provider: 'stripe' });
    await syncConnection(owner, processor.id);
    // everything else posts under auto_all; the payout waits for the bank
    expect((await byExternal(owner, 'ch')).status).toBe('posted');
    const waiting = await byExternal(owner, 'po');
    expect(waiting.status).toBe('needs_review');
    expect(waiting.entryId).toBeNull();

    bank([['d2', '2026-11-12', 30_000, 'STRIPE TRANSFER ACME']], 30_000);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const payout = await byExternal(owner, 'po');
    const deposit = await byExternal(owner, 'd2');
    expect(payout.status).toBe('posted');
    expect(deposit.entryId).toBe(payout.entryId);
    expect(await credited(owner, acct('4000'))).toBe(30_000);
  });

  it('shows a payout whose deposit has not landed as a transfer in transit, out of the review inbox, for a week', async () => {
    const { owner } = await newCompany('auto_all');
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    stripe(
      [
        ['po-new', day(1), -30_000, 'Stripe payout po_new', true],
        ['po-old', day(20), -45_000, 'Stripe payout po_old', true],
      ],
      0,
    );
    const processor = await createConnection(owner, { provider: 'stripe' });
    await syncConnection(owner, processor.id);
    // on its way to the bank: nothing for a person to decide
    expect(await byExternal(owner, 'po-new')).toMatchObject({ status: 'needs_review', inTransit: true });
    // three weeks on, the deposit is not coming by itself: it is a person's to sort out
    expect(await byExternal(owner, 'po-old')).toMatchObject({ status: 'needs_review', inTransit: false });
    expect((await reviewCounts(owner)).needs_review).toBe(1);
    const inbox = await listTransactions(owner, { status: 'needs_review', excludeInTransit: true });
    expect(inbox.transactions.map((t) => t.externalId)).toEqual(['po-old']);
    expect(inbox.total).toBe(1);

    // the deposit lands: one transfer, and nothing left in transit
    bank([['d-new', day(0), 30_000, 'STRIPE TRANSFER ACME']], 30_000);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const payout = await byExternal(owner, 'po-new');
    expect(payout).toMatchObject({ status: 'posted', inTransit: false });
    expect((await byExternal(owner, 'd-new')).entryId).toBe(payout.entryId);
  });

  it('offers the rebooking under review_all, and accepting it reverses the revenue entry first', async () => {
    const { owner, acct } = await newCompany('review_all');
    bank([['d3', '2026-11-12', 40_000, 'STRIPE TRANSFER ACME']], 40_000);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const deposit = await byExternal(owner, 'd3');
    await categorizeTransaction(owner, deposit.id, { accountId: acct('4000') });

    stripe([['po', '2026-11-10', -40_000, 'Stripe payout po_3', true]], 0);
    const processor = await createConnection(owner, { provider: 'stripe' });
    await syncConnection(owner, processor.id);
    const payout = await byExternal(owner, 'po');
    expect(payout.status).toBe('needs_review');
    expect(payout.suggestion).toMatchObject({ method: 'transfer', counterpartTransactionId: deposit.id, rebooksCounterpart: true });
    // the deposit is untouched until someone says yes
    expect((await getTransaction(owner, deposit.id)).category.map((c) => c.accountId)).toEqual([acct('4000')]);

    await matchTransfer(owner, payout.id, deposit.id, { rebookPosted: true });
    expect((await getTransaction(owner, deposit.id)).entryId).toBe((await getTransaction(owner, payout.id)).entryId);
    expect(await credited(owner, acct('4000'))).toBe(0);
  });
});

describe('categorizing what came in', () => {
  it('books Stripe fees as fees even when Stripe deposits were booked as revenue before', async () => {
    const { owner, acct } = await newCompany('auto_all');
    // three deposits from Stripe, booked as revenue: history now says "Stripe, money in, is revenue"
    bank(
      [
        ['d1', '2026-09-12', 40_000, 'STRIPE TRANSFER'],
        ['d2', '2026-10-12', 41_000, 'STRIPE TRANSFER'],
        ['d3', '2026-11-12', 42_000, 'STRIPE TRANSFER'],
      ],
      123_000,
    );
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    for (const id of ['d1', 'd2', 'd3']) expect((await byExternal(owner, id)).category.map((c) => c.accountId)).toEqual([acct('4000')]);

    // a fee from Stripe is money out: what the deposits were is no guide to it
    stripe([['ch:fee', '2026-12-01', -310, 'Stripe processing fees on charge ch_1']], -310);
    feed.stripe.lines[0]!.transaction.merchantName = 'Stripe';
    const processor = await createConnection(owner, { provider: 'stripe' });
    await syncConnection(owner, processor.id);
    expect((await byExternal(owner, 'ch:fee')).category.map((c) => c.accountId)).toEqual([acct('5200')]);
  });

  it('finds what the categorizer never reached, and leaves it alone once it has', async () => {
    const { owner, acct } = await newCompany('auto_all');
    bank([], 9_900);
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    // stored but never categorized, as a sync that stopped part way leaves it, over an hour ago
    const [account] = await db.query<{ id: string }>(`select id from source_accounts where connection_id = $1`, [mercury.id]);
    await ingestTransactions(owner, account!.id, [{ externalId: 'c1', postedDate: '2026-11-03', amount: 9_900, description: 'Stripe charge ch_9' }]);
    const charge = await byExternal(owner, 'c1');
    expect(await uncategorizedIds(owner)).toEqual([]);
    await db.query(`update source_transactions set created_at = now() - interval '2 hours' where id = $1`, [charge.id]);
    expect(await uncategorizedIds(owner)).toEqual([charge.id]);

    const r = await categorizeTransactions(owner, await uncategorizedIds(owner));
    expect(r.posted).toEqual([charge.id]);
    expect((await getTransaction(owner, charge.id)).category.map((c) => c.accountId)).toEqual([acct('4000')]);
    expect(await uncategorizedIds(owner)).toEqual([]);
  });
});

describe('books that heal themselves', () => {
  it('rebooks a fee Ducat put on revenue, and what a new rule says, but never what a person decided', async () => {
    const { owner, acct } = await newCompany('review_all');
    bank(
      [
        ['f1', '2026-11-03', -310, 'Stripe processing fees on charge ch_1'],
        ['u1', '2026-11-04', -2_000, 'ACME WIDGETS'],
        ['u2', '2026-11-05', -2_500, 'ACME WIDGETS'],
      ],
      -4_810,
    );
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const fee = await byExternal(owner, 'f1');
    const ducat = { ...systemCtx(db, owner.companyId), actor: { kind: 'system' as const, label: 'Ducat', channel: 'system' as const } };
    // posted by Ducat to the wrong place, as before history went by direction
    await categorizeTransaction(ducat, fee.id, { accountId: acct('4000') });
    const auto = await byExternal(owner, 'u1');
    await categorizeTransaction(ducat, auto.id, { accountId: acct('6900') });
    const mine = await byExternal(owner, 'u2');
    await categorizeTransaction(owner, mine.id, { accountId: acct('6900') });

    // the sweep across every company finds this one while there is something to check, and not after
    expect(await companiesToHeal(db)).toContain(owner.companyId);
    let r = await healAutomaticPostings(owner);
    expect(await companiesToHeal(db)).not.toContain(owner.companyId);
    expect(r.corrected).toEqual([fee.id]);
    expect((await getTransaction(owner, fee.id)).category.map((c) => c.accountId)).toEqual([acct('5200')]);
    // checked once: nothing to do again until something new is learned
    expect((await healAutomaticPostings(owner)).checked).toBe(0);

    // a rule made today corrects what Ducat guessed last month, and leaves the person's own choice alone
    await createRule(owner, { name: 'Acme is supplies', conditions: { textContains: 'acme' }, actions: { accountId: acct('6100') } });
    expect(await companiesToHeal(db)).toContain(owner.companyId);
    r = await healAutomaticPostings(owner);
    expect(await companiesToHeal(db)).not.toContain(owner.companyId);
    expect(r.corrected).toEqual([auto.id]);
    expect((await getTransaction(owner, auto.id)).category.map((c) => c.accountId)).toEqual([acct('6100')]);
    expect((await getTransaction(owner, mine.id)).category.map((c) => c.accountId)).toEqual([acct('6900')]);

    // lines in a closed month are left as they are, so they are no reason to sweep the company
    await createRule(owner, { name: 'Stripe fees', conditions: { textContains: 'processing fees' }, actions: { accountId: acct('5200') } });
    expect(await companiesToHeal(db)).toContain(owner.companyId);
    await closeThrough(owner, '2026-11');
    expect(await companiesToHeal(db)).not.toContain(owner.companyId);
    expect((await healAutomaticPostings(owner)).checked).toBe(0);
  });
});

describe('a rule offered after a decision', () => {
  it('goes by the steady words and which way the money went, and is offered only when it would matter', async () => {
    expect(ruleText({ merchantName: null, description: 'Stripe charge ch_3USV0BFnjnDlXiOC17adDffr' })).toBe('Stripe charge');
    expect(ruleText({ merchantName: null, description: 'STRIPE; TRANSFER; ACCRUE FINANCE INC' })).toBe('STRIPE; TRANSFER; ACCRUE FINANCE');
    expect(ruleText({ merchantName: 'Figma', description: 'FIGMA 8823' })).toBe('Figma');
    expect(ruleText({ merchantName: null, description: '4471 POS' })).toBeNull();

    const { owner, acct } = await newCompany('review_all');
    bank(
      [
        ['a1', '2026-11-03', -2_000, 'ACME WIDGETS 1182'],
        ['a2', '2026-11-04', -2_500, 'ACME WIDGETS 1183'],
        ['z1', '2026-11-05', -900, 'ZEBRA ONE-OFF 77'],
      ],
      -5_400,
    );
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const a1 = await byExternal(owner, 'a1');
    await categorizeTransaction(owner, a1.id, { accountId: acct('6100') });
    expect(await ruleOfferFor(owner, a1.id)).toMatchObject({
      conditions: { textContains: 'ACME WIDGETS', direction: 'out' },
      accountId: acct('6100'),
      others: 1,
    });
    // nothing else like it: no rule worth offering
    const z1 = await byExternal(owner, 'z1');
    await categorizeTransaction(owner, z1.id, { accountId: acct('6100') });
    expect(await ruleOfferFor(owner, z1.id)).toBeNull();
    // a rule already decides it: not offered again
    await createRule(owner, { name: 'Acme', conditions: { textContains: 'acme' }, actions: { accountId: acct('6100') } });
    expect(await ruleOfferFor(owner, a1.id)).toBeNull();
  });
});

describe('closing faster', () => {
  it('knows what a processor line is from its own words, without a guess', () => {
    const k = (merchantName: string | null, description: string, amount: number) => {
      const r = knownMerchant({ merchantName, description, amount });
      return r ? `${r.code}@${r.confidence}` : null;
    };
    expect(k(null, 'Stripe charge ch_3US', 100)).toBe('4000@0.95');
    // "fee" in what was sold does not make a sale a fee, nor a refund of one
    expect(k(null, 'Stripe charge: Subscription fee', 100)).toBe('4000@0.95');
    expect(k(null, 'Stripe refund: refund of setup fee', -100)).toBe('4900@0.95');
    expect(k('Stripe', 'Stripe processing fees on charge ch_1', -3)).toBe('5200@0.95');
    expect(k('Stripe', 'Stripe processing fees on refund re_1', 3)).toBe('5200@0.95');
    expect(k(null, 'Stripe dispute: chargeback', -100)).toBe('4900@0.95');
    expect(k(null, 'Stripe dispute won', 100)).toBe('4900@0.95');
    expect(k(null, 'Shopify Payments charge order 1', 100)).toBe('4000@0.95');
    expect(k('Shopify', 'Shopify Payments fee on charge order 1', -2)).toBe('5200@0.95');
    // a bank deposit from Stripe is still only a guess: it is usually a payout, matched as a transfer
    expect(k('Stripe', 'STRIPE; TRANSFER; ACCRUE', 500)).toBe('4000@0.7');
    expect(k(null, 'Stripe currency conversion: Currency conversion from AUD to USD', -91)).toBeNull();
  });

  it('groups what is waiting, and one decision posts the group and makes the rule', async () => {
    const { owner, acct } = await newCompany('review_all');
    bank(
      [
        ['a1', '2026-11-03', -2_000, 'ACME WIDGETS 1182'],
        ['a2', '2026-11-04', -2_500, 'ACME WIDGETS 1183'],
        ['a3', '2026-11-06', -1_500, 'ACME WIDGETS 1190'],
        ['r1', '2026-11-07', 700, 'ACME WIDGETS 1191'],
        ['z1', '2026-11-05', -900, 'ZEBRA ONE-OFF 77'],
      ],
      -6_200,
    );
    const mercury = await createConnection(owner, { provider: 'mercury' });
    await syncConnection(owner, mercury.id);
    const groups = await reviewGroups(owner);
    // money in from the same name is not in the group, and one of a kind is no group
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ text: 'ACME WIDGETS', direction: 'out', count: 3, total: -6_000 });

    const done = await categorizeGroup(owner, { text: 'ACME WIDGETS', direction: 'out', accountId: acct('6100'), makeRule: true });
    expect(done).toMatchObject({ posted: 3, remaining: 0, skipped: [] });
    for (const id of ['a1', 'a2', 'a3']) expect((await byExternal(owner, id)).category.map((c) => c.accountId)).toEqual([acct('6100')]);
    expect((await byExternal(owner, 'r1')).status).toBe('needs_review');
    expect((await listRules(owner)).map((r) => r.conditions)).toEqual([{ textContains: 'ACME WIDGETS', direction: 'out' }]);
    expect(await reviewGroups(owner)).toEqual([]);
    // asked twice, the rule is not made twice
    await categorizeGroup(owner, { text: 'ACME WIDGETS', direction: 'out', accountId: acct('6100'), makeRule: true });
    expect(await listRules(owner)).toHaveLength(1);
  });
});

describe('history read over several syncs', () => {
  it('moves the opening balance back for older lines in every sync until the provider has read them all', async () => {
    let call = 0;
    registerProvider({
      id: 'brex',
      history: true,
      connect: async () => ({ displayName: 'Slow Bank' }),
      sync: async () => {
        call += 1;
        const at = (externalId: string, postedDate: string, amount: number) => ({ accountExternalId: 'chk', transaction: { externalId, postedDate, amount, description: externalId } });
        if (call === 1) return { accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 1_000_000 }], transactions: [at('recent', '2026-11-20', -100_000)], cursor: 's1' };
        if (call === 2) {
          return { accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 1_000_000 }], transactions: [at('older1', '2026-06-01', 200_000)], cursor: 's2', historyPending: true };
        }
        // the last of the history, and a new deposit made today alongside it
        return {
          accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 1_030_000 }],
          transactions: [at('older2', '2026-02-01', -50_000), at('new', '2026-12-10', 30_000)],
          cursor: 's3',
        };
      },
    });
    const { owner } = await newCompany('review_all');
    const { id } = await createConnection(owner, { provider: 'brex' });
    for (let i = 0; i < 3; i++) {
      await syncConnection(owner, id);
      expect((await balanceCheck(owner)).map((b) => b.difference)).toEqual([0]);
    }
    const [row] = await db.query<{ history_synced_at: string | null }>(`select history_synced_at from connections where id = $1`, [id]);
    expect(row!.history_synced_at).not.toBeNull();
    // nothing is categorized yet, so what is posted is the opening balance alone: what the account held before its
    // oldest line, 1,030,000 less the four lines (+30,000, -100,000, +200,000, -50,000). Without moving it on the
    // last history sync it would still be 900,000 and the books 50,000 apart from the bank.
    const check = (await balanceCheck(owner))[0]!;
    expect(check.ledger).toBe(950_000);
  });
});

describe('a transfer between own accounts whose sides arrive apart', () => {
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  type Row = { externalId: string; ago: number; amount: number; description: string; merchantName?: string };
  const load = (accountExternalId: string, name: string, rows: Row[]) => ({
    accounts: [{ externalId: accountExternalId, name, kind: 'checking' as const, balance: rows.reduce((s, r) => s + r.amount, 0) }],
    lines: rows.map(({ ago, ...t }) => ({ accountExternalId, transaction: { ...t, postedDate: day(ago) } })),
  });
  const sent: Row = { externalId: 'out', ago: 1, amount: -7_500_000, description: 'Send Money transaction initiated on Mercury', merchantName: 'Meow' };
  const landed: Row = { externalId: 'in', ago: 0, amount: 7_500_000, description: 'ACCRUE FINANCE - PAYMENT', merchantName: 'ACCRUE FINANCE' };

  /** Two banks: Mercury, which banks the company under its legal name, and Meow. */
  async function twoBanks(policy: 'auto_all' | 'review_all') {
    for (const [id, displayName] of [['mercury', 'Mercury (Accrue Finance Inc)'], ['meow', 'Meow']] as const) {
      registerProvider({
        id,
        connect: async () => ({ displayName }),
        sync: async () => ({ accounts: banks[id].accounts, transactions: banks[id].lines, cursor: 'c' }),
      });
    }
    const c = await newCompany(policy);
    const mercury = (await createConnection(c.owner, { provider: 'mercury' })).id;
    const meow = (await createConnection(c.owner, { provider: 'meow' })).id;
    const sync = async (id: 'mercury' | 'meow', rows: Row[]) => {
      banks[id] = id === 'mercury' ? load('m-chk', 'Mercury Checking ••3199', rows) : load('w-chk', 'Meow Business Checking', rows);
      await syncConnection(c.owner, id === 'mercury' ? mercury : meow, { model: guess });
    };
    return { ...c, sync };
  }
  const banks: Record<'mercury' | 'meow', { accounts: ProviderAccount[]; lines: Line[] }> = {
    mercury: { accounts: [], lines: [] },
    meow: { accounts: [], lines: [] },
  };
  /** A model that cannot tell: everything goes to Uncategorized. */
  const guess = {
    suggest: async (input: { accounts: { id: string; code: string }[]; transactions: { id: string; direction: string }[] }) =>
      input.transactions.map((t) => ({
        transactionId: t.id,
        accountId: input.accounts.find((a) => a.code === (t.direction === 'money in' ? '4990' : '6990'))!.id,
        confidence: 0.35,
        reason: 'a guess',
      })),
  };
  const merged = async (owner: Ctx) => {
    const [o, i] = [await byExternal(owner, 'out'), await byExternal(owner, 'in')];
    return !!o.entryId && o.entryId === i.entryId;
  };

  it('merges the second side with the first, already posted to a guess, whichever came first', async () => {
    for (const order of [['mercury', 'meow'], ['meow', 'mercury']] as const) {
      const { owner, acct, sync } = await twoBanks('auto_all');
      await sync(order[0], [order[0] === 'mercury' ? sent : landed]);
      expect((await byExternal(owner, order[0] === 'mercury' ? 'out' : 'in')).status).toBe('posted');
      await sync(order[1], [order[1] === 'mercury' ? sent : landed]);
      expect(await merged(owner)).toBe(true);
      expect(await credited(owner, acct('6990'))).toBe(0);
      expect(await credited(owner, acct('4990'))).toBe(0);
      expect((await balanceCheck(owner)).map((b) => b.difference)).toEqual([0, 0]);
    }
  });

  it('merges with a side that names nobody', async () => {
    const { owner, sync } = await twoBanks('auto_all');
    await sync('mercury', [sent]);
    await sync('meow', [{ ...landed, description: 'Incoming wire', merchantName: undefined }]);
    expect(await merged(owner)).toBe(true);
  });

  it('merges two sides already posted once a person puts one in Transfers in Transit', async () => {
    const { owner, acct, sync } = await twoBanks('auto_all');
    await sync('mercury', [sent]);
    await sync('meow', [{ ...landed, description: 'AWKN OPS 88', merchantName: undefined }]);
    await healAutomaticPostings(systemCtx(db, owner.companyId));
    expect(await merged(owner)).toBe(false);
    await recategorizeTransaction(owner, (await byExternal(owner, 'in')).id, { accountId: acct('1290') });
    expect(await companiesToHeal(db)).toContain(owner.companyId);
    expect((await healAutomaticPostings(systemCtx(db, owner.companyId))).corrected).toHaveLength(2);
    expect(await merged(owner)).toBe(true);
    for (const code of ['1290', '6990', '4990']) expect(await credited(owner, acct(code))).toBe(0);
    expect(await companiesToHeal(db)).not.toContain(owner.companyId);
  });

  it('leaves alone a customer who happens to pay the same amount, and what a person or a rule decided', async () => {
    const customer = await twoBanks('auto_all');
    await customer.sync('mercury', [sent]);
    // the customer's deposit names the company too, as who was paid
    await customer.sync('meow', [{ ...landed, description: 'GLOBEX; PAYMENT; ACCRUE FINANCE INC', merchantName: undefined }]);
    await healAutomaticPostings(systemCtx(db, customer.owner.companyId));
    expect(await merged(customer.owner)).toBe(false);

    const person = await twoBanks('auto_all');
    await person.sync('mercury', [sent]);
    await recategorizeTransaction(person.owner, (await byExternal(person.owner, 'out')).id, { accountId: person.acct('6600') });
    await person.sync('meow', [landed]);
    expect(await merged(person.owner)).toBe(false);
    expect((await byExternal(person.owner, 'out')).category.map((c) => c.accountId)).toEqual([person.acct('6600')]);

    const rule = await twoBanks('auto_all');
    await createRule(rule.owner, { name: 'Meow fees', conditions: { textContains: 'meow' }, actions: { accountId: rule.acct('6800') } });
    await rule.sync('mercury', [sent]);
    await rule.sync('meow', [landed]);
    expect(await merged(rule.owner)).toBe(false);
  });

  it('does not match again a pair someone took apart', async () => {
    const { owner, acct, sync } = await twoBanks('auto_all');
    await sync('mercury', [sent]);
    await sync('meow', [landed]);
    await reverseEntry(owner, (await byExternal(owner, 'out')).entryId!);
    await categorizeTransaction(owner, (await byExternal(owner, 'out')).id, { accountId: acct('6990') });
    await categorizeTransaction(owner, (await byExternal(owner, 'in')).id, { accountId: acct('4990') });
    await healAutomaticPostings(systemCtx(db, owner.companyId));
    expect(await merged(owner)).toBe(false);
  });

  it('only offers the match when everything is reviewed', async () => {
    const { owner, acct, sync } = await twoBanks('review_all');
    await sync('mercury', [sent]);
    const out = await byExternal(owner, 'out');
    await categorizeTransaction(owner, out.id, { accountId: acct('6990') });
    await sync('meow', [landed]);
    expect(await byExternal(owner, 'in')).toMatchObject({
      status: 'needs_review',
      suggestion: { method: 'transfer', counterpartTransactionId: out.id, rebooksCounterpart: true },
    });
    expect((await getTransaction(owner, out.id)).category.map((c) => c.accountId)).toEqual([acct('6990')]);
  });
});
