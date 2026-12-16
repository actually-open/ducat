import { PLANS } from '../lib/plans';
import { Icon } from '../ui/Icon';

/** The three plans side by side, for the front page and the pricing page. */
export function Plans({ heading: Heading }: { heading: 'h2' | 'h3' }) {
  return (
    <div className="lp-plans">
      {PLANS.map((plan) => (
        <article key={plan.key} aria-labelledby={`plan-${plan.key}`}>
          <Heading id={`plan-${plan.key}`}>{plan.name}</Heading>
          <p className="lp-price">
            <strong>{plan.price}</strong> {plan.key !== 'free' && 'a month'}
          </p>
          <p>{plan.summary}</p>
          <ul>
            {plan.features.map((feature) => (
              <li key={feature}>
                <Icon name="check" size={17} /> {feature}
              </li>
            ))}
          </ul>
          <a className="lp-choose" href="/signup" aria-label={`Get started with ${plan.name}`}>
            Get started
          </a>
        </article>
      ))}
    </div>
  );
}
