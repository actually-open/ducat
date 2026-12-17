import arno from '../assets/landing/landscape-5.jpg';
import { PLANS } from '../lib/plans';
import { Icon } from '../ui/Icon';

/** The three plans and the filing service, shared by the front page and pricing. */
export function Plans({ heading: Heading }: { heading: 'h2' | 'h3' }) {
  return (
    <>
      <div className="lp-plans">
        {PLANS.map((plan) => (
          <article key={plan.key} aria-labelledby={`plan-${plan.key}`}>
            <Heading id={`plan-${plan.key}`}>{plan.name}</Heading>
            <p className="lp-price">
              <strong>{plan.price}</strong> a month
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
      <a className="lp-filing" href="/services/business-taxes">
        <img src={arno} width="78" height="78" alt="" loading="lazy" />
        <div>
          <Heading>Business tax filing</Heading>
          <p>We prepare your return from your books. An enrolled tax professional reviews it and files it for you.</p>
        </div>
        <span>How filing works <Icon name="arrowRight" size={18} /></span>
      </a>
    </>
  );
}
