import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExaSiteFinder, siteMatchesName } from '../src/exa';
import { findVendorSites } from '../src/jobs';

let db: core.Db;
let companyId: string;
let owner: core.Ctx;

beforeAll(async () => {
  db = await core.connect({});
  await core.migrate(db);
  const user = await core.signUp(db, { email: 'vendors@example.test', name: 'Vi', password: 'correct-horse-battery' });
  companyId = (await core.createCompany(db, user.id, { name: 'Vendor Co', postingPolicy: 'review_all' })).id;
  owner = { ...core.systemCtx(db, companyId, 'Test'), actor: { kind: 'user', id: user.id, label: 'Owner', channel: 'web' } } as core.Ctx;
  core.registerProvider({
    id: 'meow',
    connect: async () => ({ displayName: 'Test Bank' }),
    sync: async () => ({
      accounts: [{ externalId: 'chk', name: 'Checking', kind: 'checking', balance: 0 }],
      transactions: [
        { externalId: 't1', postedDate: '2026-11-01', amount: -500, description: 'BLUE BOTTLE 1234', merchantName: 'Blue Bottle Coffee' },
        { externalId: 't2', postedDate: '2026-11-02', amount: -700, description: 'BLUE BOTTLE 1234', merchantName: 'Blue  Bottle COFFEE' },
        { externalId: 't3', postedDate: '2026-11-03', amount: -90000, description: 'GUSTO PAYROLL', merchantName: 'Gusto' },
        { externalId: 't4', postedDate: '2026-11-04', amount: -100, description: 'Online Transfer', merchantName: 'Online Transfer to SAV' },
        { externalId: 't5', postedDate: '2026-11-05', amount: -2500, description: 'ACME', merchantName: 'Acme Widgets' },
        { externalId: 't6', postedDate: '2026-11-06', amount: -2500, description: 'FLAKY', merchantName: 'Flaky Studios' },
      ].map((transaction) => ({ accountExternalId: 'chk', transaction })),
      cursor: 'c',
    }),
  });
  const { id } = await core.createConnection(owner, { provider: 'meow', credentials: { token: 'x' } });
  await core.syncConnection(owner, id);
});

afterAll(async () => {
  await db.close();
});

describe("vendors' websites", () => {
  it('takes a website only when it plausibly belongs to the name', () => {
    expect(siteMatchesName('pilot.com', 'PILOT.COM INC')).toBe(true);
    expect(siteMatchesName('bluebottlecoffee.com', 'SQ BLUE BOTTLE')).toBe(true);
    expect(siteMatchesName('acmewidgets.io', 'Acme Widgets LLC')).toBe(true);
    expect(siteMatchesName('starbucks.com', 'Blue Bottle Coffee')).toBe(false);
    expect(siteMatchesName('inc.com', 'Pilot Inc')).toBe(false);
  });

  it('asks Exa for the company and skips directories and strangers', async () => {
    const asked: unknown[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify({
          results: [{ url: 'https://www.linkedin.com/company/blue-bottle' }, { url: 'https://starbucks.com' }, { url: 'https://www.bluebottlecoffee.com/us' }],
        }),
      );
    }) as typeof fetch;
    const find = createExaSiteFinder('key', fetcher);
    expect(await find('SQ *BLUE BOTTLE 12345')).toBe('bluebottlecoffee.com');
    expect(asked[0]).toMatchObject({ category: 'company', query: 'SQ BLUE BOTTLE official website' });

    const down = createExaSiteFinder('key', (async () => new Response('', { status: 503 })) as typeof fetch);
    await expect(down('Blue Bottle')).rejects.toThrow('503');
  });

  it('searches each vendor once, keeps what Ducat already knows, and tries a failed search again', async () => {
    const searched: string[] = [];
    let flaky = true;
    const findVendorSite = async (name: string) => {
      searched.push(name);
      if (/blue\s+bottle/i.test(name)) return 'bluebottlecoffee.com';
      if (/flaky/i.test(name) && flaky) throw new Error('Exa returned 500');
      if (/flaky/i.test(name)) return 'flakystudios.com';
      return null;
    };

    const first = await findVendorSites({ db, findVendorSite, log: () => undefined }, { companyId });
    // Gusto is on the built-in list and a transfer is no business: neither is searched for; the two spellings are one
    expect(searched.filter((n) => !/blue/i.test(n)).sort()).toEqual(['Acme Widgets', 'Flaky Studios']);
    expect(searched.filter((n) => /blue/i.test(n))).toHaveLength(1);
    expect(searched).not.toContain('Gusto');
    expect(first).toMatchObject({ searched: 2, found: 1, failed: 1 });

    // the next pass asks only for the one that failed, and nothing after that
    searched.length = 0;
    flaky = false;
    await findVendorSites({ db, findVendorSite, log: () => undefined }, { companyId });
    expect(searched).toEqual(['Flaky Studios']);
    searched.length = 0;
    await findVendorSites({ db, findVendorSite, log: () => undefined }, { companyId });
    expect(searched).toEqual([]);

    const { transactions } = await core.listTransactions(owner, {});
    const logo = (merchant: string) => transactions.find((t) => t.merchantName === merchant)?.logo;
    expect(logo('Blue Bottle Coffee')).toEqual({ url: null, domain: 'bluebottlecoffee.com' });
    expect(logo('Blue  Bottle COFFEE')).toEqual({ url: null, domain: 'bluebottlecoffee.com' });
    expect(logo('Gusto')?.domain).toBe('gusto.com');
    expect(logo('Acme Widgets')).toBeNull();
    expect(logo('Flaky Studios')).toEqual({ url: null, domain: 'flakystudios.com' });
  });

  it("lists the company's vendors with their logos", async () => {
    await core.ensureContact(db, companyId, 'Blue Bottle Coffee');
    const vendors = await core.listVendors(owner);
    expect(vendors.find((v) => v.name === 'Blue Bottle Coffee')?.logo).toEqual({ url: null, domain: 'bluebottlecoffee.com' });
  });

  it('merges two names for one vendor without rewriting posted lines', async () => {
    const accounts = await core.listAccounts(owner);
    const expense = accounts.find((a) => a.type === 'expense')!;
    const cash = accounts.find((a) => a.type === 'asset')!;
    const pay = async (name: string, amount: number, date: string) => {
      const contactId = await core.ensureContact(db, companyId, name);
      await core.postEntry(owner, {
        date,
        memo: name,
        sourceType: 'manual',
        lines: [
          { accountId: expense.id, debit: amount, contactId },
          { accountId: cash.id, credit: amount },
        ],
      } as Parameters<typeof core.postEntry>[1]);
      return contactId;
    };
    const keepId = await pay('Render', 1000, '2026-11-10');
    const otherId = await pay('RENDER.COM', 2500, '2026-11-12');

    expect(await core.mergeVendors(owner, { keepId, mergeIds: [otherId] })).toEqual({ merged: 1 });

    const vendors = await core.listVendors(owner);
    expect(vendors.some((v) => v.name === 'RENDER.COM')).toBe(false);
    expect(vendors.find((v) => v.id === keepId)).toMatchObject({ name: 'Render', entryCount: 2, spent: 3500, lastDate: '2026-11-12' });
    // the old name now finds the vendor kept, and its entries read under the kept name
    expect(await core.ensureContact(db, companyId, 'render.com')).toBe(keepId);
    const { entries } = await core.searchEntries(owner, { contactId: keepId });
    expect(entries).toHaveLength(2);
    expect(entries.flatMap((e) => e.lines.map((l) => l.contactName)).filter(Boolean)).toEqual(['Render', 'Render']);
    const spend = await core.spendByVendor(owner, { from: '2026-11-01', to: '2026-11-30' });
    expect(spend.find((v) => v.contactId === keepId)).toMatchObject({ name: 'Render', total: 3500, count: 2 });
    expect((await core.listContacts(owner)).some((c) => c.name === 'RENDER.COM')).toBe(false);

    // merging the kept vendor onward takes the earlier one with it
    const thirdId = await pay('Render Services Inc', 400, '2026-11-13');
    await core.mergeVendors(owner, { keepId: thirdId, mergeIds: [keepId] });
    expect(await core.ensureContact(db, companyId, 'RENDER.COM')).toBe(thirdId);
    expect((await core.listVendors(owner)).find((v) => v.id === thirdId)).toMatchObject({ entryCount: 3, spent: 3900 });
    await expect(core.mergeVendors(owner, { keepId: thirdId, mergeIds: [otherId] })).rejects.toThrow(/already merged/);
  });
});
