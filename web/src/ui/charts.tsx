import { useId, useMemo, useState } from 'react';
import { formatMoney } from '@florin/shared';
import { fullDay, monthLabel } from '../lib/format';
import { useWidth } from '../lib/hooks';

/** Round axis bounds outward to a pleasant step so gridlines land on whole figures. */
function niceScale(min: number, max: number, ticks = 3): { lo: number; hi: number; step: number } {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 100;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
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
    if (points.length > 45) {
      points.forEach((p, i) => {
        if (p.date.endsWith('-01') && i > 2 && i < points.length - 3) labels.push({ i, label: monthLabel(p.date.slice(0, 7), true).split(' ')[0] ?? '' });
      });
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
        <svg width={width} height={height} role="img" aria-label={`Cash over the last ${points.length} days`}>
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
