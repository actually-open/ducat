import { useState } from 'react';
import { Link } from 'react-router-dom';
import awaken from '../assets/landing/awaken.png';
import motion from '../assets/landing/florence-motion.svg';
import florence from '../assets/landing/florence-panorama.webp';
import income from '../assets/landing/income.jpg';
import payments from '../assets/landing/payments.jpg';
import summary from '../assets/landing/summary.jpg';
import portalHome from '../assets/landing/portal-home.webp';
import portalTransactions from '../assets/landing/portal-transactions.webp';
import portalReview from '../assets/landing/portal-review.webp';
import phoneHome from '../assets/landing/phone-home.webp';
import phoneTransactions from '../assets/landing/phone-transactions.webp';
import phoneReview from '../assets/landing/phone-approvals.webp';
import { useDocumentTitle } from '../lib/hooks';
import { QUESTIONS } from '../site/home';
import { Plans } from '../site/Plans';
import { FlorentineLily, SiteFooter, SiteHeader } from '../site/SiteFrame';
import { Icon } from '../ui/Icon';
import { LandingChat } from './LandingChat';

const STEPS = [
  {
    art: payments,
    title: 'Accounts',
    text: 'Connect your bank, cards, or Stripe account to see your cash in one place.',
    portal: portalHome,
    phone: phoneHome,
    description: 'Cash balance and three months of activity',
  },
  {
    art: income,
    title: 'Transactions',
    text: 'Your AI agent categorizes expenses and flags anything that needs a second look.',
    portal: portalTransactions,
    phone: phoneTransactions,
    description: 'Recent transactions with suggested categories',
  },
  {
    art: summary,
    title: 'Approvals',
    text: 'Review the entries your agent drafts, then approve or reject each one.',
    portal: portalReview,
    phone: phoneReview,
    description: 'Journal entries and rules awaiting approval',
  },
] as const;

function Panorama() {
  const [loaded, setLoaded] = useState(false);

  return (
    <div className="lp-panorama" aria-hidden="true">
      <img src={florence} fetchPriority="high" alt="" onLoad={() => setLoaded(true)} />
      <div className="lp-sky">
        <img src={florence} alt="" />
      </div>
      <img className="lp-motion" src={motion} alt="" hidden={!loaded} />
    </div>
  );
}

function ProductTour() {
  const [step, setStep] = useState<(typeof STEPS)[number]>(STEPS[0]);

  return (
    <section className="lp-how lp-wrap" id="how" aria-labelledby="how-title">
      <h2 id="how-title">How it works</h2>
      <div className="lp-steps" role="group" aria-label="Explore Ducat">
        {STEPS.map((item) => (
          <button type="button" key={item.title} aria-pressed={step === item} onClick={() => setStep(item)}>
            <img src={item.art} alt="" width="48" height="48" loading="lazy" />
            {item.title}
          </button>
        ))}
      </div>
      <p aria-live="polite">{step.text}</p>
      <picture>
        <source media="(max-width: 800px)" srcSet={step.phone} width="780" height="1580" />
        <img className="lp-preview" src={step.portal} width="2448" height="1560" loading="lazy" alt={step.description} />
      </picture>
    </section>
  );
}

function Pricing() {
  return (
    <section className="lp-pricing lp-wrap" id="pricing" aria-labelledby="pricing-title">
      <h2 id="pricing-title">Pricing</h2>
      <Plans heading="h3" />
    </section>
  );
}

export function LandingPage() {
  useDocumentTitle('Get your books done for free');

  return (
    <div className="lp" id="top">
      <SiteHeader />

      <main>
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-hero-inner lp-wrap">
            <div className="lp-intro">
              <a className="lp-trust" href="https://awaken.tax" target="_blank" rel="noopener">
                <img src={awaken} width="17" height="17" alt="" />
                <strong>By Awaken Tax</strong>
                <span>Trusted by 40,000+ taxpayers</span>
              </a>
              <h1 id="lp-title">
                Get your books<br />
                done for free.
              </h1>
              <p className="lp-lede">
                Chat with your AI accountant on iMessage or Telegram. Use Ducat with Claude, Codex, or your own AI agent.
              </p>
              <div className="lp-actions">
                <Link className="lp-start" to="/signup">
                  Get started <Icon name="arrowRight" size={19} strokeWidth={1.9} />
                </Link>
                <a href="/services/business-taxes">We also file business taxes</a>
              </div>
            </div>
            <Panorama />
            <LandingChat />
          </div>
        </section>

        <ProductTour />
        <Pricing />

        <section className="lp-faq lp-wrap" id="faq" aria-labelledby="faq-title">
          <FlorentineLily />
          <h2 id="faq-title">Common questions</h2>
          <div>
            {QUESTIONS.map(({ question, answer }) => (
              <details key={question}>
                <summary>{question} <Icon name="plus" size={22} /></summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
