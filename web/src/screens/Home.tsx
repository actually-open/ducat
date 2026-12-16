import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { AuditEvent } from '@florin/shared';
import { auditActionLabel, channelLabel, monthLabel, plural, splitAccountName, timeAgo } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { q } from '../lib/queries';
import { quickBooksStarted, setQuickBooksStarted } from '../lib/quickbooks-start';
import quickBooksLogo from '../assets/providers/quickbooks.svg';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { CashTrendChart } from '../ui/charts';
import { Icon, type IconName } from '../ui/Icon';
import { BigMoney, Card, cx, EmptyState, IconButton, LinkButton, Loadable, Money, PageHeader, SkeletonRows } from '../ui/primitives';

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Good evening';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** How far back the cash chart can look; the report carries every day back to the first bank movement, up to five years. */
const RANGES = [
  { key: '1W', days: 7, label: 'Past week', since: 'a week ago' },
  { key: '1M', days: 30, label: 'Past month', since: 'a month ago' },
  { key: '3M', days: 90, label: 'Past 3 months', since: '3 months ago' },
  { key: '6M', days: 182, label: 'Past 6 months', since: '6 months ago' },
  { key: '1Y', days: 365, label: 'Past year', since: 'a year ago' },
  { key: '2Y', days: 730, label: 'Past 2 years', since: '2 years ago' },
  { key: 'All', days: Infinity, label: 'All time', since: 'the start' },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

/** The ranges worth offering for a trend this long: each one that shows more than the one before it. */
const rangesFor = (length: number) =>
  RANGES.filter((r, i) => i === 0 || (r.days === Infinity ? length - 1 > 365 : length - 1 > (RANGES[i - 1]!.days as number)));

/** At most about 400 points, so a long range draws as quickly as a short one; the last day is always kept. */
function thin<T>(points: T[]): T[] {
  const step = Math.ceil(points.length / 400);
  if (step <= 1) return points;
  return points.filter((_, i) => (points.length - 1 - i) % step === 0);
}

const ACTOR_ICON: Record<string, IconName> = { user: 'check', agent: 'sparkle', rule: 'rules', system: 'refresh' };

function activityLine(event: AuditEvent, money: (n: number) => string): { title: string; to: string | null } {
  const detail = (event.detail ?? {}) as Record<string, unknown>;
  let title = auditActionLabel(event.action);
  if (event.action === 'entry.posted' && typeof detail.entryNumber === 'number') {
    title = `Posted entry #${detail.entryNumber}${typeof detail.total === 'number' ? ` for ${money(detail.total)}` : ''}`;
  } else if (typeof detail.summary === 'string') title = `${title}: ${detail.summary}`;
  else if (typeof detail.name === 'string') title = `${title}: ${detail.name}`;
  const to =
    event.objectId && event.objectType === 'entry'
      ? `ledger/${event.objectId}`
      : event.objectId && event.objectType === 'proposal'
        ? `proposals/${event.objectId}`
        : event.objectType === 'rule'
          ? 'rules'
          : event.objectType === 'period'
            ? 'close'
            : null;
  return { title, to };
}

export function Home() {
  const { api, company, currency, money, path, versions, canPost } = useCompany();
  const { session } = useSession();
  useDocumentTitle(company.name);
  const [range, setRange] = useState<RangeKey>('3M');
  const [pointed, setPointed] = useState<{ date: string; cash: number } | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);

  const cash = useQuery(...q.cash(api, versions));
  const connections = useQuery(...q.connections(api, versions));
  const checks = useQuery(...q.checks(api, versions));
  const activity = useQuery(...q.activity(api, versions));

  const counts = company.counts;
  const untouched =
    connections.data !== undefined &&
    connections.data.connections.length === 0 &&
    counts.posted + counts.needs_review + counts.pending + counts.proposed + counts.excluded === 0 &&
    cash.data !== undefined &&
    cash.data.totalCash === 0 &&
    (activity.data?.length ?? 0) <= 1;

  const firstName = session?.user.name.split(/\s+/)[0] ?? '';

  if (untouched) return <GetStarted />;

  const attention: { key: string; icon: IconName; tone: 'accent' | 'warn' | 'neg'; title: string; detail?: string; to: string }[] = [];
  if (counts.needs_review > 0) {
    attention.push({
      key: 'review',
      icon: 'inbox',
      tone: 'accent',
      title: `${plural(counts.needs_review, 'transaction')} ${counts.needs_review === 1 ? 'needs' : 'need'} a category`,
      detail: 'Review suggestions or pick a category.',
      to: path('transactions'),
    });
  }
  if (counts.openProposals > 0) {
    attention.push({
      key: 'proposals',
      icon: 'proposals',
      tone: 'accent',
      title: `${plural(counts.openProposals, 'proposal')} waiting for your review`,
      detail: 'Changes your agents would like to make.',
      to: path('proposals'),
    });
  }
  for (const c of connections.data?.connections ?? []) {
    if (c.status === 'error') {
      attention.push({
        key: `conn-${c.id}`,
        icon: 'alert',
        tone: 'neg',
        title: `${c.displayName} stopped syncing`,
        detail: c.lastError ?? undefined,
        to: path('accounts'),
      });
    }
  }
  for (const b of connections.data?.balances ?? []) {
    if (b.difference != null && b.difference !== 0) {
      attention.push({
        key: `bal-${b.sourceAccountId}`,
        icon: 'bank',
        tone: 'warn',
        title: `${b.name} is off by ${money(Math.abs(b.difference))}`,
        detail: `The bank reports ${money(b.reported ?? 0)}; the ledger plus unposted activity comes to ${money(b.ledger + b.unposted)}.`,
        to: path('accounts'),
      });
    }
  }

  // what the checks find beyond the review queue and the bank balances, which are listed above already
  for (const p of checks.data?.problems ?? []) {
    if (p.code === 'bank_mismatch' || p.code === 'old_review') continue;
    // what is dated in a closed month is for a person, on the transactions it is about
    const to = p.code === 'after_close' ? path('transactions?tab=all') : path('fix');
    attention.push({ key: `chk-${p.code}-${p.title}`, icon: 'alert', tone: p.severity === 'high' ? 'neg' : 'warn', title: p.title, detail: p.detail, to });
  }

  return (
    <>
      <PageHeader
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        actions={
          <Link to={path('build')} className="home-own">
            <span className="home-own-icon">
              <Icon name="hammer" size={17} />
            </span>
            <span className="home-own-text">
              <span className="home-own-ask">Don’t like our dashboard?</span>
              <span className="home-own-do">Build your own</span>
            </span>
            <Icon name="chevronRight" size={15} className="faint" />
          </Link>
        }
      />
      <FromQuickBooks />

      <div className="home-top">
        <Card className="home-cash">
          <Loadable query={cash} skeleton={<div className="skeleton-block" style={{ height: 380 }} />}>
            {(c) => {
              const offered = rangesFor(c.trend.length);
              const span = offered.find((r) => r.key === range) ?? offered[offered.length - 1]!;
              const shown = thin(span.days === Infinity ? c.trend : c.trend.slice(-(span.days + 1)));
              const first = shown[0];
              // the day under the pointer, when there is one, is what the figures above the chart describe
              const at = pointed && shown.some((p) => p.date === pointed.date) ? pointed : null;
              const value = at ? at.cash : c.totalCash;
              const change = first ? value - first.cash : 0;
              const percent = first && first.cash > 0 ? (change / first.cash) * 100 : null;
              // the colour follows the whole span, as the line does, not the day being pointed at
              const down = first !== undefined && c.totalCash < first.cash;
              return (
                <div className={down ? 'tone-down' : 'tone-up'}>
                  <p className="stat-label">Cash</p>
                  <BigMoney value={value} currency={currency} />
                  {first && (
                    <p className="home-cash-change">
                      <span className={cx('home-delta', change > 0 && 'is-up', change < 0 && 'is-down')} title={change > 0 ? 'Up' : change < 0 ? 'Down' : undefined}>
                        {change !== 0 && (
                          <svg className="home-delta-arrow" width="9" height="8" viewBox="0 0 9 8" aria-hidden="true">
                            <path d="M4.5 0 9 8H0Z" />
                          </svg>
                        )}
                        <span className="num">
                          {money(Math.abs(change))}
                          {percent != null && ` (${Math.abs(percent).toFixed(2)}%)`}
                        </span>
                      </span>
                      <span className="home-cash-span">{at ? `since ${span.since}` : span.label}</span>
                    </p>
                  )}
                  <CashTrendChart points={shown} currency={currency} height={250} onHover={setPointed} />
                  {c.trend.length > 31 && (
                    <div className="range-tabs" role="radiogroup" aria-label="How far back the chart goes">
                      {offered.map((r) => (
                        <button key={r.key} type="button" role="radio" aria-checked={r.key === range} className={cx('range-tab', r.key === range && 'is-active')} onClick={() => setRange(r.key)}>
                          {r.key}
                        </button>
                      ))}
                    </div>
                  )}
                  {c.cashTransactionsInReview > 0 && (
                    <p className="home-cash-note">
                      <Icon name="info" size={14} />
                      <span>
                        This is what your banks hold today. It counts{' '}
                        <Link to={path('transactions')} className="link">
                          {plural(c.cashTransactionsInReview, 'transaction')} still in review
                        </Link>{' '}
                        ({money(c.cashNotYetPosted, { sign: true })} net).
                      </span>
                    </p>
                  )}
                </div>
              );
            }}
          </Loadable>
        </Card>

        <Card
          title="Accounts"
          flush
          className="home-accounts-card"
          actions={
            <Link to={path('accounts')} className="card-link">
              Manage
            </Link>
          }
        >
          <Loadable query={cash} rows={4}>
            {(c) => {
              const sorted = [...c.accounts].sort((x, y) => y.balance - x.balance);
              const holding = sorted.filter((a) => a.balance !== 0);
              const empty = sorted.filter((a) => a.balance === 0);
              // with nothing in any of them there is nothing to fold away
              const rows = holding.length === 0 || showEmpty ? sorted : holding;
              if (sorted.length === 0) {
                return (
                  <EmptyState icon="bank" title="No bank accounts yet" action={<LinkButton to={path('accounts')} size="sm">Add account</LinkButton>}>
                    Link a bank and its balance shows here.
                  </EmptyState>
                );
              }
              return (
                <>
                  <ul className="home-accounts">
                    {rows.map((a) => {
                      const { base, mask } = splitAccountName(a.name);
                      const share = c.totalCash > 0 ? Math.max(0, Math.min(1, a.balance / c.totalCash)) : 0;
                      return (
                        <li key={a.accountId}>
                          <Link to={path(`chart/${a.accountId}`)} className="home-account">
                            <span className="home-account-line">
                              <span className="home-account-name">
                                {base}
                                {mask && <span className="home-account-mask">{mask}</span>}
                              </span>
                              <Money value={a.balance} currency={currency} muted={a.balance === 0} />
                            </span>
                            {a.balance > 0 && (
                              <span className="home-account-bar" aria-hidden="true">
                                <span style={{ width: `${Math.max(2, share * 100)}%` }} />
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                  {holding.length > 0 && empty.length > 0 && (
                    <button type="button" className="home-accounts-more" aria-expanded={showEmpty} onClick={() => setShowEmpty((v) => !v)}>
                      {showEmpty ? 'Hide' : 'Show'} {plural(empty.length, 'empty account')}
                    </button>
                  )}
                </>
              );
            }}
          </Loadable>
        </Card>
      </div>

      <Loadable query={cash} skeleton={<div className="home-stats">{[0, 1, 2, 3].map((i) => <div key={i} className="home-stat skeleton-block" style={{ height: 104 }} />)}</div>}>
        {(c) => {
          const month = monthLabel(isoToday().slice(0, 7)).split(' ')[0];
          const burn = c.averageMonthlyNet;
          const runway =
            c.runwayMonths != null ? (c.runwayMonths >= 36 ? '3+ years' : `${c.runwayMonths.toFixed(1)} months`) : burn < 0 ? 'Out of cash' : burn === 0 ? 'Too early to say' : 'Not burning';
          const runwayHow =
            'From the average of the last three full months, leaving out money raised or borrowed.' +
            (c.cashTransactionsInReview > 0 ? ' Provisional: a deposit still in review counts as income unless it is suggested as money raised or borrowed.' : '');
          return (
            <div className="home-stats">
              <div className="home-stat">
                <p className="stat-label">Money in</p>
                <p className="home-stat-value num">{money(Math.abs(c.thisMonth.moneyIn))}</p>
                <p className="home-stat-sub">{month} so far</p>
              </div>
              <div className="home-stat">
                <p className="stat-label">Money out</p>
                <p className="home-stat-value num">{money(Math.abs(c.thisMonth.moneyOut))}</p>
                <p className="home-stat-sub">
                  Net <Money value={c.thisMonth.net} currency={currency} colored sign className={c.thisMonth.net < 0 ? 'neg' : undefined} />
                </p>
              </div>
              <div className="home-stat" title={runwayHow}>
                <p className="stat-label">Runway</p>
                <p className="home-stat-value">{runway}</p>
                <p className="home-stat-sub">
                  {burn < 0 ? <>Burning <span className="num">{money(-burn)}</span> a month</> : burn > 0 ? <>Up <span className="num">{money(burn)}</span> a month</> : 'No full month to average yet'}
                </p>
              </div>
              <div className="home-stat">
                <p className="stat-label">Cards owed</p>
                <p className="home-stat-value num">{money(Math.abs(c.creditCardsOwed))}</p>
                <p className="home-stat-sub">
                  {c.creditCardsOwed > 0 ? (
                    <>
                      <span className="num">{money(c.totalCash - c.creditCardsOwed)}</span> cash after cards
                    </>
                  ) : c.creditCardsOwed < 0 ? (
                    'In credit: payments are ahead'
                  ) : (
                    'Nothing owed'
                  )}
                </p>
              </div>
            </div>
          );
        }}
      </Loadable>

      <div className="grid grid-2">
        <Card
          title="Needs your attention"
          flush
          actions={
            canPost && (checks.data?.problems.length ?? 0) > 0 ? (
              <LinkButton to={path('fix')} size="sm" variant="primary" icon="sparkle">
                Fix it
              </LinkButton>
            ) : undefined
          }
        >
          {connections.loading ? (
            <SkeletonRows rows={3} />
          ) : attention.length === 0 ? (
            <EmptyState icon="check" title="You are all caught up">
              Nothing is waiting for review and every connection agrees with the books.
            </EmptyState>
          ) : (
            <ul className="attention">
              {attention.map((item) => (
                <li key={item.key}>
                  <Link to={item.to} className="attention-item">
                    <span className={cx('attention-icon', `tone-${item.tone}`)}>
                      <Icon name={item.icon} size={16} />
                    </span>
                    <span className="attention-text">
                      <span className="attention-title">{item.title}</span>
                      {item.detail && <span className="attention-detail">{item.detail}</span>}
                    </span>
                    <Icon name="chevronRight" size={15} className="faint" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent activity" flush actions={<Link to={path('ledger')} className="card-link">Open ledger</Link>}>
          <Loadable query={activity} rows={5}>
            {(events) =>
              events.length === 0 ? (
                <EmptyState icon="history" title="No activity yet">
                  Entries, approvals and rule changes will show up here as they happen.
                </EmptyState>
              ) : (
                <ul className="activity">
                  {events.map((event) => {
                    const line = activityLine(event, (n) => money(n));
                    const body = (
                      <>
                        <span className="activity-icon">
                          <Icon name={ACTOR_ICON[event.actorKind] ?? 'dot'} size={14} />
                        </span>
                        <span className="activity-text">
                          <span className="activity-title">{line.title}</span>
                          <span className="activity-detail">
                            {event.actorLabel} · {channelLabel(event.channel)}
                          </span>
                        </span>
                        <time className="activity-time" dateTime={event.createdAt}>
                          {timeAgo(event.createdAt)}
                        </time>
                      </>
                    );
                    return (
                      <li key={event.id}>
                        {line.to ? (
                          <Link to={path(line.to)} className="activity-item">
                            {body}
                          </Link>
                        ) : (
                          <div className="activity-item">{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </Loadable>
        </Card>
      </div>
    </>
  );
}

/** The import takes an owner or accountant, and US dollar books. */
const useCanImportQuickBooks = () => {
  const { canPost, currency } = useCompany();
  return canPost && currency === 'USD';
};

/**
 * For a company moving from QuickBooks. A new company always sees it; once a bank is connected it stays only for
 * someone who took it up, until the import is done or they put it away.
 */
function FromQuickBooks({ fresh = false }: { fresh?: boolean }) {
  const { company, path } = useCompany();
  const allowed = useCanImportQuickBooks();
  const [started, setStarted] = useState(() => quickBooksStarted(company.id));
  if (!allowed || (!fresh && !started)) return null;
  return (
    <Card className="from-qb">
      <img src={quickBooksLogo} alt="" width={34} height={34} />
      <p className="from-qb-text">
        <strong>{fresh ? 'Coming from QuickBooks?' : 'Finish moving from QuickBooks.'}</strong>{' '}
        {fresh ? 'Connect your bank, then bring your categories and splits over.' : 'Bring your categories and splits over to your bank transactions.'}
      </p>
      <LinkButton to={path('transactions/quickbooks')} variant="primary" icon="arrowRight" onClick={() => setQuickBooksStarted(company.id, true)}>
        Import from QuickBooks
      </LinkButton>
      {!fresh && (
        <IconButton
          icon="x"
          label="Dismiss"
          onClick={() => {
            setQuickBooksStarted(company.id, false);
            setStarted(false);
          }}
        />
      )}
    </Card>
  );
}

/** A brand-new company with nothing in it: offer the ways to begin. */
function GetStarted() {
  const { company, path } = useCompany();
  const offersQuickBooks = useCanImportQuickBooks();

  return (
    <>
      <PageHeader title={`Welcome to ${company.name}`} />
      <FromQuickBooks fresh />
      <div className="grid grid-2 start-grid">
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="bank" size={20} />
          </span>
          <h2 className="start-title">Connect a bank</h2>
          <p className="muted">Link a bank, card or payment processor. Transactions arrive on their own and Ducat suggests a category for each.</p>
          {/* one filled button to a page: the QuickBooks offer's, where there is one */}
          <LinkButton to={path('accounts')} variant={offersQuickBooks ? 'secondary' : 'primary'} icon="plug">
            Connect a bank
          </LinkButton>
        </Card>
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="download" size={20} />
          </span>
          <h2 className="start-title">Import a CSV</h2>
          <p className="muted">Have a statement export? Paste it or upload the file and Ducat reads the dates, descriptions and amounts.</p>
          <LinkButton to={path('accounts?import=1')} icon="arrowRight">
            Import a statement
          </LinkButton>
        </Card>
      </div>
      <Card className="start-more" title="Once transactions are in">
        <ul className="start-list">
          <li>
            <Icon name="sparkle" size={16} />
            <span>
              <strong>Let Claude do the first pass.</strong> Connect Claude to these books and it proposes a category for everything waiting; you
              approve the batch.{' '}
              <Link to={path('api-keys')} className="link">
                Set up Claude
              </Link>
            </span>
          </li>
          <li>
            <Icon name="phone" size={16} />
            <span>
              <strong>Do your books by text.</strong> Link iMessage or Telegram and ask Ducat about your books, or approve what is waiting, by text.{' '}
              <Link to={path('settings/channels')} className="link">
                Set up a channel
              </Link>
            </span>
          </li>
          <li>
            <Icon name="rules" size={16} />
            <span>
              <strong>Teach it once.</strong> Categorize a vendor and Ducat suggests the same for the rest; a rule makes it automatic.{' '}
              <Link to={path('rules')} className="link">
                Rules
              </Link>
            </span>
          </li>
        </ul>
      </Card>
    </>
  );
}
