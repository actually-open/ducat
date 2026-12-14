import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Vendor } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day, plural } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { Modal, Tip, useToast } from '../ui/overlay';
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
  const [editingId, setEditingId] = useState<string | null>(null);
  const query = useQuery(() => api.vendors(), [api, versions.entries, versions.transactions]);

  const shown = useMemo(() => {
    const needle = text.trim().toLowerCase();
    const all = query.data?.vendors ?? [];
    return needle ? all.filter((v) => v.name.toLowerCase().includes(needle)) : all;
  }, [query.data, text]);
  const all = query.data?.vendors;
  const editing = all?.find((v) => v.id === editingId);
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
                        if (e.target === e.currentTarget && e.key === 'Enter') open(v.name);
                      }}
                    >
                      {canPost && (
                        <td className="col-check" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                          <Checkbox label={`Select ${v.name}`} checked={selected.has(v.id)} onChange={() => toggle(v.id)} />
                        </td>
                      )}
                      <td className="col-logo">
                        {canPost ? (
                          <Tip text="Change logo">
                            <button
                              type="button"
                              className="vendor-logo-button"
                              aria-label={`Change logo for ${v.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingId(v.id);
                              }}
                            >
                              <TxnAvatar name={v.name} logo={v.logo} companyId={company.id} />
                              <span className="vendor-logo-edit"><Icon name="pencil" size={12} /></span>
                            </button>
                          </Tip>
                        ) : (
                          <TxnAvatar name={v.name} logo={v.logo} companyId={company.id} />
                        )}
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
      {canPost && editing && <VendorLogoModal vendor={editing} onClose={() => setEditingId(null)} />}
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

function VendorLogoModal({ vendor, onClose }: { vendor: Vendor; onClose: () => void }) {
  const { api, company, invalidate } = useCompany();
  const toast = useToast();
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const uploaded = vendor.logo?.url;
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url);
  }, [preview]);

  const choose = (file: File) => {
    setPreview(null);
    setLoaded(false);
    if (file.size > 5 * 1024 * 1024) return action.setError('That image is over 5 MB. Choose a smaller one.');
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      return action.setError('Choose a PNG, JPEG, WebP or GIF image.');
    }
    action.setError(null);
    setPreview({ file, url: URL.createObjectURL(file) });
  };
  const save = (file: File | null) =>
    action.run(async () => {
      if (file) await api.uploadVendorLogo(vendor.id, file, file.name);
      else await api.removeVendorLogo(vendor.id);
      invalidate('entries', 'transactions');
      toast({ tone: 'success', title: file ? 'Vendor logo saved' : 'Default logo restored' });
      onClose();
    });

  return (
    <Modal
      title={`Change logo for ${vendor.name}`}
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          {uploaded && !preview && (
            <Button variant="ghost" onClick={() => void save(null)} busy={action.busy}>Use default</Button>
          )}
          <span className="spacer" />
          <Button variant="ghost" onClick={onClose} disabled={action.busy}>Cancel</Button>
          <Button variant="primary" disabled={!preview || !loaded} busy={!!preview && action.busy} onClick={() => preview && void save(preview.file)}>
            Save logo
          </Button>
        </>
      }
    >
      <div className="profile-photo vendor-logo-editor">
        {preview ? (
          <span className="txn-avatar has-logo">
            <img
              key={preview.url}
              src={preview.url}
              alt="New logo preview"
              onLoad={() => setLoaded(true)}
              onError={() => {
                setPreview(null);
                action.setError('Could not open that image. Choose another file.');
              }}
            />
          </span>
        ) : (
          <TxnAvatar name={vendor.name} logo={vendor.logo} companyId={company.id} />
        )}
        <div className="stack">
          <div className="profile-photo-actions">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) choose(file);
              }}
            />
            <Button icon="upload" onClick={() => input.current?.click()} disabled={action.busy}>Choose image</Button>
            {uploaded && <a className="link small" href={uploaded} target="_blank" rel="noreferrer">View current image</a>}
          </div>
          <p className="muted small">PNG, JPEG, WebP or GIF, up to 5 MB.</p>
        </div>
      </div>
      <FormError message={action.error} />
    </Modal>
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
