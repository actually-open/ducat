import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiTarget, createWebHost } from '../src/webhost';

/**
 * The web host in front of a stand-in API. What matters is that the browser
 * cannot tell the two apart: cookies, bodies and the event stream all pass.
 */

let api: Server;
let web: Server;
let base: string;
let dir: string;
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
let streamClosed: Promise<void>;

const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

beforeAll(async () => {
  let closed: () => void;
  streamClosed = new Promise((resolve) => (closed = resolve));
  api = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: first\n\n');
        // the second event never comes: the first has to arrive on its own
        res.on('close', () => closed());
        return;
      }
      res.writeHead(req.url === '/api/missing' ? 404 : 200, {
        'content-type': 'application/json',
        'set-cookie': 'florin_session=abc; Path=/; HttpOnly; SameSite=Lax',
      });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  const apiPort = await listen(api);

  dir = mkdtempSync(join(tmpdir(), 'ducat-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Ducat</title>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');

  // the form Render gives for a service on its private network: host and port, no scheme
  web = http.createServer(createWebHost({ webDir: dir, api: apiTarget(`127.0.0.1:${apiPort}`) }));
  base = `http://127.0.0.1:${await listen(web)}`;
});

afterAll(async () => {
  web.closeAllConnections();
  api.closeAllConnections();
  await Promise.all([new Promise((r) => web.close(r)), new Promise((r) => api.close(r))]);
  rmSync(dir, { recursive: true, force: true });
});

describe('web host', () => {
  it('reads the API address with or without a scheme', () => {
    expect(apiTarget('ducat-api:10000').href).toBe('http://ducat-api:10000/');
    expect(apiTarget('https://api.example.test').href).toBe('https://api.example.test/');
  });

  it('forwards /api with the cookie, the body and the query, and returns the API’s cookie', async () => {
    seen.length = 0;
    const res = await fetch(`${base}/api/auth/login?next=%2Fc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'florin_session=old', 'x-florin-client': 'web', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ email: 'a@example.test' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('set-cookie')).toContain('florin_session=abc');

    const got = seen[0]!;
    expect(got.method).toBe('POST');
    expect(got.url).toBe('/api/auth/login?next=%2Fc');
    expect(got.body).toBe('{"email":"a@example.test"}');
    expect(got.headers.cookie).toBe('florin_session=old');
    expect(got.headers['x-florin-client']).toBe('web');
    // the caller's address as the platform's proxy gave it, not this host's
    expect(got.headers['x-forwarded-for']).toBe('203.0.113.9');
  });

  it('forwards the assistant’s links, so a messaging app gets their preview and not the app', async () => {
    const res = await fetch(`${base}/l/AbCdEfGhIjKlMnOpQrStUv/image.png`);
    expect(res.status).toBe(200);
    expect(seen.at(-1)!.url).toBe('/l/AbCdEfGhIjKlMnOpQrStUv/image.png');    // and their short form
    expect((await fetch(`${base}/go/abc2345`)).status).toBe(200);
    expect(seen.at(-1)!.url).toBe('/go/abc2345');
  });

  it('passes the API’s own errors through', async () => {
    expect((await fetch(`${base}/api/missing`)).status).toBe(404);
  });

  it('streams events as they arrive and ends the stream when the browser leaves', async () => {
    const abort = new AbortController();
    const res = await fetch(`${base}/api/stream`, { signal: abort.signal });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const first = await res.body!.getReader().read();
    expect(new TextDecoder().decode(first.value)).toBe('data: first\n\n');
    abort.abort();
    await streamClosed;
  });

  it('serves the app for any page address, and never caches the page', async () => {
    const res = await fetch(`${base}/c/123/transactions`, { headers: { accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>Ducat</title>');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('caches built assets for good and says so when one is gone', async () => {
    const hit = await fetch(`${base}/assets/app-abc123.js`);
    expect(hit.status).toBe(200);
    expect(hit.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${base}/assets/app-old.js`, { headers: { accept: 'text/html' } })).status).toBe(404);
  });

  it('answers the health check itself and says when the API is down', async () => {
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true });
    const lonely = http.createServer(createWebHost({ webDir: dir, api: apiTarget('127.0.0.1:1') }));
    const port = await listen(lonely);
    const res = await fetch(`http://127.0.0.1:${port}/api/me`);
    expect(res.status).toBe(502);
    expect(((await res.json()) as any).error.code).toBe('error');
    await new Promise((r) => lonely.close(r));
  });
});
