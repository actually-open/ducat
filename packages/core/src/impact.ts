/** What a set of changes would do to the books, account by account: shown before a restore or a change set goes in. */
export interface AccountImpact {
  accountId: string;
  code: string;
  name: string;
  type: string;
  /** Minor units, in the account's own direction: up is more of what the account holds. */
  change: number;
}

export interface LedgerImpact {
  netIncomeChange: number;
  bankChange: number;
  /** Largest first; accounts that come out even are left out. */
  accounts: AccountImpact[];
}

const INCOME = new Set(['income', 'other_income']);
const SPENDING = new Set(['expense', 'cogs', 'other_expense']);
const MONEY = new Set(['bank', 'credit_card', 'processor']);

/** `net` is debits less credits. */
export function ledgerImpact(rows: { id: string; code: string; name: string; type: string; subtype: string | null; net: number }[]): LedgerImpact {
  const moved = rows.filter((r) => Number(r.net) !== 0);
  // `|| 0` so that nothing is 0, never -0
  return {
    netIncomeChange: moved.filter((r) => INCOME.has(r.type) || SPENDING.has(r.type)).reduce((sum, r) => sum - Number(r.net), 0) || 0,
    bankChange: moved.filter((r) => MONEY.has(r.subtype ?? '')).reduce((sum, r) => sum + Number(r.net), 0) || 0,
    accounts: moved
      .map((r) => ({
        accountId: r.id,
        code: r.code,
        name: r.name,
        type: r.type,
        change: r.type === 'asset' || SPENDING.has(r.type) ? Number(r.net) : -Number(r.net),
      }))
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change)),
  };
}
