import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  balances,
  isoToday,
  type MonthRange,
  monthlyProfit,
  monthRanges,
  type RevenueRange,
  revenueRanges,
  type RevenueSeriesDay,
  revenueSlice,
  spendingByCategory,
  yearOfDays,
  yearOfMonths,
  type CashSummary,
  type MonthProfit,
} from '@florin/shared';
import { fullDay, monthLabel, plural } from '../lib/format';
import { useQuery } from '../lib/hooks';
import { q } from '../lib/queries';
import { useCompany } from '../state/company';
import { CashTrendChart, ProfitColumns, REVENUE_COLORS, RevenueBars } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { BigMoney, cx, Loadable } from '../ui/primitives';

/** What the chart on Home can show. */
const VIEWS = [
  { key: 'cash', label: 'Cash' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'profit', label: 'P&L' },
  { key: 'spending', label: 'Spending' },
] as const;
type ViewKey = (typeof VIEWS)[number]['key'];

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

function RangeTabs<K extends string>({ offered, value, onChange, label }: { offered: readonly { key: K; label: string }[]; value: K; onChange: (key: K) => void; label: string }) {
  return (
    <div className="range-tabs" role="radiogroup" aria-label={label}>
      {offered.map((r) => (
        <button key={r.key} type="button" role="radio" aria-checked={r.key === value} aria-label={r.label} className={cx('range-tab', r.key === value && 'is-active')} onClick={() => onChange(r.key)}>
          {r.key}
        </button>
      ))}
    </div>
  );
}

/** Home's chart card: pills to switch between cash, profit and spending, the chart, and what the company has and owes. */
export function HomeChart({ cash }: { cash: CashSummary }) {
  const [view, setView] = useState<ViewKey>('cash');
  return (
    <>
      <div className="chart-pills" role="radiogroup" aria-label="What the chart shows">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" role="radio" aria-checked={v.key === view} className={cx('chart-pill', v.key === view && 'is-active')} onClick={() => setView(v.key)}>
            {v.label}
          </button>
        ))}
      </div>
      {view === 'cash' ? <CashView data={cash} /> : view === 'revenue' ? <RevenueView /> : <MonthsView view={view} />}
      <Balances data={cash} />
    </>
  );
}

function Delta({ value, percent }: { value: number; percent: number | null }) {
  const { money } = useCompany();
  return (
    <span className={cx('home-delta', value > 0 && 'is-up', value < 0 && 'is-down')} title={value > 0 ? 'Up' : value < 0 ? 'Down' : undefined}>
      {value !== 0 && (
        <svg className="home-delta-arrow" width="9" height="8" viewBox="0 0 9 8" aria-hidden="true">
          <path d="M4.5 0 9 8H0Z" />
        </svg>
      )}
      <span className="num">
        {money(Math.abs(value))}
        {percent != null && ` (${Math.abs(percent).toFixed(2)}%)`}
      </span>
    </span>
  );
}

function CashView({ data: c }: { data: CashSummary }) {
  const { currency, money, path } = useCompany();
  const [range, setRange] = useState<RangeKey>('3M');
  const [pointed, setPointed] = useState<{ date: string; cash: number } | null>(null);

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
          <Delta value={change} percent={percent} />
          <span className="home-cash-span">{at ? `since ${span.since}` : span.label}</span>
        </p>
      )}
      <CashTrendChart points={shown} currency={currency} height={250} onHover={setPointed} />
      {c.trend.length > 31 && <RangeTabs offered={offered} value={span.key} onChange={setRange} label="How far back the chart goes" />}
      {c.cashTransactionsInReview > 0 && (
        <p className="home-cash-note">
          <Icon name="info" size={14} />
          <span>
            This is what your banks hold today. It counts{' '}
            <Link to={path('transactions?tab=review')} className="link">
              {plural(c.cashTransactionsInReview, 'transaction')} still in review
            </Link>{' '}
            ({money(c.cashNotYetPosted, { sign: true })} net).
          </span>
        </p>
      )}
    </div>
  );
}

/** Daily revenue broken down by revenue sub-account in shades of green, switchable between shaded line and stacked bars. */
function RevenueView() {
  const { api, company, currency, money, path, versions } = useCompany();
  const [range, setRange] = useState<RevenueRange['key']>('1M');
  const [mode, setMode] = useState<'line' | 'bar'>('line');
  const [pointed, setPointed] = useState<RevenueSeriesDay | null>(null);
  const report = useQuery(...q.revenueByDay(api, versions, yearOfDays(isoToday())));
  const waiting = company.counts.needs_review + company.counts.proposed;

  return (
    <Loadable query={report} skeleton={<div className="skeleton-block" style={{ height: 372 }} />}>
      {(r) => {
        const { offered, span } = revenueRanges(r.days, range);
        const { accounts, days, total } = revenueSlice(r, span.days);
        const at = pointed && days.some((d) => d.date === pointed.date) ? pointed : null;
        const headline = at ? at.total : total;

        return (
          <div className="tone-up">
            <p className="stat-label">Revenue</p>
            <BigMoney value={headline} currency={currency} />
            <p className="home-cash-change chart-key">
              <span className="home-cash-span">{at ? fullDay(at.date) : span.label}</span>
              {accounts.map((acc, i) => {
                const amount = at ? (at.values[i] ?? 0) : acc.total;
                return (
                  <span key={acc.accountId ?? 'rest'}>
                    <i style={{ background: REVENUE_COLORS[i % REVENUE_COLORS.length] }} /> {acc.name}{' '}
                    <span className="num">{money(amount)}</span>
                  </span>
                );
              })}
            </p>
            <RevenueBars days={days} accounts={accounts} currency={currency} height={250} mode={mode} onHover={setPointed} />
            <div className="rev-footer">
              {offered.length > 1 ? (
                <RangeTabs offered={offered} value={span.key} onChange={setRange} label="How many days the revenue chart covers" />
              ) : (
                <span />
              )}
              <div className="rev-mode" role="group" aria-label="Chart style">
                <button type="button" className={mode === 'line' ? 'on' : undefined} aria-pressed={mode === 'line'} onClick={() => setMode('line')}>
                  Line
                </button>
                <button type="button" className={mode === 'bar' ? 'on' : undefined} aria-pressed={mode === 'bar'} onClick={() => setMode('bar')}>
                  Bars
                </button>
              </div>
            </div>
            {waiting > 0 && (
              <p className="home-cash-note">
                <Icon name="info" size={14} />
                <span>
                  From what is posted to your books.{' '}
                  <Link to={path('transactions?tab=review')} className="link">
                    {plural(waiting, 'transaction')} still in review
                  </Link>{' '}
                  {waiting === 1 ? 'is' : 'are'} not in it yet.
                </span>
              </p>
            )}
          </div>
        );
      }}
    </Loadable>
  );
}

/** The two views read from the month-by-month profit and loss: revenue against expenses, and where the money went. */
function MonthsView({ view }: { view: 'profit' | 'spending' }) {
  const { api, company, currency, money, path, versions } = useCompany();
  const [range, setRange] = useState<MonthRange['key']>('6M');
  const [pointed, setPointed] = useState<MonthProfit | null>(null);
  const report = useQuery(...q.profitAndLoss(api, versions, yearOfMonths(isoToday())));
  const waiting = company.counts.needs_review + company.counts.proposed;

  return (
    <Loadable query={report} skeleton={<div className="skeleton-block" style={{ height: 372 }} />}>
      {(r) => {
        const all = monthlyProfit(r);
        const { offered, span } = monthRanges(view, all.length, range);
        const shown = all.slice(-span.months);
        const tabs = offered.length > 1 && <RangeTabs offered={offered} value={span.key} onChange={setRange} label="How many months the chart covers" />;
        const note = waiting > 0 && (
          <p className="home-cash-note">
            <Icon name="info" size={14} />
            <span>
              From what is posted to your books.{' '}
              <Link to={path('transactions?tab=review')} className="link">
                {plural(waiting, 'transaction')} still in review
              </Link>{' '}
              {waiting === 1 ? 'is' : 'are'} not in it yet.
            </span>
          </p>
        );

        if (view === 'spending') {
          const { rows, total } = spendingByCategory(r, span.months);
          const most = Math.max(1, ...rows.map((x) => x.amount));
          return (
            <div className="tone-up">
              <p className="stat-label">Spending</p>
              <BigMoney value={total} currency={currency} />
              <p className="home-cash-change">
                <span className="home-cash-span">{span.label}</span>
              </p>
              {rows.length === 0 ? (
                <p className="chart-empty" style={{ height: 250 }}>Nothing posted as an expense in this time.</p>
              ) : (
                <ul className="spend-rows">
                  {rows.map((x) => {
                    const body = (
                      <>
                        <span className="spend-name">{x.name}</span>
                        <span className="spend-track" aria-hidden="true">
                          <span style={{ width: `${Math.max(0.5, (x.amount / most) * 100)}%` }} />
                        </span>
                        <span className="spend-amount num">{money(x.amount)}</span>
                        <span className="spend-share num">{total > 0 ? `${Math.round((x.amount / total) * 100)}%` : ''}</span>
                      </>
                    );
                    return (
                      <li key={x.accountId ?? 'rest'}>
                        {x.accountId ? (
                          <Link to={path(`chart/${x.accountId}`)} className="spend-row">
                            {body}
                          </Link>
                        ) : (
                          <span className="spend-row">{body}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {tabs}
              {note}
            </div>
          );
        }

        const at = pointed && shown.some((m) => m.month === pointed.month) ? pointed : null;
        const of = at ?? shown.reduce((s, m) => ({ month: '', revenue: s.revenue + m.revenue, expenses: s.expenses + m.expenses, profit: s.profit + m.profit }), { month: '', revenue: 0, expenses: 0, profit: 0 });
        return (
          <div className="tone-up">
            <p className="stat-label">{of.profit < 0 ? 'Loss' : 'Profit'}</p>
            <BigMoney value={of.profit} currency={currency} />
            <p className="home-cash-change chart-key">
              <span className="home-cash-span">{at ? monthLabel(at.month) : span.label}</span>
              <span>
                <i className="key-revenue" /> Revenue <span className="num">{money(of.revenue)}</span>
              </span>
              <span>
                <i className="key-expenses" /> Expenses <span className="num">{money(of.expenses)}</span>
              </span>
            </p>
            <ProfitColumns months={shown} currency={currency} height={250} onHover={setPointed} />
            {tabs}
            {note}
          </div>
        );
      }}
    </Loadable>
  );
}

/** What the company has and what it owes, under whichever chart is up. */
function Balances({ data }: { data: CashSummary }) {
  const { money, path } = useCompany();
  const b = useMemo(() => balances(data), [data]);
  const cells = [
    { label: 'Cash balance', value: b.cash, sub: plural(data.accounts.filter((a) => a.balance !== 0).length, 'account') },
    ...(b.investments == null
      ? []
      : [{ label: 'Investments', value: b.investments, sub: 'Crypto' }]),
    { label: 'Cards owed', value: b.cards, sub: b.cards > 0 ? 'In credit' : b.cards === 0 ? 'Nothing owed' : null },
    { label: 'Total', value: b.net, sub: 'After cards' },
  ];
  return (
    <Link
      to={path('accounts')}
      className="home-balances"
      aria-label="Balances, see accounts"
      // each column is as wide as the longest figure needs
      style={{ '--balance-chars': Math.max(...cells.map((c) => money(c.value).length)) } as React.CSSProperties}
    >
      {cells.map((c) => (
        <span key={c.label} className="home-balance">
          <span className="stat-label">{c.label}</span>
          <span className="home-balance-value num">{money(c.value)}</span>
          {c.sub && <span className="home-balance-sub">{c.sub}</span>}
        </span>
      ))}
    </Link>
  );
}
