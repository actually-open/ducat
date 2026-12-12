import { type ReactNode, useMemo } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { BalanceSheet, ReportSection, TrialBalance } from '@florin/shared';
import { downloadCsv } from '../lib/csv';
import { addDays, isIsoDay, monthWithin, rangePresets, startOfFiscalYear, startOfMonth } from '../lib/dates';
import { ACCOUNT_TYPE_SINGULAR, decimal, fullDay, monthLabel } from '../lib/format';
import { useDocumentTitle, useQuery, useQueryParams } from '../lib/hooks';
import { q } from '../lib/queries';
import { useTracking } from '../lib/tracking';
import { useCompany } from '../state/company';
import { CashTrendChart, InOutBars, MonthColumns } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { BigMoney, Button, Card, cx, EmptyState, ErrorState, Input, Money, PageHeader, Select, SkeletonRows, Tabs } from '../ui/primitives';

const REPORTS = [
  { key: 'profit-and-loss', label: 'Profit and loss' },
  { key: 'balance-sheet', label: 'Balance sheet' },
  { key: 'trial-balance', label: 'Trial balance' },
  { key: 'cash', label: 'Cash' },
] as const;
type ReportKey = (typeof REPORTS)[number]['key'];

const ALL_TIME = '1970-01-01';

export function Reports() {
  const { report = '' } = useParams();
  const { path } = useCompany();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  // the general ledger for one account lives with the account
  if (report === 'general-ledger') {
    const accountId = params.get('accountId');
    const rest = new URLSearchParams(params);
    rest.delete('accountId');
    const qs = rest.toString();
    return <Navigate to={accountId ? path(`chart/${accountId}${qs ? `?${qs}` : ''}`) : path('chart')} replace />;
  }
  if (!REPORTS.some((r) => r.key === report)) return <Navigate to={path('reports/profit-and-loss')} replace />;
  const current = report as ReportKey;

  return (
    <>
      <PageHeader title="Reports" />
      <Tabs<ReportKey> value={current} onChange={(key) => navigate(path(`reports/${key}`))} items={REPORTS.map((r) => ({ key: r.key, label: r.label }))} />
      {current === 'profit-and-loss' && <ProfitAndLossReport />}
      {current === 'balance-sheet' && <BalanceSheetReport />}
      {current === 'trial-balance' && <TrialBalanceReport />}
      {current === 'cash' && <CashReport />}
    </>
  );
}

/** An amount that opens the account's ledger for the period it covers. */
function Drill({
  accountId,
  from,
  to,
  value,
  strong = false,
  blankZero = false,
}: {
  accountId: string;
  from: string;
  to: string;
  value: number;
  strong?: boolean;
  blankZero?: boolean;
}) {
  const { path, currency } = useCompany();
  if (blankZero && value === 0) return <span className="num faint">—</span>;
  if (!accountId) return <Money value={value} currency={currency} className={strong ? 'strong' : undefined} />;
  return (
    <Link to={path(`chart/${accountId}?from=${from}&to=${to}`)} className={cx('drill', strong && 'strong')} title="See the lines behind this amount">
      <Money value={value} currency={currency} />
    </Link>
  );
}

function ReportFrame({
  title,
  period,
  status,
  children,
  loading,
  error,
  onRetry,
  refreshing,
}: {
  title: string;
  period: string;
  status?: ReactNode;
  children: ReactNode;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  refreshing?: boolean;
}) {
  const { company } = useCompany();
  return (
    <Card flush className="report-card">
      <div className="report-head">
        <div>
          <p className="report-company">{company.name}</p>
          <h2 className="report-title">{title}</h2>
          <p className="muted">{period}</p>
        </div>
        {status}
      </div>
      {loading ? <SkeletonRows rows={10} height={44} /> : error !== undefined ? <ErrorState error={error} onRetry={onRetry} /> : <div className={cx('table-scroll', refreshing && 'is-refreshing')}>{children}</div>}
    </Card>
  );
}

// ------------------------------------------------------------------ profit and loss

function ProfitAndLossReport() {
  useDocumentTitle('Profit and loss');
  const { api, company, versions, currency } = useCompany();
  const [params, setParams] = useQueryParams();
  const today = isoToday();
  const presets = useMemo(() => rangePresets(today, company.fiscalYearStartMonth), [today, company.fiscalYearStartMonth]);

  const from = isIsoDay(params.get('from')) ? params.get('from')! : startOfFiscalYear(today, company.fiscalYearStartMonth);
  const to = isIsoDay(params.get('to')) ? params.get('to')! : today;
  const tracking = useTracking();
  // classes and departments are offered only to a company that keeps them
  const byParam = params.get('by');
  const by = (byParam === 'class' && tracking.classes.length) || (byParam === 'department' && tracking.departments.length) ? (byParam as 'class' | 'department') : undefined;
  const byMonth = !by && ['1', 'true'].includes(params.get('byMonth') ?? '');
  const classId = (tracking.classes.length && params.get('class')) || undefined;
  const departmentId = (tracking.departments.length && params.get('department')) || undefined;
  const compareParam = params.get('compare');
  const compare = compareParam === 'previous_period' || compareParam === 'previous_year' ? compareParam : undefined;
  const preset = presets.find((p) => p.from === from && p.to === to)?.key ?? 'custom';

  const query = useQuery(...q.profitAndLoss(api, versions, { from, to, byMonth, by, classId, departmentId, compare }));
  const data = query.data;
  const allMonths = byMonth ? (data?.months ?? []) : [];
  // Months before the books begin are all dashes; leaving them out keeps the months with figures on screen.
  const firstActive = allMonths.findIndex((_, i) => data?.sections.some((s) => s.rows.some((r) => (r.columns?.[i] ?? 0) !== 0)));
  const offset = firstActive > 0 ? firstActive : 0;
  const months = allMonths.slice(offset);
  /** The figure columns: months with their ranges, or one per class or department. */
  const columns: { key: string; label: string; range?: { from: string; to: string } }[] = by
    ? (data?.segments ?? []).map((seg) => ({ key: seg.id ?? 'none', label: seg.name }))
    : months.map((m) => ({ key: m, label: monthLabel(m, true), range: monthWithin(m, from, to) }));
  const shift = by ? 0 : offset;
  const section = (key: string): ReportSection | undefined => data?.sections.find((s) => s.key === key);
  const col = (s: ReportSection | undefined, i: number): number => s?.columns?.[i + shift] ?? 0;
  const grossByMonth = columns.map((_, i) => col(section('income'), i) - col(section('cogs'), i));
  const operatingByMonth = columns.map((_, i) => (grossByMonth[i] ?? 0) - col(section('expense'), i));
  const netByColumn = (by ? data?.netIncomeBySegment : data?.netIncomeByMonth)?.slice(shift) ?? [];
  // a ledger drilled into is not filtered by class, so a filtered figure is not a link
  const narrowed = !!(by || classId || departmentId);
  const filterLabel = [
    classId ? `Class: ${classId === 'none' ? 'none' : (tracking.name(classId) ?? '…')}` : null,
    departmentId ? `Department: ${departmentId === 'none' ? 'none' : (tracking.name(departmentId) ?? '…')}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const empty = !!data && data.sections.every((s) => s.rows.length === 0);

  const exportCsv = () => {
    if (!data) return;
    const head = ['Account', 'Code', ...columns.map((c) => c.label), 'Total'];
    const rows: (string | number)[][] = [[`${company.name} - Profit and loss`, `${data.from} to ${data.to}`, filterLabel], [], head];
    const subtotal = (label: string, values: number[], total: number) => rows.push([label, '', ...columns.map((_, i) => decimal(values[i] ?? 0)), decimal(total)]);
    for (const s of data.sections) {
      if (s.rows.length > 0) {
        rows.push([s.title]);
        for (const r of s.rows) rows.push([r.name, r.code, ...columns.map((_, i) => decimal(r.columns?.[i + shift] ?? 0)), decimal(r.amount)]);
        subtotal(`Total ${s.title.toLowerCase()}`, (s.columns ?? []).slice(shift), s.total);
      }
      if (s.key === 'cogs') subtotal('Gross profit', grossByMonth, data.grossProfit);
      if (s.key === 'expense') subtotal('Operating income', operatingByMonth, data.operatingIncome);
    }
    subtotal('Net income', netByColumn, data.netIncome);
    downloadCsv(`profit-and-loss-${data.from}-to-${data.to}.csv`, rows);
  };

  const subtotalRow = (label: string, values: number[], total: number, strong = false) => (
    <tr className={cx('report-subtotal', strong && 'report-grand')}>
      <td>{label}</td>
      {columns.map((c, i) => (
        <td key={c.key} className="num">
          <Money value={values[i] ?? 0} currency={currency} />
        </td>
      ))}
      <td className="num">
        <Money value={total} currency={currency} />
      </td>
    </tr>
  );

  const income = (section('income')?.total ?? 0) + (section('other_income')?.total ?? 0);
  const expenses = (section('cogs')?.total ?? 0) + (section('expense')?.total ?? 0) + (section('other_expense')?.total ?? 0);

  return (
    <>
      <div className="toolbar">
        <Select
          value={preset}
          aria-label="Period"
          onChange={(e) => {
            const p = presets.find((x) => x.key === e.target.value);
            if (p) setParams({ from: p.from, to: p.to }, false);
          }}
        >
          {preset === 'custom' && <option value="custom">Custom range</option>}
          {presets.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </Select>
        <label className="date-range">
          <Input type="date" value={from} max={to} onChange={(e) => e.target.value && setParams({ from: e.target.value })} aria-label="From date" />
        </label>
        <label className="date-range">
          <span className="muted">to</span>
          <Input type="date" value={to} min={from} onChange={(e) => e.target.value && setParams({ to: e.target.value })} aria-label="To date" />
        </label>
        <Select
          value={by ?? (byMonth ? 'month' : 'total')}
          aria-label="Columns"
          onChange={(e) => {
            const v = e.target.value;
            setParams({ byMonth: v === 'month' ? '1' : null, by: v === 'class' || v === 'department' ? v : null });
          }}
        >
          <option value="total">Total only</option>
          <option value="month">By month</option>
          {tracking.classes.length > 0 && <option value="class">By class</option>}
          {tracking.departments.length > 0 && <option value="department">By department</option>}
        </Select>
        {tracking.classes.length > 0 && (
          <Select value={classId ?? ''} aria-label="Class" onChange={(e) => setParams({ class: e.target.value || null })}>
            <option value="">All classes</option>
            <option value="none">No class</option>
            {tracking.classes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
        {tracking.departments.length > 0 && (
          <Select value={departmentId ?? ''} aria-label="Department" onChange={(e) => setParams({ department: e.target.value || null })}>
            <option value="">All departments</option>
            <option value="none">No department</option>
            {tracking.departments.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
        <Select value={compare ?? ''} aria-label="Compare to" onChange={(e) => setParams({ compare: e.target.value || null })}>
          <option value="">No comparison</option>
          <option value="previous_period">vs previous period</option>
          <option value="previous_year">vs previous year</option>
        </Select>
        <span className="spacer" />
        <Button icon="download" onClick={exportCsv} disabled={!data || empty}>
          CSV
        </Button>
      </div>

      {data?.comparison && (
        <div className="grid grid-3 compare-strip">
          <CompareTile label="Income" current={income} previous={data.comparison.income} goodWhenUp />
          <CompareTile label="Expenses" current={expenses} previous={data.comparison.expenses} goodWhenUp={false} />
          <CompareTile label="Net income" current={data.netIncome} previous={data.comparison.netIncome} goodWhenUp />
          <p className="muted small compare-note">
            Compared with {fullDay(data.comparison.from)} to {fullDay(data.comparison.to)}.
          </p>
        </div>
      )}

      {data && months.length > 1 && data.netIncomeByMonth && !empty && (
        <Card title="Net income by month">
          <MonthColumns months={months} values={data.netIncomeByMonth.slice(offset)} currency={currency} />
        </Card>
      )}

      <ReportFrame
        title="Profit and loss"
        period={`${fullDay(from)} to ${fullDay(to)} · Accrual basis${filterLabel ? ` · ${filterLabel}` : ''}${offset > 0 ? ` · Nothing posted before ${monthLabel(months[0] ?? '')}` : ''}`}
        loading={query.loading}
        error={query.error}
        onRetry={() => void query.reload()}
        refreshing={query.refreshing}
      >
        {data && empty ? (
          <EmptyState columns={['Account', 'Amount']} icon="reports" title="No income or expenses in this period">
            Choose a different range, or categorize some transactions first.
          </EmptyState>
        ) : data ? (
          <table className="table report-table">
            <thead>
              <tr>
                <th>Account</th>
                {columns.map((c) => (
                  <th key={c.key} className="num">
                    {c.label}
                  </th>
                ))}
                <th className="num">{columns.length ? 'Total' : 'Amount'}</th>
              </tr>
            </thead>
            {data.sections.map((s) => (
              <tbody key={s.key}>
                {s.rows.length > 0 && (
                  <>
                    <tr className="report-section">
                      <td colSpan={columns.length + 2}>{s.title}</td>
                    </tr>
                    {s.rows.map((r) => (
                      <tr key={r.accountId || r.name}>
                        <td className="report-account">
                          <span className="picker-code">{r.code}</span>
                          {r.name}
                        </td>
                        {columns.map((c, i) => (
                          <td key={c.key} className="num">
                            {c.range && !narrowed ? (
                              <Drill accountId={r.accountId} from={c.range.from} to={c.range.to} value={r.columns?.[i + shift] ?? 0} blankZero />
                            ) : (
                              <Money value={r.columns?.[i + shift] ?? 0} currency={currency} blankZero />
                            )}
                          </td>
                        ))}
                        <td className="num">
                          {narrowed ? <Money value={r.amount} currency={currency} /> : <Drill accountId={r.accountId} from={from} to={to} value={r.amount} />}
                        </td>
                      </tr>
                    ))}
                    {subtotalRow(`Total ${s.title.toLowerCase()}`, (s.columns ?? []).slice(shift), s.total)}
                  </>
                )}
                {s.key === 'cogs' && subtotalRow('Gross profit', grossByMonth, data.grossProfit, true)}
                {s.key === 'expense' && subtotalRow('Operating income', operatingByMonth, data.operatingIncome, true)}
              </tbody>
            ))}
            <tfoot>{subtotalRow('Net income', netByColumn, data.netIncome, true)}</tfoot>
          </table>
        ) : null}
      </ReportFrame>
    </>
  );
}

function CompareTile({ label, current, previous, goodWhenUp }: { label: string; current: number; previous: number; goodWhenUp: boolean }) {
  const { currency, money } = useCompany();
  const delta = current - previous;
  const pct = previous !== 0 ? Math.round((delta / Math.abs(previous)) * 100) : null;
  const good = delta === 0 ? null : delta > 0 === goodWhenUp;
  return (
    <div className="stat-tile">
      <p className="stat-label">{label}</p>
      <Money value={current} currency={currency} className="stat-figure" />
      <p className="compare-delta">
        <span className={cx('num', good === true && 'pos', good === false && 'neg')}>
          {money(delta, { sign: true })}
          {pct != null && ` (${pct > 0 ? '+' : ''}${pct}%)`}
        </span>
        <span className="muted"> vs {money(previous)}</span>
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ balance sheet

function AsOfToolbar({ asOf, onChange, onExport, canExport }: { asOf: string; onChange: (day: string | null) => void; onExport: () => void; canExport: boolean }) {
  const today = isoToday();
  const lastMonthEnd = addDays(startOfMonth(today), -1);
  const lastYearEnd = `${Number(today.slice(0, 4)) - 1}-12-31`;
  const options = [
    { key: today, label: 'Today' },
    { key: lastMonthEnd, label: 'End of last month' },
    { key: lastYearEnd, label: 'End of last year' },
  ];
  const known = options.some((o) => o.key === asOf);
  return (
    <div className="toolbar">
      <Select value={known ? asOf : 'custom'} aria-label="As of" onChange={(e) => onChange(e.target.value === today ? null : e.target.value)}>
        {!known && <option value="custom">Custom date</option>}
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </Select>
      <label className="date-range">
        <span className="muted">As of</span>
        <Input type="date" value={asOf} max={today} onChange={(e) => e.target.value && onChange(e.target.value === today ? null : e.target.value)} aria-label="As of date" />
      </label>
      <span className="spacer" />
      <Button icon="download" onClick={onExport} disabled={!canExport}>
        CSV
      </Button>
    </div>
  );
}

function BalanceSheetReport() {
  useDocumentTitle('Balance sheet');
  const { api, company, versions, currency, money, path } = useCompany();
  const [params, setParams] = useQueryParams();
  const today = isoToday();
  const asOf = isIsoDay(params.get('asOf')) ? params.get('asOf')! : today;
  const query = useQuery(() => api.reports.balanceSheet({ asOf }), [api, asOf, versions.entries]);
  const data: BalanceSheet | undefined = query.data;
  const balanced = data ? data.difference === 0 : true;

  const exportCsv = () => {
    if (!data) return;
    const rows: (string | number)[][] = [[`${company.name} - Balance sheet`, `As of ${data.asOf}`], [], ['Account', 'Code', 'Amount']];
    for (const s of data.sections) {
      rows.push([s.title]);
      for (const r of s.rows) rows.push([r.name, r.code, decimal(r.amount)]);
      rows.push([`Total ${s.title.toLowerCase()}`, '', decimal(s.total)]);
    }
    rows.push(['Total liabilities and equity', '', decimal(data.totalLiabilities + data.totalEquity)]);
    rows.push(['Difference', '', decimal(data.difference)]);
    downloadCsv(`balance-sheet-${data.asOf}.csv`, rows);
  };

  return (
    <>
      <AsOfToolbar asOf={asOf} onChange={(d) => setParams({ asOf: d })} onExport={exportCsv} canExport={!!data} />
      <ReportFrame
        title="Balance sheet"
        period={`As of ${fullDay(asOf)}`}
        loading={query.loading}
        error={query.error}
        onRetry={() => void query.reload()}
        refreshing={query.refreshing}
        status={
          data && (
            <span className={cx('balance-state', balanced ? 'is-balanced' : 'is-off')}>
              <Icon name={balanced ? 'check' : 'alert'} size={16} />
              {balanced ? 'In balance' : `Out of balance by ${money(Math.abs(data.difference))}`}
            </span>
          )
        }
      >
        {data && (
          <table className="table report-table">
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            {data.sections.map((s) => (
              <tbody key={s.key}>
                <tr className="report-section">
                  <td colSpan={2}>{s.title}</td>
                </tr>
                {s.rows.length === 0 && (
                  <tr>
                    <td colSpan={2} className="faint">
                      Nothing here yet
                    </td>
                  </tr>
                )}
                {s.rows.map((r) => (
                  <tr key={r.accountId || r.name}>
                    <td className="report-account">
                      {r.code && <span className="picker-code">{r.code}</span>}
                      {r.accountId ? (
                        r.name
                      ) : (
                        <Link className="link" to={path(`reports/profit-and-loss?from=${startOfFiscalYear(asOf, company.fiscalYearStartMonth)}&to=${asOf}`)}>
                          {r.name}
                        </Link>
                      )}
                    </td>
                    <td className="num">
                      <Drill accountId={r.accountId} from={ALL_TIME} to={asOf} value={r.amount} />
                    </td>
                  </tr>
                ))}
                <tr className="report-subtotal">
                  <td>Total {s.title.toLowerCase()}</td>
                  <td className="num">
                    <Money value={s.total} currency={currency} />
                  </td>
                </tr>
              </tbody>
            ))}
            <tfoot>
              <tr className="report-subtotal report-grand">
                <td>Total liabilities and equity</td>
                <td className="num">
                  <Money value={data.totalLiabilities + data.totalEquity} currency={currency} />
                </td>
              </tr>
              <tr className="report-check">
                <td colSpan={2}>
                  <span className={cx('balance-line', balanced ? 'pos' : 'neg')}>
                    <Icon name={balanced ? 'check' : 'alert'} size={14} />
                    {balanced
                      ? `Assets of ${money(data.totalAssets)} equal liabilities of ${money(data.totalLiabilities)} plus equity of ${money(data.totalEquity)}.`
                      : `Assets of ${money(data.totalAssets)} differ from liabilities plus equity of ${money(data.totalLiabilities + data.totalEquity)} by ${money(Math.abs(data.difference))}.`}
                  </span>
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </ReportFrame>
    </>
  );
}

// ------------------------------------------------------------------ trial balance

function TrialBalanceReport() {
  useDocumentTitle('Trial balance');
  const { api, company, versions, currency, money } = useCompany();
  const [params, setParams] = useQueryParams();
  const today = isoToday();
  const asOf = isIsoDay(params.get('asOf')) ? params.get('asOf')! : today;
  const query = useQuery(() => api.reports.trialBalance({ asOf }), [api, asOf, versions.entries]);
  const data: TrialBalance | undefined = query.data;

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`trial-balance-${data.asOf}.csv`, [
      [`${company.name} - Trial balance`, `As of ${data.asOf}`],
      [],
      ['Code', 'Account', 'Type', 'Debit', 'Credit'],
      ...data.rows.map((r) => [r.code, r.name, ACCOUNT_TYPE_SINGULAR[r.type], r.debit ? decimal(r.debit) : '', r.credit ? decimal(r.credit) : '']),
      ['', 'Total', '', decimal(data.totalDebit), decimal(data.totalCredit)],
    ]);
  };

  return (
    <>
      <AsOfToolbar asOf={asOf} onChange={(d) => setParams({ asOf: d })} onExport={exportCsv} canExport={!!data && data.rows.length > 0} />
      <ReportFrame
        title="Trial balance"
        period={`As of ${fullDay(asOf)}`}
        loading={query.loading}
        error={query.error}
        onRetry={() => void query.reload()}
        refreshing={query.refreshing}
        status={
          data && (
            <span className={cx('balance-state', data.balanced ? 'is-balanced' : 'is-off')}>
              <Icon name={data.balanced ? 'check' : 'alert'} size={16} />
              {data.balanced ? 'Debits equal credits' : `Off by ${money(Math.abs(data.totalDebit - data.totalCredit))}`}
            </span>
          )
        }
      >
        {data && data.rows.length === 0 ? (
          <EmptyState columns={['Account', 'Type', 'Debit', 'Credit']} icon="reports" title="No balances as of this date">
            Nothing had been posted yet.
          </EmptyState>
        ) : data ? (
          <table className="table report-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Type</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.accountId}>
                  <td className="report-account">
                    <span className="picker-code">{r.code}</span>
                    {r.name}
                  </td>
                  <td className="muted">{ACCOUNT_TYPE_SINGULAR[r.type]}</td>
                  <td className="num">
                    <Drill accountId={r.accountId} from={ALL_TIME} to={asOf} value={r.debit} blankZero />
                  </td>
                  <td className="num">
                    <Drill accountId={r.accountId} from={ALL_TIME} to={asOf} value={r.credit} blankZero />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="report-subtotal report-grand">
                <td colSpan={2}>Total</td>
                <td className="num">
                  <Money value={data.totalDebit} currency={currency} />
                </td>
                <td className="num">
                  <Money value={data.totalCredit} currency={currency} />
                </td>
              </tr>
            </tfoot>
          </table>
        ) : null}
      </ReportFrame>
    </>
  );
}

// ------------------------------------------------------------------ cash

function CashReport() {
  useDocumentTitle('Cash');
  const { api, company, versions, currency, money, path } = useCompany();
  const [params, setParams] = useQueryParams();
  const today = isoToday();
  const asOf = isIsoDay(params.get('asOf')) ? params.get('asOf')! : today;
  const monthStart = startOfMonth(asOf);
  const query = useQuery(() => api.reports.cash({ asOf }), [api, asOf, versions.entries, versions.transactions]);
  const vendors = useQuery(() => api.reports.spendByVendor({ from: monthStart, to: asOf, limit: 8 }), [api, asOf, monthStart, versions.entries]);
  const data = query.data;

  const exportCsv = () => {
    if (!data) return;
    downloadCsv(`cash-${data.asOf}.csv`, [
      [`${company.name} - Cash`, `As of ${data.asOf}`],
      [],
      ['Account', 'Code', 'Balance'],
      ...data.accounts.map((a) => [a.name, a.code, decimal(a.balance)]),
      ['Total cash', '', decimal(data.totalCash)],
      ['Credit cards owed', '', decimal(data.creditCardsOwed)],
      ['Of which not yet posted', '', decimal(data.cardsNotYetPosted)],
      [],
      ['Money in this month', '', decimal(data.thisMonth.moneyIn)],
      ['Money out this month', '', decimal(data.thisMonth.moneyOut)],
      ['Net this month', '', decimal(data.thisMonth.net)],
      ['Average monthly net', '', decimal(data.averageMonthlyNet)],
      ['Runway in months', '', data.runwayMonths == null ? '' : data.runwayMonths.toFixed(1)],
      [],
      ['Date', '', 'Total cash'],
      ...data.trend.map((p) => [p.date, '', decimal(p.cash)]),
    ]);
  };

  const maxVendor = Math.max(1, ...(vendors.data ?? []).map((v) => Math.abs(v.total)));

  return (
    <>
      <AsOfToolbar asOf={asOf} onChange={(d) => setParams({ asOf: d })} onExport={exportCsv} canExport={!!data} />
      {query.loading ? (
        <Card flush>
          <SkeletonRows rows={8} />
        </Card>
      ) : query.error !== undefined || !data ? (
        <Card>
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        </Card>
      ) : (
        <div className={cx('stack', query.refreshing && 'is-refreshing')}>
          <Card className="cash-card">
            <div className="cash-head">
              <div>
                <p className="stat-label">Total cash, {fullDay(asOf)}</p>
                <BigMoney value={data.totalCash} currency={currency} />
              </div>
              <div className="cash-facts">
                <div>
                  <p className="stat-label">Runway</p>
                  <p className="stat-value-sm">{data.runwayMonths == null ? 'Not burning' : `${data.runwayMonths.toFixed(1)} months`}</p>
                </div>
                <div>
                  <p className="stat-label">{data.averageMonthlyNet < 0 ? 'Average monthly burn' : 'Average monthly net'}</p>
                  <p className="stat-value-sm num">{money(Math.abs(data.averageMonthlyNet), { sign: data.averageMonthlyNet > 0 })}</p>
                </div>
                <div>
                  <p className="stat-label">Cards owed</p>
                  <p className="stat-value-sm num" title={data.cardsNotYetPosted ? `Includes ${money(data.cardsNotYetPosted)} still in review` : undefined}>
                    {money(data.creditCardsOwed)}
                  </p>
                </div>
              </div>
            </div>
            <CashTrendChart points={data.trend} currency={currency} height={260} />
          </Card>

          <div className="grid grid-2 cash-split">
            <Card flush title="Cash accounts">
              {data.accounts.length === 0 ? (
                <EmptyState columns={['Account', 'Balance']} icon="bank" title="No cash accounts yet">
                  Connect a bank to see balances here.
                </EmptyState>
              ) : (
                <table className="table">
                  <tbody>
                    {data.accounts.map((a) => (
                      <tr key={a.accountId}>
                        <td className="report-account">
                          <span className="picker-code">{a.code}</span>
                          {a.name}
                        </td>
                        <td className="num">
                          <Drill accountId={a.accountId} from={ALL_TIME} to={asOf} value={a.balance} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="report-subtotal report-grand">
                      <td>Total cash</td>
                      <td className="num">
                        <Money value={data.totalCash} currency={currency} />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              )}
            </Card>

            <div className="stack">
              <Card title={`In and out, ${monthLabel(asOf.slice(0, 7))}`}>
                <InOutBars moneyIn={data.thisMonth.moneyIn} moneyOut={data.thisMonth.moneyOut} currency={currency} />
                <div className="stat-foot">
                  <span className="muted">Net</span>
                  <Money value={data.thisMonth.net} currency={currency} colored sign />
                </div>
              </Card>
              <Card title={`Top vendors, ${monthLabel(asOf.slice(0, 7))}`} actions={<Link className="card-link" to={path(`ledger?from=${monthStart}&to=${asOf}`)}>See entries</Link>}>
                {vendors.loading ? (
                  <SkeletonRows rows={3} height={32} />
                ) : vendors.error !== undefined ? (
                  <ErrorState error={vendors.error} onRetry={() => void vendors.reload()} />
                ) : (vendors.data ?? []).length === 0 ? (
                  <p className="muted">No vendor spending has been posted this month.</p>
                ) : (
                  <ul className="vendor-list">
                    {(vendors.data ?? []).map((v) => (
                      <li key={v.contactId} className="vendor-row">
                        <div className="bar-row-head">
                          <span>
                            {v.name} <span className="faint">· {v.count}</span>
                          </span>
                          <span className="num">{money(v.total)}</span>
                        </div>
                        <div className="bar-track">
                          <div className="bar-fill bar-out" style={{ width: `${Math.max(1.5, (Math.abs(v.total) / maxVendor) * 100)}%` }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

