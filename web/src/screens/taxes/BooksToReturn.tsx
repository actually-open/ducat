import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { TaxMappingRow } from '@florin/shared';
import { useCompany } from '../../state/company';
import { Badge, Button, Card, EmptyState, Segmented, Select, type Tone } from '../../ui/primitives';
import { usd, useTaxes } from './shared';

const STATUS: Record<TaxMappingRow['status'], { label: string; tone: Tone }> = {
  standard: { label: 'Standard', tone: 'neutral' },
  approved: { label: 'Approved', tone: 'pos' },
  proposed: { label: 'Check this', tone: 'warn' },
  unmapped: { label: 'No line yet', tone: 'warn' },
  holding: { label: 'Uncategorized', tone: 'neg' },
};

/** The groups of lines an account may go on; the server holds to the same rule. */
const GROUPS: Record<TaxMappingRow['type'], string[]> = {
  income: ['income'], other_income: ['income'],
  cogs: ['cogs', 'deduction'], expense: ['cogs', 'deduction'], other_expense: ['cogs', 'deduction'],
  asset: ['asset'], liability: ['liability'], equity: ['equity'],
};

/** Every account with a figure, and the line of the return it goes on. */
export function BooksToReturn() {
  const { v, act, busy } = useTaxes();
  const { api, path } = useCompany();
  const [view, setView] = useState<'accounts' | 'lines'>('accounts');
  const open = v.mappings.filter((m) => m.amount !== 0 && (m.status === 'proposed' || m.status === 'unmapped'));
  const suggested = open.filter((m) => m.line);
  const map = (rows: { accountId: string; line: string }[], done: string) => act(() => api.taxes.map(v.year, rows), done);

  if (v.mappings.length === 0) {
    return (
      <EmptyState icon="ledger" title={`Nothing in the books for ${v.year}`}>
        Accounts appear here once they have activity.
      </EmptyState>
    );
  }
  return (
    <>
      <Card
        flush
        title={view === 'accounts' ? 'Where each account goes' : 'Form 1120, line by line'}
        actions={
          <>
            {view === 'accounts' && v.can.decide && suggested.length > 1 && (
              <Button size="sm" busy={busy} onClick={() => void map(suggested.map((m) => ({ accountId: m.accountId, line: m.line! })), `${suggested.length} accounts placed`)}>
                {`Approve ${suggested.length} suggestions`}
              </Button>
            )}
            <Segmented
              label="Show"
              value={view}
              onChange={setView}
              items={[
                { key: 'accounts', label: 'Accounts' },
                { key: 'lines', label: 'Lines' },
              ]}
            />
          </>
        }
      >
        <div className="table-scroll">
          {view === 'accounts' ? (
            <table className="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">In the books</th>
                  <th>Line on the return</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {[...v.mappings]
                  .sort((a, b) => Number(open.includes(b) || b.status === 'holding') - Number(open.includes(a) || a.status === 'holding'))
                  .map((m) => (
                    <tr key={m.accountId}>
                      <td>
                        <Link to={path(`chart/${m.accountId}?from=${v.year}-01-01&to=${v.year}-12-31`)}>
                          <span className="picker-code">{m.code}</span>
                          {m.name}
                        </Link>
                      </td>
                      <td className="num">{usd(m.amount)}</td>
                      <td>
                        {m.status === 'holding' ? (
                          <Link to={path('transactions?tab=review')}>Give these a category first</Link>
                        ) : v.can.decide ? (
                          <Select
                            className="tax-line-select"
                            aria-label={`Line for ${m.name}`}
                            value={m.line ?? ''}
                            disabled={busy}
                            onChange={(e) => e.target.value && void map([{ accountId: m.accountId, line: e.target.value }], `${m.name} placed`)}
                          >
                            {!m.line && <option value="">Choose a line</option>}
                            {v.lineOptions
                              .filter((l) => GROUPS[m.type].includes(l.group))
                              .map((l) => (
                                <option key={l.key} value={l.key}>
                                  {l.label}
                                </option>
                              ))}
                          </Select>
                        ) : (
                          m.lineLabel
                        )}
                      </td>
                      <td>
                        <Badge tone={m.amount === 0 && m.status !== 'approved' ? 'neutral' : STATUS[m.status].tone} title={m.reason ?? undefined}>
                          {m.amount === 0 && (m.status === 'proposed' || m.status === 'unmapped') ? 'Nothing in it' : STATUS[m.status].label}
                        </Badge>
                        {m.status === 'proposed' && m.amount !== 0 && m.reason && <span className="tax-sub">{m.reason}</span>}
                      </td>
                      <td className="num">
                        {m.status === 'proposed' && m.amount !== 0 && m.line && v.can.decide && (
                          <Button size="sm" disabled={busy} onClick={() => void map([{ accountId: m.accountId, line: m.line! }], `${m.name} approved`)}>
                            Approve
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Line</th>
                  <th>From</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {v.figures.lines.map((l) => (
                  <tr key={l.key}>
                    <td>{l.label}</td>
                    <td className="faint">
                      {l.accounts.map((a) => a.name).join(', ') || (l.key === 'L25' ? 'Income kept in the books' : l.key === '12' ? 'Officer pay, from your answers' : '—')}
                    </td>
                    <td className="num">{usd(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
      <p className="tax-text">Line figures are from the books, before tax adjustments. A line you choose is used again next year, until someone changes it.</p>
    </>
  );
}
