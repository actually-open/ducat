import type { Ctx } from './ctx';
import type { Db } from './db';

/** Append-only record of every write, by people, agents and the system alike. */
export async function audit(
  ctx: Ctx,
  action: string,
  objectType: string,
  objectId: string | null,
  detail?: unknown,
  db: Db = ctx.db,
): Promise<void> {
  await db.query(
    `insert into audit_events (company_id, actor_kind, actor_id, actor_label, channel, action, object_type, object_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      ctx.companyId,
      ctx.actor.kind,
      ctx.actor.id ?? null,
      ctx.actor.label,
      ctx.actor.channel,
      action,
      objectType,
      objectId,
      detail === undefined ? null : JSON.stringify(detail),
    ],
  );
}

export interface AuditEvent {
  id: number;
  actorKind: string;
  actorLabel: string;
  channel: string;
  action: string;
  objectType: string;
  objectId: string | null;
  detail: unknown;
  createdAt: string;
}

export async function listAudit(
  ctx: Ctx,
  filter: { objectType?: string; objectId?: string; limit?: number } = {},
): Promise<AuditEvent[]> {
  const rows = await ctx.db.query<Record<string, any>>(
    `select id, actor_kind, actor_label, channel, action, object_type, object_id, detail, created_at
       from audit_events
      where company_id = $1
        and ($2::text is null or object_type = $2)
        and ($3::text is null or object_id = $3)
      order by id desc
      limit $4`,
    [ctx.companyId, filter.objectType ?? null, filter.objectId ?? null, Math.min(filter.limit ?? 100, 500)],
  );
  return rows.map((r) => ({
    id: r.id,
    actorKind: r.actor_kind,
    actorLabel: r.actor_label,
    channel: r.channel,
    action: r.action,
    objectType: r.object_type,
    objectId: r.object_id,
    detail: r.detail,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * The outbox. Everything interesting that happens is emitted here once; the web
 * app streams it and the iMessage dispatcher turns some of it into texts.
 */
export type EventType =
  | 'transaction.new'
  | 'transaction.needs_input'
  | 'transaction.posted'
  | 'entry.posted'
  | 'proposal.created'
  | 'proposal.resolved'
  | 'connection.error'
  | 'connection.synced'
  /** What a wallet holds was read again, and came to something else. */
  | 'connection.balances'
  | 'balance.low'
  | 'period.locked'
  | 'fix.finished'
  | 'period.reopened'
  | 'books.restored'
  | 'wallet.deleted';

export async function emit(db: Db, companyId: string, type: EventType, payload: unknown): Promise<void> {
  await db.query(`insert into events (company_id, type, payload) values ($1, $2, $3::jsonb)`, [
    companyId,
    type,
    JSON.stringify(payload),
  ]);
}

/** Several events in one insert, in the order given. */
export async function emitMany(db: Db, companyId: string, events: { type: EventType; payload: unknown }[]): Promise<void> {
  if (events.length === 0) return;
  await db.query(
    `insert into events (company_id, type, payload)
     select $1, e.type, e.payload from unnest($2::text[], $3::jsonb[]) with ordinality as e(type, payload, n) order by e.n`,
    [companyId, events.map((e) => e.type), events.map((e) => JSON.stringify(e.payload))],
  );
}

export interface FlorinEvent {
  id: number;
  companyId: string;
  type: EventType;
  payload: any;
  createdAt: string;
}

const toEvent = (r: Record<string, any>): FlorinEvent => ({
  id: r.id,
  companyId: r.company_id,
  type: r.type,
  payload: r.payload,
  createdAt: new Date(r.created_at).toISOString(),
});

export async function listEvents(db: Db, companyId: string, afterId = 0, limit = 200): Promise<FlorinEvent[]> {
  const rows = await db.query<Record<string, any>>(
    `select * from events where company_id = $1 and id > $2 order by id limit $3`,
    [companyId, afterId, limit],
  );
  return rows.map(toEvent);
}

export async function latestEventId(db: Db, companyId: string): Promise<number> {
  const [row] = await db.query<{ id: number | null }>(`select max(id) as id from events where company_id = $1`, [
    companyId,
  ]);
  return row?.id ?? 0;
}

/** Claim undispatched events for the messaging dispatcher. */
export async function claimUndispatched(db: Db, limit = 100): Promise<FlorinEvent[]> {
  const rows = await db.query<Record<string, any>>(
    `update events set dispatched_at = now()
      where id in (select id from events where dispatched_at is null order by id limit $1)
      returning *`,
    [limit],
  );
  return rows.map(toEvent).sort((a, b) => a.id - b.id);
}
