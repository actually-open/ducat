import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@florin/core';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { mcpRouter } from '../src/mcp';

const local = fetch;
let db: core.Db;
let server: Server;
let origin: string;
let ctx: core.Ctx;
let base: string;
let cookie: string;
let bank: string;
let mapping: core.QbMapping;
let posts: [string, string, unknown[] | undefined][];
const csv = `Date,Transaction Type,Account,Name,Category,Amount,Transaction ID,Memo
11/03/2026,Expense,Operating,Figma,Software,-450,201,
11/04/2026,Expense,Operating,Slack,Software,-875,202,Team seats
11/09/2026,Expense,Operating,Harbor Supply,Supplies,-180,203,
11/09/2026,Expense,Operating,Harbor Supply,Software,-60,203,
11/12/2026,Expense,Operating,Blue Bottle,Meals,-18.50,204,
11/18/2026,Expense,Operating,Metro Hardware,Supplies,-125,205,`;

async function call(path: string, body?: unknown, method = body ? 'POST' : 'GET') {
  const response = await local(origin + path, {
    method, redirect: 'manual', headers: { 'Content-Type': 'application/json', cookie: cookie ?? '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => null) as any;
  return { status: response.status, headers: response.headers, json };
}

let signupPosts: unknown[][] = [];

beforeEach(async () => {
  cookie = '';
  posts = [];
  db = await core.connect({});
  await core.migrate(db);
  const deps: Deps = {
    db, webUrl: 'http://web.test', apiUrl: 'http://api.test', production: false, model: null, ask: null,
    messaging: { configured: false, lineNumber: null, assign: async () => null },
    quickBooks: { clientId: 'fixture-id', secret: 'fixture-secret', environment: 'sandbox' },
    slack: { bot: { post: async (channel, text, blocks) => { posts.push([channel, text, blocks]); } }, migrations: 'logs-migrations', users: 'logs-users' },
  };
  const app = createApp(deps, { root: [mcpRouter(deps)] });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const user = await call('/api/auth/signup', {
    companyName: 'Northwind', email: 'imports@example.test', password: 'testing-long-password', name: 'Owner',
  });
  cookie = user.headers.get('set-cookie')!.split(';')[0]!;
  const companyId = user.json.companies[0].id;
  base = '/api/c/' + companyId + '/quickbooks';
  signupPosts = posts.filter(([channel]) => channel === 'logs-users');
  posts = [];
  ctx = { ...core.systemCtx(db, companyId), actor: { kind: 'user', label: 'Owner', channel: 'web', id: user.json.user.id }, userId: user.json.user.id };
  const [connection] = await db.query<{ id: string }>(
    "insert into connections(company_id,provider,display_name) values ($1,'csv','Fixture') returning id", [companyId],
  );
  bank = await core.ensureSourceAccount(db, companyId, connection!.id, { name: 'Checking', externalId: 'checking', kind: 'checking' });
  const accounts = await core.listAccounts(ctx);
  const account = (code: string) => accounts.find(a => a.code === code)!.id;
  mapping = {
    bank: 'Operating', sourceAccountId: bank, tracking: [],
    categories: [{ name: 'Software', id: account('6200') }, { name: 'Supplies', id: account('6510') }, { name: 'Meals', id: account('6410') }],
  };
  const rows = await core.ingestTransactions(ctx, bank, [
    ['03','Figma',-45000], ['04','Slack',-87500], ['09','Harbor Supply',-24000], ['12','Blue Bottle',-1850], ['12','Blue Bottle',-1850],
  ].map(([day,name,amount],i) => ({
    externalId: 'line-' + i, postedDate: '2026-11-' + day, description: String(name), merchantName: String(name), amount: Number(amount),
  })));
  await core.postCategorization(ctx, rows.created[0]!, { accountId: account('6200') });
  await core.postCategorization(ctx, rows.created[1]!, { accountId: account('6300'), memo: 'Local memo', tags: ['retained'] });
}, 30000);

afterEach(async () => {
  server?.close();
  await db?.close();
});

async function scan(text = csv) {
  const upload = await call(base + '/runs', { label: 'test.csv', csv: text });
  expect(upload.status, JSON.stringify(upload.json?.error)).toBe(201);
  const path = base + '/runs/' + upload.json.id;
  const preview = await call(path + '/preview', mapping);
  expect(preview.status, JSON.stringify(preview.json?.error)).toBe(200);
  const review: core.QbReview = preview.json;
  const decisions: core.QbDecision[] = review.rows.slice(0,3).map(({ row, candidates }) => ({
    key: row.key, transactionId: candidates[0]!.id, action: 'apply', useMemo: false, usePayee: false, revision: candidates[0]!.revision,
  }));
  return { path, review, body: { batch: crypto.randomUUID(), decisions, mapping } };
}

describe('QuickBooks transaction updates', () => {
  it('takes a done-for-you request, lets the team in and tells #logs-migrations', async () => {
    expect((await call(base)).json.help).toBeNull();
    const asked = await call(base + '/help', { note: 'Bring over 2025 and 2026 <please>' });
    expect(asked.status, JSON.stringify(asked.json)).toBe(201);
    expect((await call(base)).json.help).toMatchObject({ id: asked.json.id, note: 'Bring over 2025 and 2026 <please>' });
    const [company] = await db.query<{ support_access: boolean }>('select support_access from companies where id = $1', [ctx.companyId]);
    expect(company!.support_access).toBe(true);
    expect(posts).toHaveLength(1);
    const [channel, text, blocks] = posts[0]!;
    expect(channel).toBe('logs-migrations');
    expect(text).toBe('QuickBooks migration requested by Northwind');
    const shown = JSON.stringify(blocks);
    expect(shown).toContain('Owner (imports@example.test)');
    expect(shown).toContain('Not connected yet');
    expect(shown).toContain('Turned on by this request');
    expect(shown).toContain('&lt;please&gt;');
    expect(shown).toContain(`http://web.test/c/${ctx.companyId}`);
    // a second ask is kept too, and says the team was already let in
    await call(base + '/help', {});
    expect(JSON.stringify(posts[1]![2])).toContain('Already on');
  });


  it('detects ambiguous, missing and human matches, corrects and splits without duplicating the feed, retries and undoes', async () => {
    const { path, review, body } = await scan();
    expect(review.rows).toHaveLength(5);
    expect(review.rows[1]!.candidates[0]!.suggested).toBe(false);
    expect(review.rows[3]!.candidates).toHaveLength(2);
    expect(review.rows[3]!.candidates.every(t => !t.suggested)).toBe(true);
    expect(review.rows[4]!.candidates).toHaveLength(0);
    const result = await call(path + '/apply', body);
    expect(result.status, JSON.stringify(result.json?.error)).toBe(200);
    expect(result.json.receipt.changes.map((c: any) => c.posted)).toEqual([false,true,true]);
    expect(result.json.receipt.changes[1].reversalId).toBeTruthy();
    const entry = await core.getEntry(ctx, result.json.receipt.changes[1].entryId);
    expect(entry.lines[1]!.tags).toEqual(['retained']);
    expect(entry.memo).toBe('Local memo');
    const split = await core.getEntry(ctx, result.json.receipt.changes[2].entryId);
    expect(split.lines.map(l => l.debit)).toEqual([0,18000,6000]);
    const batch = base + '/runs/' + body.batch;
    expect((await call(path + '/apply', body)).json.id).toBe(body.batch);
    expect((await call(path + '/apply', { ...body, batch: crypto.randomUUID() })).status).toBe(409);
    expect((await core.searchEntries(ctx)).total).toBe(5);
    expect((await db.query('select id from source_transactions where company_id=$1',[ctx.companyId]))).toHaveLength(5);
    const again = await scan();
    expect(again.review.rows.slice(0,3).every(r => r.candidates[0]?.blocked === 'Already reviewed')).toBe(true);
    expect((await call(again.path + '/apply', again.body)).status).toBe(409);
    const undo = await call(batch + '/undo', { confirm: true });
    expect(undo.status, JSON.stringify(undo.json?.error)).toBe(200);
    expect((await call(batch + '/undo', { confirm: true })).status).toBe(200);
    expect((await core.searchEntries(ctx)).total).toBe(8);
    expect((await core.getTransaction(ctx, body.decisions[1]!.transactionId)).category[0]!.accountCode).toBe('6300');
    expect((await core.getTransaction(ctx, body.decisions[2]!.transactionId)).status).toBe('needs_review');
  });

  it('defers unmapped categories, shows the approved payee, preserves bank data and restores the prior entry on undo', async () => {
    const { path } = await scan(csv.replace('Slack,Software', 'Slack Technologies,Software'));
    const partial = { ...mapping, categories: mapping.categories.slice(0,1) };
    const review = (await call(path + '/preview', partial)).json as core.QbReview;
    expect(review.rows[2]!.issue).toContain('Missing category');
    const { row, candidates } = review.rows[1]!;
    const transactionId = candidates[0]!.id;
    const decision = { key: row.key, transactionId, action: 'apply', usePayee: true, useMemo: true, revision: candidates[0]!.revision };
    const result = await call(path + '/apply', { mapping: partial, batch: crypto.randomUUID(), decisions: [decision] });
    expect(result.status, JSON.stringify(result.json?.error)).toBe(200);
    expect(result.json.source.rows).toHaveLength(1);
    const found = await core.listTransactions(ctx, { text: 'Technologies' });
    expect(found.total).toBe(1);
    expect(found.transactions[0]).toMatchObject({
      id: transactionId, quickBooksPayee: 'Slack Technologies', merchantName: 'Slack', description: 'Slack', amount: -87500,
    });
    const entry = await core.getEntry(ctx, found.transactions[0]!.entryId!);
    expect(entry.memo).toBe('Team seats');
    expect(entry.lines[1]!.tags).toEqual(['retained']);
    expect((await call(base + '/runs/' + result.json.id + '/undo', { confirm: true })).status).toBe(200);
    const restored = await core.getTransaction(ctx, transactionId);
    expect(restored.quickBooksPayee).toBeNull();
    expect((await core.getEntry(ctx, restored.entryId!)).memo).toBe('Local memo');
  });

  it('rejects other companies, viewers, fabricated selections, and a stale approval atomically', async () => {
    const { path, body } = await scan();
    const id = path.split('/').pop()!;
    await expect(core.quickBooksRun({ ...ctx, role: 'viewer' }, id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(core.quickBooksRun({ ...ctx, companyId: crypto.randomUUID() }, id)).rejects.toMatchObject({ code: 'not_found' });
    const forged = structuredClone(body);
    forged.decisions[2]!.key = 'invalid';
    expect((await call(path + '/apply', forged)).status).toBe(409);
    expect((await db.query('select * from quickbooks_links'))).toHaveLength(0);
    await core.postCategorization(ctx, body.decisions[2]!.transactionId, { accountId: mapping.categories[0]!.id });
    expect((await call(path + '/apply', body)).status).toBe(409);
    expect((await core.getTransaction(ctx, body.decisions[1]!.transactionId)).category[0]!.accountCode).toBe('6300');
  });

  it('stops an entire undo at a signed statement and excludes closed months from subsequent updates', async () => {
    const { path, body } = await scan();
    const applied = await call(path + '/apply', body);
    expect(applied.status).toBe(200);
    const id = body.decisions[1]!.transactionId;
    const txn = await core.getTransaction(ctx, id);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-02T00:00:00Z') });
    try {
      await core.saveReconciliation(ctx, {
        accountId: txn.ledgerAccountId, statementDate: '2026-11-04', statementBalance: -132500,
      });
    } finally {
      vi.useRealTimers();
    }
    expect((await call(base + '/runs/' + body.batch + '/undo', { confirm: true })).status).toBe(409);
    expect((await core.getTransaction(ctx, id)).entryId).toBe(txn.entryId);
    expect(await db.query('select * from quickbooks_links')).toHaveLength(3);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-02T00:00:00Z') });
    try {
      await core.closeThrough(ctx, '2026-11');
    } finally {
      vi.useRealTimers();
    }
    const closed = await scan(csv.replace('Team seats', 'Changed upstream'));
    expect(closed.review.rows[1]!.candidates[0]!.blocked).toBe('Closed period');
    expect((await call(closed.path + '/apply', { ...closed.body, decisions: [closed.body.decisions[1]] })).status).toBe(409);
  });

  it('brings in years of two accounts from one scan, batch by batch, and lists them as one import', async () => {
    const [connection] = await db.query<{ id: string }>('select id from connections where company_id=$1', [ctx.companyId]);
    const card = await core.ensureSourceAccount(db, ctx.companyId, connection!.id, { name: 'Card', externalId: 'card', kind: 'credit_card' });
    const day = (i: number) => core.addDays('2022-02-01', i * 7);
    const lines: string[] = [];
    for (const [name, id] of [['Operating', bank], ['Card', card]] as const) {
      await core.ingestTransactions(ctx, id, Array.from({ length: 120 }, (_, i) => ({
        externalId: `old-${i}`, postedDate: day(i), description: 'Vendor ' + i, merchantName: 'Vendor ' + i, amount: -(1000 + i),
      })));
      for (let i = 0; i < 120; i++) lines.push(`${day(i)},Expense,${name},Vendor ${i},Software,-${((1000 + i) / 100).toFixed(2)},${name}${i},`);
    }
    const upload = await call(base + '/runs', { label: 'years.csv', csv: 'Date,Transaction Type,Account,Name,Category,Amount,Transaction ID,Memo\n' + lines.join('\n') });
    expect(upload.status, JSON.stringify(upload.json?.error)).toBe(201);
    const path = base + '/runs/' + upload.json.id;
    // told apart by their payments alone when the names say nothing
    await db.query('update source_transactions set amount = amount - 5000 where source_account_id = $1 and external_id like $2', [card, 'old-%']);
    const other = await call(base + '/runs', { label: 'x.csv', csv: 'Date,Transaction Type,Account,Name,Category,Amount,Transaction ID,Memo\n' +
      lines.slice(0, 120).map(l => l.replace('Operating,', 'Bank A,')).join('\n') + '\n' + lines.slice(120).map(l => l.replace('Card,', 'Bank B,').replace(/-(\d+)(\.\d\d)/, (_m, n, c) => `-${Number(n) + 50}${c}`)).join('\n') });
    expect((await call(`${base}/runs/${other.json.id}/suggest`, { categories: ['Software'] })).json).toEqual({
      banks: [{ name: 'Bank A', sourceAccountId: bank, matched: 120, checked: 120 }, { name: 'Bank B', sourceAccountId: card, matched: 120, checked: 120 }],
      categories: [], asked: false, failed: false,
    });
    await db.query('update source_transactions set amount = amount + 5000 where source_account_id = $1 and external_id like $2', [card, 'old-%']);
    const applied: string[] = [];
    for (const [name, id] of [['Operating', bank], ['Card', card]] as const) {
      const choice = { ...mapping, bank: name, sourceAccountId: id };
      const review = (await call(path + '/preview', choice)).json as core.QbReview;
      expect(review.rows).toHaveLength(120);
      expect(review.rows.every(r => r.candidates[0]!.suggested)).toBe(true);
      const decisions = review.rows.map(({ row, candidates }) => ({
        key: row.key, transactionId: candidates[0]!.id, action: 'apply', useMemo: false, usePayee: false, revision: candidates[0]!.revision,
      }));
      // approved once, applied in two batches: the first does not make the second stale
      for (const part of [decisions.slice(0, 100), decisions.slice(100)]) {
        const batch = crypto.randomUUID();
        const result = await call(path + '/apply', { batch, mapping: choice, decisions: part });
        expect(result.status, JSON.stringify(result.json?.error)).toBe(200);
        applied.push(batch);
      }
    }
    expect((await db.query('select 1 from quickbooks_links'))).toHaveLength(240);
    const status = (await call(base)).json as core.QbStatus;
    expect(status.runs.filter(r => r.applied)).toMatchObject([{ id: upload.json.id, batches: applied, matches: 240, undone: false }]);
    expect(status.mappings.map(m => m.bank).sort()).toEqual(['Card', 'Operating']);
    for (const batch of [...applied].reverse()) {
      const undone = await call(`${base}/runs/${batch}/undo`, { confirm: true });
      expect(undone.status, JSON.stringify(undone.json?.error)).toBe(200);
      if (batch === applied[3]) {
        expect(((await call(base)).json as core.QbStatus).runs.filter(r => r.applied).map(r => [r.undone, r.matches]).sort()).toEqual([[false, 220], [true, 20]]);
      }
    }
    expect((await db.query('select 1 from quickbooks_links'))).toHaveLength(0);
  }, 60000);

  it('matches deposits into a treasury account kept as a current asset, and not ones into undeposited funds', async () => {
    const [connection] = await db.query<{ id: string }>('select id from connections where company_id=$1', [ctx.companyId]);
    const treasury = await core.ensureSourceAccount(db, ctx.companyId, connection!.id, { name: 'Mercury Treasury', externalId: 'treasury', kind: 'other' });
    const months = ['07', '08', '09', '10'];
    await core.ingestTransactions(ctx, treasury, months.map((m, i) => ({
      externalId: 'div-' + m, postedDate: `2026-${m}-01`, description: 'Dividend posted', merchantName: null, amount: 164849 + i,
    })));
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const query = new URL(String(url)).searchParams.get('query') ?? '';
      if (query.includes('FROM Account')) return Response.json({ QueryResponse: { Account: [
        { Id: '1', FullyQualifiedName: 'Treasury bills', AccountType: 'Other Current Asset', AccountSubType: 'OtherCurrentAssets' },
        { Id: '2', FullyQualifiedName: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds' },
        { Id: '3', FullyQualifiedName: 'Dividends', AccountType: 'Other Income' },
      ] } });
      if (query.includes('FROM Deposit')) return Response.json({ QueryResponse: { Deposit: [...months, '11'].map((m, i) => ({
        Id: 'd' + m, DepositToAccountRef: { value: m === '11' ? '2' : '1' }, TxnDate: `2026-${m}-01`, TotalAmt: (164849 + i) / 100,
        Line: [{ Amount: (164849 + i) / 100, DetailType: 'DepositLineDetail', DepositLineDetail: { AccountRef: { value: '3' } } }],
      })) } });
      return Response.json({ QueryResponse: {} });
    });
    try {
      const [linked] = await db.query<{ id: string }>(
        `insert into quickbooks_connections (company_id, realm, environment, name, credentials) values ($1, '1', 'sandbox', 'Books', $2) returning id`,
        [ctx.companyId, core.encryptCredentials({ access: 'a', refresh: 'r', expires: String(Date.now() + 3_600_000) })]);
      const scan = await call(base + '/runs', { from: '2026-01-01', to: '2026-12-01', connectionId: linked!.id });
      expect(scan.status, JSON.stringify(scan.json?.error)).toBe(201);
      expect(scan.json.source.rows).toHaveLength(4);
      expect(scan.json.source.warnings).toHaveLength(1);
      const path = base + '/runs/' + scan.json.id;
      expect((await call(path + '/suggest', { categories: [] })).json.banks).toEqual([{ name: 'Treasury bills', sourceAccountId: treasury, matched: 4, checked: 4 }]);
      const interest = (await core.listAccounts(ctx)).find(a => a.code === '7000')!.id;
      const choice = { bank: 'Treasury bills', sourceAccountId: treasury, tracking: [], categories: [{ name: 'Dividends', id: interest }] };
      const review = (await call(path + '/preview', choice)).json as core.QbReview;
      const { row, candidates } = review.rows[0]!;
      expect(candidates[0]).toMatchObject({ sole: true });
      const result = await call(path + '/apply', { batch: crypto.randomUUID(), mapping: choice, decisions: [
        { key: row.key, transactionId: candidates[0]!.id, action: 'apply', useMemo: false, usePayee: false, revision: candidates[0]!.revision },
      ] });
      expect(result.status, JSON.stringify(result.json?.error)).toBe(200);
      const entry = await core.getEntry(ctx, result.json.receipt.changes[0].entryId);
      expect(entry.lines.map(l => [l.accountCode === '7000', l.debit, l.credit])).toEqual([[false, 164849, 0], [true, 0, 164849]]);
    } finally {
      remote.mockRestore();
    }
  });

  it('runs an import over MCP: holds back payroll, keeps chosen accounts, applies only what was previewed, resumes and undoes', async () => {
    const accounts = await core.listAccounts(ctx);
    const account = (code: string) => accounts.find(a => a.code === code)!.id;
    const [hosting] = (await core.ingestTransactions(ctx, bank, [
      { externalId: 'aws', postedDate: '2026-11-05', description: 'AWS', merchantName: 'AWS', amount: -100000 },
    ])).created;
    const [wages, plan] = (await core.ingestTransactions(ctx, bank, [
      { externalId: 'gusto', postedDate: '2026-11-06', description: 'Gusto', merchantName: 'Gusto', amount: -500000 },
      { externalId: 'annual', postedDate: '2026-11-07', description: 'Annual Plan', merchantName: 'Annual Plan', amount: -120000 },
    ])).created;
    const system = core.systemCtx(db, ctx.companyId);
    await core.postCategorization(system, hosting!, { accountId: account('5100') });
    await core.postCategorization(system, wages!, { accountId: account('6000') });
    await core.postCategorization(system, plan!, { accountId: account('6200') });
    const text = csv.replace(/Expense,Operating,Blue Bottle.*\n/, 'Expense,Operating,Blue Bottle,Meals,-18.50,204,\n') +
      '\n11/05/2026,Expense,Operating,AWS,Cost of goods sold,-1000,206,\n11/06/2026,Expense,Operating,Gusto,Payroll Liability,-5000,207,\n11/07/2026,Expense,Operating,Annual Plan,Prepaid Expenses,-1200,208,';
    const run = (await call(base + '/runs', { label: 'mcp.csv', csv: text })).json.id as string;

    const token = async (scopes: core.Scope[]) => {
      const made = await call(`/api/c/${ctx.companyId}/tokens`, { name: 'Claude', scopes });
      expect(made.status, JSON.stringify(made.json?.error)).toBe(201);
      return made.json.token as string;
    };
    const rpc = async (bearer: string, method: string, params: unknown) => {
      const response = await local(origin + '/mcp', {
        method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + bearer },
      });
      return (await response.json() as any).result;
    };
    const readOnly = await token(['ledger:read', 'ledger:propose']);
    expect((await rpc(readOnly, 'tools/list', {})).tools.some((t: any) => t.name.startsWith('quickbooks_'))).toBe(false);
    const bearer = await token(['ledger:read', 'ledger:propose', 'ledger:post']);
    const use = async (name: string, args: object = {}) => {
      const result = await rpc(bearer, 'tools/call', { name, arguments: args });
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
    };

    // a text message has the same scopes and still cannot import
    const agent = { ...ctx, actor: { kind: 'agent' as const, label: 'Texts', channel: 'imessage' as const } };
    await expect(core.quickBooksRun(agent, run)).rejects.toMatchObject({ code: 'forbidden' });

    expect((await use('quickbooks_status')).runs).toMatchObject([{ run_id: run, status: 'open scan' }]);
    expect((await use('quickbooks_preview', { run_id: run })).error).toContain('quickbooks_map');
    const draft = await use('quickbooks_map', { run_id: run });
    expect(draft.banks).toMatchObject([{ name: 'Operating', source_account_id: bank, by: 'payments' }]);
    expect(draft.categories.find((c: any) => c.name === 'Prepaid Expenses')).toMatchObject({ account_id: account('1200'), by: 'name' });
    expect((await use('quickbooks_map', { run_id: run, categories: [{ name: 'Nope', account_id: null }] })).error).toContain('Nope');
    await use('quickbooks_map', { run_id: run, categories: [
      { name: 'Software', account_id: account('6200') }, { name: 'Supplies', account_id: account('6510') },
      { name: 'Meals', account_id: account('6410') }, { name: 'Payroll Liability', account_id: account('2200') },
    ] });

    const first = await use('quickbooks_preview', { run_id: run });
    expect(first.held_back.map((h: any) => [h.reason.includes('Payroll Liabilities') || h.reason.includes('Prepaid Expenses'), h.amount]))
      .toEqual([[true, '-5000.00'], [true, '-1200.00']]);
    expect(first.account_changes.map((a: any) => a.account)).not.toContain('Payroll Liabilities');
    expect(first.largest_moves).toContainEqual({ from: 'Hosting and Infrastructure', to: 'Cost of Goods Sold', payments: 1, amount: '-1000.00' });
    const second = await use('quickbooks_preview', { run_id: run, keep_account_ids: [account('5100')] });
    expect(second.links_without_changes).toBe(first.links_without_changes + 1);
    expect(second.updates).toBe(first.updates - 1);
    expect((await use('quickbooks_apply', { run_id: run, approval: first.approval })).error).toContain('latest preview');

    const applied = await use('quickbooks_apply', { run_id: run, approval: second.approval });
    expect(applied).toMatchObject({ applied: second.updates + second.links_without_changes, remaining: 0, stopped: null });
    expect(await use('quickbooks_apply', { run_id: run, approval: second.approval })).toMatchObject({ applied: 0, remaining: 0 });
    const code = async (id: string) => (await core.getTransaction(ctx, id)).category[0]!.accountCode;
    expect([await code(hosting!), await code(wages!), await code(plan!)]).toEqual(['5100', '6000', '6200']);
    expect((await use('quickbooks_preview', { run_id: run })).payments.already_imported).toBe(applied.applied);

    // the history takes the whole import back in one go, and puts it back just as well
    const links = () => db.query('select source_key, transaction_id, run_id, fingerprint from quickbooks_links order by source_key');
    const trial = () => db.query(`select account_id, sum(debit - credit) as net from entry_lines where company_id = $1 group by 1 having sum(debit - credit) <> 0 order by 1`, [ctx.companyId]);
    const imported = { links: await links(), trial: await trial() };
    const step = async (kind: string) => (await use('book_history')).changes.find((c: any) => c.kind === kind);
    const back = await use('preview_restore', { restore_to: (await step('import')).restore_to });
    expect(back).toMatchObject({ nothing_to_change: false, bank_change: '240.00', back_to_review: 1, closed_months_in_the_way: [] });
    expect((await use('restore_books', { restore_to: back.restore_to, approval: 'made-up' })).error).toContain('preview');
    expect(await use('restore_books', { restore_to: back.restore_to, approval: back.approval })).toMatchObject({ restored: true });
    expect(await links()).toEqual([]);
    expect((await use('quickbooks_status')).runs.some((r: any) => r.status === 'undone')).toBe(true);
    const again = await use('preview_restore', { restore_to: (await step('restore')).restore_to });
    await use('restore_books', { restore_to: again.restore_to, approval: again.approval });
    expect({ links: await links(), trial: await trial() }).toEqual(imported);
    await use('restore_books', { restore_to: back.restore_to, approval: (await use('preview_restore', { restore_to: back.restore_to })).approval });

    // undoing only the import, from before versions were kept: its links go with it, and come back when it is redone
    const rerun = (await call(base + '/runs', { label: 'again.csv', csv: text })).json.id as string;
    await use('quickbooks_map', { run_id: rerun });
    await use('quickbooks_map', { run_id: rerun, categories: [
      { name: 'Software', account_id: account('6200') }, { name: 'Supplies', account_id: account('6510') },
      { name: 'Meals', account_id: account('6410') }, { name: 'Payroll Liability', account_id: account('2200') },
    ] });
    const plan2 = await use('quickbooks_preview', { run_id: rerun, keep_account_ids: [account('5100')] });
    const trialBefore = await trial();
    const second2 = await use('quickbooks_apply', { run_id: rerun, approval: plan2.approval });
    const done2 = { links: await links(), trial: await trial() };
    expect(done2.links).toHaveLength(second2.applied);
    await db.query(`delete from book_versions where company_id = $1`, [ctx.companyId]);
    // as the migration leaves it: only how things are now
    await db.query(`insert into book_versions (company_id, kind, object_id, state) select company_id, 'transaction', id, jsonb_build_object('status', status, 'entry_id', entry_id) from source_transactions`);
    await db.query(`insert into book_versions (company_id, kind, object_id, state) select company_id, 'link', transaction_id, to_jsonb(q) from quickbooks_links q`);
    await db.query(`insert into book_versions (company_id, kind, object_id, state) select company_id, 'import', id, jsonb_build_object('undone', undone_at is not null) from quickbooks_runs where applied_at is not null`);
    const change = (await step('import')).change_id;
    const view = await use('preview_undo', { change_id: change });
    expect(view).toMatchObject({ skipped: [], bank_change: '240.00' });
    expect(view.parts).toHaveLength(view.changes_undone);
    expect((await use('undo_change', { change_id: change, approval: 'made-up' })).error).toContain('preview');
    expect(await use('undo_change', { change_id: change, approval: view.approval })).toMatchObject({ undone: true });
    expect({ links: await links(), trial: await trial() }).toEqual({ links: [], trial: trialBefore });
    const redo = (await step('undo')).change_id;
    await use('undo_change', { change_id: redo, approval: (await use('preview_undo', { change_id: redo })).approval });
    expect({ links: (await links()).length, trial: await trial() }).toEqual({ links: done2.links.length, trial: done2.trial });
    const last = (await call(`/api/c/${ctx.companyId}/history`)).json.items[0] as core.HistoryItem;
    expect(last.title).toBe('Redid: QuickBooks import');
    const web = `/api/c/${ctx.companyId}/history/changes/${last.key}`;
    const one = (await call(web)).json[0] as core.HistoryChange;
    const alone = (await call(web + '/preview', { only: [one.id] })).json as core.UndoPreview;
    expect(alone).toMatchObject({ changes: 1, skipped: [] });
    expect((await call(web + '/undo', { only: [one.id], revision: alone.revision })).status).toBe(200);
    expect((await links()).length).toBe(done2.links.length - 1);

    // the same over the web API, and a change set proposed across posted transactions
    const api = `/api/c/${ctx.companyId}`;
    expect((await call(api + '/history/save-points', { name: 'Clean' })).status).toBe(201);
    const history = (await call(api + '/history')).json as core.BookHistory;
    expect(history.items[0]).toMatchObject({ kind: 'save_point', title: 'Clean' });
    const same = (await call(`${api}/history/restore?point=${encodeURIComponent(history.items[0]!.point!)}`)).json as core.RestorePreview;
    expect(same.nothing).toBe(true);
    const bulk = await call(api + '/change-sets/bulk', { changeSet: 'aws', filter: { text: 'AWS' }, change: { accountId: account('6200') } });
    expect(bulk.json, JSON.stringify(bulk.json)).toMatchObject({ proposed: 1 });
    expect((await call(api + '/change-sets/impact?changeSet=aws')).json).toMatchObject({ open: 1, netIncomeChange: 0 });
    expect(await use('preview_change_set', { change_set: 'aws' })).toMatchObject({ open_proposals: 1, net_income_change: '0.00' });
    expect((await call(api + '/change-sets/reject', { changeSet: 'aws' })).json).toEqual({ rejected: 1 });
  }, 60000);

  it('goes on where a long import stopped, without applying a batch twice', async () => {
    await core.ingestTransactions(ctx, bank, Array.from({ length: 150 }, (_, i) => ({
      externalId: 'long-' + i, postedDate: core.addDays('2022-02-01', i * 7), description: 'Vendor ' + i, merchantName: 'Vendor ' + i, amount: -(1000 + i),
    })));
    const text = 'Date,Transaction Type,Account,Name,Category,Amount,Transaction ID,Memo\n' + Array.from({ length: 150 }, (_, i) =>
      `${core.addDays('2022-02-01', i * 7)},Expense,Operating,Vendor ${i},Office Supplies and Equipment,-${((1000 + i) / 100).toFixed(2)},L${i},`).join('\n');
    const run = (await call(base + '/runs', { label: 'long.csv', csv: text })).json.id as string;
    await core.mapQuickBooks(ctx, run, {}, null);
    const { approval, updates } = await core.planQuickBooks(ctx, run, {});
    expect(updates).toBe(150);
    const apply = (c: core.Ctx, id: string, b: core.QbBatch) => core.applyQuickBooks(c, id, b.batch, b.mapping, b.decisions);
    expect(await core.applyQuickBooksPlan(ctx, run, approval!, apply, 0)).toEqual({ applied: 100, remaining: 50, stopped: null });
    expect(await core.applyQuickBooksPlan(ctx, run, approval!, apply, 0)).toEqual({ applied: 50, remaining: 0, stopped: null });
    expect(await db.query('select 1 from quickbooks_links')).toHaveLength(150);
    expect(await core.undoQuickBooksScan(ctx, run, 0)).toMatchObject({ undone: 50, remaining: 100 });
    expect(await core.undoQuickBooksScan(ctx, run, 0)).toMatchObject({ undone: 100, remaining: 0 });
  }, 60000);

  it('reads section headings and exact cents and rejects invalid split rows', () => {
    const rows = core.quickBooksExport('General Ledger\n,Date,Split,Debit,Credit\nChecking\n,11/03/2026,Meals,,18.50\nTotal for Checking,,,18.50', 'GL');
    expect(rows.rows[0]).toMatchObject({ bank: 'Checking', amount: -1850, date: '2026-11-03' });
    expect(() => core.quickBooksExport(csv.replace('-180','-180.001'), 'bad')).toThrow(/row 4/);
    expect(() => core.quickBooksExport(csv.replace('11/03','11/31'), 'bad')).toThrow(/row 2/);
  });

  it('binds OAuth state to a session once, reads a sandbox company, rechecks upstream changes and disconnects', async () => {
    let version = '1';
    const remote = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const address = new URL(String(url));
      const query = address.searchParams.get('query') ?? '';
      if (address.hostname === 'oauth.platform.intuit.com') return Response.json({ access_token: 'private-value', refresh_token: 'private-refresh', expires_in: 3600 });
      if (address.hostname === 'developer.api.intuit.com') return Response.json({});
      expect(address.hostname).toBe('sandbox-quickbooks.api.intuit.com');
      expect(init?.method ?? 'GET').toBe('GET');
      if (address.pathname.includes('/companyinfo/')) return Response.json({ CompanyInfo: { CompanyName: 'Sandbox', Country: 'US' } });
      if (address.pathname.includes('/preferences')) return Response.json({ Preferences: { CurrencyPrefs: { HomeCurrency: { value: 'USD' } } } });
      if (query.includes('FROM Account')) return Response.json({ QueryResponse: { Account: [
        { Id: '1', FullyQualifiedName:'Operating', AccountType:'Bank' }, { Id:'2', FullyQualifiedName:'Software', AccountType:'Expense' },
      ] } });
      if (query.includes('FROM Purchase')) return Response.json({ QueryResponse: { Purchase: [{
        Id:'99', SyncToken: version, AccountRef:{value:'1'}, TxnDate:'2026-11-04', TotalAmt:875,
        Line:[{ Amount:875, DetailType:'AccountBasedExpenseLineDetail', AccountBasedExpenseLineDetail:{AccountRef:{value:'2'}} }],
      }] } });
      return Response.json({ QueryResponse: {} });
    });
    try {
      const start = await call(base + '/connect',{});
      const state = new URL(start.json.url).searchParams.get('state');
      // Intuit sends the person back to the web app's address, the only one their session cookie is on
      expect(new URL(start.json.url).searchParams.get('redirect_uri')).toBe('http://web.test/api/quickbooks/callback');
      const cb = '/api/quickbooks/callback?state=' + state + '&code=abc&realmId=1234';
      expect((await call(cb)).headers.get('location')).toContain('connection=connected');
      expect((await call(cb)).status).toBe(403);
      const status = (await call(base)).json;
      expect(JSON.stringify(status)).not.toContain('private-value');
      const scan = await call(base + '/runs', { from:'2022-02-01', to:'2026-11-30', connectionId:status.connection.id });
      expect(scan.status, JSON.stringify(scan.json?.error)).toBe(201);
      const path = base + '/runs/' + scan.json.id;
      const response = await call(path + '/preview', mapping);
      expect(response.status, JSON.stringify(response.json?.error)).toBe(200);
      const preview = response.json as core.QbReview;
      const row = preview.rows[0]!;
      expect(row.row.amount).toBe(-87500);
      version = '2';
      const decision = { key:row.row.key, transactionId:row.candidates[0]!.id, action:'apply', useMemo:false, usePayee:false, revision:row.candidates[0]!.revision };
      const batch = crypto.randomUUID();
      expect((await call(path + '/apply', { batch, mapping, decisions:[decision] })).status).toBe(409);
      version = '1';
      const result = await call(path + '/apply', { batch, mapping, decisions:[decision] });
      expect(result.status, JSON.stringify(result.json?.error)).toBe(200);
      expect(result.json.receipt.changes[0].posted).toBe(true);
      expect((await call(base + '/runs/' + batch + '/undo', { confirm: true })).status).toBe(200);
      expect((await call(base + '/connection',undefined,'DELETE')).status).toBe(204);
      expect((await call(base)).json.connection).toBeNull();
    } finally {
      remote.mockRestore();
    }
  });
});

describe('a new signup', () => {
  it('is posted to #logs-users with who signed up, how, and their company', () => {
    expect(signupPosts).toHaveLength(1);
    const [, text, blocks] = signupPosts[0] as [string, string, unknown];
    expect(text).toBe('New signup: Owner (imports@example.test)');
    expect(JSON.stringify(blocks)).toContain('Email and password');
    expect(JSON.stringify(blocks)).toContain('Northwind');
  });
});
