import { useState } from 'react';
import { isoToday, parseMoney } from '@florin/shared';
import type { Period, ReconcileAccount, Reconciliation } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { dateTime, fullDay, plural } from '../lib/format';
import { useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, ErrorState, Field, FormError, Input, Money, Notice, SkeletonRows, Textarea, type Tone } from '../ui/primitives';

/** Where one sign-off stands, in a word or two. */
function standing(r: Reconciliation | null, period: Period): { label: string; tone: Tone; title?: string } {
  if (!r) return { label: 'Not reconciled', tone: 'neutral' };
  if (r.changedSince !== 0) return { label: 'Changed since', tone: 'warn', title: 'Something dated on or before the statement was posted or reversed after the sign-off' };
  if (r.statementDate < period.start) return { label: 'Not this month', tone: 'neutral', title: `Last reconciled ${fullDay(r.statementDate)}` };
  if (r.difference !== 0) return { label: 'Signed off with a gap', tone: 'warn', title: r.note ?? undefined };
  return { label: 'Reconciled', tone: 'pos' };
}

/**
 * The bank and card accounts for a month's close: when each was last signed off against its statement, and a way
 * to do it. Sits on the Close screen under the checklist. `needed` names the accounts the month's close looks at
 * (those with activity by its end); the rest are shown as having nothing to reconcile yet. The open account can
 * be held by the caller, so a checklist step can open it.
 */
export function ReconcileCard({
  period,
  needed,
  openId,
  onOpen,
}: {
  period: Period;
  needed?: string[];
  openId?: string | null;
  onOpen?: (accountId: string | null) => void;
}) {
  const { api, versions, canPost } = useCompany();
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const openAccount = onOpen ? (openId ?? null) : ownOpen;
  const setOpen = (id: string | null) => (onOpen ? onOpen(id) : setOwnOpen(id));
  const accounts = useQuery(() => api.reconcileAccounts(), [api, versions.entries, versions.transactions, versions.periods, versions.accounts]);
  const isNeeded = (id: string) => !needed || needed.includes(id);
  // the ones this month needs first
  const list = [...(accounts.data ?? [])].sort((a, b) => Number(isNeeded(b.accountId)) - Number(isNeeded(a.accountId)));
  const open = list.find((a) => a.accountId === openAccount) ?? null;
  if (!accounts.loading && accounts.error === undefined && list.length === 0) return null;

  return (
    <Card flush title="Statements">
      {accounts.loading ? (
        <SkeletonRows rows={2} />
      ) : accounts.error !== undefined ? (
        <ErrorState error={accounts.error} onRetry={() => void accounts.reload()} />
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Statement</th>
                <th className="num">Balance</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {list.map((a) => {
                const quiet = !isNeeded(a.accountId) && !a.last;
                const s = quiet ? { label: 'No activity yet', tone: 'neutral' as Tone, title: `Nothing was booked to it by ${fullDay(period.end)}, so this month does not need its statement` } : standing(a.last, period);
                return (
                  <tr key={a.accountId} className={quiet ? 'faint' : undefined}>
                    <td>
                      <span className="picker-code">{a.code}</span>
                      {a.name}
                    </td>
                    <td>{a.last ? fullDay(a.last.statementDate) : <span className="faint">—</span>}</td>
                    <td className="num">{a.last ? <Money value={a.last.statementBalance} /> : <span className="faint">—</span>}</td>
                    <td>
                      <Badge tone={s.tone} title={s.title}>
                        {s.tone === 'pos' && <Icon name="check" size={11} />}
                        {s.label}
                      </Badge>
                    </td>
                    <td className="num">
                      <Button size="sm" variant={quiet ? 'ghost' : undefined} onClick={() => setOpen(a.accountId)} disabled={!canPost && !a.last}>
                        {canPost ? 'Reconcile' : 'History'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && <ReconcileDialog account={open} period={period} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function ReconcileDialog({ account, period, onClose }: { account: ReconcileAccount; period: Period; onClose: () => void }) {
  const { api, versions, invalidate, canPost, money } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const today = isoToday();
  const [date, setDate] = useState(period.end <= today ? period.end : today);
  const [balance, setBalance] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = account.subtype === 'credit_card';

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today;
  const preview = useQuery(() => api.reconcilePreview(account.accountId, date), [api, account.accountId, date, versions.entries, versions.transactions], canPost && validDate);
  const history = useQuery(() => api.reconciliations(account.accountId), [api, account.accountId, versions.entries, versions.periods]);

  const statement = parseMoney(balance);
  const p = preview.data;
  const difference = p && statement != null ? statement - p.ledgerBalance - p.inReview : null;

  const save = async () => {
    if (statement == null || !validDate) return;
    if (difference !== 0 && !note.trim()) {
      setError('The statement and the books do not agree. Say why in a note to sign off anyway.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.saveReconciliation({ accountId: account.accountId, statementDate: date, statementBalance: statement, note: note.trim() || null });
      invalidate('periods');
      await Promise.all([history.reload(), preview.reload()]);
      toast({ tone: 'success', title: `${account.name} reconciled through ${fullDay(date)}` });
      setBalance('');
      setNote('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: Reconciliation) => {
    const ok = await confirm({
      title: `Remove the ${fullDay(r.statementDate)} sign-off?`,
      body: <p>The statement and who signed it off are removed. The books themselves do not change. The removal is kept in the audit log.</p>,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteReconciliation(r.id);
      invalidate('periods');
      await history.reload();
    } catch (err) {
      toast({ tone: 'error', title: 'The sign-off could not be removed', body: errorMessage(err) });
    }
  };

  return (
    <Modal
      title={`Reconcile ${account.name}`}
      description={card ? 'Enter what the card statement says is owed on its closing date.' : 'Enter the ending balance from the bank statement.'}
      width={620}
      busy={saving}
      onClose={onClose}
      footer={
        canPost && (
          <>
            <Button onClick={onClose} disabled={saving}>
              Done
            </Button>
            <Button variant="primary" onClick={() => void save()} busy={saving} disabled={statement == null || !validDate || !p}>
              {difference != null && difference !== 0 ? 'Sign off with a note' : 'Sign off'}
            </Button>
          </>
        )
      }
    >
      {canPost && (
        <div className="reconcile-form">
          <div className="reconcile-inputs">
            <Field label="Statement date">
              <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label={card ? 'Statement balance owed' : 'Statement ending balance'}>
              <Input className="num" inputMode="decimal" placeholder="0.00" value={balance} onChange={(e) => setBalance(e.target.value)} autoFocus />
            </Field>
          </div>
          {preview.error !== undefined ? (
            <ErrorState error={preview.error} onRetry={() => void preview.reload()} />
          ) : (
            <dl className="reconcile-sums">
              <dt>In the books through {validDate ? fullDay(date) : 'that date'}</dt>
              <dd>{p ? <Money value={p.ledgerBalance} /> : '…'}</dd>
              <dt>{p && p.inReviewCount > 0 ? `Still in review (${plural(p.inReviewCount, 'transaction')})` : 'Still in review'}</dt>
              <dd>{p ? <Money value={p.inReview} blankZero /> : '…'}</dd>
              <dt>Difference</dt>
              <dd>
                {difference == null ? (
                  <span className="faint">—</span>
                ) : difference === 0 ? (
                  <span className="balance-ok">
                    <Icon name="check" size={13} />
                    Agrees
                  </span>
                ) : (
                  <span className="neg num">{money(difference, { sign: true })}</span>
                )}
              </dd>
            </dl>
          )}
          {p && p.inReviewCount > 0 && difference === 0 && (
            <p className="muted small">It agrees once the transactions in review are posted. Post them before closing the month.</p>
          )}
          {p?.existing && (
            <Notice tone="warn" icon="alert" title="Replaces a sign-off">
              {p.existing.reconciledBy} signed off this date {dateTime(p.existing.reconciledAt)} at {money(p.existing.statementBalance)}.
            </Notice>
          )}
          {difference != null && difference !== 0 && (
            <Field label="Note" hint="Why it is fine to sign off with a difference. Kept with the sign-off.">
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="A deposit in transit, cleared on the 2nd" />
            </Field>
          )}
          <FormError message={error} />
        </div>
      )}

      <h3 className="reconcile-history-title">Signed off</h3>
      {history.loading ? (
        <SkeletonRows rows={2} height={40} />
      ) : history.error !== undefined ? (
        <ErrorState error={history.error} onRetry={() => void history.reload()} />
      ) : (history.data ?? []).length === 0 ? (
        <p className="muted small">Nothing yet.</p>
      ) : (
        <ul className="reconcile-history">
          {history.data!.map((r) => (
            <li key={r.id}>
              <div>
                <p>
                  <strong>{fullDay(r.statementDate)}</strong> · <Money value={r.statementBalance} />
                  {r.difference !== 0 && <span className="neg"> · apart by {money(Math.abs(r.difference))}</span>}
                  {r.changedSince !== 0 && <span className="warn-text"> · the books moved {money(r.changedSince, { sign: true })} since</span>}
                </p>
                <p className="muted small">
                  {r.reconciledBy}, {dateTime(r.reconciledAt)}
                  {r.note ? ` · ${r.note}` : ''}
                </p>
              </div>
              {canPost && !r.final && (
                <Button size="sm" variant="ghost" onClick={() => void remove(r)}>
                  Remove
                </Button>
              )}
              {r.final && <Badge title="Its month is closed">Final</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
