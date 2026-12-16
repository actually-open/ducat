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
import { PLANS } from '../lib/plans';
import { Icon, Wordmark } from '../ui/Icon';
import { LandingChat } from './LandingChat';
import '../styles/landing.css';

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

const QUESTIONS = [
  {
    question: 'What’s free?',
    answer: 'The software. You bring your own AI agent or API key. Connect up to 3 banks, cards or crypto wallets, categorize everything and close the month for $0. Your AI provider may charge separately. Ducat’s own AI, unlimited connections and customer support come with Pro.',
  },
  {
    question: 'Which AI agents work with Ducat?',
    answer: 'Claude, Codex, Muse, Grok Bot, and other agents that support the Model Context Protocol (MCP). You choose what they can access.',
  },
  {
    question: 'Who answers my messages?',
    answer: 'Ducat is an AI accountant. It uses your transactions and reports to answer questions and follow-ups in the same chat.',
  },
  {
    question: 'Can I review changes first?',
    answer: 'Yes. Review every transaction or let Ducat handle routine ones. You set the limit for approvals by text.',
  },
];

function Brand() {
  return (
    <a className="lp-brand" href="#top" aria-label="Ducat home">
      <Wordmark size={38} />
    </a>
  );
}

function FlorentineLily() {
  return (
    <div className="lp-ornament" aria-hidden="true">
      <svg width="44" height="24" viewBox="0 0 44 24" fill="currentColor">
        <path d="M22 0c-1 3-3.6 4.7-3.6 7.1 0 2.2 2.4 4.5 2.5 7.3h2.2c.1-2.8 2.5-5.1 2.5-7.3C25.6 4.7 23 3 22 0ZM18 15h8v1.6h-8zM21.3 17.2h1.4c0 2.1 1.1 2.9 1.1 3.9 0 .8-1 2-1.8 2.9-.8-.9-1.8-2.1-1.8-2.9 0-1 1.1-1.8 1.1-3.9Z" />
        {[1, -1].map((side) => (
          <g key={side} transform={side === 1 ? undefined : 'translate(44) scale(-1 1)'}>
            <path d="M20 14.4c-.8-3.8-3.4-6.5-6.3-6.5-4.2 0-4.9 5.7-1.2 6.4-1.6-1.8.8-4.8 3.9-2.7a7 7 0 0 1 2.2 2.8Zm-.3 2.8c-.1 2-2.1 3.9-4.6 2.5 2 .1 2.9-1.2 3.2-2.5Z" />
            <path d="M0 12l2-2 2 2-2 2Z" />
          </g>
        ))}
      </svg>
    </div>
  );
}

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
      <div className="lp-plans">
        {PLANS.map((plan) => (
          <article key={plan.key} aria-labelledby={`plan-${plan.key}`}>
            <h3 id={`plan-${plan.key}`}>{plan.name}</h3>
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
            <Link className="lp-choose" to="/signup" aria-label={`Get started with ${plan.name}`}>
              Get started
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
}

export function LandingPage() {
  useDocumentTitle('Get your books done for free');

  return (
    <div className="lp" id="top">
      <header className="lp-header">
        <div className="lp-nav lp-wrap">
          <Brand />
          <nav aria-label="Main">
            <a href="#how">How it works</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
            <Link className="lp-sign-in" to="/login">
              Sign in <Icon name="arrowUpRight" size={17} strokeWidth={1.9} />
            </Link>
          </nav>
        </div>
      </header>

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
              <Link className="lp-start" to="/signup">
                Get started <Icon name="arrowRight" size={19} strokeWidth={1.9} />
              </Link>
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

      <footer className="lp-foot lp-wrap">
        <Brand />
        <nav aria-label="Footer">
          <Link to="/signup">Get started</Link>
          <Link to="/login">Sign in</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
        <small>© {new Date().getFullYear()} Accrue Finance Inc. Ducat does not provide tax or accounting advice.</small>
      </footer>
    </div>
  );
}
