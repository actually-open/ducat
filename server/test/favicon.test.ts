import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIconFetcher, iconCandidates, isPublicAddress, sniffImage } from '../src/favicon';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const ICO = Buffer.concat([Buffer.from([0, 0, 1, 0]), Buffer.alloc(40, 2)]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>');

let server: Server;
let origin = '';
const hits: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const [, site, ...rest] = (req.url ?? '/').split('/');
    const path = `/${rest.join('/')}`;
    hits.push(req.url ?? '');
    // the fallback lives at the root of the host
    if (req.url === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/x-icon' });
      res.end(ICO);
      return;
    }
    const send = (status: number, type: string, body: Buffer | string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': type, ...headers });
      res.end(body);
    };
    const page = (head: string) => send(200, 'text/html', `<!doctype html><html><head><base href="/${site}/">${head}</head><body>hi</body></html>`);
    if (site === 'good') {
      if (path === '/') return page('<link rel="icon" href="small.ico"><link rel="apple-touch-icon" sizes="180x180" href="touch.png"><link rel=icon type=image/png sizes=32x32 href=tiny.png>');
      if (path === '/touch.png') return send(200, 'image/png', PNG);
    }
    if (site === 'lying') {
      // says it is an image; it is a web page
      if (path === '/') return page('<link rel="icon" href="icon.png">');
      if (path === '/icon.png') return send(200, 'image/png', '<html><script>alert(1)</script></html>');
    }
    if (site === 'huge') {
      if (path === '/') return page('<link rel="icon" href="icon.png">');
      if (path === '/icon.png') return send(200, 'image/png', Buffer.concat([PNG, Buffer.alloc(200_000, 3)]));
    }
    if (site === 'script') {
      if (path === '/') return page('<link rel="icon" href="icon.svg">');
      if (path === '/icon.svg') return send(200, 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');
    }
    if (site === 'svg') {
      if (path === '/') return page('<link rel="icon" type="image/svg+xml" href="icon.svg">');
      if (path === '/icon.svg') return send(200, 'image/svg+xml', SVG);
    }
    if (site === 'moved' && path === '/') return send(302, 'text/plain', '', { location: '/good/' });
    if (site === 'loop') return send(302, 'text/plain', '', { location: `/loop/${rest.length}/x` });
    send(404, 'text/plain', 'no');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
});

describe('a company icon from its website', () => {
  const local = createIconFetcher({ allowPrivate: true });

  it('takes the icon the page offers that suits a small tile best', async () => {
    expect(await local(`${origin}/good/`)).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    // found through a redirect too
    expect(await local(`${origin}/moved/`)).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(await local(`${origin}/svg/`)).toBe(`data:image/svg+xml;base64,${SVG.toString('base64')}`);
  });

  it('goes by what the bytes are, and falls back to /favicon.ico', async () => {
    const ico = `data:image/x-icon;base64,${ICO.toString('base64')}`;
    // a web page called a PNG, an image far too big, and a drawing with a script in it are all passed over
    expect(await local(`${origin}/lying/`)).toBe(ico);
    expect(await local(`${origin}/huge/`)).toBe(ico);
    expect(await local(`${origin}/script/`)).toBe(ico);
    // no page at all: the fallback still answers
    expect(await local(`${origin}/missing/`)).toBe(ico);
  });

  it('gives up on a site that redirects for ever', async () => {
    hits.length = 0;
    await local(`${origin}/loop/`);
    expect(hits.filter((h) => h.startsWith('/loop')).length).toBeLessThanOrEqual(5);
  });

  it('never connects to this machine or a private network', async () => {
    const guarded = createIconFetcher();
    hits.length = 0;
    // by address, by a name that resolves here, and on an unusual port
    expect(await guarded(`${origin}/good/`)).toBeNull();
    expect(await guarded(`http://localhost:${new URL(origin).port}/good/`)).toBeNull();
    expect(await guarded('http://[::1]/')).toBeNull();
    expect(await guarded('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(hits).toEqual([]);

    for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1', '255.255.255.255']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111']) {
      expect(isPublicAddress(address), address).toBe(true);
    }
    expect(isPublicAddress('not-an-address')).toBe(false);
  });

  it('reads the icons out of a page, best first', () => {
    const page = new URL('https://acme.test/');
    const html = `<link rel="shortcut icon" href="/favicon.ico"><link rel='icon' sizes='32x32' href='/i32.png'>
      <link rel="icon" sizes="192x192" href="https://cdn.acme.test/i192.png"><link rel="apple-touch-icon" href="/touch.png">
      <link rel="icon" href="data:image/png;base64,AAAA"><link rel="stylesheet" href="/site.css"><link rel="icon" sizes="512x512" href="/i512.png">`;
    expect(iconCandidates(html, page).map((u) => u.href)).toEqual([
      'https://acme.test/touch.png',
      'https://cdn.acme.test/i192.png',
      'https://acme.test/i512.png',
      'https://acme.test/i32.png',
      'https://acme.test/favicon.ico',
    ]);
    expect(sniffImage(Buffer.from('<html><body>not an image</body></html>'))).toBeNull();
  });
});
