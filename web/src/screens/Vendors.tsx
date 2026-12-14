import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Vendor } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day, plural } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Modal, useToast } from '../ui/overlay';
import { Button, Card, Checkbox, cx, EmptyState, FormError, Loadable, Money, PageHeader, SearchInput, SkeletonRows } from '../ui/primitives';
import { TxnAvatar } from './Transactions';

/**
 * Everyone the company pays: each vendor's logo, what was spent with it and when it was last paid, the most spent
 * first. A row opens that vendor's transactions. Two names for one business can be ticked and merged into one.
 */
export function Vendors() {
  useDocumentTitle('Vendors');
  const { api, versions, company, currency, path, canPost, invalidate } = useCompany();
  const navigate = useNavigate();
  const toast = useToast();
  const [text, setText] = useState('');
  // ticked vendors stay ticked while the filter changes, so two names with nothing in common can be merged
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [merging, setMerging] = useState(false);
  const query = useQuery(() => api.vendors(), [api, versions.entries, versions.transactions]);

  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const all = query.data?.vendors ?? [];
    return needle ? all.filter((v) => v.name.toLowerCase().includes(needle)) : all;
  }, [query.data, text]);
  const all = query.data?.vendors;
  const chosen = useMemo(() => (all ?? []).filter((v) => selected.has(v.id)), [all, selected]);
  // a vendor that is gone (merged elsewhere) is no longer ticked
  useEffect(() => {
    if (!all) return;
    setSelected((current) => {
      const ids = new Set(all.map((v) => v.id));
      const next = new Set([...current].filter((id) => ids.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [all]);
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const shownSelected = shown.length > 0 && shown.every((v) => selected.has(v.id));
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
            <Card flush className="table-card vendors-card">
              {selected.size > 0 && (
                <div className="bulk-bar">
                  <span className="bulk-count">{plural(selected.size, 'vendor')} selected</span>
                  <Button size="sm" variant="primary" disabled={chosen.length < 2} onClick={() => setMerging(true)}>
                    {chosen.length < 2 ? 'Select another to merge' : `Merge ${chosen.length} vendors`}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                    Clear
                  </Button>
                </div>
              )}
              <table className="table vendors-table">
                <thead>
                  <tr>
                    {canPost && (
                      <th className="col-check">
                        <Checkbox
                          label={text.trim() ? 'Select all shown' : 'Select all vendors'}
                          checked={shownSelected}
                          indeterminate={shown.some((v) => selected.has(v.id))}
                          onChange={(on) =>
                            setSelected((current) => {
                              const next = new Set(current);
                              for (const v of shown) on ? next.add(v.id) : next.delete(v.id);
                              return next;
                            })
                          }
                        />
                      </th>
                    )}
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
                      className={cx('row-click', selected.has(v.id) && 'is-selected')}
                      tabIndex={0}
                      onClick={() => open(v.name)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') open(v.name);
                      }}
                    >
                      {canPost && (
                        <td className="col-check" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <Checkbox label={`Select ${v.name}`} checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                        </td>
                      )}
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
      {merging && chosen.length >= 2 && (
        <MergeVendorsModal
          vendors={chosen}
          currency={currency}
          onClose={() => setMerging(false)}
          onMerge={async (keep) => {
            await api.mergeVendors({ keepId: keep.id, mergeIds: chosen.filter((v) => v.id !== keep.id).map((v) => v.id) });
            setMerging(false);
            setSelected(new Set());
            invalidate('entries', 'transactions');
            toast({ tone: 'success', title: `Merged ${plural(chosen.length, 'vendor')} into “${keep.name}”` });
          }}
        />
      )}
    </>
  );
}

/** Which of the ticked vendors to keep: the others' entries count for it from then on, under its name. */
function MergeVendorsModal({
  vendors,
  currency,
  onClose,
  onMerge,
}: {
  vendors: Vendor[];
  currency: string;
  onClose: () => void;
  onMerge: (keep: Vendor) => Promise<void>;
}) {
  // the list comes most spent first, so the first is the likeliest to keep
  const [keepId, setKeepId] = useState(vendors[0]!.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = vendors.find((v) => v.id === keepId) ?? vendors[0]!;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onMerge(keep);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Merge ${vendors.length} vendors`}
      description="Choose the name to keep. The others' entries move under it, and so do new transactions that come in under their names."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void submit()}>
            Merge into {keep.name.length > 28 ? `${keep.name.slice(0, 27)}…` : keep.name}
          </Button>
        </>
      }
    >
      <div className="choice-list merge-choices" role="radiogroup" aria-label="Vendor to keep">
        {vendors.map((v) => (
          <label key={v.id} className={cx('choice', keepId === v.id && 'is-selected')}>
            <input type="radio" name="keep" value={v.id} checked={keepId === v.id} disabled={busy} onChange={() => setKeepId(v.id)} />
            <span>
              <span className="choice-title">{v.name}</span>
              <span className="choice-detail">
                {plural(v.entryCount, 'entry', 'entries')} · <Money value={v.spent} currency={currency} />
              </span>
            </span>
          </label>
        ))}
      </div>
      <FormError message={error} />
    </Modal>
  );
}
