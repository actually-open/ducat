import { randomBytes } from 'node:crypto';
import { avatarUrl } from './files';
import { audit } from './audit';
import { membership, sha256 } from './auth';
import { type Ctx, fail, type Role } from './ctx';
import type { Db } from './db';

/**
 * The people who keep a company's books, and the invitations that bring more of them in.
 *
 * An invitation is a link with a secret in it, made by an owner for one email address. Only a hash of the
 * secret is kept, with the company's settings (so no table of its own), and the link works once, for a
 * person signed in with that verified address, until it expires. The owner shares the invitation link.
 */

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
  /** Their profile picture's address, or null for initials. */
  avatarUrl: string | null;
}

export interface Invite {
  id: string;
  email: string;
  role: Role;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
}

/** What someone holding an invitation link is shown before they accept it. */
export interface InvitePreview {
  companyName: string;
  email: string;
  role: Role;
  invitedBy: string;
  expiresAt: string;
}

/** As kept with the company: the invite, and the hash of its link's secret. */
interface StoredInvite extends Invite {
  tokenHash: string;
}

const ROLES: Role[] = ['owner', 'accountant', 'viewer'];
/** How long a link works. */
const INVITE_DAYS = 14;
/** More than this many waiting at once is a sign of something other than inviting colleagues. */
const MAX_INVITES = 50;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lock the same row as invite acceptance. Read authority and mutable access state only after taking the lock. */
async function changeAccess<T>(ctx: Ctx, change: (locked: Ctx) => Promise<T>, leaving = false): Promise<T> {
  const { userId, companyId } = ctx;
  if (ctx.actor.kind !== 'user' || !userId) fail('forbidden', 'Only a person can change who has access.');
  return ctx.db.tx(async (db) => {
    await db.query(`select id from companies where id = $1 for update`, [companyId]);
    const role = await membership(db, userId, companyId);
    if (!role || (!leaving && (ctx.role !== 'owner' || role !== 'owner'))) {
      fail('forbidden', 'Only an owner can manage who has access.');
    }
    return change({ ...ctx, db, role });
  });
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const publicInvite = ({ tokenHash: _, ...invite }: StoredInvite): Invite => invite;

async function storedInvites(db: Db, companyId: string): Promise<StoredInvite[]> {
  const [row] = await db.query<{ invites: StoredInvite[] | null }>(`select settings->'invites' as invites from companies where id = $1`, [companyId]);
  return Array.isArray(row?.invites) ? row!.invites : [];
}

async function saveInvites(db: Db, companyId: string, invites: StoredInvite[]): Promise<void> {
  await db.query(
    invites.length
      ? `update companies set settings = settings || jsonb_build_object('invites', $2::jsonb) where id = $1`
      : `update companies set settings = settings - 'invites' where id = $1`,
    invites.length ? [companyId, JSON.stringify(invites)] : [companyId],
  );
}

const live = (invites: StoredInvite[], now = Date.now()): StoredInvite[] => invites.filter((i) => Date.parse(i.expiresAt) > now);

export async function listMembers(ctx: Ctx): Promise<{ members: Member[]; invites: Invite[] }> {
  const rows = await ctx.db.query<{ user_id: string; name: string; email: string; role: Role; created_at: string | Date; avatar_file_id: string | null }>(
    `select m.user_id, u.name, u.email, m.role, m.created_at, u.avatar_file_id
       from memberships m join users u on u.id = m.user_id
      where m.company_id = $1
      order by case m.role when 'owner' then 0 when 'accountant' then 1 else 2 end, m.created_at`,
    [ctx.companyId],
  );
  const members = rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    email: r.email,
    role: r.role,
    joinedAt: new Date(r.created_at).toISOString(),
    avatarUrl: avatarUrl(r.user_id, r.avatar_file_id),
  }));
  // only an owner sees who has been invited, and the list never carries the links' secrets
  const invites = ctx.role === 'owner' ? live(await storedInvites(ctx.db, ctx.companyId)).map(publicInvite) : [];
  return { members, invites };
}

/**
 * Invite someone by email. Returns the invitation and the secret for its link, which is shown once: only
 * its hash is kept. Inviting an address again replaces the earlier invitation and its link.
 */
export async function createInvite(ctx: Ctx, input: { email: string; role: Role }): Promise<{ invite: Invite; token: string }> {
  return changeAccess(ctx, (locked) => issueInvite(locked, input));
}

async function issueInvite(ctx: Ctx, input: { email: string; role: Role }): Promise<{ invite: Invite; token: string }> {
  const email = normalizeEmail(input.email ?? '');
  if (!EMAIL.test(email) || email.length > 254) fail('validation', 'Enter an email address, like ada@example.com.');
  if (!ROLES.includes(input.role)) fail('validation', 'Choose owner, accountant or viewer.');
  const [already] = await ctx.db.query(
    `select 1 from memberships m join users u on u.id = m.user_id where m.company_id = $1 and lower(u.email) = $2`,
    [ctx.companyId, email],
  );
  if (already) fail('conflict', `${email} already has access to these books.`);

  const token = `inv_${randomBytes(24).toString('base64url')}`;
  const now = new Date();
  const stored: StoredInvite = {
    id: randomBytes(9).toString('base64url'),
    email,
    role: input.role,
    invitedBy: ctx.actor.label,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000).toISOString(),
    tokenHash: sha256(token),
  };
  const others = live(await storedInvites(ctx.db, ctx.companyId)).filter((i) => i.email !== email);
  if (others.length >= MAX_INVITES) fail('validation', `There are already ${MAX_INVITES} invitations waiting. Revoke some first.`);
  await saveInvites(ctx.db, ctx.companyId, [...others, stored]);
  await audit(ctx, 'member.invited', 'invite', stored.id, { email, role: input.role });
  return { invite: publicInvite(stored), token };
}

export async function revokeInvite(ctx: Ctx, inviteId: string): Promise<void> {
  await changeAccess(ctx, async (locked) => {
    const invites = await storedInvites(locked.db, locked.companyId);
    const gone = invites.find((i) => i.id === inviteId);
    if (!gone) fail('not_found', 'That invitation is no longer waiting.');
    await saveInvites(locked.db, locked.companyId, live(invites.filter((i) => i.id !== inviteId)));
    await audit(locked, 'member.invite_revoked', 'invite', inviteId, { email: gone.email });
  });
}

async function findInvite(db: Db, token: string, lock = false): Promise<{ companyId: string; companyName: string; invite: StoredInvite } | null> {
  if (!/^inv_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const tokenHash = sha256(token);
  const [row] = await db.query<{ id: string; name: string; invites: StoredInvite[] }>(
    `select id, name, settings->'invites' as invites from companies where settings->'invites' @> $1::jsonb${lock ? ' for update' : ''}`,
    [JSON.stringify([{ tokenHash }])],
  );
  const invite = row?.invites?.find((i) => i.tokenHash === tokenHash);
  if (!row || !invite || Date.parse(invite.expiresAt) <= Date.now()) return null;
  return { companyId: row.id, companyName: row.name, invite };
}

/** What an invitation link offers; null when the link is wrong, used or expired. */
/** j•••@example.com: enough to recognise your own address, not enough to sign up as it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${email[0]}•••${email.slice(at)}`;
}

export async function previewInvite(db: Db, token: string): Promise<InvitePreview | null> {
  const found = await findInvite(db, token);
  if (!found) return null;
  const { invite } = found;
  return { companyName: found.companyName, email: invite.email, role: invite.role, invitedBy: invite.invitedBy, expiresAt: invite.expiresAt };
}

/**
 * Join the company an invitation is for. The person must be signed in with the address it was sent to, so a
 * link that is forwarded or overheard lets no one else in.
 */
export async function acceptInvite(
  db: Db,
  user: { id: string; name: string; email: string },
  token: string,
): Promise<{ companyId: string; role: Role }> {
  return db.tx(async (tx) => {
    const found = await findInvite(tx, token, true);
    if (!found) fail('not_found', 'This invitation has expired, been used or been revoked. Ask for a new one.');
    const { companyId, invite } = found!;
    const [account] = await tx.query<{ email: string; verified: boolean }>(
      `select email, email_verified_at is not null as verified from users where id = $1 for share`,
      [user.id],
    );
    if (!account || normalizeEmail(account.email) !== invite.email) {
      fail('forbidden', `This invitation is for ${maskEmail(invite.email)}. Sign in with that address to accept it.`);
    }
    if (!account.verified) {
      fail('forbidden', 'Confirm your email before accepting this invitation. If you cannot get a confirmation link, contact your administrator.');
    }
    const [existing] = await tx.query<{ role: Role }>(`select role from memberships where user_id = $1 and company_id = $2`, [user.id, companyId]);
    if (!existing) {
      await tx.query(`insert into memberships (user_id, company_id, role) values ($1, $2, $3)`, [user.id, companyId, invite.role]);
    }
    await saveInvites(tx, companyId, live((await storedInvites(tx, companyId)).filter((i) => i.id !== invite.id)));
    const role = existing?.role ?? invite.role;
    const ctx: Ctx = {
      db: tx,
      companyId,
      actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
      userId: user.id,
      role,
      scopes: new Set(),
    };
    if (!existing) await audit(ctx, 'member.joined', 'user', user.id, { email: invite.email, role, invitedBy: invite.invitedBy });
    return { companyId, role };
  });
}

async function owners(db: Db, companyId: string): Promise<number> {
  const [row] = await db.query<{ n: number | string }>(`select count(*) as n from memberships where company_id = $1 and role = 'owner'`, [companyId]);
  return Number(row?.n ?? 0);
}

export async function setMemberRole(ctx: Ctx, userId: string, role: Role): Promise<void> {
  await changeAccess(ctx, async (locked) => {
    if (!ROLES.includes(role)) fail('validation', 'Choose owner, accountant or viewer.');
    const { db, companyId } = locked;
    const current = await membership(db, userId, companyId);
    if (!current) fail('not_found', 'That person does not have access to these books.');
    if (current === role) return;
    if (current === 'owner' && (await owners(db, companyId)) <= 1) fail('validation', 'The books need at least one owner. Make someone else an owner first.');
    await db.query(`update memberships set role = $3 where company_id = $1 and user_id = $2`, [companyId, userId, role]);
    await audit(locked, 'member.role_changed', 'user', userId, { from: current, to: role });
  });
}

/** An owner removes someone, or anyone leaves. The last owner cannot go. */
export async function removeMember(ctx: Ctx, userId: string): Promise<void> {
  const self = userId === ctx.userId;
  await changeAccess(ctx, async (locked) => {
    const { db, companyId } = locked;
    const current = await membership(db, userId, companyId);
    if (!current) fail('not_found', 'That person does not have access to these books.');
    if (current === 'owner' && (await owners(db, companyId)) <= 1) fail('validation', 'The books need at least one owner. Make someone else an owner first.');
    await db.query(`delete from memberships where company_id = $1 and user_id = $2`, [companyId, userId]);
    await db.query(`delete from access_tokens where user_id = $1 and company_id = $2`, [userId, companyId]);
    await db.query(`update messaging_links set status = 'revoked' where user_id = $1 and company_id = $2 and status <> 'revoked'`, [userId, companyId]);
    await audit(locked, self ? 'member.left' : 'member.removed', 'user', userId);
  }, self);
}
