import type { Plan } from './plans';
import { createHash, randomBytes, scrypt as scryptCb, type ScryptOptions, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { seedChart } from './accounts';
import { audit } from './audit';
import { ALL_SCOPES, type Actor, type Channel, type Ctx, fail, type Role, type Scope } from './ctx';
import type { Db } from './db';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, options?: ScryptOptions) => Promise<Buffer>;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * scrypt's cost. One of OWASP's equivalent settings: the same 16 MiB of memory as Node's default, so a burst
 * of sign-ins does not exhaust a small instance, with five times the work (p = 5). Older hashes, written as
 * plain `scrypt$salt$key` with Node's defaults, still verify and are rewritten at the next sign-in.
 */
const COST = { N: 2 ** 14, r: 8, p: 5 } as const;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, { ...COST, maxmem: 64 * 1024 * 1024 });
  return ['scrypt2', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  let options: ScryptOptions = {};
  let salt: string | undefined;
  let key: string | undefined;
  if (parts[0] === 'scrypt' && parts.length === 3) {
    [, salt, key] = parts;
  } else if (parts[0] === 'scrypt2' && parts.length === 6) {
    const [N, r, p] = parts.slice(1, 4).map(Number);
    if (!N || !r || !p || N > 2 ** 20 || r > 32 || p > 16) return false;
    options = { N, r, p, maxmem: 256 * 1024 * 1024 };
    [salt, key] = parts.slice(4);
  }
  if (!salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, options);
  return timingSafeEqual(actual, expected);
}

const needsRehash = (stored: string): boolean => !stored.startsWith(['scrypt2', COST.N, COST.r, COST.p, ''].join('$'));

/** Hashed once, so that a sign-in for an address with no password takes as long as one with a wrong password. */
let decoy: Promise<string> | null = null;

export interface User {
  id: string;
  email: string;
  name: string;
  /** One of Ducat's own staff, who may look at the books of companies that allow customer service to. */
  superuser?: boolean;
  /** Their profile picture's address, or null for initials. Sent with the session. */
  avatarUrl?: string | null;
}

export interface CompanySummary {
  id: string;
  name: string;
  role: Role;
  baseCurrency: string;
  postingPolicy: string;
  website: string | null;
  /** The icon found on the company's website, as a data URL; null when there is none. */
  icon: string | null;
}

/** A person changes the name the app shows for them. */
export async function renameUser(db: Db, userId: string, name: string): Promise<User> {
  const trimmed = name.trim();
  if (!trimmed) fail('validation', 'Enter your name.');
  const [user] = await db.query<User>(`update users set name = $2 where id = $1 returning id, email, name`, [userId, trimmed.slice(0, 120)]);
  if (!user) fail('not_found', 'That account no longer exists.');
  return user;
}

export async function signUp(db: Db, input: { email: string; name: string; password: string }): Promise<User> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('validation', 'Enter a valid email address.');
  if (input.password.length < 10) fail('validation', 'Use a password of at least 10 characters.');
  if (!input.name.trim()) fail('validation', 'Enter your name.');
  const [existing] = await db.query(`select 1 from users where lower(email) = $1`, [email]);
  if (existing) fail('conflict', 'An account with this email already exists.');
  const [row] = await db.query<User>(
    `insert into users (email, name, password_hash) values ($1, $2, $3) returning id, email, name`,
    [email, input.name.trim(), await hashPassword(input.password)],
  );
  return row!;
}

export async function logIn(db: Db, email: string, password: string): Promise<User> {
  const [row] = await db.query<User & { password_hash: string | null }>(
    `select id, email, name, password_hash from users where lower(email) = $1`,
    [email.trim().toLowerCase()],
  );
  // same message and about the same time either way, so the form does not reveal which emails exist or how they sign in
  if (!row || !row.password_hash) {
    decoy ??= hashPassword(randomBytes(16).toString('hex'));
    await verifyPassword(password, await decoy);
    fail('unauthorized', 'Wrong email or password.');
  }
  if (!(await verifyPassword(password, row!.password_hash!))) fail('unauthorized', 'Wrong email or password.');
  if (needsRehash(row!.password_hash!)) {
    await db.query(`update users set password_hash = $2 where id = $1 and password_hash = $3`, [
      row!.id,
      await hashPassword(password),
      row!.password_hash,
    ]);
  }
  return { id: row!.id, email: row!.email, name: row!.name };
}

// ------------------------------------------------------------------ sign-in with Google or Apple

export type IdentityProvider = 'google' | 'apple';

/** What a provider told us about the person, after its token has been verified. */
export interface IdentityProfile {
  provider: IdentityProvider;
  /** The provider's stable id for the person. */
  subject: string;
  email: string | null;
  /** True only when the provider itself vouches that the person controls the address. */
  emailVerified: boolean;
  name: string | null;
}

export interface IdentitySignIn {
  user: User;
  /** A new Ducat account was made for this identity. */
  created: boolean;
  /** The identity was attached to an account that already existed under the same email. */
  linked: boolean;
}

/**
 * Find or create the account behind a verified provider identity.
 *
 * An identity seen before signs straight in. A new one joins an existing
 * account only when the provider vouches for the same email address. If the
 * account confirmed that address itself, the provider is simply one more way
 * in. If it never did, whoever set the account's password may not be its
 * owner, so the password, keys and every open session are dropped at that
 * moment and the provider becomes the way in.
 */
export async function signInWithIdentity(db: Db, profile: IdentityProfile): Promise<IdentitySignIn> {
  if (!profile.subject) fail('validation', 'The sign-in provider did not say who you are.');
  return db.tx(async (tx) => {
    const [known] = await tx.query<User>(
      `select u.id, u.email, u.name from user_identities i join users u on u.id = i.user_id
        where i.provider = $1 and i.subject = $2`,
      [profile.provider, profile.subject],
    );
    if (known) return { user: known, created: false, linked: false };

    const email = profile.email?.trim().toLowerCase() ?? '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      fail('validation', 'The sign-in provider did not share an email address, which Ducat needs for your account.');
    }
    const attach = (userId: string) =>
      tx.query(`insert into user_identities (user_id, provider, subject, email) values ($1, $2, $3, $4)`, [
        userId,
        profile.provider,
        profile.subject,
        email,
      ]);

    const [found] = await tx.query<User & { verified: boolean }>(
      `select id, email, name, email_verified_at is not null as verified from users where lower(email) = $1`,
      [email],
    );
    if (found) {
      if (!profile.emailVerified) {
        fail('conflict', 'An account with this email already exists. Sign in with your email and password instead.');
      }
      const existing: User = { id: found.id, email: found.email, name: found.name };
      // The account's owner already showed they receive mail there: the provider is one more way in, and
      // nothing they set up is touched. A security key, if they have one, is still asked for.
      if (found.verified) {
        await attach(existing.id);
        return { user: existing, created: false, linked: true };
      }
      // An account behind a security key is not handed over on the provider's word: whoever holds the key
      // has proved more than an email address. They sign in with the key as before.
      const [keyed] = await tx.query(`select 1 from webauthn_credentials where user_id = $1 and kind = 'security_key' limit 1`, [
        existing.id,
      ]);
      if (keyed) fail('conflict', 'An account with this email already exists. Sign in with your email, password and security key instead.');
      await attach(existing.id);
      // Everything whoever set the password could have left behind goes with it: a passkey, authenticator apps,
      // recovery codes, API keys and agent grants would otherwise still open or lock out the account once its real owner is in it.
      await tx.query(`update users set password_hash = null, email_verified_at = now() where id = $1`, [existing.id]);
      await tx.query(`delete from webauthn_credentials where user_id = $1`, [existing.id]);
      await tx.query(`delete from totp_authenticators where user_id = $1`, [existing.id]);
      await tx.query(`delete from recovery_codes where user_id = $1`, [existing.id]);
      await tx.query(`update access_tokens set revoked_at = now() where user_id = $1 and revoked_at is null`, [existing.id]);
      await tx.query(`update messaging_links set status = 'revoked' where user_id = $1 and status <> 'revoked'`, [existing.id]);
      return { user: existing, created: false, linked: true };
    }

    const name = profile.name?.trim() || email.split('@')[0]!;
    const [user] = await tx.query<User>(
      `insert into users (email, name, email_verified_at) values ($1, $2, case when $3 then now() end) returning id, email, name`,
      [email, name.slice(0, 120), profile.emailVerified],
    );
    await attach(user!.id);
    return { user: user!, created: true, linked: false };
  });
}

/** The ways a user can sign in, for the account screen. */
export async function listIdentities(db: Db, userId: string): Promise<{ provider: IdentityProvider; email: string | null }[]> {
  return db.query(`select provider, email from user_identities where user_id = $1 order by created_at`, [userId]);
}

/**
 * A finished browser sign-in is handed to the phone app as a short-lived,
 * single-use code. The app proves it started the sign-in by presenting the
 * secret whose hash (the challenge) it sent at the start.
 */
export async function createHandoff(db: Db, userId: string, challenge: string): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  await db.query(`delete from auth_handoffs where expires_at < now()`);
  await db.query(`insert into auth_handoffs (code_hash, user_id, challenge, expires_at) values ($1, $2, $3, now() + interval '2 minutes')`, [
    sha256(code),
    userId,
    challenge,
  ]);
  return code;
}

export async function redeemHandoff(db: Db, code: string, verifier: string): Promise<User> {
  // deleting is what makes the code single-use, whether or not the secret matches
  const [row] = await db.query<{ user_id: string; challenge: string; live: boolean }>(
    `delete from auth_handoffs where code_hash = $1 returning user_id, challenge, expires_at > now() as live`,
    [sha256(code)],
  );
  const expected = Buffer.from(row?.challenge ?? '', 'utf8');
  const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'), 'utf8');
  if (!row || !row.live || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    fail('unauthorized', 'That sign-in has expired. Start again.');
  }
  const [user] = await db.query<User>(`select id, email, name from users where id = $1`, [row!.user_id]);
  if (!user) fail('unauthorized', 'That sign-in has expired. Start again.');
  return user!;
}

export type TokenKind = 'session' | 'api_token' | 'oauth_access' | 'oauth_refresh';

const PREFIX: Record<TokenKind, string> = {
  session: 'fls_',
  api_token: 'flk_',
  oauth_access: 'fla_',
  oauth_refresh: 'flr_',
};

export interface IssuedToken {
  id: string;
  /** Shown once; only its hash is stored. */
  token: string;
  expiresAt: string | null;
}

export async function issueToken(
  db: Db,
  input: {
    userId: string;
    kind: TokenKind;
    companyId?: string | null;
    scopes?: Scope[];
    name?: string | null;
    clientId?: string | null;
    clientName?: string | null;
    ttlSeconds?: number | null;
  },
): Promise<IssuedToken> {
  const token = PREFIX[input.kind] + randomBytes(32).toString('base64url');
  const expiresAt = input.ttlSeconds ? new Date(Date.now() + input.ttlSeconds * 1000) : null;
  const [row] = await db.query<{ id: string }>(
    `insert into access_tokens (user_id, kind, token_hash, name, company_id, scopes, client_id, client_name, expires_at)
     values ($1, $2, $3, $4, $5, $6::text[], $7, $8, $9) returning id`,
    [
      input.userId,
      input.kind,
      sha256(token),
      input.name ?? null,
      input.companyId ?? null,
      input.scopes ?? [],
      input.clientId ?? null,
      input.clientName ?? null,
      expiresAt,
    ],
  );
  return { id: row!.id, token, expiresAt: expiresAt?.toISOString() ?? null };
}

export interface ResolvedToken {
  tokenId: string;
  kind: TokenKind;
  user: User;
  /** Set for API and OAuth tokens, which are bound to one company. */
  companyId: string | null;
  scopes: Scope[];
  name: string | null;
  clientId: string | null;
  clientName: string | null;
  /** When the token was issued: for a session, when the person signed in. */
  issuedAt: Date;
  /** When the person last proved it was them: signing in, or their password again since (confirmSession). */
  confirmedAt: Date;
  /** One of Ducat's own staff, who may look at the books of companies that allow customer service to. */
  superuser: boolean;
  /**
   * The user's role in the company asked about with resolveToken's companyId, read in the same query so a
   * company request costs one round trip, not two. Null when they are not a member.
   */
  membership?: { companyId: string; role: Role | null };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** last_used_at is shown to the day; writing it on every request cost a pool connection each time. */
const LAST_USED_EVERY_MS = 5 * 60 * 1000;

export async function resolveToken(db: Db, token: string, opts: { companyId?: string } = {}): Promise<ResolvedToken | null> {
  if (!token) return null;
  const companyId = opts.companyId && UUID.test(opts.companyId) ? opts.companyId : null;
  const [row] = await db.query<Record<string, any>>(
    `select t.*, u.email, u.name as user_name, u.is_superuser, m.role as member_role
       from access_tokens t join users u on u.id = t.user_id
       left join memberships m on m.user_id = t.user_id and m.company_id = $2::uuid
      where t.token_hash = $1 and t.revoked_at is null
        and (t.expires_at is null or t.expires_at > now())`,
    [sha256(token), companyId],
  );
  if (!row) return null;
  const lastUsed = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (Date.now() - lastUsed > LAST_USED_EVERY_MS) {
    // best effort; never blocks the request
    db.query(`update access_tokens set last_used_at = now() where id = $1`, [row.id]).catch(() => {});
  }
  return {
    ...(companyId ? { membership: { companyId, role: (row.member_role as Role | null) ?? null } } : {}),
    tokenId: row.id,
    kind: row.kind,
    user: { id: row.user_id, email: row.email, name: row.user_name },
    companyId: row.company_id,
    scopes: row.scopes ?? [],
    name: row.name,
    clientId: row.client_id,
    clientName: row.client_name,
    issuedAt: new Date(row.created_at),
    confirmedAt: new Date(row.confirmed_at ?? row.created_at),
    superuser: row.is_superuser === true,
  };
}

/**
 * The person behind a session types their password again, so it counts as just signed in for changing how they
 * sign in. A wrong password is a validation error, not a 401: the session itself is still good.
 */
export async function confirmSession(db: Db, userId: string, tokenId: string, password: string): Promise<void> {
  const [row] = await db.query<{ password_hash: string | null }>(`select password_hash from users where id = $1`, [userId]);
  const right = row?.password_hash ? await verifyPassword(password, row.password_hash).catch(() => false) : false;
  if (!right) fail('validation', 'That password is not right.');
  await db.query(`update access_tokens set confirmed_at = now() where id = $1 and user_id = $2 and kind = 'session'`, [tokenId, userId]);
}

export async function revokeToken(db: Db, userId: string, tokenId: string): Promise<void> {
  await db.query(`update access_tokens set revoked_at = now() where id = $1 and user_id = $2`, [tokenId, userId]);
}

export async function revokeTokenValue(db: Db, token: string): Promise<void> {
  await db.query(`update access_tokens set revoked_at = now() where token_hash = $1`, [sha256(token)]);
}

export async function listApiTokens(
  db: Db,
  userId: string,
  companyId: string,
): Promise<{ id: string; kind: string; name: string | null; scopes: string[]; clientName: string | null; lastUsedAt: string | null; createdAt: string }[]> {
  const rows = await db.query<Record<string, any>>(
    `select id, kind, name, scopes, client_name, last_used_at, created_at
       from access_tokens
      where user_id = $1 and company_id = $2 and kind in ('api_token', 'oauth_access')
        and revoked_at is null and (expires_at is null or expires_at > now())
      order by created_at desc`,
    [userId, companyId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    scopes: r.scopes ?? [],
    clientName: r.client_name,
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * A new company starts on auto_all, "Ducat handles everything": transactions go into the books with the best
 * category there is and the owner corrects what is wrong. The owner can choose otherwise while setting up or
 * in Settings. (The column's own default, review_all, is only what a row made some other way would get.)
 */
export const STARTING_POLICY = 'auto_all';

/**
 * A company's website as it is kept: https unless http was typed, the host in lower case, no path.
 * "Awaken.tax/pricing" becomes "https://awaken.tax". Anything that is not a web address is refused.
 */
export function normalizeWebsite(input: string): string {
  const typed = input.trim();
  let url: URL | null = null;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    url = null;
  }
  const host = url?.hostname ?? '';
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) {
    fail('validation', 'Enter a website like acme.com.');
  }
  return `${url.protocol}//${url.host.toLowerCase()}`;
}

/** Set or clear a company's website. The icon belonged to the old one, so it goes. */
export async function setCompanyWebsite(db: Db, companyId: string, website: string | null): Promise<void> {
  await db.query(`update companies set settings = (settings - 'website' - 'icon') || $2::jsonb where id = $1`, [
    companyId,
    JSON.stringify(website ? { website } : {}),
  ]);
}

/** The longest description of a business that is kept. */
export const ABOUT_MAX = 1500;

/** What the company does, in a few sentences: read off its website, or written by its owner. */
export interface CompanyAbout {
  text: string;
  /** 'website' when Ducat wrote it from the company's site, 'owner' once a person has written or changed it. */
  source: 'website' | 'owner';
  /** When it was written, as an ISO timestamp. */
  at: string;
}

/**
 * Keep what was learned about a company from its website. Reading a site takes a while, so it is only
 * kept if the website is still the same, and it never replaces what an owner wrote themselves unless
 * they asked for the site to be read again (`replaceOwners`).
 */
export async function setCompanyAboutFromWebsite(db: Db, companyId: string, website: string, text: string, replaceOwners = false): Promise<boolean> {
  const about: CompanyAbout = { text: text.trim().slice(0, ABOUT_MAX), source: 'website', at: new Date().toISOString() };
  if (!about.text) return false;
  const rows = await db.query(
    `update companies set settings = settings || jsonb_build_object('about', $3::jsonb)
      where id = $1 and settings->>'website' = $2 and ($4 or coalesce(settings->'about'->>'source', 'website') <> 'owner')
      returning id`,
    [companyId, website, JSON.stringify(about), replaceOwners],
  );
  return rows.length > 0;
}

/** An owner writes, corrects or clears the description of their business. */
export async function setCompanyAbout(ctx: Ctx, text: string | null): Promise<void> {
  if (ctx.actor.kind !== 'user' || ctx.role !== 'owner') fail('forbidden', 'Only an owner can change company settings.');
  const trimmed = text?.trim() ?? '';
  if (trimmed.length > ABOUT_MAX) fail('validation', `Keep the description under ${ABOUT_MAX} characters.`);
  if (!trimmed) {
    await ctx.db.query(`update companies set settings = settings - 'about' where id = $1`, [ctx.companyId]);
    return;
  }
  const about: CompanyAbout = { text: trimmed, source: 'owner', at: new Date().toISOString() };
  await ctx.db.query(`update companies set settings = settings || jsonb_build_object('about', $2::jsonb) where id = $1`, [ctx.companyId, JSON.stringify(about)]);
}

/**
 * Keep the icon found on a company's website: an image as a data URL, already checked by whoever
 * fetched it. Finding one can take a while, so it is only kept if the website is still the same.
 */
export async function setCompanyIcon(db: Db, companyId: string, website: string, icon: string): Promise<void> {
  await db.query(`update companies set settings = settings || jsonb_build_object('icon', $3::text) where id = $1 and settings->>'website' = $2`, [
    companyId,
    website,
    icon,
  ]);
}

export async function createCompany(
  db: Db,
  userId: string,
  input: { name: string; website?: string | null; postingPolicy?: 'review_all' | 'auto_confident' | 'auto_all' },
): Promise<CompanySummary> {
  if (!input.name?.trim()) fail('validation', 'Give the company a name.');
  const website = input.website?.trim() ? normalizeWebsite(input.website) : null;
  return db.tx(async (tx) => {
    const [company] = await tx.query<Record<string, any>>(
      `insert into companies (name, posting_policy, settings) values ($1, $2, $3::jsonb) returning *`,
      [input.name.trim(), input.postingPolicy ?? STARTING_POLICY, JSON.stringify(website ? { website } : {})],
    );
    await tx.query(`insert into memberships (user_id, company_id, role) values ($1, $2, 'owner')`, [
      userId,
      company!.id,
    ]);
    await seedChart(tx, company!.id);
    return {
      id: company!.id,
      name: company!.name,
      role: 'owner' as Role,
      baseCurrency: company!.base_currency,
      postingPolicy: company!.posting_policy,
      website,
      icon: null,
    };
  });
}

export async function listCompanies(db: Db, userId: string): Promise<CompanySummary[]> {
  const rows = await db.query<Record<string, any>>(
    `select c.id, c.name, c.base_currency, c.posting_policy, m.role,
            c.settings->>'website' as website, c.settings->>'icon' as icon
       from memberships m join companies c on c.id = m.company_id
      where m.user_id = $1 order by c.created_at`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    baseCurrency: r.base_currency,
    postingPolicy: r.posting_policy,
    website: r.website ?? null,
    icon: r.icon ?? null,
  }));
}

export async function membership(db: Db, userId: string, companyId: string): Promise<Role | null> {
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) return null;
  const [row] = await db.query<{ role: Role }>(
    `select role from memberships where user_id = $1 and company_id = $2`,
    [userId, companyId],
  );
  return row?.role ?? null;
}

/**
 * Whether customer service may look at a company's books right now: the person is a super user and the
 * company's owner has left the setting on. Read from the database each time, so turning the setting off, or
 * taking someone's super user status away, takes effect on the next request.
 */
export async function supportAccess(db: Db, userId: string, companyId: string): Promise<boolean> {
  if (!UUID.test(companyId)) return false;
  const [row] = await db.query(
    `select 1 from users u, companies c where u.id = $1 and u.is_superuser and c.id = $2 and c.support_access`,
    [userId, companyId],
  );
  return Boolean(row);
}

/**
 * Build the context for a request. A browser or mobile session acts with the
 * user's full role. An API or OAuth token is an agent acting for that user,
 * narrowed to the token's company and scopes.
 *
 * With `support`, a signed-in super user who is not a member is let in to read, and only to read, when the
 * company allows customer service to see its books. Without that setting a super user is anyone else: the
 * company is not found.
 */
export async function ctxFromToken(
  db: Db,
  resolved: ResolvedToken,
  companyId: string,
  channel: Channel,
  opts: { support?: boolean } = {},
): Promise<Ctx> {
  if (resolved.companyId && resolved.companyId !== companyId) {
    fail('forbidden', 'This token is for a different company.');
  }
  const isSession = resolved.kind === 'session';
  const role =
    resolved.membership?.companyId === companyId ? resolved.membership.role : await membership(db, resolved.user.id, companyId);
  if (!role) {
    if (opts.support && isSession && resolved.superuser && (await supportAccess(db, resolved.user.id, companyId))) {
      return {
        db,
        companyId,
        actor: { kind: 'user', id: resolved.user.id, label: `${resolved.user.name} (Ducat support)`, channel },
        userId: resolved.user.id,
        role: 'viewer',
        scopes: new Set<Scope>(['ledger:read']),
        support: true,
      };
    }
    fail('not_found', 'Company not found.');
  }
  const actor: Actor = isSession
    ? { kind: 'user', id: resolved.user.id, label: resolved.user.name, channel }
    : {
        kind: 'agent',
        id: resolved.tokenId,
        label: `${resolved.clientName ?? resolved.name ?? 'API client'} (for ${resolved.user.name})`,
        channel,
      };
  return {
    db,
    companyId,
    actor,
    userId: resolved.user.id,
    role: role!,
    scopes: new Set(isSession ? ALL_SCOPES : tokenScopes(resolved.scopes, role!)),
  };
}

/**
 * A key's scopes as far as its holder's role still reaches: one granted ledger:post by an owner who has since
 * become an accountant posts no more, and a viewer's key only reads.
 */
export function tokenScopes(granted: readonly Scope[], role: Role): Scope[] {
  return granted.filter((s) => (s !== 'ledger:post' || role === 'owner') && (s === 'ledger:read' || role !== 'viewer'));
}

export interface CompanySettings {
  /** Cash below this (minor units) raises a low-balance alert. */
  lowBalance?: number;
  /** Largest proposal (minor units) that may be approved by replying to a text. */
  messageApprovalLimit?: number;
}

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export async function getCompany(ctx: Ctx): Promise<{
  id: string;
  name: string;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  reportingBasis: string;
  postingPolicy: string;
  website: string | null;
  /** The icon found on the company's website, as a data URL. */
  icon: string | null;
  /** What the company does, for the categorizer and the assistant; null until it is known. */
  about: CompanyAbout | null;
  /** IANA time zone for rendering times across web, mobile, messages, and scheduled jobs; null when unset. */
  timeZone: string | null;
  settings: CompanySettings;
  /** The books are final through this date (the end of the last closed month); null when nothing is closed. */
  closedThrough: string | null;
  /** Whether Ducat's customer service may look at these books. Off, nobody outside the company can, staff included. */
  supportAccess: boolean;
}> {
  const [r] = await ctx.db.query<Record<string, any>>(
    `select c.*, (select max(p.end_date)::text from periods p where p.company_id = c.id and p.status = 'locked') as closed_through
       from companies c where c.id = $1`,
    [ctx.companyId],
  );
  if (!r) fail('not_found', 'Company not found.');
  // the website, its icon and what was learned from it are kept with the settings, and handed out beside them
  // invitations live there too, and are never handed out with the settings
  const { website = null, icon = null, about = null, timeZone = null, invites: _invites, ...settings } = (r!.settings ?? {}) as CompanySettings & {
    website?: string;
    icon?: string;
    about?: CompanyAbout;
    timeZone?: string | null;
    invites?: unknown;
  };
  return {
    id: r!.id,
    name: r!.name,
    baseCurrency: r!.base_currency,
    fiscalYearStartMonth: r!.fiscal_year_start_month,
    reportingBasis: r!.reporting_basis,
    postingPolicy: r!.posting_policy,
    website,
    icon,
    about: about && typeof about.text === 'string' && about.text.trim() ? about : null,
    timeZone: typeof timeZone === 'string' && isValidTimeZone(timeZone) ? timeZone : null,
    settings,
    closedThrough: r!.closed_through ?? null,
    supportAccess: r!.support_access === true,
  };
}

export async function updateCompany(
  ctx: Ctx,
  patch: { name?: string; postingPolicy?: string; fiscalYearStartMonth?: number; timeZone?: string | null; settings?: CompanySettings; supportAccess?: boolean },
): Promise<void> {
  if (ctx.actor.kind !== 'user' || ctx.role !== 'owner') fail('forbidden', 'Only an owner can change company settings.');
  if (patch.postingPolicy && !['review_all', 'auto_confident', 'auto_all'].includes(patch.postingPolicy)) {
    fail('validation', 'Unknown posting policy.');
  }
  const tz = patch.timeZone === undefined ? undefined : patch.timeZone?.trim() || null;
  if (tz !== undefined && tz !== null && !isValidTimeZone(tz)) {
    fail('validation', 'Unknown time zone.');
  }
  await ctx.db.tx(async (db) => {
    const [before] = await db.query<{ support_access: boolean }>(`select support_access from companies where id = $1 for update`, [ctx.companyId]);
    const mergedSettings: Record<string, unknown> = { ...(patch.settings ?? {}) };
    if (typeof tz === 'string') mergedSettings.timeZone = tz;
    await db.query(
      `update companies
          set name = coalesce($2, name),
              posting_policy = coalesce($3, posting_policy),
              fiscal_year_start_month = coalesce($4, fiscal_year_start_month),
              settings = (case when $7::boolean then settings - 'timeZone' else settings end) || coalesce($5::jsonb, '{}'::jsonb),
              support_access = coalesce($6, support_access)
        where id = $1`,
      [
        ctx.companyId,
        patch.name?.trim() || null,
        patch.postingPolicy ?? null,
        patch.fiscalYearStartMonth ?? null,
        Object.keys(mergedSettings).length ? JSON.stringify(mergedSettings) : null,
        patch.supportAccess ?? null,
        tz === null,
      ],
    );
    if (patch.supportAccess !== undefined && before && before.support_access !== patch.supportAccess) {
      await audit(ctx, patch.supportAccess ? 'support.access_allowed' : 'support.access_removed', 'company', ctx.companyId, undefined, db);
    }
  });
}

/** A company customer service may open, as a super user finds it. */
export interface SupportCompany {
  id: string;
  name: string;
  website: string | null;
  icon: string | null;
  /** Its owners' addresses, to tell one "Acme" from another. */
  owners: string[];
  /** What it pays for: a company on 'verified' has its books reviewed by a person before they are closed. */
  plan: Plan;
}

/**
 * The companies a super user may open: only those whose owners allow customer service to see their books, so
 * the rest are not so much as named. Searched by company name or by a member's exact email address.
 */
export async function listSupportCompanies(db: Db, userId: string, search?: string): Promise<SupportCompany[]> {
  const q = search?.trim().toLowerCase() || null;
  const rows = await db.query<Record<string, any>>(
    `select c.id, c.name, c.plan, c.settings->>'website' as website, c.settings->>'icon' as icon,
            coalesce((select array_agg(u.email order by m.created_at)
                        from memberships m join users u on u.id = m.user_id
                       where m.company_id = c.id and m.role = 'owner'), '{}') as owners
       from companies c
      where c.support_access
        and exists (select 1 from users s where s.id = $1 and s.is_superuser)
        and ($2::text is null
             or position($2::text in lower(c.name)) > 0
             or exists (select 1 from memberships m join users u on u.id = m.user_id
                         where m.company_id = c.id and lower(u.email) = $2::text))
      order by c.name, c.created_at
      limit 50`,
    [userId, q],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, website: r.website ?? null, icon: r.icon ?? null, owners: r.owners ?? [], plan: r.plan }));
}

export async function isSuperuser(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.query(`select 1 from users where id = $1 and is_superuser`, [userId]);
  return Boolean(row);
}

/**
 * Make someone a super user, or stop them being one. Never reachable from the API: it is run by hand, by
 * someone with the database (pnpm superuser). Returns false when no account has that address.
 */
export async function setSuperuser(db: Db, email: string, on: boolean): Promise<boolean> {
  const rows = await db.query(`update users set is_superuser = $2 where lower(email) = $1 returning id`, [email.trim().toLowerCase(), on]);
  return rows.length > 0;
}
