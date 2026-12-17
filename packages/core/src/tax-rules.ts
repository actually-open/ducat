import type { AccountType } from './accounts';

/**
 * The tax rules Ducat applies, as plain functions with no database behind them. They work out a draft for a tax
 * professional to check: calendar-year domestic C corporations, tax years 2025 and later. Amounts are in minor
 * units, and an adjustment's sign is what it does to taxable income.
 */

/** The first tax year these rules cover: domestic research became deductible again for years beginning in 2025. */
export const FIRST_TAX_YEAR = 2025;

// ------------------------------------------------------------------ lines on the return

export interface TaxLine {
  key: string;
  label: string;
  /** Where it adds up: gross income, cost of goods sold, a deduction, or a side of the balance sheet. */
  group: 'income' | 'cogs' | 'deduction' | 'asset' | 'liability' | 'equity';
}

export const TAX_LINES: TaxLine[] = [
  { key: '1a', label: 'Line 1a, gross receipts or sales', group: 'income' },
  { key: '1b', label: 'Line 1b, returns and allowances', group: 'income' },
  { key: '5', label: 'Line 5, interest', group: 'income' },
  { key: '10', label: 'Line 10, other income', group: 'income' },
  { key: '2', label: 'Line 2, cost of goods sold', group: 'cogs' },
  { key: '12', label: 'Line 12, compensation of officers', group: 'deduction' },
  { key: '13', label: 'Line 13, salaries and wages', group: 'deduction' },
  { key: '14', label: 'Line 14, repairs and maintenance', group: 'deduction' },
  { key: '15', label: 'Line 15, bad debts', group: 'deduction' },
  { key: '16', label: 'Line 16, rents', group: 'deduction' },
  { key: '17', label: 'Line 17, taxes and licenses', group: 'deduction' },
  { key: '18', label: 'Line 18, interest', group: 'deduction' },
  { key: '19', label: 'Line 19, charitable contributions', group: 'deduction' },
  { key: '20', label: 'Line 20, depreciation', group: 'deduction' },
  { key: '22', label: 'Line 22, advertising', group: 'deduction' },
  { key: '23', label: 'Line 23, pension and profit-sharing plans', group: 'deduction' },
  { key: '24', label: 'Line 24, employee benefit programs', group: 'deduction' },
  { key: '26', label: 'Line 26, other deductions', group: 'deduction' },
  { key: '26-meals', label: 'Line 26, meals (half deductible)', group: 'deduction' },
  { key: '26-entertainment', label: 'Entertainment (not deductible)', group: 'deduction' },
  { key: '26-penalties', label: 'Fines and penalties (not deductible)', group: 'deduction' },
  { key: 'L1', label: 'Schedule L, line 1, cash', group: 'asset' },
  { key: 'L2a', label: 'Schedule L, line 2a, trade receivables', group: 'asset' },
  { key: 'L3', label: 'Schedule L, line 3, inventories', group: 'asset' },
  { key: 'L6', label: 'Schedule L, line 6, other current assets', group: 'asset' },
  { key: 'L7', label: 'Schedule L, line 7, loans to shareholders', group: 'asset' },
  { key: 'L9', label: 'Schedule L, line 9, other investments', group: 'asset' },
  { key: 'L10a', label: 'Schedule L, line 10a, equipment and buildings', group: 'asset' },
  { key: 'L10b', label: 'Schedule L, line 10b, accumulated depreciation', group: 'asset' },
  { key: 'L13a', label: 'Schedule L, line 13a, intangible assets', group: 'asset' },
  { key: 'L14', label: 'Schedule L, line 14, other assets', group: 'asset' },
  { key: 'L16', label: 'Schedule L, line 16, accounts payable', group: 'liability' },
  { key: 'L17', label: 'Schedule L, line 17, loans due within a year', group: 'liability' },
  { key: 'L18', label: 'Schedule L, line 18, other current liabilities', group: 'liability' },
  { key: 'L19', label: 'Schedule L, line 19, loans from shareholders', group: 'liability' },
  { key: 'L20', label: 'Schedule L, line 20, loans due in a year or more', group: 'liability' },
  { key: 'L21', label: 'Schedule L, line 21, other liabilities', group: 'liability' },
  { key: 'L22', label: 'Schedule L, line 22, capital stock', group: 'equity' },
  { key: 'L23', label: 'Schedule L, line 23, additional paid-in capital', group: 'equity' },
  { key: 'L25', label: 'Schedule L, line 25, retained earnings', group: 'equity' },
  { key: 'L27', label: 'Schedule L, line 27, treasury stock', group: 'equity' },
];

export const taxLine = (key: string): TaxLine | undefined => TAX_LINES.find((l) => l.key === key);

/** Which groups an account may go to: money in stays income, what is owned stays on the balance sheet. */
export function lineFits(type: AccountType, key: string): boolean {
  const group = taxLine(key)?.group;
  if (!group) return false;
  if (type === 'income' || type === 'other_income') return group === 'income';
  if (type === 'cogs' || type === 'expense' || type === 'other_expense') return group === 'cogs' || group === 'deduction';
  return group === type;
}

/** Holding accounts: money parked here has no line, so a balance stops the return. */
export const HOLDING_CODES = ['1290', '1490', '4990', '6990'];

/** The standard chart's accounts, by code, with the name each was made with. */
const STANDARD: Record<string, [name: string, line: string]> = {
  '1000': ['Cash and Bank', 'L1'],
  '1100': ['Accounts Receivable', 'L2a'],
  '1200': ['Prepaid Expenses', 'L6'],
  '1300': ['Payment Processor Balances', 'L6'],
  '1500': ['Equipment', 'L10a'],
  '1510': ['Accumulated Depreciation', 'L10b'],
  '2000': ['Accounts Payable', 'L16'],
  '2100': ['Credit Cards', 'L18'],
  '2200': ['Payroll Liabilities', 'L18'],
  '2300': ['Sales Tax Payable', 'L18'],
  '2400': ['Deferred Revenue', 'L18'],
  '2500': ['Loans Payable', 'L20'],
  '3000': ['Common Stock', 'L22'],
  '3100': ['Additional Paid-in Capital', 'L23'],
  '3200': ['Retained Earnings', 'L25'],
  '3300': ['Owner Draws and Distributions', 'L25'],
  '4000': ['Sales Revenue', '1a'],
  '4100': ['Service Revenue', '1a'],
  '4900': ['Refunds and Discounts', '1b'],
  '5000': ['Cost of Goods Sold', '2'],
  '5100': ['Hosting and Infrastructure', '2'],
  '5200': ['Payment Processing Fees', '2'],
  '6000': ['Payroll and Wages', '13'],
  '6010': ['Payroll Taxes', '17'],
  '6020': ['Employee Benefits', '24'],
  '6100': ['Contractors', '26'],
  '6200': ['Software and Subscriptions', '26'],
  '6300': ['Marketing and Advertising', '22'],
  '6400': ['Travel', '26'],
  '6410': ['Meals and Entertainment', '26-meals'],
  '6500': ['Rent and Office', '16'],
  '6510': ['Office Supplies and Equipment', '26'],
  '6600': ['Legal and Professional Fees', '26'],
  '6610': ['Accounting and Bookkeeping', '26'],
  '6700': ['Insurance', '26'],
  '6800': ['Bank Fees', '26'],
  '6810': ['Taxes and Licenses', '17'],
  '6900': ['Depreciation', '20'],
  '7000': ['Interest Income', '5'],
  '7100': ['Other Income', '10'],
  '8000': ['Interest Expense', '18'],
  '8100': ['Other Expense', '26'],
};

/** What a name says about an account that is not in the standard chart, most telling first. */
const BY_NAME: [RegExp, string, AccountType[]][] = [
  [/entertain/i, '26-entertainment', ['expense', 'other_expense']],
  [/meal|food|dining|lunch/i, '26-meals', ['expense', 'other_expense']],
  [/penalt|fines?\b/i, '26-penalties', ['expense', 'other_expense']],
  [/officer/i, '12', ['expense', 'cogs']],
  [/payroll tax|tax(es)?\b|licen[sc]e|permit/i, '17', ['expense', 'other_expense']],
  [/salar|wage|payroll|bonus/i, '13', ['expense', 'cogs']],
  [/401|pension|retirement/i, '23', ['expense']],
  [/benefit|health insurance/i, '24', ['expense']],
  [/rent|lease|cowork/i, '16', ['expense']],
  [/repair|maintenance/i, '14', ['expense']],
  [/bad debt|write.?off/i, '15', ['expense', 'other_expense']],
  [/interest/i, '18', ['expense', 'other_expense']],
  [/donation|charit/i, '19', ['expense', 'other_expense']],
  [/depreciation|amorti[sz]ation/i, '20', ['expense', 'other_expense']],
  [/advert|marketing|ads\b/i, '22', ['expense']],
  [/refund|discount|allowance/i, '1b', ['income']],
  [/interest/i, '5', ['income', 'other_income']],
  [/accumulated/i, 'L10b', ['asset']],
  [/receivable/i, 'L2a', ['asset']],
  [/inventor/i, 'L3', ['asset']],
  [/investment|securities/i, 'L9', ['asset']],
  [/intangible|software develop|patent|goodwill/i, 'L13a', ['asset']],
  [/(shareholder|founder|officer)/i, 'L7', ['asset']],
  [/(shareholder|founder|officer)/i, 'L19', ['liability']],
  [/payable/i, 'L16', ['liability']],
  [/treasury/i, 'L27', ['equity']],
  [/common|stock/i, 'L22', ['equity']],
  [/paid.?in|preferred|safe\b/i, 'L23', ['equity']],
  [/opening balance|retained|draw|distribution|dividend/i, 'L25', ['equity']],
];

const BY_TYPE: Partial<Record<AccountType, string>> = { income: '1a', cogs: '2', expense: '26', other_income: '10', other_expense: '26' };

/**
 * Where an account goes on the return. `sure` is for the standard chart, and for bank and card accounts, which
 * go there without asking; anything else is a suggestion a person approves. Null when nothing can be said.
 */
export function suggestLine(a: { code: string; name: string; type: AccountType; subtype: string | null }): { line: string; sure: boolean; reason: string } | null {
  if (HOLDING_CODES.includes(a.code)) return null;
  const standard = STANDARD[a.code];
  if (standard && standard[0] === a.name && lineFits(a.type, standard[1])) return { line: standard[1], sure: true, reason: 'Standard account' };
  if (a.type === 'asset' && a.subtype === 'bank') return { line: 'L1', sure: true, reason: 'Bank account' };
  if (a.type === 'liability' && a.subtype === 'credit_card') return { line: 'L18', sure: true, reason: 'Credit card' };
  for (const [pattern, line, types] of BY_NAME) {
    if (types.includes(a.type) && pattern.test(a.name)) return { line, sure: false, reason: 'From the account’s name' };
  }
  const fallback = BY_TYPE[a.type];
  if (fallback) return { line: fallback, sure: false, reason: 'From the account’s type' };
  if (a.subtype === 'fixed_asset') return { line: 'L10a', sure: false, reason: 'From the account’s type' };
  if (a.subtype === 'long_term_liability') return { line: 'L20', sure: false, reason: 'From the account’s type' };
  if (a.type === 'asset') return { line: 'L6', sure: false, reason: 'From the account’s type' };
  if (a.type === 'liability') return { line: 'L18', sure: false, reason: 'From the account’s type' };
  return null;
}

// ------------------------------------------------------------------ dates

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The next business day on or after a date; around April 15 that also steps over Washington DC's holiday. */
export function taxDay(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const holiday = new Date(Date.UTC(year, 3, 16));
  if (holiday.getUTCDay() === 6) holiday.setUTCDate(15);
  else if (holiday.getUTCDay() === 0) holiday.setUTCDate(17);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || iso(d) === iso(holiday)) d.setUTCDate(d.getUTCDate() + 1);
  return iso(d);
}

// ------------------------------------------------------------------ federal

const CORPORATE_RATE = 0.21;
const share = (amount: number, rate: number) => Math.round(amount * rate);

export interface FederalTax {
  /** Form 1120 line 28: income after the differences between book and tax, before past losses. */
  beforeLosses: number;
  lossesUsed: number;
  lossesLeft: number;
  taxable: number;
  tax: number;
  /** The research credit used against this year's income tax. */
  credit: number;
  totalTax: number;
  payments: number;
  /** Positive is owed, negative is overpaid. */
  due: number;
}

/**
 * The most general business credit a year's income tax can take: the tax, less a quarter of what is over
 * $25,000. The corporate minimum tax does not reach companies of this size.
 */
export const creditLimit = (tax: number): number => Math.max(0, tax - share(Math.max(0, tax - 2_500_000), 0.25));

export function federalTax(input: { bookIncome: number; adjustments: number; losses: number; payments: number; credit: number }): FederalTax {
  const beforeLosses = input.bookIncome + input.adjustments;
  // losses from 2018 on can take off at most 80% of a year's income
  const lossesUsed = Math.min(input.losses, Math.floor(Math.max(0, beforeLosses) * 0.8));
  const taxable = Math.max(0, beforeLosses) - lossesUsed;
  const tax = share(taxable, CORPORATE_RATE);
  const credit = Math.min(input.credit, creditLimit(tax));
  const totalTax = tax - credit;
  return {
    beforeLosses,
    lossesUsed,
    lossesLeft: input.losses - lossesUsed + Math.max(0, -beforeLosses),
    taxable,
    tax,
    credit,
    totalTax,
    payments: input.payments,
    due: totalTax - input.payments,
  };
}

/** How much of a year's research done abroad is added back: it is deducted over 15 years, from the year's middle. */
export const foreignResearchAddBack = (cost: number): number => cost - Math.round(cost / 30);

/**
 * How much of a year's gifts cannot be deducted: what is over 10% of income, and for years beginning after 2025
 * also what is under 1%. `income` is taxable income before any gift is deducted.
 */
export function charityAddBack(year: number, gifts: number, income: number): number {
  const base = Math.max(0, income);
  const floor = year >= 2026 ? share(base, 0.01) : 0;
  return gifts - Math.max(0, Math.min(gifts, share(base, 0.1)) - floor);
}

// ------------------------------------------------------------------ the research credit

export type TaxRdKind = 'wages' | 'contractors' | 'supplies' | 'cloud';

/** What of a cost counts: the share spent on the project, and of outside help, 65% of that. */
export const rdCounted = (kind: TaxRdKind, amount: number, shareBps: number): number =>
  Math.round((amount * shareBps * (kind === 'contractors' ? 65 : 100)) / 1_000_000);

export interface TaxRdEstimate {
  costs: number;
  /** Half the average of the three years before; 0 when one of them had none, and the lower rate applies. */
  base: number;
  rate: number;
  gross: number;
  /** After taking the smaller credit instead of cutting the research deduction (section 280C). */
  credit: number;
  againstIncomeTax: number;
  againstPayrollTax: number;
  carriedForward: number;
  /** Why the payroll option is closed, or null when it is open. */
  payrollBlocked: string | null;
}

/** The credit under the simplified method, and where it goes: income tax first, then payroll tax when elected. */
export function rdEstimate(input: {
  year: number;
  costs: number;
  prior: [number, number, number];
  incomeTax: number;
  grossReceipts: number;
  firstReceiptsYear: number | null;
  payroll: boolean;
}): TaxRdEstimate {
  const full = input.prior.every((p) => p > 0);
  const base = full ? Math.round(input.prior.reduce((a, b) => a + b, 0) / 6) : 0;
  const rate = full ? 0.14 : 0.06;
  const gross = share(Math.max(0, input.costs - base), rate);
  const credit = share(gross, 0.79);
  const againstIncomeTax = Math.min(credit, creditLimit(input.incomeTax));
  const payrollBlocked =
    input.grossReceipts >= 500_000_000
      ? 'Sales this year are $5 million or more.'
      : input.firstReceiptsYear === null
        ? 'Add the first year the company had sales.'
        : input.firstReceiptsYear < input.year - 4
          ? `The company had sales before ${input.year - 4}.`
          : null;
  const againstPayrollTax = input.payroll && !payrollBlocked ? Math.min(50_000_000, credit - againstIncomeTax) : 0;
  return {
    costs: input.costs,
    base,
    rate,
    gross,
    credit,
    againstIncomeTax,
    againstPayrollTax,
    carriedForward: credit - againstIncomeTax - againstPayrollTax,
    payrollBlocked,
  };
}

// ------------------------------------------------------------------ states

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

/** States with no tax on a corporation's income; some tax sales or stock instead. */
const NO_INCOME_TAX: Record<string, string | null> = { TX: 'Franchise tax report', WA: 'Business and occupation tax', OH: 'Commercial activity tax', NV: 'Commerce tax', SD: null, WY: null };

/** What the company did in a state during the year. */
export interface TaxStateFacts {
  state: string;
  /** Someone works there, or there is an office, stock or equipment. */
  presence: boolean;
  payroll: number;
  sales: number;
}

export interface TaxReturnNeed {
  /** US, DE-franchise, or a state's two letters. */
  key: string;
  jurisdiction: string;
  form: string;
  /** Whether Ducat prepares it, or another preparer has to. */
  ours: boolean;
  reason: string;
  due: string | null;
  extendedDue: string | null;
}

/** California's figures for 2025; the state raises them a little each year, so a near miss is worth a look. */
const CA_PAYROLL = 7_570_700;
const CA_SALES = 75_707_000;

/** The returns a company looks to need. A person confirms each one, and can add any that is missing. */
export function suggestReturns(input: { year: number; formationState: string | null; states: TaxStateFacts[]; totalSales: number; totalPayroll: number }): TaxReturnNeed[] {
  const after = input.year + 1;
  const out: TaxReturnNeed[] = [
    {
      key: 'US',
      jurisdiction: 'Federal',
      form: 'Form 1120',
      ours: true,
      reason: 'Every domestic corporation files one, even in a year with no income.',
      due: taxDay(after, 4, 15),
      extendedDue: taxDay(after, 10, 15),
    },
  ];
  if (input.formationState === 'DE') {
    out.push({
      key: 'DE-franchise',
      jurisdiction: 'Delaware',
      form: 'Annual report and franchise tax',
      ours: true,
      reason: 'The company was formed in Delaware. This is a tax on its shares, not on income.',
      due: `${after}-03-01`,
      extendedDue: null,
    });
  }
  const byState = new Map(input.states.map((s) => [s.state, s]));
  if (input.formationState && input.formationState !== 'DE' && !byState.has(input.formationState)) {
    byState.set(input.formationState, { state: input.formationState, presence: false, payroll: 0, sales: 0 });
  }
  for (const s of [...byState.values()].sort((a, b) => a.state.localeCompare(b.state))) {
    const name = US_STATES[s.state];
    if (!name) continue;
    const formed = s.state === input.formationState;
    const special = NO_INCOME_TAX[s.state];
    if (special === null) continue;
    const reason = formed && s.state !== 'DE' ? `The company was formed in ${name}.` : stateReason(s, name, input);
    if (!reason) continue;
    out.push({ ...returnFor(s.state, input.year), reason });
  }
  return out;
}

function stateReason(s: TaxStateFacts, name: string, total: { totalSales: number; totalPayroll: number }): string | null {
  if (s.presence) return `People work there, or the company has an office, stock or equipment in ${name}.`;
  if (s.state === 'CA') {
    if (s.payroll > Math.min(CA_PAYROLL, total.totalPayroll * 0.25)) return 'Pay to people in California is over the state’s limit.';
    if (s.sales > Math.min(CA_SALES, total.totalSales * 0.25)) return 'Sales to California customers are over the state’s limit.';
    return null;
  }
  if (s.payroll > 0) return `Someone is paid in ${name}.`;
  // most states that count sales alone start at $500,000; some start lower, so the professional confirms
  if (s.sales >= 50_000_000) return `Sales to ${name} customers are $500,000 or more. The tax professional confirms this one.`;
  return null;
}

/** One state's return, for one that was suggested or one a person added. */
export function returnFor(state: string, year: number): Omit<TaxReturnNeed, 'reason'> {
  const name = US_STATES[state]!;
  if (state === 'CA') return { key: 'CA', jurisdiction: name, form: 'Form 100', ours: true, due: taxDay(year + 1, 4, 15), extendedDue: null };
  return {
    key: state,
    jurisdiction: name,
    form: NO_INCOME_TAX[state] ?? 'Corporate income tax return',
    ours: false,
    due: state === 'TX' ? taxDay(year + 1, 5, 15) : null,
    extendedDue: null,
  };
}

export interface DelawareTax {
  byShares: number;
  byCapital: number | null;
  tax: number;
  reportFee: number;
  total: number;
}

/** Delaware's franchise tax for one class of stock: the lower of its two methods, plus the $50 report. */
export function delawareTax(input: { authorized: number; issued: number; par: number; grossAssets: number }): DelawareTax {
  const { authorized, issued, par, grossAssets } = input;
  const MAX = 20_000_000;
  const byShares =
    authorized <= 5000 ? 17_500 : authorized <= 10_000 ? 25_000 : Math.min(MAX, 25_000 + Math.ceil((authorized - 10_000) / 10_000) * 8_500);
  let byCapital: number | null = null;
  if (issued > 0 && par > 0) {
    // the assets behind each issued share, to six places; a class with a higher par value is counted at that
    const assumed = Math.round((Math.max(0, grossAssets) / 100 / issued) * 1e6) / 1e6;
    const capital = authorized * Math.max(assumed, par);
    const millions = capital <= 1_000_000 ? capital / 1_000_000 : Math.ceil(capital / 1_000_000 - 1e-9);
    byCapital = Math.min(MAX, Math.max(40_000, Math.round(millions * 40_000)));
  }
  const tax = byCapital === null ? byShares : Math.min(byShares, byCapital);
  return { byShares, byCapital, tax, reportFee: 5_000, total: tax + 5_000 };
}

export interface CaliforniaTax {
  /** California's part of all sales, in ten-thousandths. */
  shareBps: number;
  income: number;
  tax: number;
  minimum: boolean;
}

/** California's tax on its share of the year's income, 8.84%, and at least $800 after the first year. */
export function californiaTax(input: { income: number; caSales: number; totalSales: number; firstYear: boolean }): CaliforniaTax {
  const shareBps = input.totalSales > 0 ? Math.min(10_000, Math.round((input.caSales / input.totalSales) * 10_000)) : 0;
  const income = Math.round((input.income * shareBps) / 10_000);
  const computed = Math.max(0, share(income, 0.0884));
  const floor = input.firstYear ? 0 : 80_000;
  return { shareBps, income, tax: Math.max(computed, floor), minimum: computed < floor };
}
