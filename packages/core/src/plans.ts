import { audit } from './audit';
import { type Ctx, fail, systemCtx } from './ctx';
import type { Db } from './db';

/**
 * What a company's plan lets it use.
 *
 *   free      the books, with the company's own agent (MCP) or its own AI key, and up to FREE_CONNECTIONS live
 *             connections.
 *   pro       Ducat's AI, and as many connections as it likes.
 *   verified  pro, and a person at Ducat reviews the books before they are closed.
 *
 * Stripe holds the subscriptions; the server copies what each one entitles the company to onto its row
 * (applySubscription), and everything here reads that row. The limits apply only where the server takes
 * payments: a laptop or a self-hosted copy without Stripe has no way to upgrade, so nothing is held back.
 *
 * Companies that were here before the limits were have what Pro has for GRACE_DAYS from the day they began.
 */
export type Plan = 'free' | 'pro' | 'verified';

export const PAID_PLANS: readonly Plan[] = ['pro', 'verified'];

/** A company's plan and the subscription behind it, as the apps see it. */
export interface PlanStatus {
  plan: Plan;
  /** Whether this server takes payments, and so holds companies to their plan. */
  enforced: boolean;
  /** True when Stripe could not take the last payment; the plan goes on while it tries again. */
  pastDue: boolean;
  /** When the plan renews, or ends if it was cancelled. Null on the free plan. */
  periodEnd: string | null;
  /** For a company that was here before plans were: it has what Pro has until then. Null once that is over, or it pays. */
  graceUntil: string | null;
  /** How many live connections (banks, cards, processors, wallets) the company may have. Null for no limit. */
  connectionLimit: number | null;
  /** Cancelled: the plan runs to periodEnd and then becomes free. */
  cancels: boolean;
  /** Whether the company has ever been to checkout, and so has billing to manage. */
  hasBilling: boolean;
}

let enforced = false;

/** How many live connections a company on the free plan may have. */
export const FREE_CONNECTIONS = 3;

/** How long companies that were here before the limits keep what Pro has. */
export const GRACE_DAYS = 30;

/** When a company's grace period ends, in SQL, for a row of companies called c. Null for one that came later. */
const GRACE_END = `(select e.since + interval '${GRACE_DAYS} days' from plan_enforcement e where c.created_at < e.since)`;
/** Whether a company may use what the paid plans share, in SQL, for a row of companies called c. */
export const HAS_PRO = `(c.plan <> 'free' or coalesce(${GRACE_END} > now(), false))`;

/** Hold companies to their plans from here on. The first time ever is remembered: grace periods run from it. */
export async function startEnforcingPlans(db: Db): Promise<void> {
  await db.query(`insert into plan_enforcement default values on conflict do nothing`);
  enforced = true;
}

/** Turn the plans' limits on or off for this process, starting no grace period. */
export function enforcePlans(on: boolean): void {
  enforced = on;
}

export const plansEnforced = (): boolean => enforced;

export async function planStatus(db: Db, companyId: string): Promise<PlanStatus> {
  const [r] = await db.query<Record<string, any>>(
    `select c.plan, c.stripe_customer_id, c.subscription_status, c.plan_period_end, c.plan_cancels, ${GRACE_END} as grace_end
       from companies c where c.id = $1`,
    [companyId],
  );
  if (!r) fail('not_found', 'Company not found.');
  const graceEnd = r!.grace_end ? new Date(r!.grace_end) : null;
  const graceUntil = enforced && r!.plan === 'free' && graceEnd && graceEnd > new Date() ? graceEnd.toISOString() : null;
  return {
    plan: r!.plan,
    enforced,
    graceUntil,
    connectionLimit: enforced && r!.plan === 'free' && !graceUntil ? FREE_CONNECTIONS : null,
    pastDue: r!.subscription_status === 'past_due',
    periodEnd: r!.plan_period_end ? new Date(r!.plan_period_end).toISOString() : null,
    cancels: r!.plan_cancels === true,
    hasBilling: r!.stripe_customer_id != null,
  };
}

async function paid(db: Db, companyId: string): Promise<boolean> {
  if (!enforced) return true;
  const [r] = await db.query(`select 1 from companies c where c.id = $1 and ${HAS_PRO}`, [companyId]);
  return r != null;
}

/** Whether the company may run on Ducat's own AI account. One with its own key never needs to. */
export const mayUseDucatAi = (db: Db, companyId: string): Promise<boolean> => paid(db, companyId);

/** Feeds that are no live connection, and so never count: a file the person brings, and the sample data. */
const UNCOUNTED = `('csv', 'demo')`;

/**
 * Whether the plan covers a connection, in SQL, for a row of connections called n. The free plan covers the
 * oldest FREE_CONNECTIONS live ones a company has, so one that comes down from Pro keeps those syncing and the
 * rest wait, with their history, until it disconnects one or pays.
 */
export const CONNECTION_COVERED = `(
  n.provider in ${UNCOUNTED}
  or exists (select 1 from companies c where c.id = n.company_id and ${HAS_PRO})
  or (select count(*) from connections o
       where o.company_id = n.company_id and o.status <> 'disconnected' and o.provider not in ${UNCOUNTED}
         and (o.created_at, o.id) < (n.created_at, n.id)) < ${FREE_CONNECTIONS})`;

/** Whether the company may add one more live connection: a bank, a card, a processor or a wallet. */
export async function mayAddConnection(db: Db, companyId: string): Promise<boolean> {
  if (await paid(db, companyId)) return true;
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int as n from connections where company_id = $1 and status <> 'disconnected' and provider not in ${UNCOUNTED}`,
    [companyId],
  );
  return r!.n < FREE_CONNECTIONS;
}

/** Refuse one more live connection than the plan includes. */
export async function requireRoomForConnection(ctx: Pick<Ctx, 'db' | 'companyId'>): Promise<void> {
  if (await mayAddConnection(ctx.db, ctx.companyId)) return;
  fail(
    'payment_required',
    `The Free plan includes ${FREE_CONNECTIONS} connections. Disconnect one, or an owner can choose Pro in Settings, under Plan. CSV import works on every plan.`,
  );
}

/** Whether the plan covers a connection the company already has, so it may sync. */
export async function connectionCovered(db: Db, connectionId: string): Promise<boolean> {
  if (!enforced) return true;
  const [r] = await db.query(`select 1 from connections n where n.id = $1 and ${CONNECTION_COVERED}`, [connectionId]);
  return r != null;
}

/** Refuse to sync or repair a connection the plan does not cover. */
export async function requireCoveredConnection(db: Db, connectionId: string): Promise<void> {
  if (await connectionCovered(db, connectionId)) return;
  fail(
    'payment_required',
    `This connection is paused: the Free plan keeps your first ${FREE_CONNECTIONS} syncing. Disconnect another, or an owner can choose Pro in Settings, under Plan.`,
  );
}

/** Stripe's customer for a company, once it has one. */
export async function stripeCustomer(db: Db, companyId: string): Promise<string | null> {
  const [r] = await db.query<{ id: string | null }>(`select stripe_customer_id as id from companies where id = $1`, [companyId]);
  return r?.id ?? null;
}

/** Keep the customer made for a company. The first one kept wins; returns the one that is kept. */
export async function keepStripeCustomer(db: Db, companyId: string, customerId: string): Promise<string> {
  await db.query(`update companies set stripe_customer_id = $2 where id = $1 and stripe_customer_id is null`, [companyId, customerId]);
  return (await stripeCustomer(db, companyId)) ?? fail('not_found', 'Company not found.');
}

export async function companyForStripeCustomer(db: Db, customerId: string): Promise<string | null> {
  const [r] = await db.query<{ id: string }>(`select id from companies where stripe_customer_id = $1`, [customerId]);
  return r?.id ?? null;
}

/** Put a company on what its subscription, just read from Stripe, entitles it to. */
export async function applySubscription(
  db: Db,
  companyId: string,
  next: { plan: Plan; status: string | null; periodEnd: Date | null; cancels: boolean },
): Promise<void> {
  await db.tx(async (tx) => {
    const [before] = await tx.query<{ plan: Plan }>(`select plan from companies where id = $1 for update`, [companyId]);
    if (!before) return;
    await tx.query(
      `update companies set plan = $2, subscription_status = $3, plan_period_end = $4, plan_cancels = $5 where id = $1`,
      [companyId, next.plan, next.status, next.periodEnd?.toISOString() ?? null, next.cancels],
    );
    if (before.plan !== next.plan) {
      await audit(systemCtx(tx, companyId, 'Billing'), 'company.plan_changed', 'company', companyId, { from: before.plan, to: next.plan });
    }
  });
}
