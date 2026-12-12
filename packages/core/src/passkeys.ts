import { randomBytes, randomInt } from 'node:crypto';
import { sha256 } from './auth';
import { fail } from './ctx';
import type { Db } from './db';

/**
 * Passkeys and security keys.
 *
 * Both are WebAuthn credentials: a key pair made on the person's device or
 * hardware key, of which Ducat holds only the public half. A passkey proves
 * who its owner is on its own (the device asks for a fingerprint, face or
 * PIN), so it signs them in directly. A security key is a second step: once an
 * account has one, every other way of signing in also asks for a key.
 *
 * This module stores them. Checking a key's signature is the server's job.
 */
export type CredentialKind = 'passkey' | 'security_key';

export interface StoredCredential {
  id: string;
  userId: string;
  kind: CredentialKind;
  /** The authenticator's id for the credential, base64url. */
  credentialId: string;
  /** COSE public key, base64url. */
  publicKey: string;
  signCount: number;
  transports: string[];
  /** Synced by the person's password manager or platform, so it survives a lost device. */
  backedUp: boolean;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const COLUMNS = `id, user_id as "userId", kind, credential_id as "credentialId", public_key as "publicKey",
  sign_count::float8 as "signCount", transports, backed_up as "backedUp", name, created_at as "createdAt", last_used_at as "lastUsedAt"`;

export function listCredentials(db: Db, userId: string): Promise<StoredCredential[]> {
  return db.query<StoredCredential>(`select ${COLUMNS} from webauthn_credentials where user_id = $1 order by created_at`, [userId]);
}

export async function findCredential(db: Db, credentialId: string): Promise<StoredCredential | null> {
  const [row] = await db.query<StoredCredential>(`select ${COLUMNS} from webauthn_credentials where credential_id = $1`, [credentialId]);
  return row ?? null;
}

const MAX_CREDENTIALS = 20;

export async function addCredential(
  db: Db,
  userId: string,
  input: { kind: CredentialKind; credentialId: string; publicKey: string; signCount: number; transports: string[]; backedUp: boolean; aaguid: string | null; name: string },
): Promise<StoredCredential> {
  const name = input.name.trim().slice(0, 60);
  if (!name) fail('validation', 'Give the key a name.');
  return db.tx(async (tx) => {
    const [{ n } = { n: 0 }] = await tx.query<{ n: number }>(`select count(*)::int as n from webauthn_credentials where user_id = $1`, [userId]);
    if (n >= MAX_CREDENTIALS) fail('conflict', `An account can hold ${MAX_CREDENTIALS} keys. Remove one you no longer use first.`);
    if (await findCredential(tx, input.credentialId)) fail('conflict', 'That key is already registered.');
    const [row] = await tx.query<StoredCredential>(
      `insert into webauthn_credentials (user_id, kind, credential_id, public_key, sign_count, transports, backed_up, aaguid, name)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9) returning ${COLUMNS}`,
      [userId, input.kind, input.credentialId, input.publicKey, input.signCount, JSON.stringify(input.transports), input.backedUp, input.aaguid, name],
    );
    return row!;
  });
}

export async function renameCredential(db: Db, userId: string, id: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 60);
  if (!clean) fail('validation', 'Give the key a name.');
  const rows = await db.query(`update webauthn_credentials set name = $3 where id = $1 and user_id = $2 returning id`, [id, userId, clean]);
  if (!rows.length) fail('not_found', 'That key is not on your account.');
}

/** Record a successful use. A counter that went up is stored; one that did not is left for the caller to judge. */
export async function touchCredential(db: Db, id: string, signCount: number): Promise<void> {
  await db.query(`update webauthn_credentials set last_used_at = now(), sign_count = greatest(sign_count, $2) where id = $1`, [id, signCount]);
}

/**
 * Remove a key. The last passkey of an account that has no password and no
 * linked Google or Apple identity stays, because nothing else opens that
 * account. Removing the last security key, when there is no authenticator app
 * either, ends the second step, and with it the recovery codes.
 */
export async function removeCredential(db: Db, userId: string, id: string): Promise<{ secondStepEnded: boolean }> {
  return db.tx(async (tx) => {
    const all = await listCredentials(tx, userId);
    const target = all.find((c) => c.id === id);
    if (!target) fail('not_found', 'That key is not on your account.');
    const passkeysLeft = all.filter((c) => c.kind === 'passkey' && c.id !== id).length;
    if (target!.kind === 'passkey' && passkeysLeft === 0) {
      const [other] = await tx.query(
        `select 1 from users u where u.id = $1 and (u.password_hash is not null or exists (select 1 from user_identities i where i.user_id = u.id))`,
        [userId],
      );
      if (!other) fail('conflict', 'This passkey is the only way into your account. Add another passkey before removing it.');
    }
    await tx.query(`delete from webauthn_credentials where id = $1 and user_id = $2`, [id, userId]);
    const secondStepEnded =
      target!.kind === 'security_key' &&
      !all.some((c) => c.kind === 'security_key' && c.id !== id) &&
      !(await tx.query(`select 1 from totp_authenticators where user_id = $1 limit 1`, [userId])).length;
    if (secondStepEnded) await tx.query(`delete from recovery_codes where user_id = $1`, [userId]);
    return { secondStepEnded };
  });
}

/** An account with a security key or an authenticator app is asked for one after its password, or after Google or Apple. */
export async function needsSecondStep(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.query(
    `select 1 from webauthn_credentials where user_id = $1 and kind = 'security_key'
     union all select 1 from totp_authenticators where user_id = $1 limit 1`,
    [userId],
  );
  return Boolean(row);
}

// ------------------------------------------------------------------ a sign-in or registration under way

export type StepPurpose = 'passkey_login' | 'second_step' | 'register_passkey' | 'register_security_key' | 'register_totp';

/** What a step remembers besides its challenge. All of it is set by the server. */
export interface StepData {
  /** Where the web app goes once signed in. */
  next?: string;
  /** The phone app's link to return to, with the challenge its handoff code is bound to. */
  redirect?: string;
  handoff?: string;
  /** A Google or Apple identity was joined to the account during this sign-in. */
  linked?: string;
  /** How the first step was passed, for the session's name. */
  via?: string;
  /** An authenticator app being set up: its secret, encrypted, until its first code is right. */
  secret?: string;
}

export interface AuthStep {
  purpose: StepPurpose;
  userId: string | null;
  challenge: string | null;
  data: StepData;
  attempts: number;
}

const EXPIRED = 'That took too long, or was already used. Start again.';
/** Answers a step will check before it has to be started again. A person retrying a key needs a few; guessing recovery codes needs many. */
const MAX_ATTEMPTS = 6;

export async function createStep(
  db: Db,
  input: { purpose: StepPurpose; userId?: string | null; data?: StepData; ttlSeconds?: number },
): Promise<string> {
  const ticket = randomBytes(32).toString('base64url');
  await db.query(`delete from auth_steps where expires_at < now()`);
  await db.query(
    `insert into auth_steps (ticket_hash, purpose, user_id, data, expires_at) values ($1, $2, $3, $4::jsonb, now() + make_interval(secs => $5))`,
    [sha256(ticket), input.purpose, input.userId ?? null, JSON.stringify(input.data ?? {}), input.ttlSeconds ?? 300],
  );
  return ticket;
}

const STEP_COLUMNS = `purpose, user_id as "userId", challenge, data, attempts`;

function checked(row: AuthStep | undefined, purposes: StepPurpose[]): AuthStep {
  if (!row || !purposes.includes(row.purpose)) fail('unauthorized', EXPIRED);
  return row!;
}

export async function readStep(db: Db, ticket: string, purposes: StepPurpose[]): Promise<AuthStep> {
  const [row] = await db.query<AuthStep>(`select ${STEP_COLUMNS} from auth_steps where ticket_hash = $1 and expires_at > now()`, [sha256(ticket)]);
  return checked(row, purposes);
}

/** Give the step the challenge its key must sign. A new one replaces the last. */
export async function setStepChallenge(db: Db, ticket: string, challenge: string): Promise<void> {
  await db.query(`update auth_steps set challenge = $2 where ticket_hash = $1`, [sha256(ticket), challenge]);
}

/** Add to the step's data, for the phone app's return address. */
export async function mergeStepData(db: Db, ticket: string, data: StepData): Promise<void> {
  await db.query(`update auth_steps set data = data || $2::jsonb where ticket_hash = $1`, [sha256(ticket), JSON.stringify(data)]);
}

/**
 * Take the step in order to check an answer against it. The challenge comes
 * back and is cleared in the same statement, so an answer can be tried against
 * it once, and each call counts as an attempt: past the limit the step is gone.
 */
export async function attemptStep(db: Db, ticket: string, purposes: StepPurpose[]): Promise<AuthStep> {
  const hash = sha256(ticket);
  const [row] = await db.query<AuthStep>(
    `with old as (select ticket_hash, challenge from auth_steps where ticket_hash = $1 and expires_at > now() for update)
     update auth_steps s set challenge = null, attempts = s.attempts + 1 from old where s.ticket_hash = old.ticket_hash
     returning s.purpose, s.user_id as "userId", old.challenge, s.data, s.attempts`,
    [hash],
  );
  const step = checked(row, purposes);
  if (step.attempts > MAX_ATTEMPTS) {
    await db.query(`delete from auth_steps where ticket_hash = $1`, [hash]);
    fail('unauthorized', 'Too many tries. Start signing in again.');
  }
  return step;
}

export async function finishStep(db: Db, ticket: string): Promise<void> {
  await db.query(`delete from auth_steps where ticket_hash = $1`, [sha256(ticket)]);
}

// ------------------------------------------------------------------ recovery codes

/** No 0, 1, I, L or O, which people misread. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RECOVERY_CODES = 10;

const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Make a fresh set, replacing any before it. They are shown once; only their hashes are kept. */
export async function generateRecoveryCodes(db: Db, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
  });
  await db.tx(async (tx) => {
    await tx.query(`delete from recovery_codes where user_id = $1`, [userId]);
    for (const code of codes) {
      await tx.query(`insert into recovery_codes (user_id, code_hash) values ($1, $2)`, [userId, sha256(normalizeCode(code))]);
    }
  });
  return codes;
}

export async function countRecoveryCodes(db: Db, userId: string): Promise<number> {
  const [{ n } = { n: 0 }] = await db.query<{ n: number }>(`select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null`, [userId]);
  return n;
}

/** Spend a code. True once per code. */
export async function useRecoveryCode(db: Db, userId: string, code: string): Promise<boolean> {
  const rows = await db.query(
    `update recovery_codes set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null returning id`,
    [userId, sha256(normalizeCode(code))],
  );
  return rows.length > 0;
}

/** How the account can be opened, for the account screen. */
export async function signInMethods(db: Db, userId: string): Promise<{ hasPassword: boolean; providers: string[] }> {
  const [user] = await db.query<{ has: boolean }>(`select password_hash is not null as has from users where id = $1`, [userId]);
  const identities = await db.query<{ provider: string }>(`select distinct provider from user_identities where user_id = $1 order by provider`, [userId]);
  return { hasPassword: Boolean(user?.has), providers: identities.map((i) => i.provider) };
}

export async function userById(db: Db, id: string): Promise<{ id: string; email: string; name: string } | null> {
  const [user] = await db.query<{ id: string; email: string; name: string }>(`select id, email, name from users where id = $1`, [id]);
  return user ?? null;
}
