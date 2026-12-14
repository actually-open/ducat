import * as core from '@florin/core';
import { Router } from 'express';
import { renderCardPng, renderChartPng } from './chart-image';
import type { Deps } from './http';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Ducat's name for a page, said small above a card's title. */
const LABELS: Record<string, string> = {
  transactions: 'Transactions',
  'reports/profit-and-loss': 'Profit and loss',
  'reports/balance-sheet': 'Balance sheet',
  'reports/cash': 'Cash',
  chart: 'Account',
  accounts: 'Bank accounts',
  proposals: 'Proposals',
  close: 'Close',
  ledger: 'Journal entry',
  v: 'From Ducat',
};
const labelOf = (path: string): string | undefined => {
  const sub = path.replace(/^\/c\/[^/]+\/?/, '').split('?')[0]!;
  return LABELS[sub] ?? LABELS[sub.split('/').slice(0, 2).join('/')] ?? LABELS[sub.split('/')[0]!];
};

/**
 * The page's address with the link's chart named in it, for the app to draw above the page. A view is left
 * as it is: it already shows its own charts.
 */
export function withChart(path: string, chartId: string | null): string {
  if (!chartId || /[?&]chart=/.test(path) || /^\/c\/[^/]+\/v\//.test(path)) return path;
  return `${path}${path.includes('?') ? '&' : '?'}chart=${chartId}`;
}

/**
 * The links the assistant hands out: /l/<token> answers a link preview with its title and picture and
 * sends a person on to the page in the app, which asks them to sign in. /l/<token>/image.png is the
 * picture: the chart, or a card with the title and, for a report, its headline figures.
 */
export function pageLinkRouter(deps: Pick<Deps, 'db' | 'webUrl'>): Router {
  const r = Router();
  const web = deps.webUrl.replace(/\/$/, '');

  r.get('/l/:token', async (req, res) => {
    const link = await core.findPageLink(deps.db, req.params.token);
    if (!link) {
      res.status(404).type('html').send('<!doctype html><title>Ducat</title><p>This link does not exist.</p>');
      return;
    }
    // a link made with a chart opens its page with that chart above it, live, not only as the preview's picture
    const target = `${web}${withChart(link.path, link.chartId)}`;
    const preview = link.previewable
      ? [
          `<meta property="og:title" content="${esc(link.title)}">`,
          link.description ? `<meta property="og:description" content="${esc(link.description)}">` : '',
          `<meta property="og:image" content="${web}/l/${link.token}/image.png">`,
          '<meta property="og:image:type" content="image/png">',
          '<meta property="og:image:width" content="1200">',
          '<meta property="og:image:height" content="760">',
          `<meta property="og:url" content="${web}/l/${link.token}">`,
          '<meta name="twitter:card" content="summary_large_image">',
        ].join('')
      : '';
    res
      .set('Cache-Control', 'no-store')
      .set('X-Robots-Tag', 'noindex')
      .set('Referrer-Policy', 'no-referrer')
      .type('html')
      .send(
        `<!doctype html><html><head><meta charset="utf-8"><title>${esc(link.previewable ? link.title : 'Ducat')}</title>` +
          `<meta name="robots" content="noindex"><meta property="og:site_name" content="Ducat"><meta property="og:type" content="website">${preview}` +
          `<meta http-equiv="refresh" content="0; url=${esc(target)}"></head>` +
          `<body><p><a href="${esc(target)}">Open in Ducat</a></p></body></html>`,
      );
  });

  r.get('/l/:token/image.png', async (req, res) => {
    const link = await core.findPageLink(deps.db, req.params.token);
    if (!link || !link.previewable) {
      res.status(404).end();
      return;
    }
    let png: Buffer;
    if (link.chart) png = renderChartPng(link.chart);
    else {
      // a report's card carries its headline figures; if they cannot be read the card still has its title
      const stats = await core.pageLinkStats(deps.db, link).catch(() => null);
      png = renderCardPng({
        title: link.title,
        description: link.description || undefined,
        label: labelOf(link.path),
        stats: stats ?? undefined,
        currency: link.currency,
      });
    }
    res.set('Cache-Control', 'public, max-age=3600').set('X-Robots-Tag', 'noindex').type('image/png').send(png);
  });

  return r;
}
