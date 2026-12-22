import { useId, useMemo, useState } from 'react';
import { formatMoney, monotonePath, revenueTrendPoints, type MonthProfit, type RevenueSeriesAccount, type RevenueSeriesDay } from '@florin/shared';
import { fullDay, monthLabel } from '../lib/format';
import { useWidth } from '../lib/hooks';

/** Round axis bounds outward to a pleasant step so gridlines land on whole figures. */
function niceScale(min: number, max: number, ticks = 3): { lo: number; hi: number; step: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 100, step: 25 };
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 100;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / ticks;
  if (!Number.isFinite(raw) || raw <= 0) return { lo: 0, hi: 100, step: 25 };
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  if (!Number.isFinite(step) || step <= 0) return { lo: 0, hi: 100, step: 25 };
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

/**
 * A line of total cash over time. Green when the span ends above where it began and red when it
 * ends below, with a dotted line at the starting figure to read it against. Amounts are minor units.
 *
 * Given `onHover`, the chart reports the day under the pointer and shows only its date, leaving the
 * figure to whoever is listening; without it the figure shows beside the pointer.
 */
export function CashTrendChart({
  points,
  currency = 'USD',
  height = 220,
  onHover,
}: {
  points: { date: string; cash: number }[];
  currency?: string;
  height?: number;
  onHover?: (point: { date: string; cash: number } | null) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradient = useId();

  // the amounts sit in a gutter of their own on the left, clear of the line; the date of the day under the pointer sits above it
  const pad = { top: 24, right: 10, bottom: 26, left: 48 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;

  const model = useMemo(() => {
    if (points.length < 2 || innerW <= 0) return null;
    const values = points.map((p) => p.cash);
    const { lo, hi, step } = niceScale(Math.min(...values), Math.max(...values));
    const x = (i: number) => pad.left + (i / (points.length - 1)) * innerW;
    const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
    const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.cash).toFixed(1)}`).join(' ');
    const area = `${line} L${x(points.length - 1).toFixed(1)} ${pad.top + innerH} L${x(0).toFixed(1)} ${pad.top + innerH} Z`;
    const grid: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) grid.push(v);
    const labels: { i: number; label: string }[] = [];
    const spanDays = (Date.parse(points[points.length - 1]!.date) - Date.parse(points[0]!.date)) / 86400000;
    if (spanDays > 45) {
      // where each month begins (points may be thinned out, so the first point in it), then at most eight of them
      const starts: number[] = [];
      points.forEach((p, i) => {
        if (i > 2 && i < points.length - 3 && p.date.slice(0, 7) !== points[i - 1]!.date.slice(0, 7)) starts.push(i);
      });
      const months = [1, 2, 3, 6, 12].find((m) => Math.ceil(starts.length / m) <= 8) ?? 12;
      const longer = spanDays > 400;
      for (const i of starts) {
        const month = Number(points[i]!.date.slice(5, 7));
        if ((month - 1) % months !== 0) continue;
        const name = monthLabel(points[i]!.date.slice(0, 7), true).split(' ')[0] ?? '';
        labels.push({ i, label: longer && (month === 1 || months === 12) ? `${name} ’${points[i]!.date.slice(2, 4)}` : name });
      }
    } else {
      // a month or less: a date every week (every other day for a week), counted back from today
      for (let i = points.length - 1; i >= 0; i -= points.length <= 10 ? 2 : 7) {
        labels.push({ i, label: new Date(`${points[i]!.date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) });
      }
    }
    return { x, y, line, area, grid, labels };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, innerW, innerH]);

  const first = points[0];
  const last = points[points.length - 1];
  const down = first !== undefined && last !== undefined && last.cash < first.cash;
  const active = hover != null ? points[hover] : null;

  function point(index: number | null) {
    setHover(index);
    onHover?.(index == null ? null : (points[index] ?? null));
  }

  return (
    <div
      ref={ref}
      className={`chart ${down ? 'chart-down' : 'chart-up'}`}
      style={{ height }}
      onMouseLeave={() => point(null)}
      onMouseMove={(e) => {
        if (!model) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = (e.clientX - rect.left - pad.left) / (innerW || 1);
        const index = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
        if (index !== hover) point(index);
      }}
    >
      {model && first && last && (
        <svg width={width} height={height} role="img" aria-label={`Cash from ${first.date} to ${last.date}`}>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--tone)" stopOpacity="0.11" />
              <stop offset="100%" stopColor="var(--tone)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {model.grid.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={model.y(v)} y2={model.y(v)} className="chart-grid" />
              <text x={pad.left - 10} y={model.y(v)} textAnchor="end" dominantBaseline="central" className="chart-label">
                {formatMoney(v, currency, { compact: true })}
              </text>
            </g>
          ))}
          {model.labels.map((m) => (
            <text key={m.i} x={model.x(m.i)} y={height - 7} textAnchor={m.i === points.length - 1 ? 'end' : m.i === 0 ? 'start' : 'middle'} className="chart-label">
              {m.label}
            </text>
          ))}
          <path d={model.area} fill={`url(#${gradient})`} />
          {/* where the span began: above it is up, below it is down */}
          <line x1={pad.left} x2={width - pad.right} y1={model.y(first.cash)} y2={model.y(first.cash)} className="chart-base" />
          <path d={model.line} className="chart-line" />
          {/* where things stand today */}
          {hover == null && (
            <g>
              <circle cx={model.x(points.length - 1)} cy={model.y(last.cash)} r={4} className="chart-pulse" />
              <circle cx={model.x(points.length - 1)} cy={model.y(last.cash)} r={4} className="chart-dot" />
            </g>
          )}
          {active && hover != null && (
            <g>
              <line x1={model.x(hover)} x2={model.x(hover)} y1={pad.top} y2={pad.top + innerH} className="chart-rule" />
              <circle cx={model.x(hover)} cy={model.y(active.cash)} r={4.5} className="chart-dot" />
            </g>
          )}
        </svg>
      )}
      {model && active && hover != null && (
        <span className="chart-date" style={{ left: Math.max(pad.left + 46, Math.min(width - 46, model.x(hover))) }}>
          {fullDay(active.date)}
        </span>
      )}
      {model && active && hover != null && !onHover && (
        <div
          className="chart-tip"
          style={{
            left: Math.max(pad.left + 60, Math.min(width - 70, model.x(hover))),
            top: Math.max(pad.top, model.y(active.cash) - 46),
          }}
        >
          <span className="chart-tip-value num">{formatMoney(active.cash, currency)}</span>
        </div>
      )}
      {!model && points.length < 2 && <p className="chart-empty">Not enough history to draw a trend yet.</p>}
    </div>
  );
}

/**
 * Revenue and expenses side by side for each month. The month under the pointer is reported to `onHover`, whose
 * owner shows its figures; keyboard readers get each month from its label.
 */
export function ProfitColumns({
  months,
  currency = 'USD',
  height = 250,
  onHover,
}: {
  months: MonthProfit[];
  currency?: string;
  height?: number;
  onHover: (month: MonthProfit | null) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { top: 24, right: 10, bottom: 26, left: 48 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;
  const values = months.flatMap((m) => [m.revenue, m.expenses]);
  const { lo, hi, step } = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
  const grid: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) grid.push(v);
  const slot = months.length ? innerW / months.length : 0;
  const bar = Math.max(3, Math.min(24, (slot - 2) * 0.32));

  function point(index: number | null) {
    if (index === hover) return;
    setHover(index);
    onHover(index == null ? null : (months[index] ?? null));
  }

  if (months.length === 0) {
    return (
      <div className="chart" style={{ height }}>
        <p className="chart-empty">Nothing is posted to your books yet.</p>
      </div>
    );
  }
  return (
    <div
      ref={ref}
      className="chart"
      style={{ height }}
      onMouseLeave={() => point(null)}
      onMouseMove={(e) => {
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left - pad.left;
        point(x < 0 || x > innerW ? null : Math.min(months.length - 1, Math.floor(x / (slot || 1))));
      }}
    >
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label="Revenue and expenses by month">
          {grid.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} className="chart-grid" />
              <text x={pad.left - 10} y={y(v)} textAnchor="end" dominantBaseline="central" className="chart-label">
                {formatMoney(v, currency, { compact: true })}
              </text>
            </g>
          ))}
          {months.map((m, i) => {
            const mid = pad.left + slot * (i + 0.5);
            return (
              <g
                key={m.month}
                role="img"
                aria-label={`${monthLabel(m.month)}: revenue ${formatMoney(m.revenue, currency)}, expenses ${formatMoney(m.expenses, currency)}, profit ${formatMoney(m.profit, currency)}`}
                opacity={hover == null || hover === i ? 1 : 0.4}
              >
                <path d={columnPath(mid - 1 - bar, bar, y(0), y(m.revenue))} className="col-revenue" />
                <path d={columnPath(mid + 1, bar, y(0), y(m.expenses))} className="col-expenses" />
                <text x={mid} y={height - 7} textAnchor="middle" className={hover === i ? 'chart-label chart-label-strong' : 'chart-label'}>
                  {monthLabel(m.month, true).split(' ')[0]}
                </text>
              </g>
            );
          })}
          {lo < 0 && <line x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} className="chart-rule" />}
        </svg>
      )}
    </div>
  );
}

/** Shades of green for stacked daily revenue sub-accounts, deepest at the base of each bar. */
export const REVENUE_COLORS = ['var(--rev-1)', 'var(--rev-2)', 'var(--rev-3)', 'var(--rev-4)', 'var(--rev-5)', 'var(--rev-6)'];

/**
 * Stacked daily revenue bars broken down by revenue sub-account in shades of green. The day under the pointer
 * is reported to `onHover`, whose owner shows its total and per-account breakdown.
 */
export function RevenueBars({
  days,
  accounts,
  currency = 'USD',
  height = 250,
  mode = 'line',
  onHover,
}: {
  days: RevenueSeriesDay[];
  accounts: RevenueSeriesAccount[];
  currency?: string;
  height?: number;
  mode?: 'line' | 'bar';
  onHover: (day: RevenueSeriesDay | null) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const uid = useId();
  const pad = { top: 24, right: 10, bottom: 26, left: 48 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;

  const hasActivity = accounts.length > 0 && days.some((d) => d.values.some((v) => v !== 0));

  const model = useMemo(() => {
    if (!hasActivity || days.length === 0 || innerW <= 0) return null;
    let maxVal = 0;
    let minVal = 0;
    const netTotals: number[] = [];
    for (const d of days) {
      let pos = 0;
      let neg = 0;
      for (const v of d.values) {
        if (v >= 0) pos += v;
        else neg += v;
      }
      netTotals.push(d.total);
      if (mode === 'bar') {
        if (pos > maxVal) maxVal = pos;
        if (neg < minVal) minVal = neg;
      } else {
        if (d.total > maxVal) maxVal = d.total;
        if (d.total < minVal) minVal = d.total;
      }
    }
    const { lo, hi, step } = niceScale(minVal, maxVal);
    const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
    const grid: number[] = [];
    for (let v = lo; v <= hi + step / 2 && grid.length < 16; v += step) grid.push(v);
    const slot = innerW / days.length;
    const barW = Math.min(slot, Math.max(Math.min(slot * 0.78, 28), Math.min(slot, 1)));
    const cx = (i: number) => pad.left + slot * (i + 0.5);
    const zeroY = y(Math.max(lo, Math.min(hi, 0)));

    // Line mode plots every day's net revenue smoothly so the curve matches the hovered point;
    // bar mode draws a smooth trend curve behind the stacked sub-account bars.
    const linePts: [number, number][] =
      mode === 'line'
        ? days.map((d, i) => [cx(i), y(d.total)])
        : revenueTrendPoints(netTotals).map((p) => [cx(p.index), y(p.value)]);
    const linePath = linePts.length >= 2 ? monotonePath(linePts) : '';
    const areaPath =
      linePath && linePts.length >= 2
        ? `${linePath}L${linePts[linePts.length - 1]![0].toFixed(1)},${zeroY.toFixed(1)}L${linePts[0]![0].toFixed(1)},${zeroY.toFixed(1)}Z`
        : '';

    const labels: { i: number; label: string }[] = [];
    if (days.length > 45) {
      const starts: number[] = [];
      days.forEach((d, i) => {
        if (i > 1 && i < days.length - 2 && d.date.slice(0, 7) !== days[i - 1]!.date.slice(0, 7)) starts.push(i);
      });
      const months = [1, 2, 3, 6].find((m) => Math.ceil(starts.length / m) <= 8) ?? 6;
      for (const i of starts) {
        const month = Number(days[i]!.date.slice(5, 7));
        if ((month - 1) % months !== 0) continue;
        labels.push({ i, label: monthLabel(days[i]!.date.slice(0, 7), true).split(' ')[0] ?? '' });
      }
    } else {
      const every = days.length <= 10 ? 1 : 7;
      for (let i = days.length - 1; i >= 0; i -= every) {
        labels.push({
          i,
          label: new Date(`${days[i]!.date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        });
      }
    }
    return { lo, y, cx, zeroY, grid, slot, barW, labels, linePath, areaPath, netTotals };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, hasActivity, innerW, innerH, mode]);

  function point(index: number | null) {
    if (index === hover) return;
    setHover(index);
    onHover(index == null ? null : (days[index] ?? null));
  }

  const hoverIndex = hover != null && hover >= 0 && hover < days.length ? hover : null;
  const active = hoverIndex != null ? days[hoverIndex]! : null;
  const activeBreakdown =
    active != null
      ? accounts
          .map((acc, i) => ({ acc, i, value: active.values[i] ?? 0 }))
          .filter((item) => item.value !== 0)
      : [];
  const popoverOnLeft = model && hoverIndex != null ? model.cx(hoverIndex) > pad.left + innerW * 0.55 : false;
  const popoverLeft =
    model && hoverIndex != null
      ? popoverOnLeft
        ? Math.max(pad.left + 8, model.cx(hoverIndex) - 224)
        : Math.min(width - 216, model.cx(hoverIndex) + 14)
      : 0;

  return (
    <div
      ref={ref}
      className="chart"
      style={{ height }}
      onMouseLeave={() => point(null)}
      onMouseMove={(e) => {
        if (!model) return;
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left - pad.left;
        point(x < 0 || x > innerW ? null : Math.min(days.length - 1, Math.floor(x / (model.slot || 1))));
      }}
    >
      {!hasActivity ? (
        <p className="chart-empty">Nothing posted as revenue in this time.</p>
      ) : (
        <>
          {model && width > 0 && (
            <svg width={width} height={height} role="group" aria-label="Revenue by day">
              <defs>
                <linearGradient id={`${uid}-wash`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--rev-2)" stopOpacity={mode === 'line' ? '0.24' : '0.16'} />
                  <stop offset="100%" stopColor="var(--rev-2)" stopOpacity="0.01" />
                </linearGradient>
                {REVENUE_COLORS.map((color, idx) => (
                  <linearGradient key={idx} id={`${uid}-bar-${idx}`} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity="0.95" />
                    <stop offset="100%" stopColor={color} stopOpacity="0.72" />
                  </linearGradient>
                ))}
              </defs>
              {model.grid.map((v) => (
                <g key={v}>
                  <line x1={pad.left} x2={width - pad.right} y1={model.y(v)} y2={model.y(v)} className="chart-grid" />
                  <text x={pad.left - 10} y={model.y(v)} textAnchor="end" dominantBaseline="central" className="chart-label">
                    {formatMoney(v, currency, { compact: true })}
                  </text>
                </g>
              ))}
              {model.areaPath && <path d={model.areaPath} fill={`url(#${uid}-wash)`} />}
              {mode === 'line' ? (
                <>
                  {model.linePath && (
                    <path
                      d={model.linePath}
                      fill="none"
                      stroke="var(--rev-1)"
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {days.length <= 45 &&
                    days.map((d, i) =>
                      d.total !== 0 ? (
                        <circle
                          key={d.date}
                          cx={model.cx(i)}
                          cy={model.y(d.total)}
                          r={hoverIndex === i ? 4.5 : 2.75}
                          fill="var(--rev-1)"
                          stroke="var(--surface)"
                          strokeWidth={hoverIndex === i ? 2 : 1.5}
                        />
                      ) : null,
                    )}
                  {hoverIndex != null && active && (
                    <>
                      <line
                        x1={model.cx(hoverIndex)}
                        x2={model.cx(hoverIndex)}
                        y1={pad.top}
                        y2={pad.top + innerH}
                        className="chart-crosshair"
                      />
                      <circle
                        cx={model.cx(hoverIndex)}
                        cy={model.y(active.total)}
                        r={4.5}
                        fill="var(--rev-1)"
                        stroke="var(--surface)"
                        strokeWidth={2}
                      />
                    </>
                  )}
                </>
              ) : (
                <>
                  {hoverIndex != null && (
                    <rect
                      x={pad.left + model.slot * hoverIndex}
                      y={pad.top}
                      width={model.slot}
                      height={innerH}
                      rx={4}
                      fill="var(--rev-2)"
                      fillOpacity={0.07}
                    />
                  )}
                  {days.map((d, i) => {
                    const bx = pad.left + model.slot * i + (model.slot - model.barW) / 2;
                    let posAcc = 0;
                    let negAcc = 0;
                    let lastPos = -1;
                    let lastNeg = -1;
                    for (let si = 0; si < d.values.length; si++) {
                      const v = d.values[si]!;
                      if (v > 0) lastPos = si;
                      else if (v < 0) lastNeg = si;
                    }
                    return (
                      <g
                        key={d.date}
                        role="img"
                        aria-label={`${fullDay(d.date)}: revenue ${formatMoney(d.total, currency)}`}
                        opacity={hoverIndex == null || hoverIndex === i ? 1 : 0.42}
                      >
                        {d.values.map((v, si) => {
                          if (v === 0) return null;
                          const fill = `url(#${uid}-bar-${si % REVENUE_COLORS.length})`;
                          if (v > 0) {
                            const yBot = model.y(posAcc);
                            const yTop = model.y(posAcc + v);
                            posAcc += v;
                            const h = Math.max(0.5, yBot - yTop);
                            const strokeW = model.barW >= 4 && h >= 3 ? 0.6 : 0;
                            if (si === lastPos) {
                              return (
                                <path
                                  key={si}
                                  d={columnPath(bx, model.barW, yBot, yTop)}
                                  fill={fill}
                                  stroke="var(--surface)"
                                  strokeWidth={strokeW}
                                />
                              );
                            }
                            return (
                              <rect
                                key={si}
                                x={bx}
                                y={yBot - h}
                                width={model.barW}
                                height={h}
                                fill={fill}
                                stroke="var(--surface)"
                                strokeWidth={strokeW}
                              />
                            );
                          }
                          const yTop = model.y(negAcc);
                          const yBot = model.y(negAcc + v);
                          negAcc += v;
                          if (si === lastNeg) {
                            return <path key={si} d={columnPath(bx, model.barW, yTop, yBot)} fill={fill} />;
                          }
                          const h = Math.max(0.5, yBot - yTop);
                          return <rect key={si} x={bx} y={yTop} width={model.barW} height={h} fill={fill} />;
                        })}
                      </g>
                    );
                  })}
                  {model.linePath && (
                    <path
                      d={model.linePath}
                      fill="none"
                      stroke="var(--rev-1)"
                      strokeWidth={1.75}
                      strokeOpacity={0.6}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {hoverIndex != null && model.netTotals[hoverIndex]! !== 0 && (
                    <circle
                      cx={model.cx(hoverIndex)}
                      cy={model.y(model.netTotals[hoverIndex]!)}
                      r={4}
                      fill="var(--rev-1)"
                      stroke="var(--surface)"
                      strokeWidth={2}
                    />
                  )}
                </>
              )}
              {model.labels.map((m) => (
                <text
                  key={m.i}
                  x={model.cx(m.i)}
                  y={height - 7}
                  textAnchor={m.i === days.length - 1 ? 'end' : m.i === 0 ? 'start' : 'middle'}
                  className={hoverIndex === m.i ? 'chart-label chart-label-strong' : 'chart-label'}
                >
                  {m.label}
                </text>
              ))}
              {model.lo < 0 && <line x1={pad.left} x2={width - pad.right} y1={model.zeroY} y2={model.zeroY} className="chart-rule" />}
            </svg>
          )}
          {model && active && hoverIndex != null && (
            <div className="rev-popover" style={{ left: popoverLeft }} role="status">
              <div className="rev-popover-head">
                <span className="rev-popover-date">{fullDay(active.date)}</span>
                <span className="rev-popover-total">{formatMoney(active.total, currency)}</span>
              </div>
              {activeBreakdown.length > 0 ? (
                <div className="rev-popover-list">
                  {activeBreakdown.map(({ acc, i, value }) => (
                    <div key={acc.accountId ?? 'rest'} className="rev-popover-row">
                      <span className="rev-popover-name">
                        <i style={{ background: REVENUE_COLORS[i % REVENUE_COLORS.length] }} />
                        {acc.name}
                      </span>
                      <span className="rev-popover-val">{formatMoney(value, currency)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="rev-popover-empty">No revenue posted</span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A column from the zero line to its value, rounded at the value's end only. */
function columnPath(x: number, w: number, zero: number, end: number): string {
  const h = Math.abs(end - zero);
  if (h < 0.5) return '';
  const r = Math.min(4, w / 2, h);
  const d = end < zero ? 1 : -1;
  return `M${x} ${zero}V${end + d * r}Q${x} ${end} ${x + r} ${end}H${x + w - r}Q${x + w} ${end} ${x + w} ${end + d * r}V${zero}Z`;
}

/** Two bars on one scale: money in against money out. */
export function InOutBars({ moneyIn, moneyOut, currency = 'USD' }: { moneyIn: number; moneyOut: number; currency?: string }) {
  const max = Math.max(Math.abs(moneyIn), Math.abs(moneyOut), 1);
  const rows = [
    { label: 'Money in', value: Math.abs(moneyIn), className: 'bar-in', text: formatMoney(Math.abs(moneyIn), currency) },
    { label: 'Money out', value: Math.abs(moneyOut), className: 'bar-out', text: formatMoney(-Math.abs(moneyOut), currency) },
  ];
  return (
    <div className="bars">
      {rows.map((row) => (
        <div key={row.label} className="bar-row">
          <div className="bar-row-head">
            <span className="muted">{row.label}</span>
            <span className="num">{row.text}</span>
          </div>
          <div className="bar-track">
            <div className={`bar-fill ${row.className}`} style={{ width: `${Math.max(1.5, (row.value / max) * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A column per month, above or below a zero line. For net income by month. */
export function MonthColumns({
  months,
  values,
  currency = 'USD',
  height = 150,
}: {
  months: string[];
  values: number[];
  currency?: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const pad = { top: 18, bottom: 36 };
  const innerH = height - pad.top - pad.bottom;
  const slot = months.length ? width / months.length : 0;
  const barW = Math.max(6, Math.min(44, slot * 0.5));
  const zero = pad.top + (max / span) * innerH;
  return (
    <div ref={ref} className="chart" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Net income by month">
          <line x1={0} x2={width} y1={zero} y2={zero} className="chart-grid" />
          {months.map((m, i) => {
            const v = values[i] ?? 0;
            const h = Math.max(1, (Math.abs(v) / span) * innerH);
            const x = slot * i + slot / 2;
            return (
              <g key={m}>
                <rect x={x - barW / 2} y={v >= 0 ? zero - h : zero} width={barW} height={h} rx={3} className={v >= 0 ? 'col-pos' : 'col-neg'}>
                  <title>{`${monthLabel(m)}: ${formatMoney(v, currency)}`}</title>
                </rect>
                <text x={x} y={v >= 0 ? zero - h - 5 : zero + h + 12} textAnchor="middle" className="chart-label">
                  {formatMoney(v, currency, { compact: true })}
                </text>
                <text x={x} y={height - 5} textAnchor="middle" className="chart-label chart-label-strong">
                  {monthLabel(m, true).split(' ')[0]}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ any chart the assistant made

/** A chart's figures as the server sends them: money values are in whole currency units. */
export type ChartFigures = {
  kind: 'line' | 'area' | 'column' | 'bar' | 'revenue';
  title: string;
  subtitle?: string;
  unit: 'money' | 'number' | 'percent';
  currency?: string;
  series: { name: string; points: { x: string; y: number }[] }[];
  source: string;
};

/** The same colours as the chart pictures sent in messages: blue, amber, violet, teal, each with its own step for dark. */
const SERIES_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
const IN_OUT = new Set(['income_and_expenses_by_month', 'merchant_both_by_month']);
const OUTGOING = new Set(['spend_by_vendor', 'expenses_by_account', 'merchant_out_by_month']);
const seriesColor = (spec: ChartFigures, i: number): string =>
  spec.kind === 'revenue'
    ? REVENUE_COLORS[i % REVENUE_COLORS.length]!
    : IN_OUT.has(spec.source)
      ? i === 0
        ? 'var(--pos)'
        : 'var(--neg)'
      : spec.series.length === 1
        ? 'var(--tone)'
        : SERIES_COLORS[i] ?? 'var(--text)';

/** Two columns side by side that compare one thing with another, such as this year with last: shown with the change between them. */
const isComparison = (spec: ChartFigures): boolean => spec.kind === 'column' && spec.series.length === 2 && !IN_OUT.has(spec.source);
const total = (points: { y: number }[]): number => points.reduce((sum, p) => sum + p.y, 0);
/** The change from one figure to another as a percent, or null when there is nothing to compare with. */
const changePct = (from: number, to: number): number | null => (from === 0 ? null : Math.round(((to - from) / Math.abs(from)) * 1000) / 10);
const signed = (pct: number): string => `${pct >= 0 ? '+' : '−'}${Math.abs(pct)}%`;

/** A label for the x axis: a month as "Jan", a day as "Dec 3", anything else as it is. */
function xLabel(x: string, short = true): string {
  if (/^\d{4}-\d{2}$/.test(x)) return short ? monthLabel(x, true).split(' ')[0]! : monthLabel(x);
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) {
    return new Date(`${x}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(short ? {} : { year: 'numeric' }) });
  }
  return x;
}

function valueText(spec: ChartFigures, v: number, compact = false): string {
  if (spec.unit === 'percent') return `${Math.round(v * 10) / 10}%`;
  if (spec.unit === 'number') return compact ? Intl.NumberFormat('en-US', { notation: 'compact' }).format(v) : v.toLocaleString('en-US');
  return formatMoney(Math.round(v * 100), spec.currency ?? 'USD', compact ? { compact: true } : undefined);
}

/**
 * Any chart the assistant made, drawn live: lines, areas, columns or bars, one to four series, with the
 * figures for the label under the pointer. Taps work as hovers on a phone.
 */
export function FiguresChart({ spec, height = 260 }: { spec: ChartFigures; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradient = useId();
  const first = spec.series[0]!;
  const n = first.points.length;
  const single = spec.series.length === 1;
  const ys = first.points.map((p) => p.y);
  // one series takes its colour from where it ends (a line) or from what it measures (columns)
  const down = single && (spec.kind === 'line' || spec.kind === 'area' ? ys[n - 1]! < ys[0]! : OUTGOING.has(spec.source) || ys.every((y) => y <= 0));

  if (spec.kind === 'bar') {
    const max = Math.max(...ys.map(Math.abs), 1);
    return (
      <div className={`figures-bars ${down || OUTGOING.has(spec.source) ? 'chart-down' : 'chart-up'}`}>
        {first.points.map((p) => (
          <div key={p.x} className="figures-bar-row" title={`${p.x}: ${valueText(spec, p.y)}`}>
            <span className="figures-bar-name">{p.x}</span>
            <span className="figures-bar-track">
              <span className="figures-bar-fill" style={{ width: `${Math.max(1.5, (Math.abs(p.y) / max) * 100)}%`, background: p.y < 0 ? 'var(--neg)' : undefined }} />
            </span>
            <span className="figures-bar-value num">{valueText(spec, p.y, true)}</span>
          </div>
        ))}
      </div>
    );
  }

  const pad = { top: 16, right: 12, bottom: 26, left: 56 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;
  const stacked = spec.kind === 'revenue';
  const columns = spec.kind === 'column' || stacked;
  const all = stacked
    ? first.points.flatMap((_, i) => {
        let pos = 0;
        let neg = 0;
        for (const s of spec.series) {
          const v = s.points[i]!.y;
          if (v >= 0) pos += v;
          else neg += v;
        }
        return [pos, neg];
      })
    : spec.series.flatMap((s) => s.points.map((p) => p.y));
  const slot = innerW / Math.max(n, 1);
  // a comparison says its figures and the change between them above the columns, while there is room for them
  const compare = isComparison(spec);
  const showValues = !single && spec.kind === 'column' && n <= 6 && slot >= 110;
  const showChange = compare && n <= 6 && slot >= 110;
  const headroom = showChange ? 1.3 : showValues ? 1.16 : 1;
  const top = Math.max(columns ? 0 : Math.max(...all), ...all);
  const { lo, hi, step } = niceScale(Math.min(columns ? 0 : Math.min(...all), ...all), top > 0 ? top * headroom : top);
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
  const x = (i: number) => (columns ? pad.left + slot * i + slot / 2 : pad.left + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW));
  const grid: number[] = [];
  for (let v = lo; v <= hi + step / 2 && grid.length < 16; v += step) grid.push(v);
  // as many x labels as fit, always the last
  const every = Math.max(1, Math.ceil((n * 46) / Math.max(innerW, 1)));
  const shown = first.points.flatMap((p, i) => (i % every === 0 || i === n - 1 ? [i] : [])).filter((i, k, list) => i === n - 1 || list[k + 1] == null || list[k + 1]! - i >= every / 2);
  const groupW = Math.min(slot * 0.72, spec.series.length * (showValues ? 52 : 28));
  const barW = stacked ? Math.min(slot, Math.max(Math.min(slot * 0.78, 28), Math.min(slot, 1))) : (groupW - 2 * (spec.series.length - 1)) / spec.series.length;
  const zero = y(Math.max(lo, Math.min(hi, 0)));
  const active = hover != null ? hover : null;
  const revNetTotals = stacked
    ? first.points.map((_, i) => spec.series.reduce((s, sr) => s + sr.points[i]!.y, 0))
    : [];
  const revTrendPts: [number, number][] = stacked ? revenueTrendPoints(revNetTotals).map((p) => [x(p.index), y(p.value)]) : [];
  const revTrendLine = revTrendPts.length >= 2 ? monotonePath(revTrendPts) : '';
  const revTrendArea =
    revTrendLine && revTrendPts.length >= 2
      ? `${revTrendLine}L${revTrendPts[revTrendPts.length - 1]![0].toFixed(1)},${zero.toFixed(1)}L${revTrendPts[0]![0].toFixed(1)},${zero.toFixed(1)}Z`
      : '';

  return (
    <div
      ref={ref}
      className={`chart ${down ? 'chart-down' : 'chart-up'}`}
      style={{ height }}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        if (innerW <= 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const at = e.clientX - rect.left - pad.left;
        const index = columns ? Math.floor(at / slot) : Math.round((at / (innerW || 1)) * (n - 1));
        const clamped = Math.max(0, Math.min(n - 1, index));
        if (clamped !== hover) setHover(clamped);
      }}
    >
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={spec.title}>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--tone)" stopOpacity="0.12" />
              <stop offset="100%" stopColor="var(--tone)" stopOpacity="0" />
            </linearGradient>
            {stacked && (
              <>
                <linearGradient id={`${gradient}-rev-wash`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="var(--rev-2)" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="var(--rev-2)" stopOpacity="0.01" />
                </linearGradient>
                {REVENUE_COLORS.map((color, idx) => (
                  <linearGradient key={idx} id={`${gradient}-rev-${idx}`} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity="0.95" />
                    <stop offset="100%" stopColor={color} stopOpacity="0.72" />
                  </linearGradient>
                ))}
              </>
            )}
          </defs>
          {grid.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} className="chart-grid" />
              <text x={pad.left - 10} y={y(v)} textAnchor="end" dominantBaseline="central" className="chart-label">
                {valueText(spec, v, true)}
              </text>
            </g>
          ))}
          {shown.map((i) => (
            <text key={i} x={x(i)} y={height - 7} textAnchor={!columns && i === n - 1 ? 'end' : !columns && i === 0 ? 'start' : 'middle'} className="chart-label">
              {xLabel(first.points[i]!.x)}
            </text>
          ))}
          {stacked && revTrendArea && <path d={revTrendArea} fill={`url(#${gradient}-rev-wash)`} />}
          {columns && active != null && <rect x={pad.left + slot * active} y={pad.top} width={slot} height={innerH} className="figures-hover-band" />}
          {stacked
            ? (
                <>
                  {first.points.map((p, i) => {
                    const bx = pad.left + slot * i + (slot - barW) / 2;
                    let posAcc = 0;
                    let negAcc = 0;
                    let lastPos = -1;
                    let lastNeg = -1;
                    for (let si = 0; si < spec.series.length; si++) {
                      const v = spec.series[si]!.points[i]!.y;
                      if (v > 0) lastPos = si;
                      else if (v < 0) lastNeg = si;
                    }
                    return (
                      <g key={p.x} opacity={active == null || active === i ? 1 : 0.42}>
                        {spec.series.map((s, si) => {
                          const v = s.points[i]!.y;
                          if (v === 0) return null;
                          const fill = `url(#${gradient}-rev-${si % REVENUE_COLORS.length})`;
                          if (v > 0) {
                            const yBot = y(posAcc);
                            const yTop = y(posAcc + v);
                            posAcc += v;
                            const h = Math.max(0.5, yBot - yTop);
                            const strokeW = barW >= 4 && h >= 3 ? 0.6 : 0;
                            if (si === lastPos) {
                              return <path key={s.name} d={columnPath(bx, barW, yBot, yTop)} fill={fill} stroke="var(--surface)" strokeWidth={strokeW} />;
                            }
                            return <rect key={s.name} x={bx} y={yBot - h} width={barW} height={h} fill={fill} stroke="var(--surface)" strokeWidth={strokeW} />;
                          }
                          const yTop = y(negAcc);
                          const yBot = y(negAcc + v);
                          negAcc += v;
                          if (si === lastNeg) return <path key={s.name} d={columnPath(bx, barW, yTop, yBot)} fill={fill} />;
                          const h = Math.max(0.5, yBot - yTop);
                          return <rect key={s.name} x={bx} y={yTop} width={barW} height={h} fill={fill} />;
                        })}
                      </g>
                    );
                  })}
                  {revTrendLine && (
                    <path d={revTrendLine} fill="none" stroke="var(--rev-1)" strokeWidth={1.75} strokeOpacity={0.65} strokeLinecap="round" strokeLinejoin="round" />
                  )}
                  {active != null && revNetTotals[active]! !== 0 && (
                    <circle cx={x(active)} cy={y(revNetTotals[active]!)} r={4} fill="var(--rev-1)" stroke="var(--surface)" strokeWidth={2} />
                  )}
                </>
              )
            : spec.series.map((s, si) => {
                const color = seriesColor(spec, si);
                if (columns) {
                  return (
                    <g key={s.name}>
                      {s.points.map((p, i) => {
                        const h = Math.max(1, Math.abs(y(p.y) - zero));
                        const bx = pad.left + slot * i + (slot - groupW) / 2 + si * (barW + 2);
                        const fill = single ? (p.y < 0 || OUTGOING.has(spec.source) ? 'var(--neg)' : 'var(--pos)') : color;
                        return (
                          <g key={p.x} opacity={active == null || active === i ? 1 : 0.45}>
                            <rect x={bx} y={p.y >= 0 ? zero - h : zero} width={Math.max(1, barW)} height={h} rx={Math.min(4, barW / 2)} fill={fill} />
                            {showValues && (
                              <text x={bx + barW / 2} y={p.y >= 0 ? zero - h - 6 : zero + h + 13} textAnchor="middle" className="chart-label chart-label-strong figures-value">
                                {valueText(spec, p.y, true)}
                              </text>
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                }
                const line = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`).join(' ');
                return (
                  <g key={s.name}>
                    {spec.kind === 'area' && single && <path d={`${line} L${x(n - 1)} ${pad.top + innerH} L${x(0)} ${pad.top + innerH} Z`} fill={`url(#${gradient})`} />}
                    <path d={line} className="chart-line" style={{ stroke: color }} />
                    {active != null && <circle cx={x(active)} cy={y(s.points[active]!.y)} r={4.5} className="chart-dot" style={{ fill: color }} />}
                  </g>
                );
              })}
          {showChange &&
            first.points.map((p, i) => {
              const now = spec.series[1]!.points[i]!.y;
              const pct = changePct(p.y, now);
              if (pct == null) return null;
              const label = signed(pct);
              const w = Math.max(44, label.length * 6.4 + 16);
              const cy = Math.max(pad.top - 6, Math.min(y(Math.max(0, p.y)), y(Math.max(0, now))) - 40);
              return (
                <g key={p.x} className={pct >= 0 ? 'figures-change is-up' : 'figures-change is-down'}>
                  <rect x={x(i) - w / 2} y={cy} width={w} height={18} rx={9} />
                  <text x={x(i)} y={cy + 9} textAnchor="middle" dominantBaseline="central">
                    {label}
                  </text>
                </g>
              );
            })}
          {columns && lo < 0 && <line x1={pad.left} x2={width - pad.right} y1={zero} y2={zero} className="chart-rule" />}
          {!columns && active != null && <line x1={x(active)} x2={x(active)} y1={pad.top} y2={pad.top + innerH} className="chart-rule" />}
        </svg>
      )}
      {width > 0 && active != null && (
        <div className="chart-tip figures-tip" style={{ left: Math.max(pad.left + 70, Math.min(width - 80, x(active))), top: 4 }}>
          <span className="chart-tip-date">{xLabel(first.points[active]!.x, false)}</span>
          {spec.series.map((s, si) => (
            <span key={s.name} className="figures-tip-row">
              {!single && <span className="figures-swatch" style={{ background: seriesColor(spec, si) }} />}
              {!single && <span className="muted">{s.name}</span>}
              <span className="chart-tip-value num">{valueText(spec, s.points[active]!.y)}</span>
            </span>
          ))}
          {compare &&
            (() => {
              const pct = changePct(first.points[active]!.y, spec.series[1]!.points[active]!.y);
              return pct == null ? null : (
                <span className="figures-tip-row">
                  <span className="muted">Change</span>
                  <span className={`chart-tip-value num ${pct >= 0 ? 'pos' : 'neg'}`}>{signed(pct)}</span>
                </span>
              );
            })()}
        </div>
      )}
    </div>
  );
}

/**
 * The series' names beside their colours, for a chart of more than one. Columns say each series' total, and a
 * comparison says how the second total stands against the first, as the chart's picture does.
 */
export function FiguresLegend({ spec }: { spec: ChartFigures }) {
  if (spec.series.length < 2 && spec.kind !== 'revenue') return null;
  const totals = (spec.kind === 'column' || spec.kind === 'revenue') && spec.unit !== 'percent';
  const sums = spec.series.map((s) => total(s.points));
  const overall = isComparison(spec) && totals && sums[0]! > 0 && sums[1]! >= 0 ? changePct(sums[0]!, sums[1]!) : null;
  return (
    <div className="figures-legend">
      {spec.series.map((s, i) => (
        <span key={s.name}>
          <span className="figures-swatch" style={{ background: seriesColor(spec, i) }} />
          {s.name}
          {totals && <span className="num figures-legend-total">{valueText(spec, sums[i]!, true)}</span>}
        </span>
      ))}
      {overall != null && (
        <span className={`figures-overall ${overall >= 0 ? 'is-up' : 'is-down'}`}>
          {overall >= 0 ? '▲' : '▼'} {Math.abs(overall)}% vs {spec.series[0]!.name}
        </span>
      )}
    </div>
  );
}
