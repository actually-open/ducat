import { randomBytes } from 'node:crypto';
import * as core from '@florin/core';
import { z } from 'zod';
import type { Deps } from '../http';

type Config = NonNullable<Deps['quickBooks']>;
type Connection = NonNullable<core.QbStatus['connection']>;
// on the web app's address, which hands /api on: the session cookie the callback checks exists only there
const callback = (deps: Deps) => deps.webUrl.replace(/\/$/, '') + '/api/quickbooks/callback';
const config = (deps: Deps) => deps.quickBooks ?? core.fail('unavailable', 'QuickBooks Online is not configured. Upload an export instead.');
const basic = (app: Config) => 'Basic ' + Buffer.from(app.clientId + ':' + app.secret).toString('base64');

async function request(url: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  } catch {
    return core.fail('unavailable', 'QuickBooks could not be reached. Please retry.');
  }
  if (response.status === 429) core.fail('rate_limited', 'QuickBooks is busy. Wait at least one minute before retrying.');
  if (!response.ok) core.fail('unavailable', 'QuickBooks declined the request. Check the connection and try again.');
  return response;
}

async function tokens(app: Config, params: Record<string, string>) {
  const response = await request('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
    method: 'POST', headers: { Authorization: basic(app), Accept: 'application/json' }, body: new URLSearchParams(params),
  });
  const parsed = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().positive() })
    .safeParse(await response.json());
  if (!parsed.success) return core.fail('unavailable', 'QuickBooks did not return usable credentials.');
  return { access: parsed.data.access_token, refresh: parsed.data.refresh_token, expires: String(Date.now() + parsed.data.expires_in * 1000) };
}

async function read(app: Config, realm: string, token: string, path: string) {
  const host = app.environment === 'production' ? 'quickbooks.api.intuit.com' : 'sandbox-quickbooks.api.intuit.com';
  const response = await request(`https://${host}/v3/company/${realm}/${path}`, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  const result = z.object({
    Fault: z.unknown().optional(),
    CompanyInfo: z.object({ CompanyName: z.string(), Country: z.string().optional() }).optional(),
    Preferences: z.object({ CurrencyPrefs: z.object({
      HomeCurrency: z.object({ value: z.string() }).optional(), MultiCurrencyEnabled: z.boolean().optional(),
    }).optional() }).optional(),
    QueryResponse: z.record(z.string(), z.unknown()).optional(),
  }).safeParse(await response.json());
  if (!result.success || result.data.Fault) return core.fail('unavailable', 'QuickBooks could not complete this scan.');
  return result.data;
}

export async function connection(ctx: core.Ctx): Promise<Connection | null> {
  const [row] = await ctx.db.query<Connection>('select id, name, realm, environment from quickbooks_connections where company_id=$1', [ctx.companyId]);
  return row ?? null;
}

export async function connectUrl(deps: Deps, ctx: core.Ctx, session: string) {
  const app = config(deps);
  const state = randomBytes(32).toString('hex');
  await deps.db.query('delete from quickbooks_oauth_states where expires_at <= now()');
  await deps.db.query(`insert into quickbooks_oauth_states (state_hash,company_id,session_id,expires_at)
      values ($1,$2,$3,now()+interval '10 minutes')`, [core.qbDigest(state), ctx.companyId, session]);
  return 'https://appcenter.intuit.com/connect/oauth2?' + new URLSearchParams({
    client_id: app.clientId, response_type: 'code', redirect_uri: callback(deps), scope: 'com.intuit.quickbooks.accounting', state,
  });
}

export async function finishConnection(deps: Deps, ctx: core.Ctx, realm: string, code: string) {
  const app = config(deps);
  const creds = await tokens(app, { grant_type: 'authorization_code', code, redirect_uri: callback(deps) });
  const { CompanyInfo: info } = await read(app, realm, creds.access, 'companyinfo/' + realm);
  if (!info?.CompanyName) return core.fail('unavailable', 'Could not confirm the QuickBooks company.');
  const { Preferences } = await read(app, realm, creds.access, 'preferences');
  const currency = Preferences?.CurrencyPrefs?.HomeCurrency?.value;
  if (!Preferences || (currency ? currency !== 'USD' : info.Country !== 'US' || Preferences.CurrencyPrefs?.MultiCurrencyEnabled)) {
    core.fail('validation', 'Only USD companies are supported.');
  }
  await deps.db.tx(async db => {
    const saved = await db.query(`insert into quickbooks_connections (company_id,realm,environment,name,credentials) values ($1,$2,$3,$4,$5)
      on conflict(company_id) do update set credentials=excluded.credentials,name=excluded.name
      where quickbooks_connections.realm=excluded.realm and quickbooks_connections.environment=excluded.environment returning id`,
      [ctx.companyId, realm, app.environment, info.CompanyName, core.encryptCredentials(creds)]);
    if (!saved.length) core.fail('conflict', 'Disconnect the previous QuickBooks company before switching.');
    await core.audit(ctx, 'quickbooks.connected', 'company', ctx.companyId, { name: info.CompanyName }, db);
  });
}

async function access(ctx: core.Ctx, app: Config, connectionId: string, disconnect = false) {
  // Serialize token rotations only. No ledger transaction is open during remote reads.
  return ctx.db.tx(async db => {
    const [row] = await db.query<Connection & { credentials: string }>(
      'select * from quickbooks_connections where company_id=$1 and id=$2 for update', [ctx.companyId, connectionId],
    );
    if (!row || row.environment !== app.environment) return core.fail('conflict', 'Reconnect QuickBooks Online and try again.');
    let value = core.decryptCredentials(row.credentials);
    if (disconnect) {
      await request('https://developer.api.intuit.com/v2/oauth2/tokens/revoke', {
        method: 'POST', headers: { Authorization: basic(app), 'Content-Type': 'application/json' }, body: JSON.stringify({ token: value.refresh }),
      });
      await db.query('delete from quickbooks_connections where company_id=$1', [ctx.companyId]);
      await core.audit(ctx, 'quickbooks.disconnected', 'company', ctx.companyId, {}, db);
    } else if (Number(value.expires) < Date.now() + 120000) {
      value = await tokens(app, { grant_type: 'refresh_token', refresh_token: value.refresh! });
      await db.query('update quickbooks_connections set credentials=$2 where id=$1', [row.id, core.encryptCredentials(value)]);
    }
    return { realm: row.realm, name: row.name, token: value.access! };
  });
}

export async function disconnectQuickBooks(deps: Deps, ctx: core.Ctx) {
  const current = await connection(ctx);
  if (current) await access(ctx, config(deps), current.id, true);
}

const ref = z.object({ value: z.string(), name: z.string().optional() });
const detail = z.object({ AccountRef: ref.optional(), ClassRef: ref.optional(), Entity: ref.optional(), TaxCodeRef: ref.optional() });
const doc = z.object({
  Id: z.string(), TxnDate: z.string(), TotalAmt: z.number(), SyncToken: z.string().optional(),
  CurrencyRef: ref.optional(), AccountRef: ref.optional(), DepositToAccountRef: ref.optional(),
  Credit: z.boolean().optional(), PrivateNote: z.string().optional(), EntityRef: ref.optional(),
  DepartmentRef: ref.optional(), DocNumber: z.string().optional(), CashBack: z.unknown().optional(),
  TxnTaxDetail: z.object({ TotalTax: z.number().optional() }).optional(),
  LinkedTxn: z.array(z.unknown()).optional(),
  Line: z.array(z.object({
    Amount: z.number().optional(), DetailType: z.string(), LinkedTxn: z.array(z.unknown()).optional(),
    AccountBasedExpenseLineDetail: detail.optional(), DepositLineDetail: detail.optional(),
  })).default([]),
});
const account = z.object({ Id: z.string(), FullyQualifiedName: z.string(), AccountType: z.string(), AccountSubType: z.string().optional(), CurrencyRef: ref.optional() });

export async function scanOnline(deps: Deps, ctx: core.Ctx, scope: NonNullable<core.QbSource['online']>): Promise<core.QbSource> {
  const app = config(deps);
  const from = core.qbDate(scope.from), to = core.qbDate(scope.to);
  if (from > to) core.fail('validation', 'The first day must come before the last.');
  const { realm, name, token } = await access(ctx, app, scope.connectionId);
  const source: core.QbSource = { label: `${name} · ${from} – ${to}`, online: scope, warnings: [], rows: [] };
  const query = async <T>(entity: 'Account' | 'Purchase' | 'Deposit', shape: z.ZodType<T>) => {
    const records: T[] = [];
    for (let start = 1; start <= 20_001; start += 1000) {
      const where = entity === 'Account' ? 'Active IN (true,false)' : `TxnDate >= '${from}' AND TxnDate <= '${to}'`;
      const q = `SELECT * FROM ${entity} WHERE ${where} STARTPOSITION ${start} MAXRESULTS 1000`;
      const data = await read(app, realm, token, 'query?' + new URLSearchParams({ query: q }));
      if (!data.QueryResponse) return core.fail('unavailable', 'Incomplete QuickBooks response. Retry this period.');
      const batch = z.array(shape).safeParse(data.QueryResponse[entity] ?? []);
      if (!batch.success) return core.fail('unavailable', 'QuickBooks returned an unexpected format. Try a ledger export.');
      records.push(...batch.data);
      if (batch.data.length < 1000) return records;
    }
    return core.fail('validation', 'That is more than 20,000 QuickBooks records at once. Import a few years at a time.');
  };
  const [chart, purchases, deposits] = await Promise.all([query('Account', account), query('Purchase', doc), query('Deposit', doc)]);
  const accounts = new Map(chart.map(a => [a.Id, a]));
  const seen = new Set<string>();
  for (const type of ['Purchase', 'Deposit'] as const) {
    const debit = type === 'Deposit';
    for (const d of debit ? deposits : purchases) {
      const key = `${app.environment}:${realm}:${type}:${d.Id}`;
      if (seen.has(key)) core.fail('conflict', 'The QuickBooks data changed while scanning. Retry the period.');
      seen.add(key);
      const bank = accounts.get((debit ? d.DepositToAccountRef : d.AccountRef)?.value ?? '');
      // a treasury or brokerage account is often kept as a current asset, and a deposit can go straight into one
      const invested = debit && bank?.AccountType === 'Other Current Asset' && bank.AccountSubType !== 'UndepositedFunds';
      if (!bank || (!invested && !['Bank','Credit Card'].includes(bank.AccountType))) {
        source.warnings.push(`${type} ${d.Id} has no supported bank or credit card.`);
        continue;
      }
      const item: core.QbRow = {
        key, bank: bank.FullyQualifiedName, date: core.qbDate(d.TxnDate), reference: d.DocNumber || type + ' ' + d.Id,
        bankKind: bank.AccountType === 'Credit Card' ? 'credit_card' : 'bank',
        amount: core.qbMoney(String(d.TotalAmt)) * (debit || d.Credit ? 1 : -1),
        lines: [], memo: d.PrivateNote ?? '', name: d.EntityRef?.name ?? '', version: d.SyncToken,
      };
      if ([bank.CurrencyRef, d.CurrencyRef].some(r => r && r.value !== 'USD')) item.issue = 'Foreign currency';
      if (d.LinkedTxn?.length || d.TxnTaxDetail?.TotalTax || d.CashBack || d.TotalAmt <= 0 || /^void/i.test(item.memo)) {
        item.issue = 'Linked, taxed, adjusted or voided payment';
      }
      const names = new Set<string>();
      for (const l of d.Line) {
        const detail = debit ? l.DepositLineDetail : l.AccountBasedExpenseLineDetail;
        const category = accounts.get(detail?.AccountRef?.value ?? '');
        if (!detail || !category || l.LinkedTxn?.length || !l.Amount || l.Amount < 0 ||
          ['Bank','Credit Card','Accounts Payable','Accounts Receivable'].includes(category.AccountType)) {
          item.issue = 'Linked, mixed, transfer or item-based lines need separate review';
          break;
        }
        if (detail.Entity?.name) names.add(detail.Entity.name);
        item.lines.push({
          category: category.FullyQualifiedName, amount: core.qbMoney(String(l.Amount)),
          className: detail.ClassRef?.name ?? detail.ClassRef?.value,
          department: d.DepartmentRef?.name ?? d.DepartmentRef?.value,
        });
      }
      if (names.size > 1) item.issue = 'Multiple payees';
      if (names.size === 1) item.name = [...names][0]!;
      source.rows.push(item);
    }
  }
  return source;
}
