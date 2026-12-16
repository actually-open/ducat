import { type ReactNode, useEffect } from 'react';
import portalHome from '../assets/landing/portal-home.webp';
import portalReview from '../assets/landing/portal-review.webp';
import portalTransactions from '../assets/landing/portal-transactions.webp';
import { Icon } from '../ui/Icon';
import { CALCULATORS, type Calculator, startCalculators, startingAnswer } from './calculators';
import { DEMOS } from './content/demos';
import { DemoCard } from './DemoCard';
import { findPage, parentOf } from './pages';
import { Plans } from './Plans';
import { SiteFrame } from './SiteFrame';
import type { Faq, Guide, HubPage, Item, LandingPage, Page, PricingPage, Term, ToolPage } from './types';

/** One public page, drawn from what pages.ts says about it. */

const SHOTS = {
  home: { src: portalHome, alt: 'Ducat’s home page, with the cash balance and three months of activity' },
  transactions: { src: portalTransactions, alt: 'Transactions in Ducat, each with a suggested category' },
  review: { src: portalReview, alt: 'Journal entries and rules waiting for approval in Ducat' },
} as const;

const formatDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function Crumbs({ page }: { page: Page }) {
  const parent = parentOf(page);
  if (!parent) return null;
  return (
    <nav className="site-crumbs" aria-label="Breadcrumb">
      <a href="/">Home</a>
      <a href={parent.path}>{parent.name}</a>
      <span aria-current="page">{page.name}</span>
    </nav>
  );
}

function Opening({ page, lede, start = true }: { page: Page; lede: string; start?: boolean }) {
  return (
    <header className="site-opening lp-wrap">
      <Crumbs page={page} />
      <h1>{page.h1}</h1>
      <p className="lp-lede">{lede}</p>
      {start && (
        <a className="lp-start" href="/signup">
          Get started free <Icon name="arrowRight" size={19} strokeWidth={1.9} />
        </a>
      )}
    </header>
  );
}

function Questions({ faq }: { faq: Faq[] }) {
  return (
    <section className="lp-faq lp-wrap" id="faq" aria-labelledby="faq-title">
      <h2 id="faq-title">Common questions</h2>
      <div>
        {faq.map(({ question, answer }) => (
          <details key={question}>
            <summary>
              {question} <Icon name="plus" size={22} />
            </summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Related({ paths }: { paths: string[] }) {
  return (
    <section className="site-related lp-wrap" aria-labelledby="related-title">
      <h2 id="related-title">Keep reading</h2>
      <Cards pages={paths.map(findPage).filter((p) => p !== undefined)} />
    </section>
  );
}

function Cards({ pages }: { pages: Page[] }) {
  return (
    <ul className="site-cards">
      {pages.map((page) => (
        <li key={page.path}>
          <a href={page.path}>
            <strong>{page.name}</strong>
            <span>{page.description}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function Closing() {
  return (
    <section className="site-closing lp-wrap">
      <h2>Start with one account</h2>
      <p>Connect a bank or import a CSV and see your first month in Ducat. It is free with your own AI agent.</p>
      <a className="lp-start" href="/signup">
        Get started free <Icon name="arrowRight" size={19} strokeWidth={1.9} />
      </a>
    </section>
  );
}

function Items({ items }: { items: Item[] }) {
  return (
    <div className="site-items">
      {items.map((item) => (
        <div key={item.title}>
          <h3>{item.title}</h3>
          <p>{item.text}</p>
        </div>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="site-section lp-wrap">
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Landing({ page }: { page: LandingPage }) {
  const demo = DEMOS[page.path];
  const shot = page.shot && SHOTS[page.shot];
  return (
    <>
      {demo ? (
        <div className="site-split lp-wrap">
          <Opening page={page} lede={page.lede} />
          <DemoCard demo={demo} />
        </div>
      ) : (
        <Opening page={page} lede={page.lede} />
      )}
      {shot && (
        <div className="site-shot lp-wrap">
          <img className="lp-preview" src={shot.src} alt={shot.alt} width="2448" height="1560" />
        </div>
      )}
      <ul className="site-points lp-wrap">
        {page.points.map((point) => (
          <li key={point.title}>
            <h2>{point.title}</h2>
            <p>{point.text}</p>
          </li>
        ))}
      </ul>
      {page.fixes && (
        <Section title={page.fixes.title}>
          <table className="site-fixes">
            <thead>
              <tr>
                <th scope="col">The problem</th>
                <th scope="col">With Ducat</th>
              </tr>
            </thead>
            <tbody>
              {page.fixes.rows.map((row) => (
                <tr key={row.problem}>
                  <td>{row.problem}</td>
                  <td>{row.answer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
      {page.sections.map((section) => (
        <Section key={section.title} title={section.title}>
          {section.text && <p>{section.text}</p>}
          {section.items && <Items items={section.items} />}
        </Section>
      ))}
      <Questions faq={page.faq} />
      <Related paths={page.related} />
      <Closing />
    </>
  );
}

function Hub({ page }: { page: HubPage }) {
  const children = page.children.map(findPage).filter((p) => p !== undefined);
  return (
    <>
      <Opening page={page} lede={page.lede} start={false} />
      <section className="site-hub lp-wrap" aria-label={page.name}>
        <Cards pages={children} />
      </section>
      <Closing />
    </>
  );
}

function GuideArticle({ page }: { page: Guide }) {
  return (
    <>
      <article className="site-article lp-wrap">
        <header>
          <Crumbs page={page} />
          <h1>{page.h1}</h1>
          <p className="site-byline">
            By Ducat · Updated <time dateTime={page.updated}>{formatDate(page.updated)}</time>
          </p>
          <p className="site-answer">{page.lede}</p>
        </header>
        {page.sections.map((section) => (
          <section key={section.title}>
            <h2>{section.title}</h2>
            {section.text?.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
            {section.list && (
              <ul>
                {section.list.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {section.after && <p>{section.after}</p>}
          </section>
        ))}
        <p className="site-note">This guide is general information for US businesses. It is not tax, legal or accounting advice.</p>
      </article>
      <Questions faq={page.faq} />
      <Related paths={page.related} />
      <Closing />
    </>
  );
}

function Definition({ page }: { page: Term }) {
  return (
    <>
      <article className="site-article lp-wrap">
        <header>
          <Crumbs page={page} />
          <h1>{page.h1}</h1>
          <p className="site-answer">{page.lede}</p>
        </header>
        <p>{page.body}</p>
        {page.formula && (
          <section>
            <h2>Formula</h2>
            <p className="site-formula">{page.formula}</p>
          </section>
        )}
        <section>
          <h2>Example</h2>
          <p>{page.example}</p>
        </section>
        {page.inDucat && (
          <section>
            <h2>In Ducat</h2>
            <p>
              {page.inDucat.text} <a href={page.inDucat.path}>See how it works</a>
            </p>
          </section>
        )}
      </article>
      <Related paths={page.related} />
      <Closing />
    </>
  );
}

function Tool({ page }: { page: ToolPage }) {
  const calculator: Calculator = CALCULATORS[page.calculator];
  // A written-out page starts them itself (calculator-page.ts)
  useEffect(startCalculators, [page.path]);
  return (
    <>
      <Opening page={page} lede={page.lede} start={false} />
      <form className="site-calculator lp-wrap" data-calculator={page.calculator}>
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
        <dl className="site-answers" aria-live="polite">
          {startingAnswer(page.calculator).map((line, i) => (
            <div key={i}>
              <dt data-label={i}>{line.label}</dt>
              <dd data-answer={i}>{line.value}</dd>
            </div>
          ))}
        </dl>
      </form>
      <article className="site-article lp-wrap">
        <h2>Formula</h2>
        <p className="site-formula">{page.formula}</p>
        <h2>Getting a useful answer</h2>
        <ul>
          {page.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </article>
      <Questions faq={page.faq} />
      <Related paths={page.related} />
      <Closing />
    </>
  );
}

function Pricing({ page }: { page: PricingPage }) {
  return (
    <>
      <Opening page={page} lede={page.lede} start={false} />
      <section className="lp-pricing lp-wrap" aria-label="Plans">
        <Plans heading="h2" />
      </section>
      <Questions faq={page.faq} />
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
      return <Pricing page={page} />;
  }
}

export function SitePage({ page }: { page: Page }) {
  return (
    <SiteFrame>
      <Body page={page} />
    </SiteFrame>
  );
}
