import { randomBytes } from 'node:crypto';
import { env } from './env';
import { MADE_BY, PLAN_KEY, PRICE_LOOKUP, stripeApi, type StripeList } from './stripe-api';

/**
 * Puts what Ducat sells into the Stripe account STRIPE_BILLING_SECRET_KEY belongs to:
 *
 *   pnpm stripe:setup              the two plans, the customer portal, the webhook and the 100% off test code
 *   pnpm stripe:setup --new-code   the same, and the old test codes are switched off for a new one
 *
 * Safe to run again: what is already there is left as it is. Run it once with a test key and once with a live one.
 * The code is printed and never written down here: with a live key, anyone who has it gets a plan for nothing.
 */

const PLANS = [
  { plan: 'pro', name: 'Ducat Pro', description: 'Unlimited AI and connections, with customer support.', amount: 5_000 },
  { plan: 'verified', name: 'Ducat Verified', description: 'Everything in Pro, and a person who reviews your books and signs off on them every month.', amount: 25_000 },
] as const;

/** How many companies one test code can be used for. */
const CODE_USES = 5;

const key = env.billing.secretKey;
if (!key) {
  console.error('Set STRIPE_BILLING_SECRET_KEY first, in .env or in front of this command.');
  process.exit(1);
}
const stripe = stripeApi(key);
const live = /^(sk|rk)_live_/.test(key);
console.log(`Stripe account in ${live ? 'LIVE' : 'test'} mode`);

type Made = { id: string; metadata?: Record<string, string> };

const found = await stripe.get<StripeList<{ id: string; lookup_key: string; product: string; unit_amount: number }>>('/v1/prices', {
  active: true,
  lookup_keys: Object.values(PRICE_LOOKUP),
});
const products: { product: string; prices: string[] }[] = [];
for (const p of PLANS) {
  let price = found.data.find((x) => x.lookup_key === PRICE_LOOKUP[p.plan]);
  if (!price) {
    const product = await stripe.post<Made>('/v1/products', { name: p.name, description: p.description, metadata: { [PLAN_KEY]: p.plan } }, `ducat-product-${p.plan}-v1`);
    price = await stripe.post<typeof found.data[number]>(
      '/v1/prices',
      { product: product.id, currency: 'usd', unit_amount: p.amount, recurring: { interval: 'month' }, lookup_key: PRICE_LOOKUP[p.plan], metadata: { [PLAN_KEY]: p.plan } },
      `ducat-price-${p.plan}-${p.amount}-v1`,
    );
  }
  if (price.unit_amount !== p.amount) console.warn(`  ${p.name} is $${price.unit_amount / 100} in Stripe, not $${p.amount / 100}. Change the price in Stripe, or on the pricing pages.`);
  products.push({ product: price.product, prices: [price.id] });
  console.log(`  ${p.name}: $${price.unit_amount / 100} a month (${price.id})`);
}

const configurations = await stripe.get<StripeList<Made>>('/v1/billing_portal/configurations', { active: true, limit: 100 });
let portal = configurations.data.find((c) => c.metadata?.[MADE_BY]);
portal ??= await stripe.post<Made>('/v1/billing_portal/configurations', {
  business_profile: { headline: 'Ducat' },
  features: {
    customer_update: { enabled: true, allowed_updates: ['email', 'address', 'tax_id'] },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    // the difference is charged when the plan goes up, and credited when it goes down
    subscription_update: { enabled: true, default_allowed_updates: ['price'], proration_behavior: 'always_invoice', products },
  },
  metadata: { [MADE_BY]: '1' },
});
console.log(`  Customer portal: ${portal.id}`);

const hook = `${env.apiUrl}/webhooks/billing`;
if (!hook.startsWith('https://')) {
  console.log(`  Webhook: none, as Stripe cannot reach ${env.apiUrl}. Ducat asks Stripe itself when someone returns from checkout.`);
} else {
  const hooks = await stripe.get<StripeList<{ id: string; url: string }>>('/v1/webhook_endpoints', { limit: 100 });
  const there = hooks.data.find((h) => h.url === hook);
  if (there) console.log(`  Webhook: ${hook} is already there (${there.id}); its signing secret is in the Stripe dashboard.`);
  else {
    const made = await stripe.post<{ id: string; secret: string }>('/v1/webhook_endpoints', {
      url: hook,
      enabled_events: [
        'checkout.session.completed',
        'customer.subscription.created',
        'customer.subscription.updated',
        'customer.subscription.deleted',
        'customer.subscription.paused',
        'customer.subscription.resumed',
      ],
      metadata: { [MADE_BY]: '1' },
    });
    console.log(`  Webhook: ${hook}\n    STRIPE_BILLING_WEBHOOK_SECRET=${made.secret}`);
  }
}

const coupons = await stripe.get<StripeList<Made>>('/v1/coupons', { limit: 100 });
let coupon = coupons.data.find((c) => c.metadata?.[MADE_BY]);
coupon ??= await stripe.post<Made>('/v1/coupons', {
  name: 'Ducat test account',
  percent_off: 100,
  duration: 'forever',
  applies_to: { products: products.map((p) => p.product) },
  metadata: { [MADE_BY]: '1' },
});
type Code = { id: string; code: string; times_redeemed: number; max_redemptions: number | null };
let codes = (await stripe.get<StripeList<Code>>('/v1/promotion_codes', { coupon: coupon.id, active: true, limit: 100 })).data;
if (process.argv.includes('--new-code')) {
  for (const c of codes) await stripe.post(`/v1/promotion_codes/${c.id}`, { active: false });
  codes = [];
}
const code = codes[0] ?? (await stripe.post<Code>('/v1/promotion_codes', { coupon: coupon.id, code: `DUCAT${randomBytes(6).toString('hex').toUpperCase()}`, max_redemptions: CODE_USES }));
console.log(`\n100% off code: ${code.code}   (used ${code.times_redeemed} of ${code.max_redemptions ?? 'unlimited'} times)`);
if (live) console.log('This one works on the live site, for good. Keep it private.');
