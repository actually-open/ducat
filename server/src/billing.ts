import * as core from '@florin/core';
import { type Request, type Response, Router } from 'express';
import { verifySignatureHeader } from './providers/webhooks';
import { MADE_BY, PLAN_KEY, PRICE_LOOKUP, type StripeApi, type StripeList } from './stripe-api';

/**
 * Paying for Ducat. Stripe holds the subscriptions and takes the cards, on its own pages: Checkout to start a
 * plan, the customer portal to change or cancel one. What a company may use is never decided from a redirect or
 * from what a webhook says: either one only means "look now", and refresh() reads the company's subscriptions from
 * Stripe and copies the result onto its row. Events that arrive late, twice or out of order therefore do no harm.
 */

type PaidPlan = keyof typeof PRICE_LOOKUP;

interface Subscription {
  id: string;
  status: string;
  current_period_end: number | null;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  items: { data: { id: string; price: { id: string; metadata?: Record<string, string> } }[] };
}

/** Paid up, or Stripe is still retrying the card: the plan holds. Anything else (unpaid, canceled, incomplete) is free. */
const ENTITLED = new Set(['active', 'trialing', 'past_due']);
/** Still alive at Stripe but not paid for: to be settled in the portal, not replaced by a second subscription. */
const STUCK = new Set(['unpaid', 'paused']);
const RANK: Record<core.Plan, number> = { free: 0, pro: 1, verified: 2 };

const planOf = (s: Subscription): core.Plan => {
  const plan = s.items.data.map((i) => i.price.metadata?.[PLAN_KEY]).find((p) => p === 'pro' || p === 'verified');
  return (plan as core.Plan | undefined) ?? 'free';
};

export interface Billing {
  /** Where to send an owner to start this plan, or to change to it. */
  checkout(ctx: core.Ctx, plan: PaidPlan): Promise<{ url: string }>;
  /** Stripe's page for the card, the invoices and cancelling; with `cancel`, straight to ending the plan. */
  portal(ctx: core.Ctx, opts?: { cancel?: boolean }): Promise<{ url: string }>;
  /** Read the company's subscriptions from Stripe and put it on the plan they pay for. */
  refresh(companyId: string): Promise<void>;
  /** End every subscription these companies have, now: they are about to be deleted. */
  cancelAll(companyIds: string[]): Promise<void>;
  webhooks: Router;
}

function requireOwner(ctx: core.Ctx): void {
  core.requireHumanAdmin(ctx);
  if (ctx.role !== 'owner') core.fail('forbidden', 'Only an owner can change the plan.');
}

export function createBilling(deps: { db: core.Db; stripe: StripeApi; webhookSecret?: string; webUrl: string }): Billing {
  const { db, stripe } = deps;
  const settingsUrl = (companyId: string) => `${deps.webUrl.replace(/\/$/, '')}/c/${companyId}/settings/plan`;

  const prices = async (): Promise<Record<PaidPlan, string>> => {
    const { data } = await stripe.get<StripeList<{ id: string; lookup_key: string }>>('/v1/prices', { active: true, lookup_keys: Object.values(PRICE_LOOKUP) });
    const id = (plan: PaidPlan) => data.find((p) => p.lookup_key === PRICE_LOOKUP[plan])?.id ?? core.fail('unavailable', 'The plans are not set up in Stripe yet.');
    return { pro: id('pro'), verified: id('verified') };
  };
  const portalConfiguration = async (): Promise<string> => {
    const { data } = await stripe.get<StripeList<{ id: string; metadata?: Record<string, string> }>>('/v1/billing_portal/configurations', { active: true, limit: 100 });
    return data.find((c) => c.metadata?.[MADE_BY])?.id ?? core.fail('unavailable', 'The plans are not set up in Stripe yet.');
  };

  const subscriptionsOf = async (customer: string): Promise<Subscription[]> => {
    const { data } = await stripe.get<StripeList<Subscription>>('/v1/subscriptions', { customer, status: 'all', limit: 100 });
    // only Ducat's plans: the same Stripe account may sell other things
    return data.filter((s) => planOf(s) !== 'free');
  };

  // one refresh at a time for a company, so an older answer from Stripe is never written over a newer one
  const chains = new Map<string, Promise<unknown>>();
  const inTurn = <T>(companyId: string, work: () => Promise<T>): Promise<T> => {
    const next = (chains.get(companyId) ?? Promise.resolve()).catch(() => undefined).then(work);
    chains.set(companyId, next);
    const tidy = () => {
      if (chains.get(companyId) === next) chains.delete(companyId);
    };
    next.then(tidy, tidy);
    return next;
  };

  const sync = (companyId: string): Promise<Subscription[]> =>
    inTurn(companyId, async () => {
      const customer = await core.stripeCustomer(db, companyId);
      if (!customer) return [];
      const all = await subscriptionsOf(customer);
      const best = all.filter((s) => ENTITLED.has(s.status)).sort((a, b) => RANK[planOf(b)] - RANK[planOf(a)])[0];
      const ends = best && (best.cancel_at ?? best.current_period_end);
      await core.applySubscription(db, companyId, {
        plan: best ? planOf(best) : 'free',
        status: best?.status ?? null,
        periodEnd: ends ? new Date(ends * 1000) : null,
        cancels: best ? best.cancel_at_period_end || best.cancel_at != null : false,
      });
      return all;
    });

  const customerFor = async (ctx: core.Ctx): Promise<string> => {
    const kept = await core.stripeCustomer(db, ctx.companyId);
    if (kept) return kept;
    const [[user], company] = await Promise.all([db.query<{ email: string }>(`select email from users where id = $1`, [ctx.userId]), core.getCompany(ctx)]);
    const made = await stripe.post<{ id: string }>(
      '/v1/customers',
      { email: user?.email, name: company.name, metadata: { ducat_company_id: ctx.companyId } },
      // two clicks at once make one customer
      `ducat-customer-${ctx.companyId}-${core.sha256(`${user?.email}|${company.name}`).slice(0, 16)}`,
    );
    return core.keepStripeCustomer(db, ctx.companyId, made.id);
  };

  const openPortal = async (ctx: core.Ctx, customer: string, flow?: { type: 'subscription_update_confirm' | 'subscription_cancel'; [detail: string]: unknown }): Promise<{ url: string }> =>
    stripe.post<{ url: string }>('/v1/billing_portal/sessions', {
      customer,
      configuration: await portalConfiguration(),
      return_url: `${settingsUrl(ctx.companyId)}?billing=done`,
      ...(flow && {
        flow_data: {
          ...flow,
          after_completion: { type: 'redirect', redirect: { return_url: `${settingsUrl(ctx.companyId)}?billing=done` } },
        },
      }),
    });

  const billing: Billing = {
    async checkout(ctx, plan) {
      requireOwner(ctx);
      const price = (await prices())[plan];
      const customer = await customerFor(ctx);
      const all = await sync(ctx.companyId);
      const current = all.filter((s) => ENTITLED.has(s.status)).sort((a, b) => RANK[planOf(b)] - RANK[planOf(a)])[0];
      if (current) {
        if (planOf(current) === plan) core.fail('conflict', 'This company is already on that plan.');
        // a change of plan is confirmed on Stripe's page, which shows what it costs today
        const item = current.items.data.find((i) => i.price.metadata?.[PLAN_KEY])!;
        const { url } = await openPortal(ctx, customer, {
          type: 'subscription_update_confirm',
          subscription_update_confirm: { subscription: current.id, items: [{ id: item.id, price, quantity: 1 }] },
        });
        return { url };
      }
      if (all.some((s) => STUCK.has(s.status))) return { url: (await openPortal(ctx, customer)).url };
      // a checkout left open in another tab could still be paid, which would make two subscriptions
      const open = await stripe.get<StripeList<{ id: string }>>('/v1/checkout/sessions', { customer, status: 'open', limit: 100 });
      for (const s of open.data) await stripe.post(`/v1/checkout/sessions/${s.id}/expire`);
      const session = await stripe.post<{ url: string }>('/v1/checkout/sessions', {
        mode: 'subscription',
        customer,
        client_reference_id: ctx.companyId,
        line_items: [{ price, quantity: 1 }],
        allow_promotion_codes: true,
        // a code for 100% off leaves nothing to pay, so no card is asked for
        payment_method_collection: 'if_required',
        subscription_data: { metadata: { ducat_company_id: ctx.companyId } },
        success_url: `${settingsUrl(ctx.companyId)}?billing=done`,
        cancel_url: settingsUrl(ctx.companyId),
      });
      return { url: session.url };
    },

    async portal(ctx, opts = {}) {
      requireOwner(ctx);
      const customer = await core.stripeCustomer(db, ctx.companyId);
      if (!customer) core.fail('conflict', 'There is no billing to manage yet. Choose a plan first.');
      // Stripe refuses to cancel what is already cancelled: then, as without `cancel`, its overview
      const current = opts.cancel && (await sync(ctx.companyId)).find((s) => ENTITLED.has(s.status) && !s.cancel_at_period_end && s.cancel_at == null);
      const flow = current ? { type: 'subscription_cancel' as const, subscription_cancel: { subscription: current.id } } : undefined;
      return { url: (await openPortal(ctx, customer!, flow)).url };
    },

    refresh: async (companyId) => {
      await sync(companyId);
    },

    async cancelAll(companyIds) {
      for (const companyId of companyIds) {
        const customer = await core.stripeCustomer(db, companyId);
        if (!customer) continue;
        for (const s of await subscriptionsOf(customer)) {
          if (ENTITLED.has(s.status) || STUCK.has(s.status) || s.status === 'incomplete') await stripe.del(`/v1/subscriptions/${s.id}`);
        }
        // and nothing may start one after the company is gone
        const open = await stripe.get<StripeList<{ id: string }>>('/v1/checkout/sessions', { customer, status: 'open', limit: 100 });
        for (const s of open.data) await stripe.post(`/v1/checkout/sessions/${s.id}/expire`);
      }
    },

    webhooks: Router(),
  };

  // Made by `pnpm stripe:setup`: an endpoint at <PUBLIC_API_URL>/webhooks/billing, its signing secret in
  // STRIPE_BILLING_WEBHOOK_SECRET.
  billing.webhooks.post('/webhooks/billing', async (req: Request, res: Response) => {
    if (!deps.webhookSecret) return void res.status(503).json({ error: 'Billing webhooks are not configured on this server.' });
    const check = verifySignatureHeader(req.get('stripe-signature'), req.rawBody ?? Buffer.alloc(0), deps.webhookSecret.split(',').map((s) => s.trim()));
    if (!check.ok) return void res.status(400).json({ error: 'Signature check failed.' });
    const customer = (req.body as { data?: { object?: { customer?: unknown } } } | undefined)?.data?.object?.customer;
    const companyId = typeof customer === 'string' ? await core.companyForStripeCustomer(db, customer) : null;
    // answered only once it has been applied: a failure is a 500, and Stripe sends the event again
    if (companyId) await billing.refresh(companyId);
    res.json({ ok: true });
  });

  return billing;
}
