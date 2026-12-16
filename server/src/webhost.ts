import http from 'node:http';
import https from 'node:https';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';

/**
 * Serving the built web app (web/dist). Two processes can do it: the API itself,
 * when both live on one address, or the web host below, which is its own service
 * and forwards /api to the API. Either way the browser sees the app and /api on
 * one origin, which the sign-in cookie and the live event stream depend on.
 */

/**
 * Headers every answer carries, from the API and the web host alike. No page of Ducat's is meant to be
 * framed by another site, nothing is to be read as a type other than the one it is sent as, and in
 * production the browser keeps to https. The policy is kept to what cannot break the app's own scripts.
 */
export function securityHeaders(production: boolean): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}

/**
 * The public pages the build wrote out (web/src/site/prerender.tsx), by address: pages/guides.html is /guides.
 * Empty for a build without them, and then the app draws them itself.
 */
function writtenPages(webDir: string): Map<string, string> {
  const dir = join(webDir, 'pages');
  if (!existsSync(dir)) return new Map();
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.html'));
  return new Map(files.map((file) => [file === 'index.html' ? '/' : `/${file.slice(0, -'.html'.length).replaceAll('\\', '/')}`, join('pages', file)]));
}

/** Serve the built app from `webDir`. Anything that is not a file gets index.html, because the app routes in the browser. */
export function serveWeb(app: Express, webDir: string): void {
  // Vite names built assets by their content, so they never change; the page that names them must stay fresh
  app.use('/assets', express.static(join(webDir, 'assets'), { immutable: true, maxAge: '1y' }), (_req, res) => {
    // an asset from an older build, or from a newer one still rolling out to this instance: say so, rather than
    // answer with the page. Never to be kept: otherwise a browser that asked mid-deploy stays blank for a year.
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).end();
  });
  const pages = writtenPages(webDir);
  // the parts of the site that are only written pages: an address under one that has no page is a real 404
  const sections = new Set([...pages.keys()].filter((path) => path.lastIndexOf('/') > 0).map((path) => path.slice(0, path.lastIndexOf('/'))));
  // a page has one address, so its file is never served under another
  app.use('/pages', (_req, res) => void res.status(404).end());
  app.use(express.static(webDir, { index: false, redirect: false }));
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.accepts('html')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    const path = req.path.replace(/\/+$/, '') || '/';
    const page = pages.get(path);
    if (page) {
      // one address for each page, without the slash, so a search engine does not see two
      if (path !== req.path) return res.redirect(301, path + req.originalUrl.slice(req.path.length));
      return res.sendFile(page, { root: webDir });
    }
    if (sections.has(`/${path.split('/')[1]}`)) res.status(404);
    res.sendFile('index.html', { root: webDir });
  });
}

/** Where the API is: a full URL, or the bare `host:port` Render gives for a service on its private network. */
export function apiTarget(value: string): URL {
  return new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
}

/** Headers that describe one connection and must not travel to the next. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

/**
 * Pass a request to the API and stream the answer back as it arrives, so the
 * event stream stays live. Cookies travel both ways untouched: to the browser
 * they belong to this host.
 */
export function forwardTo(target: URL): RequestHandler {
  const send = target.protocol === 'https:' ? https.request : http.request;
  return (req, res) => {
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host };
    for (const name of HOP_BY_HOP) delete headers[name];
    // The API limits sign-in attempts by address. Render's proxy has already put the caller's address
    // here; nothing is appended, because that would make every caller look like this host.
    headers['x-forwarded-for'] ??= req.socket.remoteAddress;

    const upstream = send(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path: req.originalUrl,
        headers,
      },
      (answer) => {
        const out = { ...answer.headers };
        for (const name of HOP_BY_HOP) delete out[name];
        res.writeHead(answer.statusCode ?? 502, out);
        // without this the first event of a stream waits for the second
        res.flushHeaders();
        answer.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.status(502).json({ error: { code: 'error', message: 'The Ducat API is not answering.' } });
    });
    // a closed tab ends its event stream on the API too
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  };
}

/** The web app as its own service: the built app, with /api and the assistant's /l and /go links forwarded to the API. */
export function createWebHost(opts: { webDir: string; api: URL; production?: boolean }): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders(opts.production ?? process.env.NODE_ENV === 'production'));
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });
  // no body parser anywhere on this host: requests are passed on as the bytes they arrived as
  app.use('/api', forwardTo(opts.api));
  // the assistant's links: a preview for a messaging app, then on to the page they open
  app.use('/l', forwardTo(opts.api));
  // and their short form, ducat.tax/go/<slug>
  app.use('/go', forwardTo(opts.api));
  serveWeb(app, opts.webDir);
  app.use((_req, res) => {
    res.status(404).end();
  });
  return app;
}
