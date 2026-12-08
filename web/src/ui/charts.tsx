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

/** A line of total cash over time, with a hover readout. Amounts are minor units. */
export function CashTrendChart({
  points,
  currency = 'USD',
  height = 220,
}: {
  points: { date: string; cash: number }[];
  currency?: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradient = useId();

  // the top gridline's label sits above the line, so leave room for it
  const pad = { top: 22, right: 12, bottom: 26, left: 12 };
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
    const months: { i: number; label: string }[] = [];
    points.forEach((p, i) => {
      if (p.date.endsWith('-01') && i > 2 && i < points.length - 3) months.push({ i, label: monthLabel(p.date.slice(0, 7), true).split(' ')[0] ?? '' });
    });
    return { x, y, line, area, grid, months };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, innerW, innerH]);

  const active = hover != null ? points[hover] : null;

  return (
    <div
      ref={ref}
      className="chart"
      style={{ height }}
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        if (!model) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = (e.clientX - rect.left - pad.left) / (innerW || 1);
        setHover(Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))));
      }}
    >
      {model && (
        <svg width={width} height={height} role="img" aria-label={`Cash over the last ${points.length} days`}>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.55" />
              <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {model.grid.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={model.y(v)} y2={model.y(v)} className="chart-grid" />
              <text x={width - pad.right} y={model.y(v) - 5} textAnchor="end" className="chart-label">
                {formatMoney(v, currency, { compact: true })}
              </text>
            </g>
          ))}
          {model.months.map((m) => (
            <text key={m.i} x={model.x(m.i)} y={height - 7} textAnchor="middle" className="chart-label">
              {m.label}
            </text>
          ))}
          <path d={model.area} fill={`url(#${gradient})`} />
          <path d={model.line} className="chart-line" />
          {active && hover != null && (
            <g>
              <line x1={model.x(hover)} x2={model.x(hover)} y1={pad.top} y2={pad.top + innerH} className="chart-rule" />
              <circle cx={model.x(hover)} cy={model.y(active.cash)} r={4} className="chart-dot" />
            </g>
          )}
        </svg>
      )}
      {model && active && hover != null && (
        <div
          className="chart-tip"
          style={{
            left: Math.max(70, Math.min(width - 70, model.x(hover))),
            top: Math.max(0, model.y(active.cash) - 54),
          }}
        >
          <span className="chart-tip-value num">{formatMoney(active.cash, currency)}</span>
          <span className="chart-tip-date">{fullDay(active.date)}</span>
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
