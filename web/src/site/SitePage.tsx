import { useEffect } from 'react';
import portalHome from '../assets/landing/portal-home.webp';
import portalReview from '../assets/landing/portal-review.webp';
import portalTransactions from '../assets/landing/portal-transactions.webp';
import phoneHome from '../assets/landing/phone-home.webp';
import phoneReview from '../assets/landing/phone-approvals.webp';
import phoneTransactions from '../assets/landing/phone-transactions.webp';
import { Icon } from '../ui/Icon';
import { LOGOS, painting } from './art';
import { CALCULATORS, type Calculator, startCalculators, startingAnswer } from './calculators';
import { DEMOS } from './content/demos';
import { DemoCard } from './DemoCard';
import { Definition, GuideArticle, Hub } from './Library';
import { BackLink, Related } from './PageLinks';
import { Plans } from './Plans';
import { FlorentineLily, SiteFrame } from './SiteFrame';
import type { Faq, LandingPage, Page, ToolPage } from './types';
import '../styles/site.css';

const SHOTS = {
  home: { src: portalHome, phone: phoneHome, alt: 'Cash balance and three months of activity in Ducat' },
  transactions: { src: portalTransactions, phone: phoneTransactions, alt: 'Transactions with suggested categories' },
  review: { src: portalReview, phone: phoneReview, alt: 'Journal entries and rules waiting for approval' },
};

function Questions({ faq }: { faq: Faq[] }) {
  return (
    <section className="lp-faq lp-wrap" id="faq" aria-labelledby="faq-title">
      <h2 id="faq-title">Common questions</h2>
      <div>
        {faq.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question} <Icon name="plus" size={22} /></summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Example({ page }: { page: LandingPage }) {
  const demo = DEMOS[page.path];
  const shot = page.shot && SHOTS[page.shot];
  return (
    <div className="site-scene">
      <img className="site-painting" src={painting(page.path)} alt="" fetchPriority="high" />
      {demo && <DemoCard demo={demo} logo={LOGOS[page.path]} />}
      {shot && (
        <a className="site-shot" href={shot.src} target="_blank" rel="noopener" aria-label={`Open full screenshot. ${shot.alt}`}>
          <picture>
            <source media="(max-width: 800px)" srcSet={shot.phone} width="780" height="1580" />
            <img src={shot.src} alt={shot.alt} width="2448" height="1560" />
          </picture>
          <span><Icon name="arrowUpRight" size={20} /></span>
        </a>
      )}
    </div>
  );
}

function Landing({ page }: { page: LandingPage }) {
  const industry = page.path.startsWith('/industries/');
  const service = page.path.startsWith('/services/');
  const tax = page.path === '/services/business-taxes';
  return (
    <>
      <header className="site-hero lp-wrap">
        <div>
          <BackLink page={page} current />
          <h1>{page.h1}</h1>
          <p className="lp-lede">{page.lede}</p>
          <div className="site-actions">
            <a className="lp-start" href="/signup">
              {service ? 'Get started' : 'Get started free'} <Icon name="arrowRight" size={19} strokeWidth={1.9} />
            </a>
            {industry && <a href="/services/business-taxes">Business tax filing</a>}
            {tax && <a href="#how">How filing works</a>}
            {!industry && !tax && <a href="/pricing">View pricing</a>}
          </div>
        </div>
        <Example page={page} />
      </header>

      <section className="lp-wrap" id="how" aria-label="How it works">
        <FlorentineLily />
        <ul className="site-points">
          {page.points.map((point) => (
            <li key={point.title}>
              <h2>{point.title}</h2>
              <p>{point.text}</p>
            </li>
          ))}
        </ul>
      </section>
      {page.fixes && (
        <section className="site-section lp-wrap">
          <h2>{page.fixes.title}</h2>
          <dl className="site-scenarios">
            {page.fixes.rows.map(({ problem, answer }) => (
              <div key={problem}>
                <dt>{problem}</dt>
                <dd>{answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {page.sections.map(({ title, text, items, steps, link }) => (
        <section key={title} className="site-section lp-wrap">
          <h2>{title}</h2>
          <div>
            {text && <p>{text}</p>}
            {items && (
              <dl className="site-items">
                {items.map((item) => (
                  <div key={item.title}>
                    <dt>{item.title}</dt>
                    <dd>{item.text}</dd>
                  </div>
                ))}
              </dl>
            )}
            {steps && <ol className="site-steps">{steps.map((step) => <li key={step}>{step}</li>)}</ol>}
            {link && <a className="site-text-link" href={link.path}>{link.label} <Icon name="arrowRight" /></a>}
          </div>
        </section>
      ))}
    </>
  );
}

function Tool({ page }: { page: ToolPage }) {
  const calculator: Calculator = CALCULATORS[page.calculator];
  useEffect(startCalculators, [page.path]);
  return (
    <>
      <form className="site-calculator lp-wrap" data-calculator={page.calculator}>
        <div>
          <BackLink page={page} />
          <h1>{page.h1}</h1>
          <p className="lp-lede">{page.lede}</p>
          <div className="site-inputs">
            {calculator.inputs.map((input) => (
              <label key={input.key}>
                {input.label}
                <span data-unit={input.unit}>
                  <input name={input.key} type="number" inputMode="decimal" min="0" step="any" defaultValue={input.value} />
                </span>
              </label>
            ))}
          </div>
          <button type="reset" className="site-text-link"><Icon name="reverse" /> Reset example</button>
        </div>
        <div className="site-scene">
          <img src={painting(page.path)} alt="" className="site-painting" />
          <dl className="site-answers" aria-live="polite" aria-atomic="true">
            {startingAnswer(page.calculator).map((line, i) => (
              <div key={i}>
                <dt data-label={i}>{line.label}</dt>
                <dd data-answer={i}>{line.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </form>
      <section className="site-section lp-wrap">
        <h2>How it’s calculated</h2>
        <div className="site-prose">
          <p className="site-formula">{page.formula}</p>
          <ul>{page.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        </div>
      </section>
    </>
  );
}

function Body({ page }: { page: Page }) {
  switch (page.kind) {
    case 'landing':
      return <Landing page={page} />;
    case 'hub':
      return <Hub page={page} />;
    case 'guide':
      return <GuideArticle page={page} />;
    case 'term':
      return <Definition page={page} />;
    case 'tool':
      return <Tool page={page} />;
    case 'pricing':
      return (
        <section className="lp-pricing lp-wrap" aria-label="Plans">
          <header className="site-pricing-title">
            <h1>{page.h1}</h1>
            <p className="lp-lede">{page.lede}</p>
          </header>
          <Plans heading="h2" />
        </section>
      );
  }
}

export function SitePage({ page }: { page: Page }) {
  return (
    <SiteFrame path={page.path}>
      <Body page={page} />
      {'faq' in page && <Questions faq={page.faq} />}
      {'related' in page && <Related paths={page.related} />}
    </SiteFrame>
  );
}
