import { audit } from './audit';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { isoDate } from './money';

export type AccountType =
  | 'asset'
  | 'liability'
  | 'equity'
  | 'income'
  | 'cogs'
  | 'expense'
  | 'other_income'
  | 'other_expense';

export const ACCOUNT_TYPES: AccountType[] = [
  'asset',
  'liability',
  'equity',
  'income',
  'cogs',
  'expense',
  'other_income',
  'other_expense',
];

/** Assets and costs grow with debits; everything else grows with credits. */
export const isDebitNormal = (type: AccountType): boolean =>
  type === 'asset' || type === 'cogs' || type === 'expense' || type === 'other_expense';

export const isBalanceSheet = (type: AccountType): boolean =>
  type === 'asset' || type === 'liability' || type === 'equity';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  parentId: string | null;
  description: string | null;
  isActive: boolean;
  isSystem: boolean;
  /** Signed in the account's normal direction, in minor units. */
  balance: number;
}

interface Template {
  code: string;
  name: string;
  type: AccountType;
  subtype?: string;
  system?: boolean;
}

/** Well-known codes the system posts to. */
export const SYSTEM = {
  cash: '1000',
  transfersInTransit: '1290',
  creditCards: '2100',
  retainedEarnings: '3200',
  openingBalanceEquity: '3900',
  uncategorizedIncome: '4990',
  uncategorizedExpense: '6990',
} as const;

/** Starting chart of accounts for a small software or services company. */
export const DEFAULT_CHART: Template[] = [
  { code: '1000', name: 'Cash and Bank', type: 'asset', subtype: 'bank', system: true },
  { code: '1100', name: 'Accounts Receivable', type: 'asset', subtype: 'accounts_receivable', system: true },
  { code: '1200', name: 'Prepaid Expenses', type: 'asset', subtype: 'current_asset' },
  { code: '1290', name: 'Transfers in Transit', type: 'asset', subtype: 'clearing', system: true },
  { code: '1300', name: 'Payment Processor Balances', type: 'asset', subtype: 'processor' },
  { code: '1500', name: 'Equipment', type: 'asset', subtype: 'fixed_asset' },
  { code: '1510', name: 'Accumulated Depreciation', type: 'asset', subtype: 'fixed_asset' },
  { code: '2000', name: 'Accounts Payable', type: 'liability', subtype: 'accounts_payable', system: true },
  { code: '2100', name: 'Credit Cards', type: 'liability', subtype: 'credit_card', system: true },
  { code: '2200', name: 'Payroll Liabilities', type: 'liability', subtype: 'payroll_liability' },
  { code: '2300', name: 'Sales Tax Payable', type: 'liability', subtype: 'current_liability' },
  { code: '2400', name: 'Deferred Revenue', type: 'liability', subtype: 'current_liability' },
  { code: '2500', name: 'Loans Payable', type: 'liability', subtype: 'long_term_liability' },
  { code: '3000', name: 'Common Stock', type: 'equity', subtype: 'equity' },
  { code: '3100', name: 'Additional Paid-in Capital', type: 'equity', subtype: 'equity' },
  { code: '3200', name: 'Retained Earnings', type: 'equity', subtype: 'retained_earnings', system: true },
  { code: '3300', name: 'Owner Draws and Distributions', type: 'equity', subtype: 'equity' },
  { code: '3900', name: 'Opening Balance Equity', type: 'equity', subtype: 'equity', system: true },
  { code: '4000', name: 'Sales Revenue', type: 'income', subtype: 'revenue' },
  { code: '4100', name: 'Service Revenue', type: 'income', subtype: 'revenue' },
  { code: '4900', name: 'Refunds and Discounts', type: 'income', subtype: 'contra_revenue' },
  { code: '4990', name: 'Uncategorized Income', type: 'income', subtype: 'revenue', system: true },
  { code: '5000', name: 'Cost of Goods Sold', type: 'cogs', subtype: 'cogs' },
  { code: '5100', name: 'Hosting and Infrastructure', type: 'cogs', subtype: 'cogs' },
  { code: '5200', name: 'Payment Processing Fees', type: 'cogs', subtype: 'cogs' },
  { code: '6000', name: 'Payroll and Wages', type: 'expense', subtype: 'payroll' },
  { code: '6010', name: 'Payroll Taxes', type: 'expense', subtype: 'payroll' },
  { code: '6020', name: 'Employee Benefits', type: 'expense', subtype: 'payroll' },
  { code: '6100', name: 'Contractors', type: 'expense', subtype: 'operating' },
  { code: '6200', name: 'Software and Subscriptions', type: 'expense', subtype: 'operating' },
  { code: '6300', name: 'Marketing and Advertising', type: 'expense', subtype: 'operating' },
  { code: '6400', name: 'Travel', type: 'expense', subtype: 'operating' },
  { code: '6410', name: 'Meals and Entertainment', type: 'expense', subtype: 'operating' },
  { code: '6500', name: 'Rent and Office', type: 'expense', subtype: 'operating' },
  { code: '6510', name: 'Office Supplies and Equipment', type: 'expense', subtype: 'operating' },
  { code: '6600', name: 'Legal and Professional Fees', type: 'expense', subtype: 'operating' },
  { code: '6610', name: 'Accounting and Bookkeeping', type: 'expense', subtype: 'operating' },
  { code: '6700', name: 'Insurance', type: 'expense', subtype: 'operating' },
  { code: '6800', name: 'Bank Fees', type: 'expense', subtype: 'operating' },
  { code: '6810', name: 'Taxes and Licenses', type: 'expense', subtype: 'operating' },
  { code: '6900', name: 'Depreciation', type: 'expense', subtype: 'operating' },
  { code: '6990', name: 'Uncategorized Expense', type: 'expense', subtype: 'operating', system: true },
  { code: '7000', name: 'Interest Income', type: 'other_income', subtype: 'other' },
  { code: '7100', name: 'Other Income', type: 'other_income', subtype: 'other' },
  { code: '8000', name: 'Interest Expense', type: 'other_expense', subtype: 'other' },
  { code: '8100', name: 'Other Expense', type: 'other_expense', subtype: 'other' },
];

export async function seedChart(db: Db, companyId: string): Promise<void> {
  for (const a of DEFAULT_CHART) {
    await db.query(
      `insert into accounts (company_id, code, name, type, subtype, is_system)
       values ($1, $2, $3, $4, $5, $6) on conflict (company_id, code) do nothing`,
      [companyId, a.code, a.name, a.type, a.subtype ?? null, a.system ?? false],
    );
  }
}

const toAccount = (r: Record<string, any>): Account => {
  const raw = Number(r.debit_total ?? 0) - Number(r.credit_total ?? 0);
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    type: r.type,
    subtype: r.subtype,
    parentId: r.parent_id,
    description: r.description,
    isActive: r.is_active,
    isSystem: r.is_system,
    balance: isDebitNormal(r.type) ? raw : -raw,
  };
};

/** The chart of accounts with each account's balance as of a date. */
export async function listAccounts(
  ctx: Ctx,
  opts: { asOf?: string; includeInactive?: boolean } = {},
): Promise<Account[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select a.*,
            coalesce(t.debit_total, 0) as debit_total,
            coalesce(t.credit_total, 0) as credit_total
       from accounts a
       left join (
         select l.account_id, sum(l.debit) as debit_total, sum(l.credit) as credit_total
           from entry_lines l
           join journal_entries e on e.id = l.entry_id
          where l.company_id = $1 and e.entry_date <= $2
          group by l.account_id
       ) t on t.account_id = a.id
      where a.company_id = $1 and ($3 or a.is_active)
      order by a.code`,
    [ctx.companyId, opts.asOf ?? isoDate(), opts.includeInactive ?? false],
  );
  return rows.map(toAccount);
}

export async function getAccount(ctx: Ctx, idOrCode: string): Promise<Account> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(idOrCode);
  const [row] = await ctx.db.query<Record<string, any>>(
    `select * from accounts where company_id = $1 and ${isUuid ? 'id = $2::uuid' : 'code = $2'}`,
    [ctx.companyId, idOrCode],
  );
  if (!row) fail('not_found', `No account "${idOrCode}" in this company.`);
  return toAccount(row!);
}

export async function accountByCode(db: Db, companyId: string, code: string): Promise<{ id: string; type: AccountType }> {
  const [row] = await db.query<{ id: string; type: AccountType }>(
    `select id, type from accounts where company_id = $1 and code = $2`,
    [companyId, code],
  );
  if (!row) fail('not_found', `System account ${code} is missing.`);
  return row!;
}

export interface NewAccount {
  code: string;
  name: string;
  type: AccountType;
  subtype?: string | null;
  parentId?: string | null;
  description?: string | null;
}

export async function createAccount(ctx: Ctx, input: NewAccount): Promise<Account> {
  requirePost(ctx);
  if (!ACCOUNT_TYPES.includes(input.type)) fail('validation', `Unknown account type "${input.type}".`);
  if (!input.code.trim() || !input.name.trim()) fail('validation', 'An account needs a code and a name.');
  const [dupe] = await ctx.db.query(`select 1 from accounts where company_id = $1 and code = $2`, [
    ctx.companyId,
    input.code.trim(),
  ]);
  if (dupe) fail('conflict', `Account code ${input.code} is already in use.`);
  if (input.parentId) {
    const parent = await getAccount(ctx, input.parentId);
    if (parent.type !== input.type) fail('validation', 'A sub-account must have the same type as its parent.');
  }
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into accounts (company_id, code, name, type, subtype, parent_id, description)
     values ($1, $2, $3, $4, $5, $6, $7) returning *`,
    [
      ctx.companyId,
      input.code.trim(),
      input.name.trim(),
      input.type,
      input.subtype ?? null,
      input.parentId ?? null,
      input.description ?? null,
    ],
  );
  await audit(ctx, 'account.created', 'account', row!.id, { code: input.code, name: input.name, type: input.type });
  return toAccount(row!);
}

export async function updateAccount(
  ctx: Ctx,
  id: string,
  patch: { name?: string; description?: string | null; isActive?: boolean },
): Promise<Account> {
  requirePost(ctx);
  const before = await getAccount(ctx, id);
  if (patch.isActive === false && before.isSystem) {
    fail('validation', `${before.name} is a system account and cannot be deactivated.`);
  }
  const [row] = await ctx.db.query<Record<string, any>>(
    `update accounts
        set name = coalesce($3, name),
            description = case when $4 then $5 else description end,
            is_active = coalesce($6, is_active)
      where company_id = $1 and id = $2 returning *`,
    [
      ctx.companyId,
      before.id,
      patch.name?.trim() || null,
      patch.description !== undefined,
      patch.description ?? null,
      patch.isActive ?? null,
    ],
  );
  await audit(ctx, 'account.updated', 'account', before.id, { before: { name: before.name, isActive: before.isActive }, patch });
  return toAccount(row!);
}

/** Next unused code under a parent, e.g. 1010, 1020 under 1000. */
export async function nextChildCode(db: Db, companyId: string, parentCode: string): Promise<string> {
  const base = Number(parentCode);
  const rows = await db.query<{ code: string }>(`select code from accounts where company_id = $1`, [companyId]);
  const used = new Set(rows.map((r) => r.code));
  for (let n = base + 10; n < base + 100; n += 10) {
    if (!used.has(String(n))) return String(n);
  }
  for (let n = base + 1; n < base + 100; n += 1) {
    if (!used.has(String(n))) return String(n);
  }
  return fail('conflict', `No free account codes under ${parentCode}.`);
}
