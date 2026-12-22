import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as core from '@florin/core';
import { type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { body, type Deps, rateLimit, requireSession, str } from './http';

/**
 * OAuth 2.1 for MCP clients such as Claude: discovery metadata, dynamic client
 * registration, authorization code with PKCE (S256 only), and rotating refresh
 * tokens. Consent happens in the web app, where the person is signed in and
 * chooses the company and the scopes. A grant is always bound to one company.
 */

const SCOPES: core.Scope[] = ['ledger:read', 'ledger:propose', 'ledger:post'];
const DEFAULT_SCOPES: core.Scope[] = ['ledger:read', 'ledger:propose'];
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 60 * 60 * 24 * 60;
const CODE_TTL_MS = 5 * 60 * 1000;

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

/** https anywhere, http only on loopback, or a private-use scheme for a native app. */
function allowedRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return !['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:'].includes(url.protocol);
}

function parseScopes(raw: string | undefined): core.Scope[] {
  const asked = (raw ?? '').split(/\s+/).filter((s): s is core.Scope => (SCOPES as string[]).includes(s));
  return asked.length ? [...new Set(asked)] : DEFAULT_SCOPES;
}

interface Client {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  secretHash: string | null;
}

async function findClient(db: core.Db, clientId: string | undefined): Promise<Client | null> {
  if (!clientId) return null;
  const [row] = await db.query<Record<string, any>>(`select * from oauth_clients where client_id = $1`, [clientId]);
  if (!row) return null;
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    redirectUris: row.redirect_uris ?? [],
    secretHash: row.client_secret_hash,
  };
}

function oauthError(res: Response, status: number, error: string, description: string): void {
  res.status(status).setHeader('Cache-Control', 'no-store').json({ error, error_description: description });
}

const open = (_req: Request, res: Response, next: () => void): void => {
  // public metadata and token exchange, no cookies involved
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, mcp-protocol-version');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  next();
};

/** Routes at the root: discovery, registration, authorize, token, revoke. */
export function oauthRouter(deps: Deps): Router {
  const r = Router();
  const issuer = deps.apiUrl;

  const resource = (_req: Request, res: Response): void => {
    res.json({
      resource: deps.mcpUrl ?? `${issuer}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'Ducat',
    });
  };
  const server = (_req: Request, res: Response): void => {
    res.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      scopes_supported: SCOPES,
    });
  };
  r.use(['/.well-known', '/oauth/token', '/oauth/register', '/oauth/revoke'], open, (req, res, next) => {
    if (req.method === 'OPTIONS') res.status(204).end();
    else next();
  });
  r.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], resource);
  r.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'], server);

  // ---------------------------------------------------------------- registration
  const registrations = new Map<string, { n: number; reset: number }>();
  r.post('/oauth/register', async (req, res) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const hit = registrations.get(key);
    if (!hit || hit.reset < now) {
      if (registrations.size > 10_000) {
        for (const [k, v] of registrations) if (v.reset < now) registrations.delete(k);
      }
      registrations.set(key, { n: 1, reset: now + 3_600_000 });
    } else if (++hit.n > 30) {
      return oauthError(res, 429, 'slow_down', 'Too many registrations from this address.');
    }

    const parsed = z
      .object({
        redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
        client_name: z.string().max(200).optional(),
        token_endpoint_auth_method: z.enum(['none', 'client_secret_post']).optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return oauthError(res, 400, 'invalid_client_metadata', 'redirect_uris is required.');
    const input = parsed.data;
    if (!input.redirect_uris.every(allowedRedirect)) {
      return oauthError(res, 400, 'invalid_redirect_uri', 'Redirect URIs must be https, loopback http, or an app scheme.');
    }
    const clientId = `flc_${randomBytes(16).toString('base64url')}`;
    const confidential = input.token_endpoint_auth_method === 'client_secret_post';
    const secret = confidential ? randomBytes(32).toString('base64url') : null;
    await deps.db.query(
      `insert into oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, metadata)
       values ($1, $2, $3, $4::jsonb, $5::jsonb)`,
      [
        clientId,
        secret ? sha(secret) : null,
        input.client_name ?? null,
        JSON.stringify(input.redirect_uris),
        JSON.stringify({ token_endpoint_auth_method: confidential ? 'client_secret_post' : 'none' }),
      ],
    );
    res.status(201).json({
      client_id: clientId,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: input.client_name,
      redirect_uris: input.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: confidential ? 'client_secret_post' : 'none',
    });
  });

  // ---------------------------------------------------------------- authorize
  r.get('/oauth/authorize', async (req, res) => {
    const q = req.query;
    const client = await findClient(deps.db, str(q.client_id));
    const redirectUri = str(q.redirect_uri);
    // Never redirect to an address we cannot vouch for: show the problem instead.
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      res.status(400).type('text/plain').send('This connection request is not valid: unknown client or redirect address.');
      return;
    }
    // Anyone may register a client with any https address, so before the person has seen the consent screen
    // a bad request is shown here rather than sent on: otherwise this would bounce visitors to any site.
    const refuse = (description: string): void => {
      res.status(400).type('text/plain').send(`This connection request is not valid: ${description}`);
    };
    if (str(q.response_type) !== 'code') return refuse('only the code flow is supported.');
    if (!str(q.code_challenge) || (str(q.code_challenge_method) ?? 'plain') !== 'S256') {
      return refuse('PKCE with S256 is required.');
    }
    const consent = new URL(`${deps.webUrl}/oauth/consent`);
    for (const key of ['client_id', 'redirect_uri', 'code_challenge', 'state', 'scope', 'resource']) {
      const value = str(q[key]);
      if (value) consent.searchParams.set(key, value);
    }
    res.redirect(302, consent.toString());
  });

  // ---------------------------------------------------------------- token
  const issue = async (
    res: Response,
    grant: { userId: string; companyId: string; scopes: core.Scope[]; client: Client },
  ): Promise<void> => {
    const common = {
      userId: grant.userId,
      companyId: grant.companyId,
      scopes: grant.scopes,
      clientId: grant.client.clientId,
      clientName: grant.client.clientName ?? 'MCP client',
    };
    const access = await core.issueToken(deps.db, { ...common, kind: 'oauth_access', ttlSeconds: ACCESS_TTL });
    const refresh = await core.issueToken(deps.db, { ...common, kind: 'oauth_refresh', ttlSeconds: REFRESH_TTL });
    res.setHeader('Cache-Control', 'no-store').json({
      access_token: access.token,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL,
      refresh_token: refresh.token,
      scope: grant.scopes.join(' '),
    });
  };

  const tokenLimit = rateLimit(60, 60_000);
  r.post('/oauth/token', tokenLimit, async (req, res) => {
    const input = (req.body ?? {}) as Record<string, unknown>;
    const client = await findClient(deps.db, str(input.client_id));
    if (!client) return oauthError(res, 401, 'invalid_client', 'Unknown client.');
    if (client.secretHash) {
      const given = Buffer.from(sha(str(input.client_secret) ?? ''));
      if (!timingSafeEqual(given, Buffer.from(client.secretHash))) {
        return oauthError(res, 401, 'invalid_client', 'Client authentication failed.');
      }
    }
    const grantType = str(input.grant_type);

    if (grantType === 'authorization_code') {
      const code = str(input.code);
      const verifier = str(input.code_verifier);
      if (!code || !verifier) return oauthError(res, 400, 'invalid_request', 'code and code_verifier are required.');
      // single use: claiming the row and checking it happen in one statement
      const [row] = await deps.db.query<Record<string, any>>(
        `update oauth_codes set used_at = now()
          where code_hash = $1 and used_at is null and expires_at > now() returning *`,
        [sha(code)],
      );
      if (!row) {
        // A code used twice was seen by someone else: what the first use was given is withdrawn too.
        const [spent] = await deps.db.query<Record<string, any>>(
          `select user_id, company_id, client_id from oauth_codes where code_hash = $1 and used_at is not null`,
          [sha(code)],
        );
        if (spent) await revokeGrant(deps.db, spent.user_id, spent.client_id, spent.company_id);
      }
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (
        !row ||
        row.client_id !== client.clientId ||
        row.redirect_uri !== str(input.redirect_uri) ||
        row.code_challenge !== challenge
      ) {
        return oauthError(res, 400, 'invalid_grant', 'The authorization code is invalid or has expired.');
      }
      return issue(res, { userId: row.user_id, companyId: row.company_id, scopes: row.scopes, client });
    }

    if (grantType === 'refresh_token') {
      const presented = str(input.refresh_token);
      const resolved = presented ? await core.resolveToken(deps.db, presented) : null;
      if (!resolved && presented) {
        // A refresh token that was already exchanged is being used again: one of the two holders is not the
        // client. Everything given under that grant stops working, and the client signs in afresh.
        const [rotated] = await deps.db.query<Record<string, any>>(
          `select user_id, company_id, client_id from access_tokens
            where token_hash = $1 and kind = 'oauth_refresh' and revoked_at is not null`,
          [sha(presented)],
        );
        if (rotated) await revokeGrant(deps.db, rotated.user_id, rotated.client_id, rotated.company_id);
      }
      if (!resolved || resolved.kind !== 'oauth_refresh' || resolved.clientId !== client.clientId || !resolved.companyId) {
        return oauthError(res, 400, 'invalid_grant', 'The refresh token is invalid or has expired.');
      }
      // access may have been removed since the grant was made
      if (!(await core.membership(deps.db, resolved.user.id, resolved.companyId))) {
        return oauthError(res, 400, 'invalid_grant', 'Access to this company has been removed.');
      }
      // Exchanged once: of two requests with the same token, only the one that withdraws it gets new ones.
      const [claimed] = await deps.db.query(
        `update access_tokens set revoked_at = now() where id = $1 and revoked_at is null returning id`,
        [resolved.tokenId],
      );
      if (!claimed) return oauthError(res, 400, 'invalid_grant', 'The refresh token is invalid or has expired.');
      const role = await core.membership(deps.db, resolved.user.id, resolved.companyId);
      return issue(res, {
        userId: resolved.user.id,
        companyId: resolved.companyId,
        // no more than the person's role allows now
        scopes: core.tokenScopes(resolved.scopes, role!),
        client,
      });
    }

    oauthError(res, 400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
  });

  const revokeLimit = rateLimit(60, 60_000);
  r.post('/oauth/revoke', revokeLimit, async (req, res) => {
    const token = str((req.body ?? {}).token);
    if (token) await core.revokeTokenValue(deps.db, token);
    res.status(200).end();
  });

  return r;
}

/** Withdraw every token one client holds for one person in one company. */
async function revokeGrant(db: core.Db, userId: string, clientId: string | null, companyId: string | null): Promise<void> {
  await db.query(
    `update access_tokens set revoked_at = now()
      where user_id = $1 and client_id = $2 and company_id = $3 and kind in ('oauth_access', 'oauth_refresh') and revoked_at is null`,
    [userId, clientId, companyId],
  );
}

/** Routes under /api used by the consent screen. A signed-in person only. */
export function oauthConsentRouter(deps: Deps): Router {
  const r = Router();

  r.get('/oauth/request', requireSession, async (req, res) => {
    const client = await findClient(deps.db, str(req.query.client_id));
    const redirectUri = str(req.query.redirect_uri);
    if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
      throw new core.FlorinError('validation', 'This connection request is not valid.');
    }
    res.json({
      clientName: client.clientName ?? 'An MCP client',
      redirectHost: new URL(redirectUri).host || new URL(redirectUri).protocol,
      requestedScopes: parseScopes(str(req.query.scope)),
      companies: await core.listCompanies(deps.db, req.auth!.user.id),
    });
  });

  r.post('/oauth/approve', requireSession, async (req, res) => {
    const input = body(
      req,
      z.object({
        clientId: z.string(),
        redirectUri: z.string(),
        codeChallenge: z.string().min(43).max(128),
        state: z.string().max(2000).optional(),
        resource: z.string().max(2000).optional(),
        approve: z.boolean(),
        companyId: z.string().uuid().optional(),
        scopes: z.array(z.enum(['ledger:read', 'ledger:propose', 'ledger:post'])).optional(),
      }),
    );
    const client = await findClient(deps.db, input.clientId);
    if (!client || !client.redirectUris.includes(input.redirectUri)) {
      throw new core.FlorinError('validation', 'This connection request is not valid.');
    }
    const back = new URL(input.redirectUri);
    if (input.state) back.searchParams.set('state', input.state);
    if (!input.approve) {
      back.searchParams.set('error', 'access_denied');
      res.json({ redirectTo: back.toString() });
      return;
    }
    const user = req.auth!.user;
    const role = input.companyId ? await core.membership(deps.db, user.id, input.companyId) : null;
    if (!role || !input.companyId) throw new core.FlorinError('validation', 'Choose a company to connect.');
    const scopes = new Set<core.Scope>(input.scopes?.length ? input.scopes : DEFAULT_SCOPES);
    scopes.add('ledger:read');
    if (role === 'viewer') {
      scopes.delete('ledger:propose');
      scopes.delete('ledger:post');
    }
    if (scopes.has('ledger:post') && role !== 'owner') {
      throw new core.FlorinError('forbidden', 'Only an owner can let a client post to the ledger.');
    }
    const code = randomBytes(32).toString('base64url');
    await deps.db.query(
      `insert into oauth_codes (code_hash, client_id, user_id, company_id, scopes, code_challenge, redirect_uri, resource, expires_at)
       values ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9)`,
      [
        sha(code),
        client.clientId,
        user.id,
        input.companyId,
        [...scopes],
        input.codeChallenge,
        input.redirectUri,
        input.resource ?? null,
        new Date(Date.now() + CODE_TTL_MS),
      ],
    );
    const ctx = await core.ctxFromToken(deps.db, req.auth!, input.companyId, 'web');
    await core.audit(ctx, 'oauth.granted', 'oauth_client', client.clientId, {
      clientName: client.clientName,
      scopes: [...scopes],
    });
    back.searchParams.set('code', code);
    res.json({ redirectTo: back.toString() });
  });

  return r;
}
