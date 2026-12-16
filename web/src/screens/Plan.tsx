import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Plan } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day, plural } from '../lib/format';
import { useAction } from '../lib/hooks';
import { PLANS } from '../lib/plans';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/overlay';
import { Badge, Button, cx, FormError, Notice } from '../ui/primitives';
import { SettingsBlock } from './Settings';

/** Leaves for a page of Stripe's. The button stays busy until the browser has gone. */
function useStripe() {
  const { api } = useCompany();
  const action = useAction();
  const leave = (ask: () => Promise<{ url: string }>) =>
    void action.run(async () => {
      window.location.assign((await ask()).url);
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    });
  return {
    busy: action.busy,
    error: action.error,
    choose: (plan: 'pro' | 'verified') => leave(() => api.checkout(plan)),
    manage: () => leave(() => api.billingPortal()),
    cancel: () => leave(() => api.billingPortal({ cancel: true })),
  };
}

/** The company's plan: the three there are, which one it is on, and the way to Stripe to change it. */
export function PlanSection() {
  const { api, company, setCompany, isOwner } = useCompany();
  const { plan, enforced, pastDue, periodEnd, cancels, hasBilling, graceUntil } = company.plan;
  // in the grace period a company has Pro without paying for it
  const current: Plan = graceUntil ? 'pro' : plan;
  const stripe = useStripe();
  const toast = useToast();
  const [params] = useSearchParams();

  // back from Stripe: the plan may have changed a second ago, before Ducat was told
  const back = params.get('billing') === 'done';
  const looked = useRef(false);
  useEffect(() => {
    if (!back || looked.current) return;
    looked.current = true;
    api
      .refreshPlan()
      .then((next) => {
        setCompany(next);
        if (next.plan.plan !== plan) toast({ tone: 'success', title: `You’re on the ${PLANS.find((p) => p.key === next.plan.plan)!.name} plan` });
      })
      .catch((err) => toast({ tone: 'error', title: 'Your plan could not be checked', body: errorMessage(err) }))
      .finally(() => {
        // without telling the router, as Settings does: a new route would scroll the page away from the plan
        const url = new URL(window.location.href);
        url.searchParams.delete('billing');
        window.history.replaceState(window.history.state, '', url.pathname + url.search);
      });
  }, [back, api, plan, setCompany, toast]);

  const action = (key: Plan, name: string) => {
    if (!enforced) return null;
    if (key === current && !graceUntil) return <Button disabled>Current plan</Button>;
    if (!isOwner) return null;
    if (key === 'free') return cancels || graceUntil ? null : <Button disabled={stripe.busy} onClick={stripe.cancel}>Switch to Free</Button>;
    return (
      <Button variant={plan === 'free' && key === 'pro' ? 'primary' : 'secondary'} disabled={stripe.busy} onClick={() => stripe.choose(key)}>
        {plan === 'free' ? `Get ${name}` : `Switch to ${name}`}
      </Button>
    );
  };

  return (
    <div className="settings">
      <SettingsBlock title="Plan" description={`What ${company.name} pays for Ducat. Each company has its own plan.`}>
        {!enforced && <Notice>Payments are not set up on this server, so every feature is on.</Notice>}
        {pastDue && (
          <Notice tone="warn" title="Your last payment did not go through">
            Your plan stays on while we try again. Update your card in Manage billing to keep it.
          </Notice>
        )}
        {enforced && plan === 'verified' && !company.supportAccess && (
          <Notice tone="warn" title="Our reviewer cannot see your books yet">
            An owner needs to turn on “Let customer service see these books”, just above under Customer service.
          </Notice>
        )}
        <div className="plans">
          {PLANS.map((p) => (
            <section key={p.key} className={cx('plan', enforced && p.key === current && 'is-current')} aria-label={`${p.name} plan`}>
              <h3>
                {p.name} {enforced && p.key === current && <Badge tone="pos">{graceUntil ? `Free until ${day(graceUntil.slice(0, 10))}` : 'Current'}</Badge>}
              </h3>
              <p className="plan-price">
                <strong>{p.price}</strong> {p.key !== 'free' && <span className="muted">a month</span>}
              </p>
              <p className="muted small">{p.summary}</p>
              <ul>
                {p.features.map((f) => (
                  <li key={f}>
                    <Icon name="check" size={14} /> {f}
                  </li>
                ))}
              </ul>
              {action(p.key, p.name)}
            </section>
          ))}
        </div>
        <FormError message={stripe.error} />
        {enforced && (periodEnd || hasBilling || !isOwner) && (
          <div className="plan-billing">
            <span className="muted small">
              {periodEnd && (cancels ? `Ends on ${day(periodEnd.slice(0, 10))}. After that, the company is on Free.` : `Renews on ${day(periodEnd.slice(0, 10))}.`)}
              {!isOwner && ` Only an owner of ${company.name} can change the plan.`}
            </span>
            {isOwner && hasBilling && (
              <Button size="sm" disabled={stripe.busy} onClick={stripe.manage}>
                Manage billing
              </Button>
            )}
          </div>
        )}
      </SettingsBlock>
    </div>
  );
}

/** Where banks are connected, for a company that has all the connections its plan includes. `paused`: how many are past it. */
export function ConnectionLimitNotice({ paused }: { paused: number }) {
  const { company, isOwner } = useCompany();
  const stripe = useStripe();
  const limit = company.plan.connectionLimit;
  const pro = PLANS.find((p) => p.key === 'pro')!;
  return (
    <>
      <Notice
        title={paused ? `${plural(paused, 'connection')} paused` : `You’ve used all ${limit} free connections`}
        action={
          isOwner && (
            <Button variant="primary" size="sm" busy={stripe.busy} onClick={() => stripe.choose('pro')}>
              Get Pro
            </Button>
          )
        }
      >
        {paused ? `Free keeps your first ${limit} syncing. What the others already brought in is still here. ` : ''}
        {pro.name} is {pro.price} a month, with unlimited connections and AI. {isOwner ? '' : 'An owner can choose it in Settings. '}You can also disconnect one, or import a CSV on any plan.
      </Notice>
      <FormError message={stripe.error} />
    </>
  );
}
