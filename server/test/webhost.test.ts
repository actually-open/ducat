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
});
