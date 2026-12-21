import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { HistoryChange, HistoryItem, RestoreTransactionChange } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { actorName, channelLabel, dateTime, day, plural } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon, type IconName } from '../ui/Icon';
import { ImpactTable } from '../ui/Impact';
import { Modal, useToast } from '../ui/overlay';
import { Button, Card, EmptyState, ErrorState, Field, FormError, Input, Money, Notice, PageHeader, SkeletonRows } from '../ui/primitives';

const ICON: Record<HistoryItem['kind'], IconName> = { change: 'ledger', import: 'download', restore: 'history', undo: 'history', save_point: 'check' };

/** A moment to put the books back to, and how to say it. */
interface Target {
  point: string;
  label: string;
}

/** A change to undo, or only some of the things in it. */
interface Undoing {
  key: string;
  title: string;
  only?: string[];
}

/** What changed the books and when, undoing any one of them, and putting everything back to a moment. */
export function History() {
  useDocumentTitle('History');
  const { api, versions, canPost } = useCompany();
  const [older, setOlder] = useState<HistoryItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [undoing, setUndoing] = useState<Undoing | null>(null);
  const [open, setOpen] = useState<string | null>(null);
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
        Undo any change on its own, and everything since stays as it is. Nothing is deleted, so an undo can be undone too.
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
              <li key={item.key} className="history-item">
                <div className="history-row">
                  <span className={`history-icon is-${item.kind}`}><Icon name={ICON[item.kind]} size={15} /></span>
                  <div className="history-main">
                    <p className="history-title">{item.title}</p>
                    <p className="muted history-meta">
                      {[
                        dateTime(item.startedAt),
                        actorName(item.actorLabel),
                        item.kind === 'save_point' ? 'save point' : item.actorKind === 'system' ? null : `via ${channelLabel(item.channel)}`,
                        item.changes > 1 ? plural(item.changes, 'change') : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {item.kind === 'save_point' ? (
                    canPost && item.point && <Button size="sm" onClick={() => setTarget({ point: item.point!, label: `“${item.title}”` })}>Restore</Button>
                  ) : (
                    <div className="history-actions">
                      <Button size="sm" variant="ghost" aria-expanded={open === item.key} onClick={() => setOpen((k) => (k === item.key ? null : item.key))}>
                        {open === item.key ? 'Hide' : 'Details'}
                      </Button>
                      {canPost &&
                        (item.undoable > 0 ? (
                          <Button size="sm" onClick={() => setUndoing({ key: item.key, title: item.title })}>Undo</Button>
                        ) : (
                          <span className="faint history-done">Can’t undo</span>
                        ))}
                    </div>
                  )}
                </div>
                {open === item.key && (
                  <ChangeList
                    item={item}
                    onUndo={(c) => setUndoing({ key: item.key, title: c.description, only: [c.id] })}
                    onRestore={item.point && canPost ? () => setTarget({ point: item.point!, label: `just before “${item.title}”` }) : undefined}
                  />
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
        <p className="faint history-intro">The whole books can be put back to any moment since {dateTime(history.data.since)}. Single changes can be undone however old they are.</p>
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
      {undoing && <UndoDialog undoing={undoing} onClose={() => setUndoing(null)} onDone={() => void history.reload()} />}
      {target && <RestoreDialog target={target} onClose={() => setTarget(null)} onDone={() => void history.reload()} />}
    </>
  );
}

/** The separate things one step did, each of which can be undone alone. */
function ChangeList({ item, onUndo, onRestore }: { item: HistoryItem; onUndo: (c: HistoryChange) => void; onRestore?: () => void }) {
  const { api, currency, canPost, path, versions } = useCompany();
  const changes = useQuery(() => api.historyChanges(item.key), [api, item.key], true, [versions.entries]);
  return (
    <div className="history-detail">
      {changes.loading ? (
        <SkeletonRows rows={Math.min(item.changes, 3)} />
      ) : changes.error !== undefined ? (
        <ErrorState error={changes.error} onRetry={() => void changes.reload()} />
      ) : (
        <ul>
          {changes.data!.map((c) => (
            <li key={c.id}>
              <span className="history-change">
                <Link to={path(`ledger/${c.entryId}`)}>{c.description}</Link>
                <span className="muted">
                  {day(c.date)} · {c.from || c.to ? `${c.from ?? (c.transactionId ? 'In review' : 'Not in the books')} → ${c.to ?? (c.transactionId ? 'In review' : 'Reversed')}` : 'No category'}
                </span>
              </span>
              <Money value={c.amount} currency={currency} />
              {canPost && (c.blocked ? <span className="faint history-done">{c.blocked}</span> : <Button size="sm" onClick={() => onUndo(c)}>Undo</Button>)}
            </li>
          ))}
        </ul>
      )}
      {changes.data && changes.data.length < item.changes && <p className="faint">The largest {changes.data.length} of {item.changes.toLocaleString()} are shown.</p>}
      {onRestore && <Button size="sm" variant="ghost" icon="history" onClick={onRestore}>Put the whole books back to before this</Button>}
    </div>
  );
}

function UndoDialog({ undoing, onClose, onDone }: { undoing: Undoing; onClose: () => void; onDone: () => void }) {
  const { api, currency, invalidate, refreshCompany } = useCompany();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery(() => api.previewUndo(undoing.key, undoing.only), [api, undoing.key, undoing.only]);
  const p = preview.data;

  const undo = async () => {
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      const done = await api.undoChange(undoing.key, p.revision, undoing.only);
      toast({ tone: 'success', title: done.changes === 1 ? 'Change undone' : `${plural(done.changes, 'change')} undone`, body: 'You can undo this from History too.' });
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
      title={`Undo “${undoing.title}”`}
      description="Only this is taken back. Nothing has changed yet."
      onClose={onClose}
      busy={busy}
      width={620}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" icon="history" busy={busy} disabled={!p || p.changes === 0 || preview.refreshing} onClick={() => void undo()}>
            {p && p.changes > 1 ? `Undo ${p.changes.toLocaleString()} changes` : 'Undo'}
          </Button>
        </>
      }
    >
      {preview.loading ? (
        <SkeletonRows rows={4} />
      ) : preview.error !== undefined ? (
        <ErrorState error={preview.error} onRetry={() => void preview.reload()} />
      ) : (
        <div className="stack">
          {p!.skipped.length > 0 && (
            <Notice tone="warn" icon="alert" title={p!.changes ? 'Some of it stays as it is' : 'There is nothing left to undo here'}>
              {p!.skipped.map((s) => `${s.reason}: ${s.count.toLocaleString()}`).join('. ')}.
            </Notice>
          )}
          {p!.postedIn && <Notice icon="close">The month is closed, so the correction is dated in {p!.postedIn}.</Notice>}
          {p!.changes > 0 && <ImpactTable impact={p!} currency={currency} />}
          {p!.transactions.length > 0 && <TransactionChanges transactions={p!.transactions} total={p!.transactionsChanged} />}
        </div>
      )}
      <FormError message={error} />
    </Modal>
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

/** Format a Date as `YYYY-MM-DDTHH:mm` in the company's time zone (or browser local when unset). */
function pickerValue(d: Date, timeZone?: string | null): string {
  if (!timeZone) {
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }
  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)) {
    parts[p.type] = p.value;
  }
  const hh = parts.hour === '24' ? '00' : (parts.hour ?? '00');
  return `${parts.year}-${parts.month}-${parts.day}T${hh}:${parts.minute}`;
}

/** Parse a `datetime-local` value (`YYYY-MM-DDTHH:mm`) in the company's time zone (or browser local when unset). */
function parsePickerValue(value: string, timeZone?: string | null): Date {
  if (!timeZone) return new Date(value);
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return new Date(Number.NaN);
  const targetMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  // Refine UTC guess against the wall clock in `timeZone` (converges in 1–2 steps, including across DST).
  let guess = targetMs;
  for (let i = 0; i < 3; i++) {
    const wall = pickerValue(new Date(guess), timeZone);
    const wm = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wall);
    if (!wm) break;
    const wallMs = Date.UTC(Number(wm[1]), Number(wm[2]) - 1, Number(wm[3]), Number(wm[4]), Number(wm[5]));
    const diff = targetMs - wallMs;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

function TimeDialog({ since, onClose, onPick }: { since?: string; onClose: () => void; onPick: (t: Target) => void }) {
  const { company } = useCompany();
  const tz = company.timeZone;
  const [value, setValue] = useState(() => pickerValue(new Date(), tz));
  const at = parsePickerValue(value, tz);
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
          <Button variant="primary" disabled={!valid} onClick={() => onPick({ point: at.toISOString(), label: dateTime(at.toISOString(), tz) })}>Preview</Button>
        </>
      }
    >
      <Field label={tz ? `Date and time (${tz})` : 'Date and time'}>
        <Input type="datetime-local" value={value} min={since ? pickerValue(new Date(since), tz) : undefined} max={pickerValue(new Date(), tz)} onChange={(e) => setValue(e.target.value)} />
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
          {p!.transactions.length > 0 && <TransactionChanges transactions={p!.transactions} total={p!.transactionsChanged} />}
        </div>
      )}
      <FormError message={error} />
    </Modal>
  );
}

function TransactionChanges({ transactions, total }: { transactions: RestoreTransactionChange[]; total: number }) {
  const { currency } = useCompany();
  return (
    <details className="history-changes">
      <summary>{transactions.length < total ? `Largest ${transactions.length} of ${total.toLocaleString()} transactions` : 'Transactions'}</summary>
      <ul>
        {transactions.map((t) => (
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
  );
}
