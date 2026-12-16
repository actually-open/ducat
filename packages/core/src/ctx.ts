import type { Db } from './db';

export type ActorKind = 'user' | 'agent' | 'rule' | 'system';
export type Channel = 'web' | 'mobile' | 'mcp' | 'imessage' | 'telegram' | 'api' | 'system';
export type Role = 'owner' | 'accountant' | 'viewer';
export type Scope = 'ledger:read' | 'ledger:propose' | 'ledger:post';

export const ALL_SCOPES: Scope[] = ['ledger:read', 'ledger:propose', 'ledger:post'];

/** Who is acting. Recorded on every entry, proposal and audit event. */
export interface Actor {
  kind: ActorKind;
  id?: string;
  label: string;
  channel: Channel;
}

/**
 * Everything a service call needs: the database, the company it is scoped to,
 * who is acting and what they may do. Every surface (web, mobile, MCP, iMessage)
 * builds one of these and calls the same functions.
 */
export interface Ctx {
  db: Db;
  companyId: string;
  actor: Actor;
  /** The human this request acts for, if any. */
  userId?: string;
  role: Role;
  scopes: ReadonlySet<Scope>;
  /**
   * Set when this is one of Ducat's own staff looking at books they are not a member of, which the company's
   * owner has allowed (see supportAccess). Such a context only reads.
   */
  support?: boolean;
  /** Capture precisely the entries this operation posts, including nested batch work. */
  onEntryPosted?: (id: string, source: string) => void;
}

export type ErrorCode =
  | 'validation'
  | 'not_found'
  | 'forbidden'
  | 'unauthorized'
  | 'payment_required'
  | 'conflict'
  | 'period_locked'
  | 'unbalanced'
  | 'rate_limited'
  | 'unavailable';

const STATUS: Record<ErrorCode, number> = {
  validation: 400,
  unbalanced: 400,
  unauthorized: 401,
  payment_required: 402,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  period_locked: 409,
  rate_limited: 429,
  unavailable: 503,
};

export class FlorinError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'FlorinError';
    this.code = code;
    this.status = STATUS[code];
  }
}

export function fail(code: ErrorCode, message: string): never {
  throw new FlorinError(code, message);
}

export function requireRead(ctx: Ctx): void {
  if (!ctx.scopes.has('ledger:read')) fail('forbidden', 'This token does not have the ledger:read scope.');
}

export function requirePropose(ctx: Ctx): void {
  if (ctx.role === 'viewer') fail('forbidden', 'Viewers cannot propose changes.');
  if (!ctx.scopes.has('ledger:propose') && !ctx.scopes.has('ledger:post')) {
    fail('forbidden', 'This token does not have the ledger:propose scope.');
  }
}

/** Posting changes the ledger. Viewers never can; agents need ledger:post. */
export function requirePost(ctx: Ctx): void {
  if (ctx.role === 'viewer') fail('forbidden', 'Viewers cannot change the books.');
  if (!ctx.scopes.has('ledger:post')) {
    fail(
      'forbidden',
      'This token cannot post to the ledger. Create a proposal instead, or ask the owner to grant ledger:post.',
    );
  }
}

/** Locking periods, connections and members: people only, never an agent channel. */
export function requireHumanAdmin(ctx: Ctx): void {
  if (ctx.actor.kind !== 'user' || ctx.actor.channel === 'mcp' || ctx.actor.channel === 'imessage' || ctx.actor.channel === 'telegram') {
    fail('forbidden', 'Only a signed-in person can do this, in the web or mobile app.');
  }
  if (ctx.role === 'viewer') fail('forbidden', 'Viewers cannot do this.');
}

/** A system context for background work (ingestion, categorizer, dispatcher). */
export function systemCtx(db: Db, companyId: string, label = 'Ducat'): Ctx {
  return {
    db,
    companyId,
    actor: { kind: 'system', label, channel: 'system' },
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
}
