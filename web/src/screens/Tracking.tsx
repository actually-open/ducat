import { useState } from 'react';
import type { TrackingCategory, TrackingKind } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { plural } from '../lib/format';
import { TRACKING_LABEL, useTracking } from '../lib/tracking';
import { useCompany } from '../state/company';
import { useToast } from '../ui/overlay';
import { Badge, Button, Input } from '../ui/primitives';
import { SettingsBlock } from './Settings';

/**
 * Classes and departments, in company settings. Adding the first one is what makes them appear on transactions and
 * in the profit and loss; until then they show nowhere else.
 */
export function TrackingBlock() {
  const { canPost } = useCompany();
  const tracking = useTracking();
  return (
    <SettingsBlock
      title="Classes and departments"
      description="For a company with locations, product lines or teams. Once you add one, a transaction can carry it and the profit and loss can be split by it. Until then they show nowhere."
    >
      <div className="tracking-lists">
        <TrackingList kind="class" items={tracking.classes} canEdit={canPost} />
        <TrackingList kind="department" items={tracking.departments} canEdit={canPost} />
      </div>
    </SettingsBlock>
  );
}

function TrackingList({ kind, items, canEdit }: { kind: TrackingKind; items: TrackingCategory[]; canEdit: boolean }) {
  const { api, invalidate } = useCompany();
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const label = TRACKING_LABEL[kind];
  const plural_ = kind === 'class' ? 'Classes' : 'Departments';

  const act = async (key: string, fn: () => Promise<unknown>, failed: string) => {
    setBusy(key);
    try {
      await fn();
      // the lists are read with the chart of accounts
      invalidate('accounts');
      return true;
    } catch (err) {
      toast({ tone: 'error', title: failed, body: errorMessage(err) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    const clean = name.trim();
    if (!clean) return;
    if (await act('add', () => api.createTracking(kind, clean), `The ${label.toLowerCase()} could not be added`)) setName('');
  };

  return (
    <div className="tracking-list">
      <p className="tracking-list-title">{plural_}</p>
      {items.length === 0 ? (
        <p className="muted small">None.</p>
      ) : (
        <ul>
          {items.map((t) => (
            <li key={t.id} className={t.isActive ? undefined : 'is-retired'}>
              <span className="tracking-name">
                {t.name}
                {!t.isActive && <Badge>Retired</Badge>}
              </span>
              <span className="faint small">{t.lineCount ? plural(t.lineCount, 'line') : 'Unused'}</span>
              {canEdit && (
                <span className="tracking-actions">
                  {t.lineCount === 0 ? (
                    <Button size="sm" variant="ghost" busy={busy === t.id} onClick={() => void act(t.id, () => api.deleteTracking(t.id), `${t.name} could not be removed`)}>
                      Remove
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={busy === t.id}
                      title={t.isActive ? 'Offer it no more. Lines that carry it keep it.' : 'Offer it again'}
                      onClick={() => void act(t.id, () => api.updateTracking(t.id, { isActive: !t.isActive }), `${t.name} could not be changed`)}
                    >
                      {t.isActive ? 'Retire' : 'Restore'}
                    </Button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="tracking-add"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={kind === 'class' ? 'Austin, Wholesale…' : 'Engineering, Sales…'} aria-label={`New ${label.toLowerCase()}`} />
          <Button type="submit" size="sm" busy={busy === 'add'} disabled={!name.trim()}>
            Add
          </Button>
        </form>
      )}
    </div>
  );
}
