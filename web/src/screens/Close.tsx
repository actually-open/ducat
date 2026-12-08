import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { Period, PeriodStatus } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { dateTime, fullDay, monthLabel, plural } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, cx, EmptyState, ErrorState, Notice, PageHeader, SkeletonRows, type Tone } from '../ui/primitives';

const STATUS_LABEL: Record<PeriodStatus, string> = { open: 'Open', soft_closed: 'Soft-closed', locked: 'Locked' };
const STATUS_TONE: Record<PeriodStatus, Tone> = { open: 'neutral', soft_closed: 'warn', locked: 'pos' };

/** Where each checklist step is worked on. */
const STEP_LINK: Record<string, { to: (p: Period) => string; label: string }> = {
  feeds: { to: () => 'settings/connections', label: 'Connections' },
  review_queue: { to: (p) => `transactions?from=${p.start}&to=${p.end}`, label: 'Review inbox' },
  proposals: { to: () => 'proposals', label: 'Proposals' },
  suspense: { to: (p) => `reports/trial-balance?asOf=${p.end}`, label: 'Trial balance' },
};

export function Close() {
  const { month: monthParam } = useParams();
  const { api, versions, invalidate, canPost, path } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [changing, setChanging] = useState<PeriodStatus | null>(null);

  const periods = useQuery(() => api.periods(), [api, versions.periods, versions.entries]);
  const today = isoToday();
  // by default, the most recent month that has ended and is not locked yet
  const fallback = periods.data?.find((p) => p.end < today && p.status !== 'locked') ?? periods.data?.[0];
  const month = monthParam ?? fallback?.month;
  const period = periods.data?.find((p) => p.month === month);
  useDocumentTitle(period ? `Close ${monthLabel(period.month)}` : 'Close');

  const status = useQuery(
    () => api.closeStatus(month!),
    [api, month, versions.periods, versions.entries, versions.transactions, versions.proposals, versions.connections],
    !!month && /^\d{4}-\d{2}$/.test(month),
  );

  if (monthParam && !/^\d{4}-\d{2}$/.test(monthParam)) return <Navigate to={path('close')} replace />;

  const steps = status.data?.steps ?? [];
  const remaining = steps.filter((s) => !s.done).length;
  // locking is itself the last step, so it does not count against locking
  const blocking = steps.filter((s) => !s.done && s.key !== 'lock').length;
  const ended = period ? period.end < today : false;

  const change = async (next: PeriodStatus) => {
    if (!period) return;
    const label = monthLabel(period.month);
    const ok = await confirm(
      next === 'locked'
        ? {
            title: `Lock ${label}?`,
            body: (
              <>
                <p>Nothing can be posted, reversed or recategorized with a date in {label} while it is locked. An owner or accountant can reopen it.</p>
                {blocking > 0 && (
                  <p className="warn-text">
                    {plural(blocking, 'checklist item')} {blocking === 1 ? 'is' : 'are'} not done yet.
                  </p>
                )}
              </>
            ),
            confirmLabel: blocking > 0 ? 'Lock anyway' : 'Lock month',
            danger: blocking > 0,
          }
        : next === 'soft_closed'
          ? {
              title: `Soft-close ${label}?`,
              body: 'This marks the month as reviewed so everyone can see it is done. It does not stop entries being posted to it; lock the month for that.',
              confirmLabel: 'Soft-close',
            }
          : {
              title: `Reopen ${label}?`,
              body:
                period.status === 'locked'
                  ? 'Entries dated in this month can be posted and reversed again. Reports you have already shared for it may change.'
                  : 'The month goes back to open.',
              confirmLabel: 'Reopen',
              danger: period.status === 'locked',
            },
    );
    if (!ok) return;
    setChanging(next);
    try {
      await api.setPeriod(period.month, next);
      invalidate('periods');
      toast({ tone: 'success', title: `${label} is now ${STATUS_LABEL[next].toLowerCase()}` });
    } catch (err) {
      toast({ tone: 'error', title: `${label} could not be changed`, body: errorMessage(err) });
    } finally {
      setChanging(null);
    }
  };

  return (
    <>
      <PageHeader title="Close" />

      {periods.loading ? (
        <Card flush>
          <SkeletonRows rows={5} />
        </Card>
      ) : periods.error !== undefined ? (
        <Card>
          <ErrorState error={periods.error} onRetry={() => void periods.reload()} />
        </Card>
      ) : !periods.data || periods.data.length === 0 ? (
        <Card>
          <EmptyState icon="close" title="No months to close yet">
            Months appear here once there are entries in the ledger.
          </EmptyState>
        </Card>
      ) : (
        <div className="close-layout">
          <Card flush className="close-months">
            <ul className="month-list">
              {periods.data.map((p) => (
                <li key={p.month}>
                  <Link to={path(`close/${p.month}`)} className={cx('month-item', p.month === month && 'is-active')} aria-current={p.month === month ? 'page' : undefined}>
                    <span className="month-item-text">
                      <span className="month-item-name">{monthLabel(p.month)}</span>
                      <span className="muted small">
                        {plural(p.entryCount, 'entry', 'entries')}
                        {p.end >= today ? ' · in progress' : ''}
                      </span>
                    </span>
                    <Badge tone={STATUS_TONE[p.status]}>
                      {p.status === 'locked' && <Icon name="close" size={11} />}
                      {STATUS_LABEL[p.status]}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>

          <div className="close-detail">
            {!period ? (
              <Card>
                <EmptyState icon="search" title="There is no such month">
                  Choose a month from the list.
                </EmptyState>
              </Card>
            ) : (
              <>
                <Card>
                  <div className="close-head">
                    <div>
                      <h2 className="close-title">{monthLabel(period.month)}</h2>
                      <p className="muted">
                        {fullDay(period.start)} to {fullDay(period.end)} · {plural(period.entryCount, 'entry', 'entries')}
                        {period.lockedAt ? ` · locked ${dateTime(period.lockedAt)}` : ''}
                      </p>
                    </div>
                    <Badge tone={STATUS_TONE[period.status]}>{STATUS_LABEL[period.status]}</Badge>
                  </div>
                  {canPost && (
                    <div className="close-actions">
                      {period.status === 'open' && (
                        <Button onClick={() => void change('soft_closed')} busy={changing === 'soft_closed'} disabled={!!changing}>
                          Soft-close
                        </Button>
                      )}
                      {period.status !== 'open' && (
                        <Button onClick={() => void change('open')} busy={changing === 'open'} disabled={!!changing}>
                          Reopen
                        </Button>
                      )}
                      {period.status !== 'locked' && (
                        <Button
                          variant="primary"
                          icon="close"
                          onClick={() => void change('locked')}
                          busy={changing === 'locked'}
                          disabled={!!changing || !ended}
                          title={ended ? undefined : 'A month can only be locked after it has ended'}
                        >
                          Lock month
                        </Button>
                      )}
                      {!ended && period.status !== 'locked' && <span className="muted small">This month has not ended, so it cannot be locked yet.</span>}
                    </div>
                  )}
                </Card>

                {period.status === 'locked' && (
                  <Notice tone="pos" icon="close" title="This month is locked">
                    Nothing can be posted with a date in {monthLabel(period.month)} until it is reopened.
                  </Notice>
                )}

                <Card
                  flush
                  title="Checklist"
                  actions={steps.length > 0 && <span className="muted small">{remaining === 0 ? 'All done' : `${steps.length - remaining} of ${steps.length} done`}</span>}
                >
                  {status.loading ? (
                    <SkeletonRows rows={5} height={60} />
                  ) : status.error !== undefined ? (
                    <ErrorState error={status.error} onRetry={() => void status.reload()} />
                  ) : (
                    <ol className={cx('checklist', status.refreshing && 'is-refreshing')}>
                      {steps.map((step) => {
                        const link = STEP_LINK[step.key];
                        return (
                          <li key={step.key} className={cx('check-step', step.done && 'is-done')}>
                            <span className="check-mark" aria-label={step.done ? 'Done' : 'Not done'}>
                              {step.done && <Icon name="check" size={13} strokeWidth={2.2} />}
                            </span>
                            <div className="check-step-text">
                              <p className="check-step-title">{step.title}</p>
                              <p className="muted">{step.detail}</p>
                            </div>
                            <div className="check-step-side">
                              <Badge tone={step.owner === 'agent' ? 'accent' : 'neutral'} title={step.owner === 'agent' ? 'An agent can do this as proposals for you to approve' : 'This step needs a person'}>
                                {step.owner === 'agent' ? 'Agent can help' : 'Needs a person'}
                              </Badge>
                              {!step.done && link && (
                                <Link to={path(link.to(period))} className="link small">
                                  {link.label}
                                </Link>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </Card>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
