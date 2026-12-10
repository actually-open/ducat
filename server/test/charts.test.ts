import * as core from '@florin/core';
import { describe, expect, it } from 'vitest';
import { renderChartPng, renderChartSvg } from '../src/chart-image';
import { emojiFor, WORKING } from '../src/photon';
import { statusOf } from '../src/spectrum';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const spec = (over: Partial<core.ChartSpecInput>): core.ChartSpec =>
  core.chartSpec.parse({
    kind: 'column',
    title: 'Net income',
    currency: 'USD',
    series: [{ name: 'Net income', points: months.map((x, i) => ({ x, y: [1200, -400, 800, 1550, -220, 910][i]! })) }],
    ...over,
  });

describe('chart spec', () => {
  it('takes one series for a bar chart and the same labels across several', () => {
    const two = [
      { name: 'A', points: [{ x: 'a', y: 1 }] },
      { name: 'B', points: [{ x: 'a', y: 2 }] },
    ];
    expect(core.chartSpec.safeParse({ kind: 'bar', title: 'x', series: two }).success).toBe(false);
    expect(core.chartSpec.safeParse({ kind: 'column', title: 'x', series: two }).success).toBe(true);
    const mismatched = [two[0], { name: 'B', points: [{ x: 'b', y: 2 }] }];
    expect(core.chartSpec.safeParse({ kind: 'column', title: 'x', series: mismatched }).success).toBe(false);
    // figures must be numbers a chart can draw
    expect(core.chartSpec.safeParse({ kind: 'line', title: 'x', series: [{ name: 'A', points: [{ x: 'a', y: Infinity }] }] }).success).toBe(false);
  });

  it('summarizes a long series by its ends and its range', () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ x: `2026-11-${String(i + 1).padStart(2, '0')}`, y: i * 10 }));
    const [s] = core.summarizeChart(spec({ kind: 'line', series: [{ name: 'Cash', points: long }] }));
    expect(s).toMatchObject({ name: 'Cash', first: long[0], last: long[29], min: 0, max: 290 });
    expect(s!.points).toBeUndefined();
    expect(core.summarizeChart(spec({}))[0]!.points).toHaveLength(6);
  });
});

describe('chart picture', () => {
  it('draws columns with values, negatives in red, and month names', () => {
    const svg = renderChartSvg(spec({ subtitle: 'Jul to Dec 2026', source: 'net_income_by_month' }));
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 600 380"/);
    expect(svg).toContain('>Net income</text>');
    expect(svg).toContain('>Jul to Dec 2026</text>');
    expect(svg).toContain('>Jul</text>');
    expect(svg).toContain('>$1.2K</text>');
    expect(svg).toContain('fill="#e2410b"');
    expect(svg).toContain('>Figures from the ledger</text>');
  });

  it('says when the figures came from the assistant, and escapes what it is given', () => {
    const svg = renderChartSvg(spec({ title: 'R&D <spend>', source: 'custom' }));
    expect(svg).toContain('>R&amp;D &lt;spend&gt;</text>');
    expect(svg).toContain('>Figures given by the Ducat assistant</text>');
  });

  it('colors a line by where it ended and leads with the last figure', () => {
    const points = (ys: number[]) => ys.map((y, i) => ({ x: `2026-11-${String(i + 1).padStart(2, '0')}`, y }));
    const up = renderChartSvg(spec({ kind: 'area', title: 'Cash', source: 'cash_trend', series: [{ name: 'Cash', points: points([100, 90, 140]) }] }));
    expect(up).toContain('stroke="#0a9c35"');
    expect(up).toContain('>$140.00</text>');
    expect(up).toContain('▲ $40.00 (40%)');
    const down = renderChartSvg(spec({ kind: 'line', title: 'Cash', series: [{ name: 'Cash', points: points([100, 120, 75]) }] }));
    expect(down).toContain('stroke="#e2410b"');
    expect(down).toContain('▼ $25.00 (-25%)');
  });

  it('gives several series their own colors and a legend', () => {
    const svg = renderChartSvg(
      spec({
        series: [
          { name: 'Income', points: months.map((x) => ({ x, y: 5 })) },
          { name: 'Expenses', points: months.map((x) => ({ x, y: 3 })) },
        ],
      }),
    );
    expect(svg).toContain('>Income</text>');
    expect(svg).toContain('>Expenses</text>');
    expect(svg).toContain('#257de0');
    expect(svg).toContain('#f47230');
  });

  it('ranks names in a bar chart', () => {
    const svg = renderChartSvg(spec({ kind: 'bar', title: 'Spend by vendor', series: [{ name: 'Spend', points: [{ x: 'Amazon Web Services', y: 42000 }, { x: 'Gusto', y: 21000 }] }] }));
    expect(svg).toContain('>Amazon Web Services</text>');
    expect(svg).toContain('>$42K</text>');
  });

  it('never repeats an axis label, even for nothing but zeros', () => {
    for (const ys of [[0, 0, 0], [0.5, 1, 1.5], [3, 3, 3]]) {
      const svg = renderChartSvg(spec({ kind: 'line', series: [{ name: 'A', points: ys.map((y, i) => ({ x: months[i]!, y })) }] }));
      const axis = [...svg.matchAll(/text-anchor="end">([^<]+)<\/text>/g)].map((m) => m[1]!).filter((t) => t.startsWith('$') || t.startsWith('-$'));
      expect(new Set(axis).size, ys.join()).toBe(axis.length);
    }
  });

  it('renders a sharp PNG with the bundled fonts', () => {
    const png = renderChartPng(spec({}));
    expect(png.subarray(0, 8).equals(PNG)).toBe(true);
    // width at bytes 16..20 of the IHDR: twice the drawing's 600
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(760);
  });
});

describe('what the assistant is doing, as a reaction', () => {
  it('names each kind of tool', () => {
    expect(WORKING).toBe('👀');
    expect(emojiFor('get_cash_summary')).toBe('💵');
    expect(emojiFor('search_transactions')).toBe('🔍');
    expect(emojiFor('list_review_queue')).toBe('🔍');
    expect(emojiFor('get_entry')).toBe('🔍');
    expect(emojiFor('run_report')).toBe('🧾');
    expect(emojiFor('build_chart')).toBe('📊');
    expect(emojiFor('get_chart_image')).toBe('📊');
    expect(emojiFor('propose_journal_entry')).toBe('✍️');
    expect(emojiFor('approve_proposal')).toBe('✅');
    expect(emojiFor('list_rules')).toBe('🤔');
  });

  it('keeps one reaction on the text, sending a new one only when it changes and never taking the old one off', async () => {
    const log: string[] = [];
    const message = {
      react: async (emoji: string) => {
        log.push(`+${emoji}`);
        return { unsend: async () => void log.push(`-${emoji}`) };
      },
    };
    const space = { startTyping: async () => void log.push('typing'), stopTyping: async () => void log.push('stopped') };
    const status = statusOf(message, space);
    // not awaited, the way the handler fires them: they still land in order
    void status.react('👀');
    void status.react('💵');
    void status.react('💵');
    void status.react('📊');
    await status.clear();
    await status.typing(true);
    await status.typing(false);
    // the new reaction replaces the old in iMessage; only clear() takes one off
    expect(log).toEqual(['+👀', '+💵', '+📊', '-📊', 'typing', 'stopped']);
  });

  it('carries on after a reaction fails', async () => {
    const log: string[] = [];
    let fail = true;
    const status = statusOf(
      {
        react: async (emoji) => {
          if (fail) {
            fail = false;
            throw new Error('not delivered');
          }
          log.push(emoji);
          return undefined;
        },
      },
      { startTyping: async () => {}, stopTyping: async () => {} },
    );
    await expect(status.react('👀')).rejects.toThrow('not delivered');
    await status.react('🔍');
    await status.clear();
    expect(log).toEqual(['🔍']);
  });
});
