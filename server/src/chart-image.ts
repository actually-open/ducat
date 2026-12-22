import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import type { ChartSpec } from '@florin/core';

function revenueTrendPoints(totals: number[]): { index: number; value: number }[] {
  const n = totals.length;
  if (n < 2) return [];
  const max = Math.max(0, ...totals);
  if (max <= 0) return [];
  const positive = totals.map((value, index) => ({ index, value })).filter((p) => p.value > 0);
  if (positive.length < 2) return [];
  if (positive.length >= n * 0.5) {
    if (n <= 14) return totals.map((value, index) => ({ index, value: Math.max(0, value) }));
    const r = Math.min(3, Math.floor(n / 15));
    return totals.map((_, i) => {
      let sum = 0;
      let w = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) {
        const weight = r + 1 - Math.abs(i - j);
        sum += Math.max(0, totals[j]!) * weight;
        w += weight;
      }
      return { index: i, value: sum / w };
    });
  }
  const substantive = positive.filter((p) => p.value >= max * 0.05);
  return substantive.length >= 2 ? substantive : positive;
}

function monotonePath(pts: [number, number][]): string {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  if (n === 2) return `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}L${pts[1]![0].toFixed(1)},${pts[1]![1].toFixed(1)}`;
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1]![0] - pts[i]![0]);
    dy.push(pts[i + 1]![1] - pts[i]![1]);
    m.push(dx[i]! === 0 ? 0 : dy[i]! / dx[i]!);
  }
  const t: number[] = new Array(n).fill(0);
  t[0] = m[0]!;
  t[n - 1] = m[n - 2]!;
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1]! * m[i]! <= 0) t[i] = 0;
    else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      t[i] = (w1 + w2) / (w1 / m[i - 1]! + w2 / m[i]!);
    }
  }
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i]! / 3;
    d += `C${(pts[i]![0] + h).toFixed(1)},${(pts[i]![1] + h * t[i]!).toFixed(1)} ${(pts[i + 1]![0] - h).toFixed(1)},${(pts[i + 1]![1] - h * t[i + 1]!).toFixed(1)} ${pts[i + 1]![0].toFixed(1)},${pts[i + 1]![1].toFixed(1)}`;
  }
  return d;
}

/**
 * A chart as a picture: SVG drawn here, then turned into a PNG for iMessage and
 * for anyone who asks for the image. Uses the Ducat editorial palette: a warm
 * beige outer card, a crisp off-white plot frame, quiet dashed gridlines,
 * direct value labels, and inline comparison deltas.
 *
 * The fonts ship with the server (Inter, SIL Open Font License), so the text
 * looks the same on a laptop and on a host with no fonts installed.
 */

const W = 600;
const H = 380;
const SCALE = 2;

const C = {
  bg: '#f4f1e8',
  border: '#e2ddd0',
  surface: '#faf8f3',
  surfaceBorder: '#e6e1d5',
  ink: '#1e1e1b',
  ink2: '#5d5c56',
  muted: '#8a867a',
  grid: '#e4dfd2',
  base: '#ccc6b6',
  // refined semantic tones: legible on warm paper
  pos: '#0d7a43',
  posSoft: '#e6f5ec',
  neg: '#c93b17',
  negSoft: '#f9e5de',
  up: '#128c4a',
  down: '#d9461e',
};

/**
 * Two to four series side by side take these in order: blue, amber, violet, teal. Checked to stay apart
 * for colour-blind readers, and kept clear of the green and red that mean a gain and a loss. The web app
 * draws the same chart with the same colours (--series-1 to --series-4 in base.css).
 */
const MULTI_SERIES = ['#2a6ff0', '#e09a00', '#7b4fe0', '#0b9887'];

/** Shades of green for stacked daily revenue sub-accounts, deepest at the base of the stack. */
const REVENUE_GREENS = ['#0a7b32', '#12a347', '#34c46a', '#65d98f', '#9be9b6', '#c8f4d8'];

/** Charts whose figures are money going out, though they are drawn as positive amounts. */
const OUTGOING = new Set(['spend_by_vendor', 'expenses_by_account', 'merchant_out_by_month']);

/** Charts whose two series represent money in vs money out (semantic green/red). */
const IN_OUT_SOURCES = new Set(['income_and_expenses_by_month', 'merchant_both_by_month']);

/** A bar's colour on a one-series chart: green for money in or a gain, terracotta for money out or a loss. */
const barFill = (spec: ChartSpec, y: number) => (y < 0 || OUTGOING.has(spec.source ?? '') ? C.down : C.up);

/** A series' colour: revenue uses shades of green; income/expenses keep green and red; others take the palette in order. */
function seriesColor(spec: ChartSpec, i: number): string {
  if (spec.kind === 'revenue') return REVENUE_GREENS[i % REVENUE_GREENS.length]!;
  if (IN_OUT_SOURCES.has(spec.source ?? '')) return i === 0 ? C.up : C.down;
  return MULTI_SERIES[i] ?? C.ink;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n: number) => Math.round(n * 10) / 10;

function niceScale(min: number, max: number, ticks = 3): { lo: number; hi: number; step: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, step: 0.25 };
  if (min === 0 && max === 0) return { lo: 0, hi: 1, step: 0.25 };
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / ticks;
  if (!Number.isFinite(raw) || raw <= 0) return { lo: 0, hi: 1, step: 0.25 };
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 3, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  if (!Number.isFinite(step) || step <= 0) return { lo: 0, hi: 1, step: 0.25 };
  return { lo: Math.floor(min / step) * step, hi: Math.ceil(max / step) * step, step };
}

function formatter(spec: ChartSpec) {
  const currency = spec.currency ?? 'USD';
  const compact = (v: number) => {
    if (spec.unit === 'percent') return `${r1(v)}%`;
    // small fractions keep their cents, so an axis never repeats a rounded label
    const digits = Math.abs(v) >= 1000 ? 1 : Math.abs(v) < 10 && !Number.isInteger(v) ? 2 : 0;
    const opts: Intl.NumberFormatOptions = { notation: 'compact', maximumFractionDigits: digits };
    return spec.unit === 'money'
      ? new Intl.NumberFormat('en-US', { ...opts, style: 'currency', currency }).format(v)
      : new Intl.NumberFormat('en-US', opts).format(v);
  };
  const full = (v: number) => {
    if (spec.unit === 'percent') return `${r1(v)}%`;
    const digits = Math.abs(v) >= 1000 ? 0 : 2;
    return spec.unit === 'money'
      ? new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v)
      : new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(v);
  };
  return { compact, full };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const utc = (s: string) => new Date(`${s.length === 7 ? `${s}-01` : s}T00:00:00Z`);
const monthShort = (s: string) => utc(s).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });

/** The labels under the plot, thinned so they never crowd: indexes and text. */
function xLabels(labels: string[], room: number): { i: number; text: string }[] {
  const n = labels.length;
  if (!n) return [];
  if (labels.every((l) => DAY.test(l))) {
    if (n > 45) {
      return labels.flatMap((l, i) => (l.endsWith('-01') && i > 1 && i < n - 2 ? [{ i, text: monthShort(l) }] : []));
    }
    const every = Math.max(1, Math.ceil(n / 6));
    const out: { i: number; text: string }[] = [];
    for (let i = n - 1; i >= 0; i -= every) {
      out.push({ i, text: utc(labels[i]!).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) });
    }
    return out;
  }
  const years = new Set(labels.filter((l) => MONTH.test(l)).map((l) => l.slice(0, 4)));
  const text = (l: string) => (MONTH.test(l) ? (years.size > 1 ? `${monthShort(l)} ${l.slice(2, 4)}` : monthShort(l)) : l.length > 14 ? `${l.slice(0, 13)}…` : l);
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(room / 60))));
  return labels.flatMap((l, i) => (i % every === 0 || (every > 1 && i === n - 1 && (n - 1) % every > every / 2) ? [{ i, text: text(l) }] : []));
}

/** A bar or column with its data end rounded and its base square. */
function roundedBar(x: number, y: number, w: number, h: number, end: 'top' | 'bottom' | 'right' | 'left', maxR = 6): string {
  const r = Math.max(0, Math.min(maxR, w / 2, h));
  if (end === 'top') return `M${r1(x)} ${r1(y + h)}V${r1(y + r)}Q${r1(x)} ${r1(y)} ${r1(x + r)} ${r1(y)}H${r1(x + w - r)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + r)}V${r1(y + h)}Z`;
  if (end === 'bottom') return `M${r1(x)} ${r1(y)}V${r1(y + h - r)}Q${r1(x)} ${r1(y + h)} ${r1(x + r)} ${r1(y + h)}H${r1(x + w - r)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w)} ${r1(y + h - r)}V${r1(y)}Z`;
  const rr = Math.max(0, Math.min(maxR, h / 2, w));
  if (end === 'right') return `M${r1(x)} ${r1(y)}H${r1(x + w - rr)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + rr)}V${r1(y + h - rr)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - rr)} ${r1(y + h)}H${r1(x)}Z`;
  return `M${r1(x + w)} ${r1(y)}H${r1(x + rr)}Q${r1(x)} ${r1(y)} ${r1(x)} ${r1(y + rr)}V${r1(y + h - rr)}Q${r1(x)} ${r1(y + h)} ${r1(x + rr)} ${r1(y + h)}H${r1(x + w)}Z`;
}

const text = (x: number, y: number, body: string, attrs: string) => `<text x="${r1(x)}" y="${r1(y)}" ${attrs}>${esc(body)}</text>`;
const clipText = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** A rounded pill badge centered at cx, top at y. */
function pill(cx: number, y: number, body: string, fg: string, bg: string, h = 18, fontSize = 10.5): string {
  const w = Math.max(44, Math.ceil(body.length * (fontSize * 0.6) + 16));
  const rx = h / 2;
  return (
    `<rect x="${r1(cx - w / 2)}" y="${r1(y)}" width="${w}" height="${h}" rx="${rx}" fill="${bg}"/>` +
    text(cx, y + h * 0.69, body, `font-size="${fontSize}" font-weight="600" fill="${fg}" text-anchor="middle"`)
  );
}

/** A right-aligned pill badge ending at rightX, top at y. */
function rightPill(rightX: number, y: number, body: string, fg: string, bg: string, h = 19, fontSize = 10.5): string {
  const w = Math.max(54, Math.ceil(body.length * (fontSize * 0.6) + 18));
  const rx = h / 2;
  return (
    `<rect x="${r1(rightX - w)}" y="${r1(y)}" width="${w}" height="${h}" rx="${rx}" fill="${bg}"/>` +
    text(rightX - w / 2, y + h * 0.68, body, `font-size="${fontSize}" font-weight="600" fill="${fg}" text-anchor="middle"`)
  );
}

/** The Ducat symbol, as in brand/ducat-icon.svg, drawn on a 240 by 240 tile. */
const SYMBOL =
  'M159.79 190.64L150.40 164.07C143.37 178.01 131.01 187.57 115.79 189.97C93.69 193.45 71.88 180.86 64.02 160.05C56.17 139.25 64.81 115.26 84.34 103.90C98.19 95.99 114.37 95.31 129.03 102.34L111.03 49.36L178.84 49.36L178.86 64.35L137.30 64.39C136.42 64.39 134.87 65.12 134.38 65.67C133.79 66.30 133.63 67.92 133.74 69.24L175.68 190.40L159.80 190.63L159.79 190.64ZM141.33 144.00C141.33 126.28 126.91 111.91 109.13 111.91C91.34 111.91 76.93 126.27 76.93 144.00C76.93 161.73 91.34 176.09 109.13 176.09C126.91 176.09 141.33 161.73 141.33 144.00Z';

/** The black Ducat tile, sized cleanly for the footer or card header. */
const logo = (x: number, y: number, size = 18) =>
  `<g transform="translate(${r1(x)} ${r1(y)}) scale(${size / 240})"><rect width="240" height="240" rx="44" fill="${C.ink}"/><path fill="#f7f7f5" fill-rule="evenodd" d="${SYMBOL}"/></g>`;

const sumPoints = (pts: { y: number }[]) => pts.reduce((s, p) => s + p.y, 0);

/** The chart as SVG, 600 by 380. Pure: the same chart always draws the same picture. */
export function renderChartSvg(spec: ChartSpec): string {
  const fmt = formatter(spec);
  const out: string[] = [];
  const single = spec.series.length === 1;
  const first = spec.series[0]!;
  const over = spec.kind === 'line' || spec.kind === 'area';
  const isRevenue = spec.kind === 'revenue';
  const firstY = first.points[0]!.y;
  const lastY = first.points[first.points.length - 1]!.y;
  const tone = lastY < firstY ? C.down : C.up;
  const isTwoCompare = spec.kind === 'column' && spec.series.length === 2 && !IN_OUT_SOURCES.has(spec.source ?? '');

  // Outer warm beige card
  out.push(`<rect width="${W}" height="${H}" rx="18" fill="${C.bg}"/>`);
  out.push(`<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="17.5" fill="none" stroke="${C.border}"/>`);

  // Determine whether top-right carries a KPI block so the title never collides with it
  const hasLineKpi = over && single && first.points.length > 1;
  const sum0 = isTwoCompare ? sumPoints(spec.series[0]!.points) : 0;
  const sum1 = isTwoCompare ? sumPoints(spec.series[1]!.points) : 0;
  const hasCompareKpi = isTwoCompare && spec.unit !== 'percent' && sum0 > 0 && sum1 >= 0;
  const revenueTotal = isRevenue ? spec.series.reduce((s, sr) => s + sumPoints(sr.points), 0) : 0;
  const hasHeaderKpi = hasLineKpi || hasCompareKpi || isRevenue;

  // Header title & subtitle
  out.push(text(28, 38, clipText(spec.title, hasHeaderKpi ? 38 : 54), `font-size="16" font-weight="600" letter-spacing="-0.35" fill="${C.ink}"`));
  if (spec.subtitle) {
    out.push(text(28, 57, clipText(spec.subtitle, hasHeaderKpi ? 48 : 72), `font-size="12" fill="${C.muted}"`));
  }

  // Top-right KPI block
  if (hasLineKpi) {
    out.push(text(W - 28, 38, fmt.full(lastY), `font-size="20" font-weight="600" letter-spacing="-0.4" fill="${C.ink}" text-anchor="end"`));
    const change = lastY - firstY;
    const pct = firstY !== 0 ? ` (${r1((change / Math.abs(firstY)) * 100)}%)` : '';
    const isNeg = change < 0;
    out.push(
      rightPill(
        W - 28,
        45,
        `${isNeg ? '▼' : '▲'} ${fmt.full(Math.abs(change))}${pct}`,
        isNeg ? C.neg : C.pos,
        isNeg ? C.negSoft : C.posSoft,
      ),
    );
  } else if (hasCompareKpi) {
    const pct = ((sum1 - sum0) / Math.abs(sum0)) * 100;
    const isNeg = pct < 0;
    const priorName = clipText(spec.series[0]!.name, 14);
    out.push(text(W - 28, 38, fmt.full(sum1), `font-size="20" font-weight="600" letter-spacing="-0.4" fill="${C.ink}" text-anchor="end"`));
    out.push(
      rightPill(
        W - 28,
        45,
        `${isNeg ? '▼' : '▲'} ${Math.abs(r1(pct))}% vs ${priorName}`,
        isNeg ? C.neg : C.pos,
        isNeg ? C.negSoft : C.posSoft,
      ),
    );
  } else if (isRevenue) {
    out.push(text(W - 28, 40, fmt.full(revenueTotal), `font-size="20" font-weight="600" letter-spacing="-0.4" fill="${C.ink}" text-anchor="end"`));
  }

  // Inner off-white plot card
  const cardX = 20;
  const cardY = 74;
  const cardW = W - 40;
  const cardH = 266;
  out.push(`<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="12" fill="${C.surface}" stroke="${C.surfaceBorder}"/>`);

  // Legend inside top-left of plot card (when multiple series or revenue)
  let top = cardY + 26;
  if (!single || isRevenue) {
    let lx = cardX + 18;
    let ly = cardY + 24;
    let rows = 1;
    const maxLx = cardX + cardW - 18;
    for (const [i, s] of spec.series.entries()) {
      const isHero = isTwoCompare && i === 1;
      const totalSuffix = spec.unit !== 'percent' && (spec.kind === 'column' || isRevenue) ? ` (${fmt.compact(sumPoints(s.points))})` : '';
      const label = `${clipText(s.name, 16)}${totalSuffix}`;
      const itemW = 15 + label.length * 6.4 + 18;
      if (lx > cardX + 18 && lx + itemW - 18 > maxLx) {
        lx = cardX + 18;
        ly += 18;
        rows += 1;
      }
      out.push(`<rect x="${r1(lx)}" y="${ly - 9}" width="10" height="10" rx="3" fill="${seriesColor(spec, i)}"/>`);
      out.push(text(lx + 15, ly, label, `font-size="11.5" font-weight="${isHero ? '600' : '500'}" fill="${isHero ? C.ink : C.ink2}"`));
      lx += itemW;
    }
    top = cardY + 34 + rows * 18;
  }
  const bottom = cardY + cardH - 36;

  if (spec.kind === 'bar') {
    const pts = first.points;
    const labelW = 148;
    const left = cardX + 18 + labelW;
    const right = cardX + cardW - 68;
    const barTop = cardY + 18;
    const barBottom = cardY + cardH - 18;
    const max = Math.max(0, ...pts.map((p) => p.y));
    const min = Math.min(0, ...pts.map((p) => p.y));
    const scale = (v: number) => left + ((v - min) / (max - min || 1)) * (right - left);
    const zero = scale(0);
    const slot = (barBottom - barTop) / pts.length;
    const bh = Math.max(6, Math.min(22, slot * 0.58));
    for (const [i, p] of pts.entries()) {
      const cy = barTop + slot * i + slot / 2;
      const name = clipText(p.x, 22);
      out.push(text(cardX + 18, cy + 4, name, `font-size="12" font-weight="500" fill="${C.ink2}"`));
      const x0 = Math.min(zero, scale(p.y));
      const w = Math.max(2, Math.abs(scale(p.y) - zero));
      out.push(`<path d="${roundedBar(x0, cy - bh / 2, w, bh, p.y >= 0 ? 'right' : 'left', 5)}" fill="${barFill(spec, p.y)}"/>`);
      out.push(text(Math.max(zero, scale(p.y)) + 8, cy + 4, fmt.compact(p.y), `font-size="11.5" font-weight="600" fill="${C.ink}"`));
    }
    out.push(`<line x1="${r1(zero)}" x2="${r1(zero)}" y1="${barTop - 4}" y2="${barBottom + 4}" stroke="${C.base}"/>`);
  } else {
    const labels = first.points.map((p) => p.x);
    const n = labels.length;
    const left = cardX + 54;
    const right = cardX + cardW - 20;
    const slot = (right - left) / n;

    // Inline per-period % delta pills on 2-series comparison columns when there is room
    const showGroupDeltas = isTwoCompare && n <= 6 && slot >= 68;
    const showMultiValues = !single && spec.kind === 'column' && n <= 6 && slot >= 56;
    const showSingleValues = single && spec.kind === 'column' && n <= 12;

    const all = isRevenue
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
    const withZero = spec.kind === 'column' || isRevenue ? [...all, 0] : all;
    // Give bars headroom for value labels and inline per-period % pills
    const pad = showGroupDeltas ? 1.28 : showMultiValues || showSingleValues ? 1.18 : 1;
    const minVal = Math.min(...withZero);
    const maxVal = Math.max(...withZero);
    const { lo, hi, step } = niceScale(minVal * (minVal < 0 ? pad : 1), maxVal * (maxVal > 0 ? pad : 1), showGroupDeltas ? 4 : 3);

    const y = (v: number) => top + (1 - (v - lo) / (hi - lo || 1)) * (bottom - top);
    let ticksDrawn = 0;
    for (let v = lo; v <= hi + step / 2 && ticksDrawn < 16; v += step, ticksDrawn++) {
      const yy = y(v);
      const isZero = Math.abs(v) < step * 1e-6;
      out.push(
        `<line x1="${left}" x2="${right}" y1="${r1(yy)}" y2="${r1(yy)}" stroke="${isZero ? C.base : C.grid}"${isZero ? '' : ' stroke-dasharray="3 3"'}/>`,
      );
      out.push(text(left - 10, yy + 3.5, fmt.compact(v), `font-size="10.5" fill="${C.muted}" text-anchor="end"`));
    }

    if (over) {
      const x = (i: number) => left + (n === 1 ? (right - left) / 2 : (i / (n - 1)) * (right - left));
      for (const l of xLabels(labels, right - left)) {
        const anchor = l.i === n - 1 ? 'end' : l.i === 0 ? 'start' : 'middle';
        out.push(text(x(l.i), bottom + 20, l.text, `font-size="11" font-weight="500" fill="${C.muted}" text-anchor="${anchor}"`));
      }
      for (const [si, s] of spec.series.entries()) {
        const color = single ? tone : seriesColor(spec, si);
        const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${r1(x(i))} ${r1(y(p.y))}`).join('');
        if (single && spec.kind === 'area') {
          out.push(
            `<defs><linearGradient id="fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0.16"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>`,
          );
          out.push(`<path d="${d}L${r1(x(n - 1))} ${bottom}L${r1(x(0))} ${bottom}Z" fill="url(#fill)"/>`);
        }
        if (single) {
          out.push(`<line x1="${left}" x2="${right}" y1="${r1(y(firstY))}" y2="${r1(y(firstY))}" stroke="${C.muted}" stroke-width="1.25" stroke-dasharray="1 5" stroke-linecap="round"/>`);
        }
        out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`);
        const end = s.points[n - 1]!;
        out.push(`<circle cx="${r1(x(n - 1))}" cy="${r1(y(end.y))}" r="4.5" fill="${color}" stroke="${C.surface}" stroke-width="2"/>`);
      }
    } else if (isRevenue) {
      const bw = Math.min(slot, Math.max(Math.min(slot * 0.78, 34), Math.min(slot, 1)));
      const zero = y(Math.max(lo, Math.min(hi, 0)));
      const posTotals = first.points.map((_, i) => spec.series.reduce((s, sr) => s + Math.max(0, sr.points[i]!.y), 0));
      const trendPts: [number, number][] = revenueTrendPoints(posTotals).map((p) => [left + slot * (p.index + 0.5), y(p.value)]);
      const trendLine = trendPts.length >= 2 ? monotonePath(trendPts) : '';
      const trendArea =
        trendLine && trendPts.length >= 2
          ? `${trendLine}L${trendPts[trendPts.length - 1]![0].toFixed(1)},${r1(zero)}L${trendPts[0]![0].toFixed(1)},${r1(zero)}Z`
          : '';
      out.push(
        `<defs><linearGradient id="rev-wash" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${REVENUE_GREENS[1]}" stop-opacity="0.18"/><stop offset="1" stop-color="${REVENUE_GREENS[1]}" stop-opacity="0.01"/></linearGradient>${REVENUE_GREENS.map(
          (c, idx) =>
            `<linearGradient id="rev-bar-${idx}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity="0.95"/><stop offset="1" stop-color="${c}" stop-opacity="0.72"/></linearGradient>`,
        ).join('')}</defs>`,
      );
      if (trendArea) out.push(`<path d="${trendArea}" fill="url(#rev-wash)"/>`);
      for (let i = 0; i < n; i++) {
        const bx = left + slot * i + (slot - bw) / 2;
        let posAcc = 0;
        let negAcc = 0;
        let lastPos = -1;
        let lastNeg = -1;
        for (let si = 0; si < spec.series.length; si++) {
          const v = spec.series[si]!.points[i]!.y;
          if (v > 0) lastPos = si;
          else if (v < 0) lastNeg = si;
        }
        for (let si = 0; si < spec.series.length; si++) {
          const v = spec.series[si]!.points[i]!.y;
          if (v === 0) continue;
          const fill = `url(#rev-bar-${si % REVENUE_GREENS.length})`;
          if (v > 0) {
            const yBot = y(posAcc);
            const yTop = y(posAcc + v);
            posAcc += v;
            const h = Math.max(1, yBot - yTop);
            if (si === lastPos) {
              out.push(`<path d="${roundedBar(bx, yBot - h, bw, h, 'top', Math.min(5, bw / 2))}" fill="${fill}"/>`);
            } else {
              out.push(`<rect x="${r1(bx)}" y="${r1(yBot - h)}" width="${r1(bw)}" height="${r1(h)}" fill="${fill}"/>`);
            }
          } else {
            const yTop = y(negAcc);
            const yBot = y(negAcc + v);
            negAcc += v;
            const h = Math.max(1, yBot - yTop);
            if (si === lastNeg) {
              out.push(`<path d="${roundedBar(bx, yTop, bw, h, 'bottom', Math.min(5, bw / 2))}" fill="${fill}"/>`);
            } else {
              out.push(`<rect x="${r1(bx)}" y="${r1(yTop)}" width="${r1(bw)}" height="${r1(h)}" fill="${fill}"/>`);
            }
          }
        }
      }
      if (trendLine) {
        out.push(
          `<path d="${trendLine}" fill="none" stroke="${REVENUE_GREENS[0]}" stroke-width="1.75" stroke-opacity="0.65" stroke-linecap="round" stroke-linejoin="round"/>`,
        );
      }
      out.push(`<line x1="${left}" x2="${right}" y1="${r1(zero)}" y2="${r1(zero)}" stroke="${C.base}"/>`);
      for (const l of xLabels(labels, right - left)) {
        out.push(text(left + slot * l.i + slot / 2, bottom + 20, l.text, `font-size="11.5" font-weight="500" fill="${C.ink2}" text-anchor="middle"`));
      }
    } else {
      const k = spec.series.length;
      const gap = k > 1 ? (slot >= 60 ? 6 : 2) : 0;
      const maxBarW = k === 1 ? 46 : 42;
      const groupW = Math.min(slot * 0.7, k * maxBarW + gap * (k - 1));
      const bw = Math.max(2, (groupW - gap * (k - 1)) / k);
      const zero = y(Math.max(lo, Math.min(hi, 0)));

      // Single-series value labels: every bar when they fit, otherwise peak + latest
      const singleLabels = first.points.map((p) => fmt.compact(p.y));
      const singleFits = Math.max(...singleLabels.map((v) => v.length)) * 6.2 <= slot - 4;
      const peak = first.points.reduce((best, p, i) => (Math.abs(p.y) > Math.abs(first.points[best]!.y) ? i : best), 0);
      const labelledSingle = (i: number) => singleFits || i === peak || i === n - 1;

      for (const [si, s] of spec.series.entries()) {
        for (const [i, p] of s.points.entries()) {
          const bx = left + slot * i + (slot - groupW) / 2 + si * (bw + gap);
          const h = Math.max(1.5, Math.abs(y(p.y) - zero));
          const fill = single ? barFill(spec, p.y) : seriesColor(spec, si);
          const barTop = p.y >= 0 ? zero - h : zero;
          out.push(`<path d="${roundedBar(bx, barTop, bw, h, p.y >= 0 ? 'top' : 'bottom', Math.min(6, bw / 2))}" fill="${fill}"/>`);
          if (single && n <= 24 && labelledSingle(i)) {
            out.push(
              text(
                bx + bw / 2,
                p.y >= 0 ? zero - h - 6 : zero + h + 13,
                fmt.compact(p.y),
                `font-size="10.5" font-weight="600" fill="${C.ink2}" text-anchor="middle"`,
              ),
            );
          } else if (showMultiValues && bw >= 22) {
            const isHero = isTwoCompare && si === 1;
            out.push(
              text(
                bx + bw / 2,
                p.y >= 0 ? zero - h - 6 : zero + h + 13,
                fmt.compact(p.y),
                `font-size="10.5" font-weight="${isHero ? '600' : '500'}" fill="${isHero ? C.ink : C.muted}" text-anchor="middle"`,
              ),
            );
          }
        }
      }

      // Per-period YoY / comparison % pills above each bar pair (Option D style)
      if (showGroupDeltas) {
        const s0 = spec.series[0]!;
        const s1 = spec.series[1]!;
        for (let i = 0; i < n; i++) {
          const v0 = s0.points[i]!.y;
          const v1 = s1.points[i]!.y;
          if (v0 === 0) continue;
          const pct = ((v1 - v0) / Math.abs(v0)) * 100;
          const isUp = pct >= 0;
          const deltaStr = `${isUp ? '+' : ''}${r1(pct)}%`;
          const cx = left + slot * i + slot / 2;
          const highestBarY = Math.min(y(Math.max(0, v0)), y(Math.max(0, v1)));
          const pillY = Math.max(top - 4, highestBarY - (showMultiValues ? 43 : 24));
          out.push(pill(cx, pillY, deltaStr, isUp ? C.pos : C.neg, isUp ? C.posSoft : C.negSoft, 17, 10));
        }
      }

      out.push(`<line x1="${left}" x2="${right}" y1="${r1(zero)}" y2="${r1(zero)}" stroke="${C.base}"/>`);
      for (const l of xLabels(labels, right - left)) {
        out.push(text(left + slot * l.i + slot / 2, bottom + 20, l.text, `font-size="11.5" font-weight="500" fill="${C.ink2}" text-anchor="middle"`));
      }
    }
  }

  // Quiet Ducat footer lockup
  out.push(logo(24, H - 29, 18));
  out.push(text(48, H - 16, 'ducat.tax', `font-size="11.5" font-weight="600" letter-spacing="-0.2" fill="${C.ink2}"`));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">${out.join('')}</svg>`;
}

const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
// Font files by path, not buffers: resvg-js 2.6 draws every buffered weight as regular.
const FONT_FILES = ['Inter_400Regular.ttf', 'Inter_500Medium.ttf', 'Inter_600SemiBold.ttf'].map((f) => join(FONT_DIR, f));

/** Words in lines of at most `max` characters, `lines` of them, the last cut with an ellipsis when it runs over. */
function wrap(textIn: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of textIn.split(/\s+/).filter(Boolean)) {
    if (line && (line + ' ' + word).length > max) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  if (out.length > lines) {
    out.length = lines;
    out[lines - 1] = `${out[lines - 1]!.slice(0, max - 1).trimEnd()}…`;
  }
  return out;
}

/** A headline figure on a report link's card. */
export interface CardStat {
  label: string;
  value: number;
  tone?: 'pos' | 'neg';
}

export interface Card {
  title: string;
  description?: string;
  label?: string;
  /** Up to three figures, drawn as tiles under the title. */
  stats?: CardStat[];
  /** The currency of the figures; USD when not given. */
  currency?: string;
}

/** A figure for a tile: whole units up to a million, compact past it, so it fits a third of the card. */
function tileMoney(v: number, currency: string): string {
  const abs = Math.abs(v);
  const opts: Intl.NumberFormatOptions =
    abs >= 1_000_000
      ? { notation: 'compact', maximumFractionDigits: 2 }
      : { minimumFractionDigits: abs >= 1000 ? 0 : 2, maximumFractionDigits: abs >= 1000 ? 0 : 2 };
  return new Intl.NumberFormat('en-US', { ...opts, style: 'currency', currency }).format(v).replace('-', '−');
}

/**
 * A link's preview when it has no chart: the same warm beige editorial frame as a chart, with the title
 * large and the line under it, so every link the assistant sends looks like it came from the same place.
 * A report's card also carries its headline figures, so the preview says what the report says.
 */
export function renderCardSvg(card: Card): string {
  const out: string[] = [];
  out.push(`<rect width="${W}" height="${H}" rx="18" fill="${C.bg}"/>`);
  out.push(`<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="17.5" fill="none" stroke="${C.border}"/>`);
  out.push(`<rect x="20" y="20" width="${W - 40}" height="${H - 60}" rx="12" fill="${C.surface}" stroke="${C.surfaceBorder}"/>`);
  if (card.label) out.push(text(40, 52, card.label.toUpperCase(), `font-size="11" font-weight="600" letter-spacing="0.8" fill="${C.muted}"`));
  const stats = (card.stats ?? []).slice(0, 3);
  if (stats.length) {
    // the result leads: the report's last figure (net income, equity, net this month) large, the figures it
    // comes from under it, and between them a bar of how much of the first the second takes
    const currency = card.currency ?? 'USD';
    const hero = stats[stats.length - 1]!;
    const parts = stats.slice(0, -1);
    const left = 40;
    const right = W - 40;
    out.push(text(left, 82, clipText(card.title, 44), `font-size="20" font-weight="600" letter-spacing="-0.4" fill="${C.ink}"`));
    if (card.description) out.push(text(left, 103, clipText(card.description, 70), `font-size="12.5" fill="${C.muted}"`));

    const heroInk = hero.tone === 'pos' ? C.pos : hero.tone === 'neg' ? C.neg : C.ink;
    out.push(text(left, 154, hero.label.toUpperCase(), `font-size="10.5" font-weight="600" letter-spacing="0.8" fill="${C.muted}"`));
    const heroFigure = tileMoney(hero.value, currency);
    out.push(text(left - 2, 204, heroFigure, `font-size="${heroFigure.length > 11 ? 40 : 46}" font-weight="600" letter-spacing="-1.6" fill="${heroInk}"`));

    // income less expenses is net income, assets less liabilities is equity: then the bar says how it splits
    const [a, b] = [parts[0]?.value ?? 0, parts[1]?.value ?? 0];
    const splits = parts.length === 2 && a > 0 && b >= 0 && Math.abs(a - b - hero.value) < 1;
    if (splits) {
      const share = Math.round((hero.value / a) * 100);
      out.push(
        rightPill(right, 184, `${share < 0 ? '−' : ''}${Math.abs(share)}% of ${parts[0]!.label.toLowerCase()}`, hero.value < 0 ? C.neg : C.pos, hero.value < 0 ? C.negSoft : C.posSoft, 22, 11.5),
      );
      const barY = 234;
      const barH = 10;
      const total = Math.max(a, b);
      const outW = ((right - left) * b) / total;
      out.push(`<defs><clipPath id="bar"><rect x="${left}" y="${barY}" width="${right - left}" height="${barH}" rx="${barH / 2}"/></clipPath></defs>`);
      out.push(`<g clip-path="url(#bar)">`);
      out.push(`<rect x="${left}" y="${barY}" width="${right - left}" height="${barH}" fill="${C.up}"/>`);
      out.push(`<rect x="${left}" y="${barY}" width="${r1(outW)}" height="${barH}" fill="${C.down}"/>`);
      // a gap where the money out ends, so the two never read as one colour
      if (outW > 0 && outW < right - left) out.push(`<rect x="${r1(left + outW)}" y="${barY}" width="2" height="${barH}" fill="${C.surface}"/>`);
      out.push(`</g>`);
      // a loss: where the money in would have covered it
      if (hero.value < 0) out.push(`<rect x="${r1(left + ((right - left) * a) / total - 1)}" y="${barY - 4}" width="2" height="${barH + 8}" rx="1" fill="${C.ink}"/>`);
    } else if (parts.length) {
      out.push(`<line x1="${left}" x2="${right}" y1="238" y2="238" stroke="${C.surfaceBorder}"/>`);
    }

    const colW = (right - left) / parts.length;
    parts.forEach((stat, i) => {
      const x = left + i * colW;
      const dot = splits ? (i === 0 ? C.up : C.down) : null;
      if (dot) out.push(`<rect x="${r1(x)}" y="266" width="8" height="8" rx="2.5" fill="${dot}"/>`);
      out.push(text(x + (dot ? 14 : 0), 274, stat.label.toUpperCase(), `font-size="10.5" font-weight="600" letter-spacing="0.7" fill="${C.muted}"`));
      out.push(text(x, 308, tileMoney(stat.value, currency), `font-size="24" font-weight="600" letter-spacing="-0.6" fill="${C.ink}"`));
    });
  } else {
    const title = wrap(card.title, 26, 3);
    const top = 175 - (title.length - 1) * 19;
    title.forEach((line, i) => out.push(text(40, top + i * 38, line, `font-size="30" font-weight="600" letter-spacing="-0.6" fill="${C.ink}"`)));
    if (card.description) {
      wrap(card.description, 58, 2).forEach((line, i) =>
        out.push(text(40, top + (title.length - 1) * 38 + 34 + i * 20, line, `font-size="14.5" fill="${C.muted}"`)),
      );
    }
  }
  out.push(logo(24, H - 29, 18));
  out.push(text(48, H - 16, 'ducat.tax', `font-size="11.5" font-weight="600" letter-spacing="-0.2" fill="${C.ink2}"`));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">${out.join('')}</svg>`;
}

/**
 * PNGs already rendered, by their SVG. Rendering parses the fonts and holds the event loop for tens of
 * milliseconds, and phones and link previews fetch the same chart again and again.
 */
const rendered = new Map<string, Buffer>();
const RENDERED_MAX = 200;

const toPng = (svg: string): Buffer => {
  const key = createHash('sha256').update(svg).digest('base64url');
  const hit = rendered.get(key);
  if (hit) {
    // most recently used goes last, so the oldest is the first to go
    rendered.delete(key);
    rendered.set(key, hit);
    return hit;
  }
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: W * SCALE },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Inter' },
    background: 'rgba(0,0,0,0)',
  })
    .render()
    .asPng();
  rendered.set(key, png);
  if (rendered.size > RENDERED_MAX) rendered.delete(rendered.keys().next().value!);
  return png;
};

/** A link card as a PNG, at the same size as a chart. */
export function renderCardPng(card: Card): Buffer {
  return toPng(renderCardSvg(card));
}

/** The chart as a PNG, at twice its size so it is sharp on a phone. */
export function renderChartPng(spec: ChartSpec): Buffer {
  return toPng(renderChartSvg(spec));
}
