import type { LedgerImpact } from '@florin/shared';
import { useState } from 'react';
import { Button, Money } from './primitives';

const SHOWN = 8;

/** What a restore or a change set would do to the books: net income, the banks, then each account it moves. */
export function ImpactTable({ impact, currency }: { impact: LedgerImpact; currency: string }) {
  const [all, setAll] = useState(false);
  const accounts = all ? impact.accounts : impact.accounts.slice(0, SHOWN);
  return (
    <div className="impact">
      <dl className="facts">
        <div className="fact impact-total">
          <dt>Net income change</dt>
          <dd><Money value={impact.netIncomeChange} currency={currency} sign /></dd>
        </div>
        <div className="fact">
          <dt>Bank and card balances</dt>
          <dd>{impact.bankChange === 0 ? <span className="muted">No change</span> : <Money value={impact.bankChange} currency={currency} sign />}</dd>
        </div>
        {accounts.map((a) => (
          <div key={a.accountId} className="fact">
            <dt>{a.name}</dt>
            <dd><Money value={a.change} currency={currency} sign /></dd>
          </div>
        ))}
      </dl>
      {impact.accounts.length > SHOWN && !all && (
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>Show all {impact.accounts.length} accounts</Button>
      )}
    </div>
  );
}
