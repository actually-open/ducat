import { useEffect, useState } from 'react';
import type { HistoryItem } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { channelLabel, dateTime, day, plural } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon, type IconName } from '../ui/Icon';
import { ImpactTable } from '../ui/Impact';
import { Modal, useToast } from '../ui/overlay';
import { Button, Card, EmptyState, ErrorState, Field, FormError, Input, Money, Notice, PageHeader, SkeletonRows } from '../ui/primitives';

const ICON: Record<HistoryItem['kind'], IconName> = { change: 'ledger', import: 'download', restore: 'history', save_point: 'check' };

/** A moment to put the books back to, and how to say it. */
interface Target {
  point: string;
  label: string;
}

/** What changed the books and when, and putting them back to how they were. */
export function History() {
  useDocumentTitle('History');
  const { api, versions, canPost } = useCompany();
  const [older, setOlder] = useState<HistoryItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [asking, setAsking] = useState<'save' | 'time' | null>(null);
  const more = useAction();
  const history = useQuery(() => api.history(), [api], true, [versions.entries]);
  // a refresh starts the list again from the top: pages after the first would overlap or leave a gap
  useEffect(() => {
    setOlder([]);
    setNext(history.data?.next ?? null);
  }, [history.data]);
  const items = [...(history.data?.items ?? []), ...older];

  return (
    <>
      <PageHeader
        title="History"
        actions={
          canPost && (
            <>
              <Button onClick={() => setAsking('time')} icon="history">Go to a time</Button>
              <Button variant="primary" onClick={() => setAsking('save')} icon="plus">Save point</Button>
            </>
          )
        }
      />
      <p className="muted history-intro">
        Every change to the books. Restore to put them back to how they were: nothing is deleted, and a restore can be undone here too.
      </p>
      <Card flush>
        {history.loading ? (
          <SkeletonRows rows={8} height={60} />
        ) : history.error !== undefined ? (
          <ErrorState error={history.error} onRetry={() => void history.reload()} />
        ) : items.length === 0 ? (
          <EmptyState icon="history" title="Nothing has changed the books yet">Entries, imports and restores appear here as they happen.</EmptyState>
        ) : (
          <ul className="history-list">
            {items.map((item) => (
              <li key={item.key} className="history-row">
                <span className={`history-icon is-${item.kind}`}><Icon name={ICON[item.kind]} size={15} /></span>
                <div className="history-main">
                  <p className="history-title">{item.title}</p>
                  <p className="muted history-meta">
                    {[
                      dateTime(item.startedAt),
                      item.actorLabel,
                      item.kind === 'save_point' ? 'save point' : item.actorKind === 'system' ? null : `via ${channelLabel(item.channel)}`,
                      item.posted + item.reversed > 1 ? `${item.posted.toLocaleString()} posted, ${item.reversed.toLocaleString()} reversed` : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
                {canPost && item.point && (
                  <Button
                    size="sm"
                    onClick={() => setTarget({ point: item.point!, label: item.kind === 'save_point' ? `“${item.title}”` : `just before “${item.title}”` })}
                  >
                    {item.kind === 'save_point' ? 'Restore' : item.kind === 'restore' ? 'Undo restore' : 'Restore to before'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {next && (
        <div className="history-more">
          <Button
            busy={more.busy}
            onClick={() =>
              void more.run(async () => {
                const page = await api.history({ before: next });
                setOlder((o) => [...o, ...page.items]);
                setNext(page.next);
              })
            }
          >
            Show older
          </Button>
        </div>
      )}
      <FormError message={more.error} />
      {history.data && (
        <p className="faint history-intro">Versions are kept since {dateTime(history.data.since)}. Changes before that are listed but cannot be restored to.</p>
      )}
      {asking === 'save' && <SavePointDialog onClose={() => setAsking(null)} onSaved={() => void history.reload()} />}
      {asking === 'time' && (
        <TimeDialog
          since={history.data?.since}
          onClose={() => setAsking(null)}
          onPick={(t) => {
            setAsking(null);
            setTarget(t);
          }}
        />
      )}
      {target && <RestoreDialog target={target} onClose={() => setTarget(null)} onDone={() => void history.reload()} />}
    </>
  );
}

function SavePointDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { api } = useCompany();
  const toast = useToast();
  const action = useAction();
  const [name, setName] = useState('');
  const save = () =>
    void action.run(async () => {
      await api.createSavePoint(name.trim());
      toast({ tone: 'success', title: 'Save point made', body: name.trim() });
      onSaved();
      onClose();
    });
  return (
    <Modal
      title="Name this moment"
      description="So you can put the books back to exactly how they are now."
      onClose={onClose}
      busy={action.busy}
      width={420}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>Cancel</Button>
          <Button variant="primary" onClick={save} busy={action.busy} disabled={!name.trim()}>Save</Button>
        </>
      }
    >
      <Field label="Name">
        <Input value={name} maxLength={120} autoFocus placeholder="Before the year-end cleanup" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && !action.busy && save()} />
      </Field>
      <FormError message={action.error} />
    </Modal>
  );
}

/** A local date and time as the picker writes it. */
const localValue = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function TimeDialog({ since, onClose, onPick }: { since?: string; onClose: () => void; onPick: (t: Target) => void }) {
  const [value, setValue] = useState(() => localValue(new Date()));
  const at = new Date(value);
  const valid = !Number.isNaN(at.getTime());
  return (
    <Modal
      title="Go to a time"
      description="See how the books differ from that moment before anything changes."
      onClose={onClose}
      width={420}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid} onClick={() => onPick({ point: at.toISOString(), label: dateTime(at.toISOString()) })}>Preview</Button>
        </>
      }
    >
      <Field label="Date and time">
        <Input type="datetime-local" value={value} min={since ? localValue(new Date(since)) : undefined} max={localValue(new Date())} onChange={(e) => setValue(e.target.value)} />
      </Field>
    </Modal>
  );
}

function RestoreDialog({ target, onClose, onDone }: { target: Target; onClose: () => void; onDone: () => void }) {
  const { api, currency, invalidate, refreshCompany } = useCompany();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery(() => api.previewRestore(target.point), [api, target.point]);
  const p = preview.data;
  const blocked = !!p && p.closedMonths.length > 0;

  const restore = async () => {
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      const done = await api.restoreBooks(p.point, p.revision);
      toast({ tone: 'success', title: 'Books restored', body: `${plural(done.transactionsChanged, 'transaction')} put back. Undo it from History.` });
      invalidate('transactions', 'entries', 'proposals', 'accounts');
      onDone();
      onClose();
      void refreshCompany();
    } catch (err) {
      setError(errorMessage(err));
      void preview.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Put the books back"
      description={`To ${target.label}. Nothing has changed yet.`}
      onClose={onClose}
      busy={busy}
      width={620}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" icon="history" busy={busy} disabled={!p || p.nothing || blocked || preview.refreshing} onClick={() => void restore()}>
            Restore
          </Button>
        </>
      }
    >
      {preview.loading ? (
        <SkeletonRows rows={5} />
      ) : preview.error !== undefined ? (
        <ErrorState error={preview.error} onRetry={() => void preview.reload()} />
      ) : p!.nothing ? (
        <EmptyState title="Nothing to put back">The books are the same now as they were then.</EmptyState>
      ) : (
        <div className="stack">
          {blocked && (
            <Notice tone="warn" icon="alert" title="This would change closed months">
              {p!.closedMonths.join(', ')}. Reopen {p!.closedMonths.length === 1 ? 'it' : 'them'} under Close books first.
            </Notice>
          )}
          <p>
            {[
              p!.transactionsChanged > 0 ? `${plural(p!.transactionsChanged, 'transaction')} ${p!.transactionsChanged === 1 ? 'goes' : 'go'} back to what ${p!.transactionsChanged === 1 ? 'it was' : 'they were'}` : null,
              p!.backToReview > 0 ? `${p!.backToReview.toLocaleString()} of them to the review queue` : null,
            ].filter(Boolean).join(', ') || 'Entries change, but no bank transactions do'}
            . {plural(p!.reversals + p!.reposts, 'entry', 'entries')} will be posted to do it.
            {p!.keptTransactions > 0 && ` ${plural(p!.keptTransactions, 'bank transaction')} that arrived since ${p!.keptTransactions === 1 ? 'stays' : 'stay'}.`}
          </p>
          <ImpactTable impact={p!} currency={currency} />
          {p!.transactions.length > 0 && (
            <details className="history-changes">
              <summary>{p!.transactions.length < p!.transactionsChanged ? `Largest ${p!.transactions.length} of ${p!.transactionsChanged.toLocaleString()} transactions` : 'Transactions'}</summary>
              <ul>
                {p!.transactions.map((t) => (
                  <li key={t.transactionId}>
                    <span className="history-change">
                      <span>{t.description}</span>
                      <span className="muted">{day(t.date)} · {t.from ?? 'In review'} → {t.to ?? 'In review'}</span>
                    </span>
                    <Money value={t.amount} currency={currency} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      <FormError message={error} />
    </Modal>
  );
}
