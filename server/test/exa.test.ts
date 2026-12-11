import { describe, expect, it } from 'vitest';
import { createExaLookup, merchantQueryName } from '../src/exa';

/** A stand-in for Exa's /search that records what it was asked. */
function fakeExa(answer: (query: string) => { status?: number; results?: unknown[] }) {
  const asked: any[] = [];
  const fetcher = (async (url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    asked.push({ url: String(url), headers: new Headers(init.headers as Record<string, string>), body });
    const reply = answer(body.query);
    return new Response(JSON.stringify(reply.status && reply.status >= 400 ? { error: 'no' } : { results: reply.results ?? [] }), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { asked, fetcher };
}

describe('merchant names for a web search', () => {
  it('keeps the part of a bank line that names someone', () => {
    expect(merchantQueryName('SSBTRUSTOPS; P/R 1234 ACH')).toBe('SSBTRUSTOPS');
    expect(merchantQueryName('SQ *BLUE BOTTLE 0042-1234')).toBe('SQ BLUE BOTTLE');
    expect(merchantQueryName('PILOT.COM INC')).toBe('PILOT.COM INC');
    expect(merchantQueryName('12345678')).toBe('');
    expect(merchantQueryName('  ')).toBe('');
  });
});

describe('merchant lookup through Exa', () => {
  it('asks once per merchant and says what the web says about each', async () => {
    const { asked, fetcher } = fakeExa((query) =>
      query.startsWith('PILOT')
        ? { results: [{ title: 'Pilot: bookkeeping for startups', url: 'https://www.pilot.com/', highlights: ['Pilot does bookkeeping, tax and CFO services.'] }] }
        : { results: [] },
    );
    const lookup = createExaLookup('exa-key', () => {}, fetcher);
    const got = await lookup(['PILOT.COM INC', 'PILOT.COM INC', 'NOBODY KNOWN']);
    expect(asked).toHaveLength(2);
    expect(asked[0]!.url).toBe('https://api.exa.ai/search');
    expect(asked[0]!.headers.get('x-api-key')).toBe('exa-key');
    expect(asked[0]!.body).toMatchObject({ type: 'auto', contents: { highlights: true } });
    // only the merchant's name goes out
    expect(JSON.stringify(asked.map((a) => a.body))).not.toMatch(/\d{2,}\.\d{2}/);
    expect(got.get('PILOT.COM INC')).toBe('Pilot: bookkeeping for startups (pilot.com): Pilot does bookkeeping, tax and CFO services.');
    expect(got.has('NOBODY KNOWN')).toBe(false);

    // both answers are kept, the miss as well: nothing is asked a second time
    await lookup(['PILOT.COM INC', 'NOBODY KNOWN']);
    expect(asked).toHaveLength(2);
  });

  it('goes on without what a failed search would have said, and asks again next time', async () => {
    let status = 402;
    const { asked, fetcher } = fakeExa(() => ({ status, results: [{ title: 'Acme', url: 'https://acme.test', highlights: ['Acme sells anvils.'] }] }));
    const logged: string[] = [];
    const lookup = createExaLookup('exa-key', (m) => logged.push(m), fetcher);
    expect((await lookup(['ACME'])).size).toBe(0);
    expect(logged[0]).toContain('402');
    status = 200;
    expect((await lookup(['ACME'])).get('ACME')).toContain('Acme sells anvils.');
    expect(asked).toHaveLength(2);
  });
});
