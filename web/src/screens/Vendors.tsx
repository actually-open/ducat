import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { day, plural } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Card, EmptyState, Loadable, Money, PageHeader, SearchInput, SkeletonRows } from '../ui/primitives';
import { TxnAvatar } from './Transactions';

/**
 * Everyone the company pays: each vendor's logo, what was spent with it and when it was last paid, the most spent
 * first. A row opens that vendor's transactions.
 */
export function Vendors() {
  useDocumentTitle('Vendors');
  const { api, versions, company, currency, path } = useCompany();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const query = useQuery(() => api.vendors(), [api, versions.entries, versions.transactions]);

  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const all = query.data?.vendors ?? [];
    return needle ? all.filter((v) => v.name.toLowerCase().includes(needle)) : all;
  }, [query.data, text]);
  const open = (name: string) => navigate(path(`transactions?tab=all&q=${encodeURIComponent(name)}`));

  return (
    <>
      <PageHeader title="Vendors" subtitle="Who you pay, and how much." />
      <div className="toolbar">
        <SearchInput value={text} onChange={setText} placeholder="Filter by name" width={280} />
      </div>
      <Loadable query={query} skeleton={<Card flush><SkeletonRows rows={10} /></Card>}>
        {(data) =>
          data.vendors.length === 0 ? (
            <Card>
              <EmptyState icon="building" title="No vendors yet">
                A vendor shows here once a transaction with it is categorized.
              </EmptyState>
            </Card>
          ) : shown.length === 0 ? (
            <Card>
              <EmptyState icon="search" title="No vendors match">
                Try a different name.
              </EmptyState>
            </Card>
          ) : (
            <Card flush className="table-card">
              <table className="table vendors-table">
                <thead>
                  <tr>
                    <th className="col-logo" aria-label="Logo" />
                    <th>Vendor</th>
                    <th>Last paid</th>
                    <th className="num">Spent</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((v) => (
                    <tr
                      key={v.id}
                      className="row-click"
                      tabIndex={0}
                      onClick={() => open(v.name)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') open(v.name);
                      }}
                    >
                      <td className="col-logo">
                        <TxnAvatar name={v.name} logo={v.logo} companyId={company.id} />
                      </td>
                      <td className="txn-desc">
                        <span className="txn-title">{v.name}</span>
                        <span className="txn-sub">{plural(v.entryCount, 'entry', 'entries')}</span>
                      </td>
                      <td className="muted">{day(v.lastDate)}</td>
                      <td className="num col-amount">
                        <Money value={v.spent} currency={currency} className={v.spent === 0 ? 'faint' : undefined} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )
        }
      </Loadable>
    </>
  );
}
