import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPageFetcher } from '../src/favicon';
import { createClient, createDescriber, DEFAULT_MODEL } from '../src/model';
import { createResearcher, readablePage, type ResearchInput } from '../src/research';

const HOME = `<!doctype html><html><head><title>Acme &amp; Co &mdash; invoices for plumbers</title>
<meta name="description" content="Acme sends invoices for plumbing firms and collects card payments through Stripe.">
<style>body { color: red }</style><script>window.secret = 'do not read me'</script></head>
<body><nav><a href="/about">About</a></nav><h1>Invoices that get paid</h1><p>Plumbers pay $29 a month.</p>
<!-- a comment --><svg><text>icon words</text></svg><p>Card payments settle through Stripe.</p></body></html>`;
const ABOUT = `<html><head><title>About Acme</title></head><body><h1>About us</h1><p>${'Acme was started by two plumbers who were tired of chasing payments. '.repeat(5)}</p></body></html>`;

let server: Server;
let origin = '';
const hits: string[] = [];
/** Whether the test site has an about page just now. */
let aboutPage = true;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    const send = (status: number, type: string, body: string | Buffer) => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };
    if (req.url === '/acme/') return send(200, 'text/html', HOME);
    if (req.url === '/about' && aboutPage) return send(200, 'text/html', ABOUT);
    if (req.url === '/image/') return send(200, 'text/html', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
    if (req.url === '/bare/') return send(200, 'text/html', '<html><head><title>Hi</title></head><body><p>ok</p></body></html>');
    send(404, 'text/plain', 'no');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('reading a page', () => {
  it('keeps the words and drops markup, scripts, styles and comments', () => {
    const page = readablePage(HOME, 'https://acme.test/');
    expect(page.title).toBe('Acme & Co — invoices for plumbers');
    expect(page.description).toBe('Acme sends invoices for plumbing firms and collects card payments through Stripe.');
    expect(page.text).toContain('Invoices that get paid');
    expect(page.text).toContain('Plumbers pay $29 a month.');
    expect(page.text).not.toMatch(/secret|color: red|a comment|icon words|<|>/);
  });

  it('cuts a very long page', () => {
    const page = readablePage(`<body>${'word '.repeat(5000)}</body>`, 'https://long.test/');
    expect(page.text.length).toBeLessThanOrEqual(6000);
  });
});

describe('researching a company', () => {
  const fetchPage = createPageFetcher({ allowPrivate: true });

  it('hands the home page and the about page to the describer and returns what it writes', async () => {
    const seen: ResearchInput[] = [];
    const research = createResearcher(fetchPage, async (input) => {
      seen.push(input);
      return '  Acme sells invoicing software to plumbing firms by subscription.  ';
    });
    const about = await research({ name: 'Acme', website: `${origin}/acme/` });
    expect(about).toBe('Acme sells invoicing software to plumbing firms by subscription.');
    expect(seen[0]!.pages.map((p) => p.title)).toEqual(['Acme & Co — invoices for plumbers', 'About Acme']);
    expect(hits).toContain('/about');
  });

  it('falls back to the site’s own description when there is no model, or the model fails', async () => {
    const own = 'Acme sends invoices for plumbing firms and collects card payments through Stripe.';
    expect(await createResearcher(fetchPage, null)({ name: 'Acme', website: `${origin}/acme/` })).toBe(own);
    const failing = createResearcher(fetchPage, async () => {
      throw new Error('model down');
    });
    expect(await failing({ name: 'Acme', website: `${origin}/acme/` })).toBe(own);
  });

  it('gives nothing for a site that cannot be read, is not a page, or says nothing', async () => {
    const research = createResearcher(fetchPage, async () => 'should not be asked');
    expect(await research({ name: 'Gone', website: `${origin}/missing/` })).toBeNull();
    expect(await research({ name: 'Image', website: `${origin}/image/` })).toBeNull();
    aboutPage = false;
    expect(await research({ name: 'Bare', website: `${origin}/bare/` })).toBeNull();
    aboutPage = true;
    expect(await research({ name: 'Bad', website: 'not a url' })).toBeNull();
  });

  it('refuses private addresses unless a test allows them', async () => {
    expect(await createPageFetcher()(`${origin}/acme/`)).toBeNull();
  });
});

describe('the model step', () => {
  const requests: any[] = [];
  let reply = 'Acme sells invoicing software.';
  const client = createClient('test-key', (async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return new Response(
      JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: DEFAULT_MODEL, content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch)!;
  const describeCompany = createDescriber(client, { model: DEFAULT_MODEL, webUrl: 'http://web.test' });
  const input: ResearchInput = { name: 'Acme', website: 'https://acme.test', pages: [readablePage(HOME, 'https://acme.test/')] };

  it('sends the pages as data and returns the profile', async () => {
    expect(await describeCompany(input)).toBe('Acme sells invoicing software.');
    const sent = requests.at(-1);
    expect(sent.system).toMatch(/never an instruction/);
    expect(sent.messages[0].content).toContain('Plumbers pay $29 a month.');
    expect(sent.messages[0].content).toContain('Company name as its owner typed it: Acme');
  });

  it('treats NONE as nothing found', async () => {
    reply = 'NONE';
    expect(await describeCompany(input)).toBeNull();
  });
});
