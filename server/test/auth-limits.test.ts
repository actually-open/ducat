import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';

const PASSWORD = 'correct-horse-battery';
let db: core.Db;
const servers: Server[] = [];

/** A server of its own, so each test starts its day with nothing counted. */
function serve(over: Partial<Deps>) {
  const deps: Deps = {
    db,
    webUrl: 'http://web.test',
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    model: null,
    ask: null,
    messaging: { configured: false, lineNumber: null, assign: async () => null },
    ...over,
  };
  const server = createApp(deps).listen(0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, data: (await res.json()) as any };
  };
}

let n = 0;
const someone = () => ({ email: `limits${++n}@example.test`, name: 'Lim', password: PASSWORD });

beforeAll(async () => {
  db = await core.connect();
  await core.migrate(db);
});

afterAll(async () => {
  for (const server of servers) server.close();
  await db?.close();
});

describe('sign-in and sign-up limits per address per day', () => {
  it('stops making accounts at one address once the day is used up', async () => {
    const post = serve({ authPerDay: { signups: 2, logins: 100 } });
    expect((await post('/auth/signup', someone())).status).toBe(201);
    expect((await post('/auth/signup', someone())).status).toBe(201);
    const third = await post('/auth/signup', someone());
    expect(third.status).toBe(429);
    expect(third.data.error.message).toMatch(/today/);
  });

  it('stops sign-in attempts at one address once the day is used up, across accounts', async () => {
    const post = serve({ authPerDay: { signups: 100, logins: 3 } });
    const people = [someone(), someone(), someone(), someone()];
    for (const person of people) expect((await post('/auth/signup', person)).status).toBe(201);
    for (const person of people.slice(0, 3)) {
      expect((await post('/auth/login', { email: person.email, password: PASSWORD })).status).toBe(201);
    }
    expect((await post('/auth/login', { email: people[3]!.email, password: PASSWORD })).status).toBe(429);
  });

  it('counts by the address Cloudflare reports when told to trust it, and not otherwise', async () => {
    const trusting = serve({ trustCloudflare: true, authPerDay: { signups: 1, logins: 100 } });
    expect((await trusting('/auth/signup', someone(), { 'cf-connecting-ip': '203.0.113.1' })).status).toBe(201);
    expect((await trusting('/auth/signup', someone(), { 'cf-connecting-ip': '203.0.113.2' })).status).toBe(201);
    expect((await trusting('/auth/signup', someone(), { 'cf-connecting-ip': '203.0.113.1' })).status).toBe(429);
    // a header that is not an address is ignored: these two fall back to the connection's address
    expect((await trusting('/auth/signup', someone(), { 'cf-connecting-ip': 'nonsense' })).status).toBe(201);
    expect((await trusting('/auth/signup', someone(), { 'cf-connecting-ip': 'more nonsense' })).status).toBe(429);

    const plain = serve({ authPerDay: { signups: 1, logins: 100 } });
    expect((await plain('/auth/signup', someone(), { 'cf-connecting-ip': '203.0.113.1' })).status).toBe(201);
    expect((await plain('/auth/signup', someone(), { 'cf-connecting-ip': '203.0.113.2' })).status).toBe(429);
  });

  it('gives a caller that skips Turnstile by leaving out the browser headers only a few tries a day', async () => {
    const post = serve({
      authPerDay: { signups: 100, logins: 100 },
      turnstile: { siteKey: 'site', verify: async (token) => token === 'good' },
    });
    for (let i = 0; i < 3; i++) expect((await post('/auth/signup', someone())).status).toBe(201);
    expect((await post('/auth/signup', someone())).status).toBe(429);
    // a browser that Cloudflare vouches for is not held to that
    const browser = { origin: 'http://web.test' };
    expect((await post('/auth/signup', { ...someone(), turnstile: 'good' }, browser)).status).toBe(201);
    expect((await post('/auth/signup', someone(), browser)).status).toBe(400);
  });
});
