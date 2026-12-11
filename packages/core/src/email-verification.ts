import { randomBytes } from 'node:crypto';
import { sha256, type User } from './auth';
import { fail } from './ctx';
import type { Db } from './db';

/**
 * Confirming an email address: a link with a one-time token goes to the address, and opening it marks the
 * account as receiving mail there. Until then Ducat does not take the address as proof of anything, such as
 * being the person an invitation was sent to.
 */

/** How long a link works. */
const TTL_HOURS = 48;

export async function isEmailVerified(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.query<{ verified: boolean }>(`select email_verified_at is not null as verified from users where id = $1`, [userId]);
  return Boolean(row?.verified);
}

/**
 * A new link for the person's current address, or null when it is already confirmed. Earlier links keep
 * working until they expire, so a second email does not break the first.
 */
export async function startEmailVerification(db: Db, userId: string): Promise<{ token: string; user: User } | null> {
  const [user] = await db.query<User & { verified: boolean }>(
    `select id, email, name, email_verified_at is not null as verified from users where id = $1`,
    [userId],
  );
  if (!user) fail('not_found', 'That account no longer exists.');
  if (user!.verified) return null;
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `insert into email_verifications (token_hash, user_id, email, expires_at)
     values ($1, $2, $3, now() + make_interval(hours => $4))`,
    [sha256(token), userId, user!.email, TTL_HOURS],
  );
  return { token, user: { id: user!.id, email: user!.email, name: user!.name } };
}

/** Open a link: the account it was sent for is confirmed at the address it was sent to. */
export async function confirmEmail(db: Db, token: string): Promise<User> {
  return db.tx(async (tx) => {
    const [link] = await tx.query<{ user_id: string; email: string }>(
      `update email_verifications set used_at = now()
        where token_hash = $1 and used_at is null and expires_at > now()
        returning user_id, email`,
      [sha256(token)],
    );
    if (!link) fail('not_found', 'This link has expired or was already used. Sign in and ask for a new one.');
    const [user] = await tx.query<User>(
      `update users set email_verified_at = coalesce(email_verified_at, now())
        where id = $1 and lower(email) = lower($2)
        returning id, email, name`,
      [link!.user_id, link!.email],
    );
    if (!user) fail('not_found', 'This link was for an address the account no longer uses. Sign in and ask for a new one.');
    return user!;
  });
}
