import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { decryptCredentials, encryptCredentials } from './connections';
import { fail } from './ctx';
import type { Db } from './db';

/**
 * Authenticator apps: the six-digit codes of RFC 6238 (TOTP), as Google
 * Authenticator, 1Password, Authy and the rest make them.
 *
 * Like a security key, an authenticator app is a second step: once an account
 * has one, signing in with a password, Google or Apple also asks for a code.
 * The shared secret is the one thing that makes the codes, so it is kept
 * encrypted and never shown again after it is set up. Each code is taken once:
 * the time step it belongs to is remembered, and only a later one passes.
 */

const PERIOD = 30;
const DIGITS = 6;
/** One step either side, for a phone clock a little off and a code typed as it rolls over. */
const DRIFT = 1;
const MAX_AUTHENTICATORS = 10;

// ------------------------------------------------------------------ the arithmetic

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Not base32.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 160 bits, the size RFC 4226 recommends for SHA-1, as base32 for the app. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

/** The time step a moment falls in. */
export const totpCounter = (at: number = Date.now()): number => Math.floor(at / 1000 / PERIOD);

/** The code for one time step (RFC 4226's HOTP with the step as its counter). */
export function totpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = mac[mac.length - 1]! & 15;
  const number = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The time step a code belongs to, near now, or null when it matches none. */
export function matchTotp(secret: string, code: string, at: number = Date.now()): number | null {
  const typed = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(typed)) return null;
  const typedBuf = Buffer.from(typed, 'utf8');
  const now = totpCounter(at);
  for (let step = now - DRIFT; step <= now + DRIFT; step++) {
    if (timingSafeEqual(Buffer.from(totpCode(secret, step), 'utf8'), typedBuf)) return step;
  }
  return null;
}

/** The link an authenticator app reads from the QR code. */
export function totpUri(secret: string, account: string, issuer = 'Ducat'): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const query = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(PERIOD) });
  return `otpauth://totp/${label}?${query}`;
}

/** The secret as it is kept while setup is under way, and once it is saved. */
export const sealTotpSecret = (secret: string): string => encryptCredentials({ secret });
export const openTotpSecret = (sealed: string): string => decryptCredentials(sealed).secret ?? '';

// ------------------------------------------------------------------ an account's authenticators

export interface Authenticator {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const COLUMNS = `id, name, created_at as "createdAt", last_used_at as "lastUsedAt"`;

export function listAuthenticators(db: Db, userId: string): Promise<Authenticator[]> {
  return db.query<Authenticator>(`select ${COLUMNS} from totp_authenticators where user_id = $1 order by created_at`, [userId]);
}

/** Save an app whose first code was right. That code's time step is spent, so it cannot be used to sign in as well. */
export async function addAuthenticator(db: Db, userId: string, input: { name: string; secret: string; counter: number }): Promise<Authenticator> {
  const name = input.name.trim().slice(0, 60);
  if (!name) fail('validation', 'Give the app a name.');
  return db.tx(async (tx) => {
    const [{ n } = { n: 0 }] = await tx.query<{ n: number }>(`select count(*)::int as n from totp_authenticators where user_id = $1`, [userId]);
    if (n >= MAX_AUTHENTICATORS) fail('conflict', `An account can hold ${MAX_AUTHENTICATORS} authenticator apps. Remove one you no longer use first.`);
    const [row] = await tx.query<Authenticator>(
      `insert into totp_authenticators (user_id, name, secret, last_counter) values ($1, $2, $3, $4) returning ${COLUMNS}`,
      [userId, name, sealTotpSecret(input.secret), input.counter],
    );
    return row!;
  });
}

export async function renameAuthenticator(db: Db, userId: string, id: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 60);
  if (!clean) fail('validation', 'Give the app a name.');
  const rows = await db.query(`update totp_authenticators set name = $3 where id = $1 and user_id = $2 returning id`, [id, userId, clean]);
  if (!rows.length) fail('not_found', 'That authenticator app is not on your account.');
}

/**
 * Remove an app. When it was the last way to answer the second step (no other app and no security key), the
 * second step ends, and the recovery codes that stood in for it go with it.
 */
export async function removeAuthenticator(db: Db, userId: string, id: string): Promise<{ secondStepEnded: boolean }> {
  return db.tx(async (tx) => {
    const rows = await tx.query(`delete from totp_authenticators where id = $1 and user_id = $2 returning id`, [id, userId]);
    if (!rows.length) fail('not_found', 'That authenticator app is not on your account.');
    const [left] = await tx.query(
      `select 1 from totp_authenticators where user_id = $1
       union all select 1 from webauthn_credentials where user_id = $1 limit 1`,
      [userId],
    );
    if (!left) await tx.query(`delete from recovery_codes where user_id = $1`, [userId]);
    return { secondStepEnded: !left };
  });
}

export async function hasAuthenticator(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.query(`select 1 from totp_authenticators where user_id = $1 limit 1`, [userId]);
  return Boolean(row);
}

/**
 * Check a code against each of the account's apps. A match spends its time step on that app in the same
 * statement, so the same code (or an earlier one) is refused if it comes again.
 */
export async function useTotpCode(db: Db, userId: string, code: string, at: number = Date.now()): Promise<boolean> {
  const rows = await db.query<{ id: string; secret: string }>(`select id, secret from totp_authenticators where user_id = $1`, [userId]);
  for (const row of rows) {
    const step = matchTotp(openTotpSecret(row.secret), code, at);
    if (step === null) continue;
    const spent = await db.query(
      `update totp_authenticators set last_counter = $2, last_used_at = now() where id = $1 and last_counter < $2 returning id`,
      [row.id, step],
    );
    if (spent.length) return true;
  }
  return false;
}
