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

// ------------------------------------------------------------------ where a new account belongs

/** Where a new account would go in the chart, worked out from its name, for a person to confirm or change. */
export interface AccountPlacement {
  type: AccountType;
  /** The kind of account within its type, such as operating or payroll for an expense. */
  subtype: string | null;
  /** The existing account it would sit under; null for a top-level account. */
  parentId: string | null;
  /** An unused code that sits where the account belongs in the chart. */
  code: string;
  /** One short sentence on why, to show the person. */
  reason: string;
}

export interface PlacementRequest {
  companyId: string;
  companyName: string;
  companyAbout: string | null;
  /** The name the person typed for the new account. */
  name: string;
  accounts: { id: string; code: string; name: string; type: AccountType; subtype: string | null; parentCode: string | null }[];
}

/** What the model answers; nothing in it is trusted until placeAccount has checked it against the chart. */
export interface RawPlacement {
  type: string;
  subtype?: string | null;
  parentId?: string | null;
  code?: string | null;
  reason: string;
}

/** Asks a model where a new account belongs; null when it has no model or no answer. */
export type AccountPlacer = (request: PlacementRequest) => Promise<RawPlacement | null>;

/**
 * The subtypes a person's own account may take, first one the default. The rest (bank, credit card, clearing,
 * receivable and so on) mark accounts Ducat itself keeps, and are never suggested.
 */
export const PLACEABLE_SUBTYPES: Record<AccountType, readonly string[]> = {
  asset: ['current_asset', 'fixed_asset'],
  liability: ['current_liability', 'long_term_liability', 'payroll_liability'],
  equity: ['equity'],
  income: ['revenue', 'contra_revenue'],
  cogs: ['cogs'],
  expense: ['operating', 'payroll'],
  other_income: ['other'],
  other_expense: ['other'],
};

const isPlaceable = (a: { type: AccountType; subtype: string | null }) => !a.subtype || PLACEABLE_SUBTYPES[a.type].includes(a.subtype);

type Charted = Pick<Account, 'id' | 'code' | 'type'>;

/**
 * An unused code for a new account: the next one under its parent, else the model's own choice when it lands
 * among accounts of the same type, else the first free ten in that type's part of the chart.
 */
export function placementCode(accounts: Charted[], type: AccountType, parent: Charted | null, proposed?: string | null): string {
  const used = new Set(accounts.map((a) => a.code));
  const numeric = accounts.filter((a) => /^\d+$/.test(a.code)).sort((a, b) => Number(a.code) - Number(b.code));
  /** The type of the account just before this code: a new code belongs to the run of accounts it follows. */
  const typeBefore = (n: number) => numeric.filter((a) => Number(a.code) <= n).pop()?.type ?? null;
  const fits = (n: number) => !used.has(String(n)) && typeBefore(n) === type;

  if (parent && /^\d+$/.test(parent.code)) {
    const base = Number(parent.code);
    for (const step of [10, 1]) {
      for (let n = base + step; n < base + 100; n += step) if (fits(n)) return String(n);
    }
  }
  const wanted = proposed?.trim() ?? '';
  if (/^\d{3,8}$/.test(wanted) && fits(Number(wanted))) return wanted;
  const first = numeric.find((a) => a.type === type);
  if (first) {
    const base = Number(first.code);
    for (let n = base + 10; n < base + 10_000; n += 10) if (fits(n)) return String(n);
  }
  return '';
}

/** Checks a model's answer against the chart and turns it into a placement; null when it cannot be used. */
export function placeAccount(accounts: Account[], raw: RawPlacement | null): AccountPlacement | null {
  if (!raw || !ACCOUNT_TYPES.includes(raw.type as AccountType)) return null;
  let type = raw.type as AccountType;
  // a parent the model made up, an inactive one, or one Ducat keeps for itself is no parent
  const parent = accounts.find((a) => a.id === raw.parentId && a.isActive && isPlaceable(a)) ?? null;
  if (parent) type = parent.type;
  const allowed = PLACEABLE_SUBTYPES[type];
  const subtype = parent?.subtype ?? (raw.subtype && allowed.includes(raw.subtype) ? raw.subtype : allowed[0]!);
  const code = placementCode(accounts, type, parent, raw.code);
  if (!code) return null;
  return { type, subtype, parentId: parent?.id ?? null, code, reason: raw.reason.trim().slice(0, 300) };
}

/** Where an account with this name would go in the company's chart; null when there is no model to ask. */
export async function suggestAccountPlacement(ctx: Ctx, name: string, placer: AccountPlacer | null | undefined): Promise<AccountPlacement | null> {
  requirePost(ctx);
  const wanted = name.trim();
  if (!wanted) fail('validation', 'Name the account first.');
  if (!placer) return null;
  const [accounts, [company]] = await Promise.all([
    listAccounts(ctx, { includeInactive: true }),
    ctx.db.query<{ name: string; about: string | null }>(`select name, settings->'about'->>'text' as about from companies where id = $1`, [ctx.companyId]),
  ]);
  const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
  const raw = await placer({
    companyId: ctx.companyId,
    companyName: company?.name ?? '',
    companyAbout: company?.about ?? null,
    name: wanted.slice(0, 120),
    accounts: accounts
      .filter((a) => a.isActive && isPlaceable(a))
      .map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, parentCode: a.parentId ? codeOf.get(a.parentId) ?? null : null })),
  });
  return placeAccount(accounts, raw);
}
