import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import type { ChartSpec } from '@florin/core';

/**
 * A chart as a picture: SVG drawn here, then turned into a PNG for iMessage and
 * for anyone who asks for the image. It follows the app's own cash chart: a
 * warm white card, quiet gridlines, one line in green or red by where it ended.
 *
 * The fonts ship with the server (Inter, SIL Open Font License), so the text
 * looks the same on a laptop and on a host with no fonts installed.
 */

const W = 600;
const H = 380;
const SCALE = 2;

const C = {
  surface: '#fcfcfb',
  ink: '#1e1e1b',
  ink2: '#5d5c56',
  muted: '#8b8980',
  grid: '#e6e4de',
  base: '#d5d2ca',
  up: '#0a9c35',
  down: '#e2410b',
};
/** Several series side by side take these, in this order, never cycled. */
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600'];

/** Charts whose figures are money going out, though they are drawn as positive amounts. */
const OUTGOING = new Set(['spend_by_vendor', 'expenses_by_account']);

/** A bar's colour on a one-series chart: green for money in or a gain, red for money out or a loss. */
const barFill = (spec: ChartSpec, y: number) => (y < 0 || OUTGOING.has(spec.source ?? '') ? C.down : C.up);

/** A series' colour: income and expenses keep green and red; other series take the fixed palette in order. */
function seriesColor(spec: ChartSpec, i: number): string {
  if (spec.source === 'income_and_expenses_by_month') return i === 0 ? C.up : C.down;
  return SERIES[i]!;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n: number) => Math.round(n * 10) / 10;

function niceScale(min: number, max: number, ticks = 4): { lo: number; hi: number; step: number } {
  if (min === 0 && max === 0) return { lo: 0, hi: 1, step: 0.25 };
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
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
  const text = (l: string) => (MONTH.test(l) ? (years.size > 1 ? `${monthShort(l)} ${l.slice(2, 4)}` : monthShort(l)) : l.length > 12 ? `${l.slice(0, 11)}…` : l);
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(room / 56))));
  return labels.flatMap((l, i) => (i % every === 0 || (every > 1 && i === n - 1 && (n - 1) % every > every / 2) ? [{ i, text: text(l) }] : []));
}

/** A bar or column with its data end rounded and its base square. */
function roundedBar(x: number, y: number, w: number, h: number, end: 'top' | 'bottom' | 'right' | 'left'): string {
  const r = Math.max(0, Math.min(4, w / 2, h));
  if (end === 'top') return `M${r1(x)} ${r1(y + h)}V${r1(y + r)}Q${r1(x)} ${r1(y)} ${r1(x + r)} ${r1(y)}H${r1(x + w - r)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + r)}V${r1(y + h)}Z`;
  if (end === 'bottom') return `M${r1(x)} ${r1(y)}V${r1(y + h - r)}Q${r1(x)} ${r1(y + h)} ${r1(x + r)} ${r1(y + h)}H${r1(x + w - r)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w)} ${r1(y + h - r)}V${r1(y)}Z`;
  const rr = Math.max(0, Math.min(4, h / 2, w));
  if (end === 'right') return `M${r1(x)} ${r1(y)}H${r1(x + w - rr)}Q${r1(x + w)} ${r1(y)} ${r1(x + w)} ${r1(y + rr)}V${r1(y + h - rr)}Q${r1(x + w)} ${r1(y + h)} ${r1(x + w - rr)} ${r1(y + h)}H${r1(x)}Z`;
  return `M${r1(x + w)} ${r1(y)}H${r1(x + rr)}Q${r1(x)} ${r1(y)} ${r1(x)} ${r1(y + rr)}V${r1(y + h - rr)}Q${r1(x)} ${r1(y + h)} ${r1(x + rr)} ${r1(y + h)}H${r1(x + w)}Z`;
}

const text = (x: number, y: number, body: string, attrs: string) => `<text x="${r1(x)}" y="${r1(y)}" ${attrs}>${esc(body)}</text>`;

/** The chart as SVG, 600 by 380. Pure: the same chart always draws the same picture. */
export function renderChartSvg(spec: ChartSpec): string {
  const fmt = formatter(spec);
  const out: string[] = [];
  const single = spec.series.length === 1;
  const first = spec.series[0]!;
  const over = spec.kind === 'line' || spec.kind === 'area';
  const firstY = first.points[0]!.y;
  const lastY = first.points[first.points.length - 1]!.y;
  const tone = lastY < firstY ? C.down : C.up;

  out.push(`<rect width="${W}" height="${H}" rx="16" fill="${C.surface}"/>`);
  out.push(text(24, 38, spec.title, `font-size="16" font-weight="600" fill="${C.ink}"`));
  if (spec.subtitle) out.push(text(24, 58, spec.subtitle, `font-size="12" fill="${C.muted}"`));

  // a line over time leads with where it ended and how far it moved
  if (over && single && first.points.length > 1) {
    out.push(text(W - 24, 40, fmt.full(lastY), `font-size="20" font-weight="600" fill="${C.ink}" text-anchor="end"`));
    const change = lastY - firstY;
    const pct = firstY !== 0 ? ` (${r1((change / Math.abs(firstY)) * 100)}%)` : '';
    out.push(
      text(W - 24, 58, `${change < 0 ? '▼' : '▲'} ${fmt.full(Math.abs(change))}${pct}`, `font-size="12" font-weight="500" fill="${change < 0 ? C.down : C.up}" text-anchor="end"`),
    );
  }

  let top = 84;
  if (!single) {
    let x = 24;
    for (const [i, s] of spec.series.entries()) {
      out.push(`<rect x="${x}" y="${top - 13}" width="10" height="10" rx="2" fill="${seriesColor(spec, i)}"/>`);
      out.push(text(x + 15, top - 4, s.name, `font-size="12" fill="${C.ink2}"`));
      x += 15 + s.name.length * 6.6 + 18;
    }
    top += 14;
  }
  const bottom = H - 58;

  if (spec.kind === 'bar') {
    const pts = first.points;
    const labelW = 150;
    const left = 24 + labelW;
    const right = W - 84;
    const max = Math.max(0, ...pts.map((p) => p.y));
    const min = Math.min(0, ...pts.map((p) => p.y));
    const scale = (v: number) => left + ((v - min) / (max - min || 1)) * (right - left);
    const zero = scale(0);
    const slot = (bottom - top) / pts.length;
    const bh = Math.max(4, Math.min(22, slot * 0.62));
    for (const [i, p] of pts.entries()) {
      const cy = top + slot * i + slot / 2;
      const name = p.x.length > 22 ? `${p.x.slice(0, 21)}…` : p.x;
      out.push(text(24, cy + 4, name, `font-size="12" fill="${C.ink2}"`));
      const x0 = Math.min(zero, scale(p.y));
      const w = Math.max(1, Math.abs(scale(p.y) - zero));
      out.push(`<path d="${roundedBar(x0, cy - bh / 2, w, bh, p.y >= 0 ? 'right' : 'left')}" fill="${barFill(spec, p.y)}"/>`);
      out.push(text(Math.max(zero, scale(p.y)) + 8, cy + 4, fmt.compact(p.y), `font-size="11.5" fill="${C.ink}"`));
    }
    out.push(`<line x1="${r1(zero)}" x2="${r1(zero)}" y1="${top - 4}" y2="${bottom + 4}" stroke="${C.base}"/>`);
  } else {
    const all = spec.series.flatMap((s) => s.points.map((p) => p.y));
    const withZero = spec.kind === 'column' ? [...all, 0] : all;
    // columns that carry their values get room beyond the longest one for its label
    const pad = spec.kind === 'column' && single && first.points.length <= 12 ? 1.18 : 1;
    const { lo, hi, step } = niceScale(Math.min(...withZero) * (Math.min(...withZero) < 0 ? pad : 1), Math.max(...withZero) * pad);
    const left = 24 + 46;
    const right = W - 24;
    const y = (v: number) => top + (1 - (v - lo) / (hi - lo || 1)) * (bottom - top);
    for (let v = lo; v <= hi + step / 2; v += step) {
      out.push(`<line x1="${left}" x2="${right}" y1="${r1(y(v))}" y2="${r1(y(v))}" stroke="${C.grid}"/>`);
      out.push(text(left - 10, y(v) + 4, fmt.compact(v), `font-size="11" fill="${C.muted}" text-anchor="end"`));
    }
    const labels = first.points.map((p) => p.x);
    const n = labels.length;

    if (over) {
      const x = (i: number) => left + (n === 1 ? (right - left) / 2 : (i / (n - 1)) * (right - left));
      for (const l of xLabels(labels, right - left)) {
        const anchor = l.i === n - 1 ? 'end' : l.i === 0 ? 'start' : 'middle';
        out.push(text(x(l.i), bottom + 20, l.text, `font-size="11" fill="${C.muted}" text-anchor="${anchor}"`));
      }
      for (const [si, s] of spec.series.entries()) {
        const color = single ? tone : seriesColor(spec, si);
        const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${r1(x(i))} ${r1(y(p.y))}`).join('');
        if (single && spec.kind === 'area') {
          out.push(
            `<defs><linearGradient id="fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="0.14"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>`,
          );
          out.push(`<path d="${d}L${r1(x(n - 1))} ${bottom}L${r1(x(0))} ${bottom}Z" fill="url(#fill)"/>`);
        }
        if (single) {
          // where it began: above this line is up, below it is down
          out.push(`<line x1="${left}" x2="${right}" y1="${r1(y(firstY))}" y2="${r1(y(firstY))}" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="0.1 6" stroke-linecap="round"/>`);
        }
        out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>`);
        const end = s.points[n - 1]!;
        out.push(`<circle cx="${r1(x(n - 1))}" cy="${r1(y(end.y))}" r="4.5" fill="${color}" stroke="${C.surface}" stroke-width="2"/>`);
      }
    } else {
      const slot = (right - left) / n;
      const groupW = Math.min(slot * 0.7, spec.series.length * 26);
      const gap = spec.series.length > 1 ? 2 : 0;
      const bw = (groupW - gap * (spec.series.length - 1)) / spec.series.length;
      const zero = y(0);
      for (const [si, s] of spec.series.entries()) {
        for (const [i, p] of s.points.entries()) {
          const bx = left + slot * i + (slot - groupW) / 2 + si * (bw + gap);
          const h = Math.max(1, Math.abs(y(p.y) - zero));
          const fill = single ? barFill(spec, p.y) : seriesColor(spec, si);
          out.push(`<path d="${roundedBar(bx, p.y >= 0 ? zero - h : zero, bw, h, p.y >= 0 ? 'top' : 'bottom')}" fill="${fill}"/>`);
          if (single && n <= 12) {
            out.push(text(bx + bw / 2, p.y >= 0 ? zero - h - 6 : zero + h + 14, fmt.compact(p.y), `font-size="10.5" fill="${C.ink2}" text-anchor="middle"`));
          }
        }
      }
      out.push(`<line x1="${left}" x2="${right}" y1="${r1(zero)}" y2="${r1(zero)}" stroke="${C.base}"/>`);
      for (const l of xLabels(labels, right - left)) {
        out.push(text(left + slot * l.i + slot / 2, bottom + 20, l.text, `font-size="11" fill="${C.muted}" text-anchor="middle"`));
      }
    }
  }

  out.push(`<line x1="24" x2="${W - 24}" y1="${H - 32}" y2="${H - 32}" stroke="${C.grid}"/>`);
  out.push(text(24, H - 13, 'Ducat', `font-size="11.5" font-weight="600" fill="${C.ink}"`));
  out.push(
    text(
      W - 24,
      H - 13,
      spec.source === 'custom' ? 'Figures given by the Ducat assistant' : 'Figures from the ledger',
      `font-size="11" fill="${C.muted}" text-anchor="end"`,
    ),
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">${out.join('')}</svg>`;
}

const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
// Font files by path, not buffers: resvg-js 2.6 draws every buffered weight as regular.
const FONT_FILES = ['Inter_400Regular.ttf', 'Inter_500Medium.ttf', 'Inter_600SemiBold.ttf'].map((f) => join(FONT_DIR, f));

/** The chart as a PNG, at twice its size so it is sharp on a phone. */
export function renderChartPng(spec: ChartSpec): Buffer {
  const resvg = new Resvg(renderChartSvg(spec), {
    fitTo: { mode: 'width', value: W * SCALE },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Inter' },
    background: 'rgba(0,0,0,0)',
  });
  return resvg.render().asPng();
}
