import { randomBytes } from 'node:crypto';
import { hashPassword, sha256, type User } from './auth';
import { fail } from './ctx';
import type { Db } from './db';

/**
 * Setting a new password from an email: a link with a one-time token goes to the account's address, and opening
 * it lets the person choose a new password. Setting it signs out every session, so whoever knew the old one is
 * out. It does not skip the second step: a passkey, authenticator or security key is still asked for at sign-in.
 */

/** How long a link works. Short, since it stands in for the password. */
const TTL_MINUTES = 60;

/**
 * A reset link for the account at this address, or null when there is none. Callers answer the same either way,
 * so the form does not reveal which addresses have accounts.
 */
export async function startPasswordReset(db: Db, email: string): Promise<{ token: string; user: User } | null> {
  const [user] = await db.query<User>(`select id, email, name from users where lower(email) = $1`, [email.trim().toLowerCase()]);
  if (!user) return null;
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into password_resets (token_hash, user_id, email, expires_at)
     values ($1, $2, $3, now() + make_interval(mins => $4))`,
    [sha256(token), user.id, user.email, TTL_MINUTES],
  );
  return { token, user };
}

/** Open a reset link with the new password. Every earlier link and every session of the account stop working. */
export async function resetPassword(db: Db, token: string, password: string): Promise<User> {
  if (password.length < 10) fail('validation', 'Use a password of at least 10 characters.');
  if (password.length > 200) fail('validation', 'Use a password of at most 200 characters.');
  const hash = await hashPassword(password);
  return db.tx(async (tx) => {
    const [link] = await tx.query<{ user_id: string; email: string }>(
      `update password_resets set used_at = now()
        where token_hash = $1 and used_at is null and expires_at > now()
        returning user_id, email`,
      [sha256(token)],
    );
    if (!link) fail('not_found', 'This link has expired or was already used. Ask for a new one.');
    // opening the link shows the person gets mail there, so the address counts as confirmed too
    const [user] = await tx.query<User>(
      `update users set password_hash = $3, email_verified_at = coalesce(email_verified_at, now())
        where id = $1 and lower(email) = lower($2)
        returning id, email, name`,
      [link!.user_id, link!.email, hash],
    );
    if (!user) fail('not_found', 'This link was for an address the account no longer uses. Ask for a new one.');
    await tx.query(`update password_resets set used_at = now() where user_id = $1 and used_at is null`, [user!.id]);
    await tx.query(`update access_tokens set revoked_at = now() where user_id = $1 and revoked_at is null and kind = 'session'`, [user!.id]);
    return user!;
  });
}
