import { randomInt } from 'node:crypto';
import { audit } from './audit';
import { type Ctx, fail } from './ctx';
import type { Db } from './db';

/**
 * Phone links and thread history for the messaging agent. Provider-neutral:
 * the Photon client lives in the API app and only calls into here.
 */

export interface LinkSettings {
  paused?: boolean;
  /** Hours in the phone owner's local day during which nothing is sent, e.g. 22 and 7. */
  quietStart?: number;
  quietEnd?: number;
  /** IANA zone the quiet hours are in, e.g. "America/Los_Angeles". Without it they follow the server's clock. */
  timeZone?: string;
  /** Only text about movements at or above this amount, in minor units. */
  minAmount?: number;
  mutedMerchants?: string[];
  /** The number this phone texts to reach Ducat, when it was given one of its own. Set by the server. */
  textTo?: string;
}

export interface MessagingLink {
  id: string;
  companyId: string;
  userId: string;
  status: 'pending' | 'linked' | 'revoked';
  linkCode: string;
  handle: string | null;
  senderId: string | null;
  spaceId: string | null;
  settings: LinkSettings;
  linkedAt: string | null;
}

const toLink = (r: Record<string, any>): MessagingLink => ({
  id: r.id,
  companyId: r.company_id,
  userId: r.user_id,
  status: r.status,
  linkCode: r.link_code,
  handle: r.handle,
  senderId: r.sender_id,
  spaceId: r.space_id,
  settings: r.settings ?? {},
  linkedAt: r.linked_at ? new Date(r.linked_at).toISOString() : null,
});

/** True when `zone` is a time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The hour of the day (0 to 23) at `now` in a time zone, or on the server's clock when none is given. */
export function hourIn(timeZone: string | undefined, now: Date = new Date()): number {
  if (!timeZone || !isTimeZone(timeZone)) return now.getHours();
  const hour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now);
  return Number(hour) % 24;
}

/** Whether alerts to a phone are held back right now: paused, or inside its quiet hours. */
export function isQuiet(settings: LinkSettings, now: Date = new Date()): boolean {
  if (settings.paused) return true;
  const { quietStart, quietEnd } = settings;
  if (quietStart === undefined || quietEnd === undefined || quietStart === quietEnd) return false;
  const hour = hourIn(settings.timeZone, now);
  return quietStart < quietEnd ? hour >= quietStart && hour < quietEnd : hour >= quietStart || hour < quietEnd;
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `DUCAT-${code}`;
}

/** Start linking a phone: returns a one-time code the owner texts to the line. */
export async function createLink(ctx: Ctx): Promise<MessagingLink> {
  if (ctx.actor.kind !== 'user' || !ctx.userId) fail('forbidden', 'Only a signed-in person can link a phone.');
  await ctx.db.query(
    `update messaging_links set status = 'revoked'
      where company_id = $1 and user_id = $2 and status = 'pending'`,
    [ctx.companyId, ctx.userId],
  );
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into messaging_links (company_id, user_id, link_code) values ($1, $2, $3) returning *`,
    [ctx.companyId, ctx.userId, newCode()],
  );
  await audit(ctx, 'messaging.link_started', 'messaging_link', row!.id);
  return toLink(row!);
}

export async function listLinks(ctx: Ctx): Promise<MessagingLink[]> {
  const rows = await ctx.db.query<Record<string, any>>(
    `select * from messaging_links
      where company_id = $1 and user_id = $2 and status <> 'revoked'
      order by created_at desc`,
    [ctx.companyId, ctx.userId ?? null],
  );
  return rows.map(toLink);
}

export async function revokeLink(ctx: Ctx, id: string): Promise<void> {
  await ctx.db.query(
    `update messaging_links set status = 'revoked' where company_id = $1 and id = $2 and user_id = $3`,
    [ctx.companyId, id, ctx.userId ?? null],
  );
  await audit(ctx, 'messaging.link_revoked', 'messaging_link', id);
}

export async function updateLinkSettings(ctx: Ctx, id: string, patch: LinkSettings): Promise<MessagingLink> {
  const [row] = await ctx.db.query<Record<string, any>>(
    `update messaging_links set settings = settings || $4::jsonb
      where company_id = $1 and id = $2 and user_id = $3 returning *`,
    [ctx.companyId, id, ctx.userId ?? null, JSON.stringify(patch)],
  );
  if (!row) fail('not_found', 'No such link.');
  return toLink(row!);
}

/** Remember the number a phone texts to reach Ducat: on a shared line each phone is given its own. */
export async function setLinkTextTo(ctx: Ctx, id: string, textTo: string): Promise<void> {
  await ctx.db.query(
    `update messaging_links set settings = settings || jsonb_build_object('textTo', $4::text)
      where company_id = $1 and id = $2 and user_id = $3`,
    [ctx.companyId, id, ctx.userId ?? null, textTo],
  );
}

/** Find the code in a first text and bind that sender to the user who created it. */
export async function claimLink(
  db: Db,
  text: string,
  sender: { senderId: string; handle: string | null; spaceId: string | null },
): Promise<MessagingLink | null> {
  const match = /DUCAT-[A-Z0-9]{6}/i.exec(text);
  if (!match) return null;
  return db.tx(async (tx) => {
    const [pending] = await tx.query<Record<string, any>>(
      `select * from messaging_links
        where link_code = $1 and status = 'pending' and created_at > now() - interval '1 day'
        for update`,
      [match[0].toUpperCase()],
    );
    if (!pending) return null;
    // one phone, one company at a time: a new link replaces the old one
    await tx.query(
      `update messaging_links set status = 'revoked' where provider = 'photon' and sender_id = $1 and status = 'linked'`,
      [sender.senderId],
    );
    const [row] = await tx.query<Record<string, any>>(
      `update messaging_links
          set status = 'linked', sender_id = $2, handle = $3, space_id = $4, linked_at = now()
        where id = $1 returning *`,
      [pending.id, sender.senderId, sender.handle, sender.spaceId],
    );
    return toLink(row!);
  });
}

export async function findLinkBySender(db: Db, senderId: string): Promise<MessagingLink | null> {
  const [row] = await db.query<Record<string, any>>(
    `select * from messaging_links where provider = 'photon' and sender_id = $1 and status = 'linked'`,
    [senderId],
  );
  return row ? toLink(row) : null;
}

/** A linked phone by its id; null once it is unlinked. */
export async function findLink(db: Db, id: string): Promise<MessagingLink | null> {
  const [row] = await db.query<Record<string, any>>(`select * from messaging_links where id = $1 and status = 'linked'`, [id]);
  return row ? toLink(row) : null;
}

export async function revokeBySender(db: Db, senderId: string): Promise<void> {
  await db.query(`update messaging_links set status = 'revoked' where sender_id = $1 and status = 'linked'`, [senderId]);
}

export async function linkedPhones(db: Db, companyId: string): Promise<MessagingLink[]> {
  const rows = await db.query<Record<string, any>>(
    `select * from messaging_links where company_id = $1 and status = 'linked'`,
    [companyId],
  );
  return rows.map(toLink);
}

export async function setLinkSpace(db: Db, linkId: string, spaceId: string): Promise<void> {
  await db.query(`update messaging_links set space_id = $2 where id = $1`, [linkId, spaceId]);
}

export interface ThreadMessage {
  direction: 'in' | 'out';
  body: string;
  transactionId: string | null;
  proposalId: string | null;
  createdAt: string;
  /** The provider's id for an inbound text. */
  externalId: string | null;
}

export async function recordMessage(
  db: Db,
  link: Pick<MessagingLink, 'id' | 'companyId'>,
  direction: 'in' | 'out',
  body: string,
  ref: { externalId?: string | null; transactionId?: string | null; proposalId?: string | null } = {},
): Promise<void> {
  await db.query(
    `insert into messages (company_id, link_id, direction, external_id, body, source_transaction_id, proposal_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [link.companyId, link.id, direction, ref.externalId ?? null, body, ref.transactionId ?? null, ref.proposalId ?? null],
  );
}

/** The most recent messages in a thread, oldest first. */
export async function recentMessages(db: Db, linkId: string, limit = 12): Promise<ThreadMessage[]> {
  const rows = await db.query<Record<string, any>>(
    `select * from messages where link_id = $1 order by created_at desc, seq desc limit $2`,
    [linkId, limit],
  );
  return rows
    .map((r) => ({
      direction: r.direction as 'in' | 'out',
      body: r.body as string,
      transactionId: r.source_transaction_id as string | null,
      proposalId: r.proposal_id as string | null,
      createdAt: new Date(r.created_at).toISOString(),
      externalId: (r.external_id as string | null) ?? null,
    }))
    .reverse();
}

export async function messagesSentToday(db: Db, linkId: string): Promise<number> {
  const [row] = await db.query<{ n: number }>(
    `select count(*) as n from messages where link_id = $1 and direction = 'out' and created_at > now() - interval '1 day'`,
    [linkId],
  );
  return row?.n ?? 0;
}

/** True the first time a delivery id is seen; false for a retry. */
export async function firstDelivery(db: Db, provider: string, deliveryId: string): Promise<boolean> {
  const rows = await db.query(
    `insert into webhook_deliveries (provider, delivery_id) values ($1, $2) on conflict do nothing returning 1 as seen`,
    [provider, deliveryId],
  );
  return rows.length > 0;
}
