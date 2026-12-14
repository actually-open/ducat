import * as core from '@florin/core';
import { Router } from 'express';
import type { Deps } from './http';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Short links, ducat.tax/go/<slug>, which the assistant sends by text in place of a longer Ducat address.
 * /api/go/<slug> says what a slug stands for, for the web app to go on to. /go/<slug> is the page a phone
 * fetches: a link the assistant made with link_to_page keeps its preview (the chart or the card with the
 * figures); any other address is a page that sends the browser on to it.
 */
export function shortLinkRouter(deps: Pick<Deps, 'db'>): Router {
  const r = Router();

  r.get('/api/go/:slug', async (req, res) => {
    const url = await core.resolveShortLink(deps.db, req.params.slug);
    res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
    if (!url) {
      res.status(404).json({ error: { code: 'not_found', message: 'This link does not exist.' } });
      return;
    }
    res.json({ url });
  });

  r.get('/go/:slug', async (req, res, next) => {
    const url = await core.resolveShortLink(deps.db, req.params.slug);
    if (!url) {
      res.status(404).type('html').send('<!doctype html><title>Ducat</title><p>This link does not exist.</p>');
      return;
    }
    // the assistant's page links answer with their own preview, then go on to the page
    const page = /\/l\/([A-Za-z0-9_-]{22})$/.exec(new URL(url).pathname);
    if (page) {
      req.url = `/l/${page[1]}`;
      next();
      return;
    }
    res
      .set('Cache-Control', 'no-store')
      .set('X-Robots-Tag', 'noindex')
      .set('Referrer-Policy', 'no-referrer')
      .type('html')
      .send(
        `<!doctype html><html><head><meta charset="utf-8"><title>Ducat</title><meta name="robots" content="noindex">` +
          `<meta property="og:site_name" content="Ducat"><meta property="og:title" content="Ducat">` +
          `<meta http-equiv="refresh" content="0; url=${esc(url)}"></head>` +
          `<body><p><a href="${esc(url)}">Open in Ducat</a></p></body></html>`,
      );
  });

  return r;
}
