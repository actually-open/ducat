import { useEffect } from 'react';
import { Icon } from '../ui/Icon';
import { painting } from './art';
import { CALCULATORS, type Calculator, startCalculators, startingAnswer } from './calculators';
import { LandingStories } from './LandingStories';
import { Definition, GuideArticle, Hub } from './Library';
import { BackLink } from './PageLinks';
import { Plans } from './Plans';
import { SiteFrame } from './SiteFrame';
import type { Faq, LandingPage, Page, ToolPage } from './types';
import '../styles/site.css';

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

function Actions({ page }: { page: LandingPage }) {
  const industry = page.path.startsWith('/industries/');
  const service = page.path.startsWith('/services/');
  const tax = page.path === '/services/business-taxes';
  return (
    <div className="site-actions">
      <a className="lp-start" href="/signup">
        {service ? 'Get started' : 'Get started free'} <Icon name="arrowRight" size={19} strokeWidth={1.9} />
      </a>
      {industry && <a href="/services/business-taxes">Business tax filing</a>}
      {tax && <a href="#how">How filing works</a>}
      {!industry && !tax && <a href="/pricing">View pricing</a>}
    </div>
  );
}

function Hero({ page }: { page: Page }) {
  const art = painting(page.path);
  const reference = page.kind === 'guide' || page.kind === 'term' || page.kind === 'tool';
  return (
    <header className="site-hero" data-kind={page.kind} data-daylight={'daylight' in art || undefined}>
      <img src={art.src} alt="" fetchPriority="high" style={{ objectPosition: art.focus }} />
      <div className="site-intro lp-wrap">
        {reference && <BackLink page={page} />}
        <h1>{page.h1}</h1>
        {!reference && <p className="lp-lede">{page.lede}</p>}
        {page.kind === 'landing' && <Actions page={page} />}
      </div>
    </header>
  );
}

function Tool({ page }: { page: ToolPage }) {
  const calculator: Calculator = CALCULATORS[page.calculator];
  useEffect(startCalculators, [page.path]);
  return (
    <>
      <form className="site-calculator lp-wrap" data-calculator={page.calculator}>
        <div>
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
        <dl className="site-answers" aria-live="polite" aria-atomic="true">
          {startingAnswer(page.calculator).map((line, i) => (
            <div key={i}>
              <dt data-label={i}>{line.label}</dt>
              <dd data-answer={i}>{line.value}</dd>
            </div>
          ))}
        </dl>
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
      return <LandingStories key={page.path} page={page} />;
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
          <Plans heading="h2" />
        </section>
      );
  }
}

export function SitePage({ page }: { page: Page }) {
  return (
    <SiteFrame path={page.path}>
      <Hero page={page} />
      <Body page={page} />
      {'faq' in page && <Questions faq={page.faq} />}
    </SiteFrame>
  );
}
