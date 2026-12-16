import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import * as core from '@florin/core';
import { type Request, type Response, Router } from 'express';
import type { Deps } from '../http';
import { inlineJobs, type Jobs } from '../jobs';
import { plaidConfig, webhookVerificationKey } from './plaid';

/**
 * Webhooks from Stripe, Plaid and Mercury. Each one proves where it came from,
 * is acknowledged straight away, and then causes a sync of the connection it is
 * about. A webhook never carries data into the ledger itself: it only says
 * "look now", and the sync reads from the provider with the stored credentials.
 *
 * Checked on 2026-12-08:
 *   Stripe (docs.stripe.com/webhooks, "Verify manually"): header
 *     "Stripe-Signature: t=<unix seconds>,v1=<hex>[,v1=...][,v0=...]", possibly
 *     with other entries that must be ignored. v1 = HMAC-SHA256 of
 *     "<t>.<raw body>" keyed with the endpoint's signing secret (whsec_...).
 *     Any matching v1 is enough (two are sent while a secret is being rolled).
 *     Stripe's libraries tolerate 5 minutes. Retries carry a new t and signature
 *     but the same event id.
 *   Mercury (docs.mercury.com/reference/webhooks): header
 *     "Mercury-Signature: t=<unix seconds>,v1=<hex>", the same construction,
 *     keyed with the `secret` returned once when the endpoint is created;
 *     reject anything older than 5 minutes; de-duplicate on the event `id`;
 *     answer 2xx within 5 seconds; a 4xx other than 429 is not retried.
 *     The docs do not say how the secret is encoded; it is used as the HMAC key
 *     exactly as given, which is what their sample code does. Unverified.
 *   Plaid (plaid.com/docs/api/webhooks/webhook-verification): header
 *     "Plaid-Verification" is a JWT signed with ES256. Its `kid` names a key
 *     fetched from /webhook_verification_key/get; the payload's `iat` must be
 *     within 5 minutes and `request_body_sha256` must equal the SHA-256 of the
 *     raw body. All of that is checked here.
 */

const TOLERANCE_SECONDS = 5 * 60;

export type SignatureCheck = { ok: true; timestamp: number } | { ok: false; reason: 'malformed' | 'mismatch' | 'stale' };

/**
 * Verify a "t=<seconds>,v1=<hex hmac>" header (Stripe-Signature and
 * Mercury-Signature share the scheme) over the exact bytes received.
 */
export function verifySignatureHeader(
  header: string | undefined,
  rawBody: Buffer | string,
  secrets: string | string[],
  opts: { toleranceSeconds?: number; now?: number } = {},
): SignatureCheck {
  let timestamp: number | null = null;
  const candidates: string[] = [];
  for (const part of (header ?? '').split(',')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === 't' && /^\d+$/.test(value)) timestamp = Number(value);
    // v0 and anything else is ignored on purpose: only v1 authenticates
    else if (key === 'v1') candidates.push(value);
  }
  if (timestamp === null || candidates.length === 0) return { ok: false, reason: 'malformed' };

  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  let matched = false;
  for (const secret of [secrets].flat()) {
    if (!secret) continue;
    const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest();
    for (const candidate of candidates) {
      if (!/^[0-9a-fA-F]{64}$/.test(candidate)) continue;
      if (timingSafeEqual(expected, Buffer.from(candidate, 'hex'))) matched = true;
    }
  }
  if (!matched) return { ok: false, reason: 'mismatch' };

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > (opts.toleranceSeconds ?? TOLERANCE_SECONDS)) return { ok: false, reason: 'stale' };
  return { ok: true, timestamp };
}

const fromBase64Url = (value: string): Buffer => Buffer.from(value, 'base64url');

/**
 * Verify Plaid's "Plaid-Verification" JWT against the body it came with.
 * `keyFor` returns the JWK for a key id (from /webhook_verification_key/get).
 */
export async function verifyPlaidWebhook(
  token: string | undefined,
  rawBody: Buffer,
  keyFor: (keyId: string) => Promise<Record<string, unknown> | null>,
  opts: { toleranceSeconds?: number; now?: number } = {},
): Promise<boolean> {
  const parts = (token ?? '').split('.');
  if (parts.length !== 3) return false;
  const [head, payload, signature] = parts as [string, string, string];
  try {
    const header = JSON.parse(fromBase64Url(head).toString('utf8')) as { alg?: string; kid?: string };
    // the algorithm is fixed; a token that names another one is refused, not obeyed
    if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !/^[\w-]{1,64}$/.test(header.kid)) return false;
    const jwk = await keyFor(header.kid);
    if (!jwk || jwk.expired_at != null) return false;
    const { kty, crv, x, y } = jwk as Record<string, string>;
    if (kty !== 'EC' || crv !== 'P-256') return false;
    const key = createPublicKey({ key: { kty, crv, x, y }, format: 'jwk' });
    const signed = Buffer.from(`${head}.${payload}`, 'utf8');
    if (!verifySignature('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, fromBase64Url(signature))) return false;

    const claims = JSON.parse(fromBase64Url(payload).toString('utf8')) as { iat?: number; request_body_sha256?: string };
    const now = opts.now ?? Math.floor(Date.now() / 1000);
    if (typeof claims.iat !== 'number' || Math.abs(now - claims.iat) > (opts.toleranceSeconds ?? TOLERANCE_SECONDS)) {
      return false;
    }
    const expected = Buffer.from(createHash('sha256').update(rawBody).digest('hex'), 'utf8');
    const claimed = Buffer.from(String(claims.request_body_sha256 ?? ''), 'utf8');
    return expected.length === claimed.length && timingSafeEqual(expected, claimed);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- syncing

interface ConnectionRef {
  id: string;
  company_id: string;
}

/** Active connections for a provider; with an external id, only the one it names. */
async function connectionsFor(db: core.Db, provider: core.ProviderId, externalId?: string | null): Promise<ConnectionRef[]> {
  if (externalId) {
    return db.query<ConnectionRef>(
      `select id, company_id from connections where provider = $1 and external_id = $2 and status <> 'disconnected'`,
      [provider, externalId],
    );
  }
  return db.query<ConnectionRef>(
    `select id, company_id from connections where provider = $1 and status <> 'disconnected'`,
    [provider],
  );
}

/** Connections that own one of these provider account ids. */
async function connectionsWithAccount(db: core.Db, provider: core.ProviderId, accountIds: string[]): Promise<ConnectionRef[]> {
  if (accountIds.length === 0) return [];
  const marks = accountIds.map((_, i) => `$${i + 2}`).join(', ');
  return db.query<ConnectionRef>(
    `select distinct c.id, c.company_id
       from connections c join source_accounts sa on sa.connection_id = c.id
      where c.provider = $1 and c.status <> 'disconnected' and sa.external_id in (${marks})`,
    [provider, ...accountIds],
  );
}

/**
 * Hands a webhook's connection to the jobs, which sync one connection at a time: a burst of webhooks for the
 * same connection becomes one sync, or the sync in flight plus one more.
 */
function syncQueue(deps: Deps) {
  const jobs = (): Jobs => (deps.jobs ??= inlineJobs({ db: deps.db, model: deps.model, research: deps.research }));
  return (label: string, conn: ConnectionRef): void => {
    // a connection past the company's plan is kept but does not sync, and its bank keeps calling
    core
      .connectionCovered(deps.db, conn.id)
      .then(async (may) => {
        if (may) await jobs().sync({ companyId: conn.company_id, connectionId: conn.id, reason: `${label} webhook` });
      })
      .catch((err) => console.error(`[${label.toLowerCase()} webhook] could not queue a sync of ${conn.id}: ${(err as Error).message}`));
  };
}

const secretsFrom = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const refuse = (res: Response, status: number, message: string): void => {
  res.status(status).json({ error: message });
};

/** Stripe event types that mean the balance has moved. */
const STRIPE_SYNC = /^(balance\.|charge\.|refund\.|payout\.|transfer\.|topup\.|application_fee\.|payment_intent\.succeeded$|reserve\.)/;

/** Plaid TRANSACTIONS webhook codes that mean "there is something new to read". */
const PLAID_SYNC = new Set(['SYNC_UPDATES_AVAILABLE', 'INITIAL_UPDATE', 'HISTORICAL_UPDATE', 'DEFAULT_UPDATE', 'TRANSACTIONS_REMOVED']);

export function providerWebhooks(deps: Deps): Router {
  const router = Router();
  const sync = syncQueue(deps);
  const plaidKeys = new Map<string, Record<string, unknown>>();
  const plaidMisses = new Map<string, number>();
  const plaidLookups = { n: 0, reset: 0 };
  const rawBody = (req: Request): Buffer => req.rawBody ?? Buffer.alloc(0);

  /** After the acknowledgement nothing may throw into Express; log instead. */
  const afterwards = (label: string, work: () => Promise<void>): void => {
    work().catch((err) => console.error(`[${label} webhook] ${(err as Error).message}`));
  };

  // Configure in Stripe: an endpoint at <PUBLIC_API_URL>/webhooks/stripe, its
  // signing secret in STRIPE_WEBHOOK_SECRET (several, comma-separated, are accepted).
  router.post('/webhooks/stripe', async (req, res) => {
    const secrets = secretsFrom(process.env.STRIPE_WEBHOOK_SECRET);
    if (secrets.length === 0) return refuse(res, 503, 'Stripe webhooks are not configured on this server.');
    const check = verifySignatureHeader(req.get('stripe-signature'), rawBody(req), secrets);
    if (!check.ok) return refuse(res, 400, 'Signature check failed.');
    const event = req.body as { id?: unknown; type?: unknown; account?: unknown; context?: unknown } | undefined;
    if (typeof event?.id !== 'string' || event.id === '') return refuse(res, 400, 'Not a Stripe event.');

    const fresh = await core.firstDelivery(deps.db, 'stripe', event.id);
    res.status(200).json({ ok: true });
    const type = typeof event.type === 'string' ? event.type.replace(/^v1\./, '') : '';
    if (!fresh || !STRIPE_SYNC.test(type)) return;
    afterwards('stripe', async () => {
      // Only Connect events say which account they are about. An event from the
      // account that owns the endpoint does not, so every Stripe connection is refreshed.
      const account = typeof event.account === 'string' ? event.account : null;
      for (const conn of await connectionsFor(deps.db, 'stripe', account)) sync('Stripe', conn);
    });
  });

  // Plaid needs no shared secret: the webhook URL is set when the Link token is
  // created, and each call is signed with a key fetched using PLAID_CLIENT_ID / PLAID_SECRET.
  router.post('/webhooks/plaid', async (req, res) => {
    if (!plaidConfig()) return refuse(res, 503, 'Plaid is not configured on this server.');
    const token = req.get('plaid-verification');
    const keyFor = async (keyId: string) => {
      const cached = plaidKeys.get(keyId);
      if (cached) return cached;
      // Asking Plaid for a key costs a call on Ducat's own account, and anyone can send a key id. One Plaid
      // did not know is not asked about again for an hour, and only so many unknown ids are looked up a minute.
      const now = Date.now();
      if ((plaidMisses.get(keyId) ?? 0) > now) return null;
      if (plaidLookups.reset < now) Object.assign(plaidLookups, { n: 0, reset: now + 60_000 });
      if (++plaidLookups.n > 30) return null;
      const key = await webhookVerificationKey(keyId);
      if (!key) {
        if (plaidMisses.size > 1000) plaidMisses.clear();
        plaidMisses.set(keyId, now + 3_600_000);
      }
      // an expired key is refused by the verifier and never cached, so rotation is picked up
      if (key && key.expired_at == null) {
        if (plaidKeys.size > 50) plaidKeys.clear();
        plaidKeys.set(keyId, key);
      }
      return key;
    };
    if (!(await verifyPlaidWebhook(token, rawBody(req), keyFor))) return refuse(res, 400, 'Signature check failed.');

    const event = req.body as { webhook_type?: unknown; webhook_code?: unknown; item_id?: unknown } | undefined;
    // Plaid sends no delivery id; the signed token is unique to a delivery
    const fresh = await core.firstDelivery(deps.db, 'plaid', createHash('sha256').update(token!).digest('hex'));
    res.status(200).json({ ok: true });
    if (!fresh || event?.webhook_type !== 'TRANSACTIONS' || !PLAID_SYNC.has(String(event.webhook_code))) return;
    const itemId = typeof event.item_id === 'string' ? event.item_id : null;
    if (!itemId) return;
    afterwards('plaid', async () => {
      for (const conn of await connectionsFor(deps.db, 'plaid', itemId)) sync('Plaid', conn);
    });
  });

  // Configure in Mercury: POST /api/v1/webhooks with url <PUBLIC_API_URL>/webhooks/mercury;
  // the `secret` in the response goes in MERCURY_WEBHOOK_SECRET.
  router.post('/webhooks/mercury', async (req, res) => {
    const secrets = secretsFrom(process.env.MERCURY_WEBHOOK_SECRET);
    if (secrets.length === 0) return refuse(res, 503, 'Mercury webhooks are not configured on this server.');
    const check = verifySignatureHeader(req.get('mercury-signature'), rawBody(req), secrets);
    if (!check.ok) return refuse(res, 400, 'Signature check failed.');
    const event = req.body as Record<string, any> | undefined;
    if (typeof event?.id !== 'string' || event.id === '') return refuse(res, 400, 'Not a Mercury event.');

    const fresh = await core.firstDelivery(deps.db, 'mercury', event.id);
    res.status(200).json({ ok: true });
    if (!fresh) return;
    afterwards('mercury', async () => {
      // A balance event names the account; a transaction event may carry its
      // accountId. Failing both, every Mercury connection is refreshed.
      const ids = [event.resourceId, event.mergePatch?.accountId, event.previousValues?.accountId].filter(
        (v): v is string => typeof v === 'string' && v !== '',
      );
      let conns = await connectionsWithAccount(deps.db, 'mercury', ids);
      if (conns.length === 0) conns = await connectionsFor(deps.db, 'mercury');
      for (const conn of conns) sync('Mercury', conn);
    });
  });

  return router;
}
