import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { describe, expect, it } from 'vitest';
import { serveWeb } from '../src/webhost';

describe('serving the web app', () => {
  it('keeps a built asset for a year, and never keeps a missing one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><p>app</p>');
    writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)');
    const app = express();
    serveWeb(app, dir);
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const found = await fetch(`${base}/assets/index-abc.js`);
      expect(found.status).toBe(200);
      expect(found.headers.get('cache-control')).toContain('immutable');
      // asked for mid-deploy, before this build has it: a browser must ask again next time
      const missing = await fetch(`${base}/assets/index-new.js`);
      expect(missing.status).toBe(404);
      expect(missing.headers.get('cache-control')).toBe('no-store');
      const page = await fetch(`${base}/c/x/transactions`, { headers: { accept: 'text/html' } });
      expect(page.headers.get('cache-control')).toBe('no-cache');
    } finally {
      server.close();
    }
  });

  it('serves the pages the build wrote at one address each, and a 404 beside them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-'));
    mkdirSync(join(dir, 'pages', 'guides'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<!doctype html><p>app</p>');
    writeFileSync(join(dir, 'robots.txt'), 'User-agent: *');
    writeFileSync(join(dir, 'pages', 'index.html'), '<!doctype html><p>front</p>');
    writeFileSync(join(dir, 'pages', 'guides.html'), '<!doctype html><p>guides</p>');
    writeFileSync(join(dir, 'pages', 'guides', 'close.html'), '<!doctype html><p>close</p>');
    const app = express();
    serveWeb(app, dir);
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const get = (path: string) => fetch(`${base}${path}`, { headers: { accept: 'text/html' }, redirect: 'manual' });
      expect(await (await get('/')).text()).toContain('front');
      expect(await (await get('/guides')).text()).toContain('guides');
      expect(await (await get('/guides/close?ref=x')).text()).toContain('close');
      const slash = await get('/guides/close/?ref=x');
      expect(slash.status).toBe(301);
      expect(slash.headers.get('location')).toBe('/guides/close?ref=x');
      // no second address for the same page, and no page that is not there
      expect((await get('/pages/guides.html')).status).toBe(404);
      const missing = await get('/guides/nothing');
      expect(missing.status).toBe(404);
      expect(await missing.text()).toContain('app');
      // the app's own addresses are still the app's
      const own = await get('/c/x/transactions');
      expect(own.status).toBe(200);
      expect(await own.text()).toContain('app');
      expect(await (await get('/robots.txt')).text()).toContain('User-agent');
    } finally {
      server.close();
    }
  });
});
