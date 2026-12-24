import * as core from '@florin/core';
import { describe, expect, it } from 'vitest';
import { renderCardSvg, renderChartPng, renderChartSvg } from '../src/chart-image';
import { tidyLinks } from '../src/model';
import { emojiFor, splitLinks, WORKING } from '../src/photon';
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
    // Ducat editorial semantic colours: terracotta for a loss, emerald for a gain
    expect(svg).toContain('fill="#d9461e"');
    expect(svg).toContain('fill="#128c4a"');
    // warm beige card and quiet Ducat footer lockup
    expect(svg).toContain('fill="#f4f1e8"');
    expect(svg).toContain('>ducat.tax</text>');
    expect(svg).not.toContain('Figures from the ledger');
  });

  it('says when the figures came from the assistant, and escapes what it is given', () => {
    const svg = renderChartSvg(spec({ title: 'R&D <spend>', source: 'custom' }));
    expect(svg).toContain('>R&amp;D &lt;spend&gt;</text>');
    expect(svg).not.toContain('Figures given by the Ducat assistant');
  });

  it('colors a line by where it ended and leads with the last figure', () => {
    const points = (ys: number[]) => ys.map((y, i) => ({ x: `2026-11-${String(i + 1).padStart(2, '0')}`, y }));
    const up = renderChartSvg(spec({ kind: 'area', title: 'Cash', source: 'cash_trend', series: [{ name: 'Cash', points: points([100, 90, 140]) }] }));
    expect(up).toContain('stroke="#128c4a"');
    expect(up).toContain('>$140.00</text>');
    expect(up).toContain('▲ $40.00 (40%)');
    const down = renderChartSvg(spec({ kind: 'line', title: 'Cash', series: [{ name: 'Cash', points: points([100, 120, 75]) }] }));
    expect(down).toContain('stroke="#d9461e"');
    expect(down).toMatch(/fill="#c93b17"[^>]*>▼ \$25\.00 \(-25%\)/);
  });

  it('gives two-series comparisons the first two palette colors, totals, and inline per-period % pills', () => {
    const svg = renderChartSvg(
      spec({
        title: 'Stripe payouts',
        series: [
          { name: '2025', points: [{ x: 'Oct 16–31', y: 74600 }, { x: 'Nov', y: 69194 }, { x: 'Dec 1–11', y: 38347 }] },
          { name: '2026', points: [{ x: 'Oct 16–31', y: 75100 }, { x: 'Nov', y: 56441 }, { x: 'Dec 1–11', y: 30908 }] },
        ],
      }),
    );
    expect(svg).toContain('fill="#2a6ff0"');
    expect(svg).toContain('fill="#e09a00"');
    expect(svg).not.toContain('#cec7b4');
    expect(svg).toContain('>$162,449</text>');
    expect(svg).toContain('▼ 10.8% vs 2025');
    expect(svg).toContain('>+0.7%</text>');
    expect(svg).toContain('>-18.4%</text>');
    expect(svg).toContain('>-19.4%</text>');
  });

  it('ranks names in a bar chart', () => {
    const svg = renderChartSvg(spec({ kind: 'bar', title: 'Spend by vendor', series: [{ name: 'Spend', points: [{ x: 'Amazon Web Services', y: 42000 }, { x: 'Gusto', y: 21000 }] }] }));
    expect(svg).toContain('>Amazon Web Services</text>');
    expect(svg).toContain('>$42K</text>');
  });

  it('draws a stacked daily revenue chart with shades of green per sub-account', () => {
    const svg = renderChartSvg(
      spec({
        kind: 'revenue',
        title: 'Revenue by day',
        subtitle: 'Dec 2026',
        source: 'revenue',
        series: [
          { name: 'Sales Revenue', points: [{ x: '2026-12-01', y: 3000 }, { x: '2026-12-02', y: 1500 }] },
          { name: 'Service Revenue', points: [{ x: '2026-12-01', y: 1200 }, { x: '2026-12-02', y: 800 }] },
          { name: 'Interest Income', points: [{ x: '2026-12-01', y: 200 }, { x: '2026-12-02', y: 100 }] },
        ],
      }),
    );
    expect(svg).toContain('>Revenue by day</text>');
    expect(svg).toContain('>$6,800</text>');
    expect(svg).toContain('stop-color="#0a7b32"');
    expect(svg).toContain('stop-color="#12a347"');
    expect(svg).toContain('stop-color="#34c46a"');
    expect(svg).toContain('url(#rev-wash)');
    expect(svg).toContain('Sales Revenue');
    expect(svg).toContain('Service Revenue');
    expect(svg).toContain('Interest Income');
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
    expect(emojiFor('approve_proposal')).toBe('✍️');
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

describe('links the assistant sends', () => {
  const url = 'https://books.ducat.tax/l/AbCdEfGhIjKlMnOpQrStUv';

  it('opens the page with its filters, and nothing it was not given', () => {
    const id = '05daf262-1bee-43d9-aa3d-9a6130530469';
    expect(core.linkPath(id, { page: 'transactions', title: 'Stripe', text: 'stripe', from: '2026-01-01' })).toBe(
      `/c/${id}/transactions?tab=all&q=stripe&from=2026-01-01`,
    );
    expect(core.linkPath(id, { page: 'transactions', title: 'Waiting', tab: 'review' })).toBe(`/c/${id}/transactions?tab=review`);
    expect(core.linkPath(id, { page: 'transactions', title: 'Big', minAmount: 10000, from: '2026-12-01' })).toBe(
      `/c/${id}/transactions?tab=all&from=2026-12-01&min=10000`,
    );
    expect(core.linkPath(id, { page: 'profit_and_loss', title: 'P&L', from: '2026-11-01', to: '2026-11-30', byMonth: true })).toBe(
      `/c/${id}/reports/profit-and-loss?from=2026-11-01&to=2026-11-30&byMonth=1`,
    );
    expect(core.linkPath(id, { page: 'close', title: 'Close', month: '2026-11' })).toBe(`/c/${id}/close/2026-11`);
    expect(() => core.linkPath(id, { page: 'entry', title: 'Entry', entryId: '../settings' })).toThrow(/id from another tool/);
    expect(() => core.linkPath(id, { page: 'transactions', title: 'x', from: 'soon' })).toThrow();
  });

  it('sends a link on its own after the words, so the phone unfurls it', () => {
    expect(splitLinks(`Stripe paid out $1.9M this year, peaking in April.\n${url}`)).toEqual({
      text: 'Stripe paid out $1.9M this year, peaking in April.',
      links: [url],
    });
    expect(splitLinks(`Here are the transactions: ${url}`)).toEqual({ text: 'Here are the transactions', links: [url] });
    expect(splitLinks('No link here.')).toEqual({ text: 'No link here.', links: [] });
    expect(emojiFor('link_to_page')).toBe('🔗');
  });

  it('turns an app address the assistant wrote into a link, and drops one for a page that does not exist', async () => {
    const id = '05daf262-1bee-43d9-aa3d-9a6130530469';
    expect(core.titleForPath(id, `/c/${id}/reports/profit-and-loss?from=2026-11-01&to=2026-11-30`)).toBe(
      'Profit and loss, Nov 1, 2026 to Nov 30, 2026',
    );
    expect(core.titleForPath(id, `/c/${id}/reports/balance-sheet?asOf=2026-12-11`)).toBe('Balance sheet, as of Dec 11, 2026');
    expect(core.titleForPath(id, `/c/${id}/transactions?q=stripe`)).toBe('Transactions matching “stripe”');
    expect(core.titleForPath(id, `/c/${id}/t/treasury-2026`)).toBeNull();
    expect(core.titleForPath(id, '/c/00000000-0000-0000-0000-000000000000/transactions')).toBeNull();

    const saved: unknown[][] = [];
    const ctx = {
      db: { query: async (_sql: string, params: unknown[]) => (saved.push(params), []) },
      companyId: id,
      role: 'owner',
      scopes: new Set(['ledger:read']),
      actor: { kind: 'agent', label: 'Ducat assistant' },
    } as unknown as core.Ctx;
    const web = 'https://books.ducat.tax';
    const tidy = await tidyLinks(
      ctx,
      `Nothing is booked for November yet.\n\n${web}/c/${id}/reports/profit-and-loss?from=2026-11-01&to=2026-11-30\n${web}/c/${id}/t/treasury-2026`,
      web,
    );
    expect(tidy).toMatch(/^Nothing is booked for November yet\.\n\nhttps:\/\/books\.ducat\.tax\/l\/[A-Za-z0-9_-]{22}$/);
    expect(saved).toHaveLength(1);
    expect(saved[0]![3]).toBe('Profit and loss, Nov 1, 2026 to Nov 30, 2026');
    // a link the tool made is left alone
    expect(await tidyLinks(ctx, `See ${web}/l/AbCdEfGhIjKlMnOpQrStUv`, web)).toBe(`See ${web}/l/AbCdEfGhIjKlMnOpQrStUv`);
  });

  it('reads view markup into checked blocks and names the line that is wrong', () => {
    const id = '05daf262-1bee-43d9-aa3d-9a6130530469';
    const { blocks } = core.parseViewMarkup(
      id,
      '# Title\nSome **text**.\n\n<Stat label="Cash" value="$1" />\n<Transactions min="25,000" tab="review" />\nMore text\n<Link page="cash" as_of="2026-12-01">Cash</Link>',
    );
    expect(blocks.map((b) => b.type)).toEqual(['text', 'stat', 'transactions', 'text', 'link']);
    expect(blocks[2]).toMatchObject({ minAmount: 25000, tab: 'review', limit: 10, path: `/c/${id}/transactions?tab=review&min=25000` });
    expect(blocks[4]).toEqual({ type: 'link', label: 'Cash', path: `/c/${id}/reports/cash?asOf=2026-12-01` });
    expect(() => core.parseViewMarkup(id, 'ok\n<Stat label="x" />')).toThrow(/Line 2: <Stat> needs a label and a value/);
    expect(() => core.parseViewMarkup(id, '<div>hi</div>')).toThrow(/Line 1: write a component/);
    expect(() => core.parseViewMarkup(id, '<Stat label="a" value="b" onclick="x" />')).toThrow(/not onclick/);
    expect(() => core.parseViewMarkup(id, 'go to www.evil.test')).toThrow(/links only to pages of Ducat/);
    expect(() => core.parseViewMarkup(id, '[home](/c/' + id + ')')).not.toThrow();
  });

  it('draws a card for a link with no chart', () => {
    const svg = renderCardSvg({ title: 'Waiting for review', description: '1,685 transactions', label: 'Transactions' });
    expect(svg).toContain('>Waiting for review</text>');
    expect(svg).toContain('>1,685 transactions</text>');
    expect(svg).toContain('>TRANSACTIONS</text>');
    expect(svg).toContain('>ducat.tax</text>');
  });

  it('puts a report\'s headline figures on its card', () => {
    const svg = renderCardSvg({
      title: 'P&L, Dec 6-12, 2026',
      label: 'Profit and loss',
      currency: 'USD',
      stats: [
        { label: 'Income', value: 48210.5 },
        { label: 'Expenses', value: 51900 },
        { label: 'Net income', value: -3689.5, tone: 'neg' },
      ],
    });
    expect(svg).toContain('>P&amp;L, Dec 6-12, 2026</text>');
    expect(svg).toContain('>INCOME</text>');
    expect(svg).toContain('>$48,211</text>');
    expect(svg).toContain('>$51,900</text>');
    expect(svg).toContain('>−$3,690</text>');
    expect(svg).toContain('fill="#f9e5de"');
    // past a million the figure goes compact, so it fits its tile
    expect(renderCardSvg({ title: 'Balance sheet', stats: [{ label: 'Assets', value: 2_345_678 }] })).toContain('>$2.35M</text>');
  });
});
