import { useEffect } from 'react';
import portalHome from '../assets/landing/portal-home.webp';
import portalReview from '../assets/landing/portal-review.webp';
import portalTransactions from '../assets/landing/portal-transactions.webp';
import phoneHome from '../assets/landing/phone-home.webp';
import phoneReview from '../assets/landing/phone-approvals.webp';
import phoneTransactions from '../assets/landing/phone-transactions.webp';
import { Icon, Mark } from '../ui/Icon';
import { LOGOS } from './art';
import { dollars, runway } from './calculators';
import { DEMOS } from './content/demos';
import { Connections } from './Illustrations';
import { productScreens, type Screen } from './productScreens';
import { budget, startStories } from './story-controls';
import type { Demo, Exchange, Item, LandingPage } from './types';
import '../styles/stories.css';

const SHOTS = {
  home: {
    title: 'Follow the money.',
    src: portalHome,
    phone: phoneHome,
    alt: 'Cash balance and three months of activity in Ducat',
  },
  transactions: {
    title: 'How a charge gets its category.',
    src: portalTransactions,
    phone: phoneTransactions,
    alt: 'Transactions with suggested categories',
  },
  review: {
    title: 'You decide what gets posted.',
    src: portalReview,
    phone: phoneReview,
    alt: 'Journal entries and rules waiting for approval',
  },
};

function Breakdown({ title, points }: { title: string; points: Item[] }) {
  return (
    <div className="copy">
      <h2>{title}</h2>
      <div className="breakdown">
        {points.map(({ title, amount, text }, i) => (
          <details key={title} name="breakdown" open={i === 0}>
            <summary>
              {title}
              <span className="num">{amount}</span>
              <span className="sign" aria-hidden="true" />
            </summary>
            <p>{text}</p>
          </details>
        ))}
      </div>
    </div>
  );
}

function Match({ demo }: { demo: Extract<Demo, { kind: 'match' }> }) {
  return (
    <section className="story match" data-deck="2" data-index="1">
      <h2>{demo.title}</h2>
      <div className="drawing">
        <dl className="entries">
          {demo.rows.map(({ label, value }) => (
            <div className="record" key={label}>
              <dt>{label}</dt>
              <dd className="num">{value}</dd>
            </div>
          ))}
        </dl>
        <Connections count={demo.rows.length} />
        <div className="deposit">
          <div>
            <Icon name="accounts" size={22} />
            {demo.total.label}
          </div>
          <strong>{demo.total.value}</strong>
          <small data-view="0" hidden>
            Awaiting a match
          </small>
          <small data-view="1">
            <Icon name="check" /> Balances agree
          </small>
        </div>
      </div>
      <div className="mode" role="group" aria-label="Compare entries">
        <button type="button" data-choice aria-pressed={false}>
          Before matching
        </button>
        <button type="button" data-choice aria-pressed>
          After matching
        </button>
      </div>
      <div className="explain" aria-live="polite">
        <p data-view="0" hidden>
          {demo.before}
        </p>
        <p data-view="1">{demo.after}</p>
      </div>
    </section>
  );
}

function Conversation({ title, examples, logo }: { title: string; examples: Exchange[]; logo?: string }) {
  return (
    <section className="story chat" data-deck={examples.length} data-index="0">
      <div className="copy">
        <h2>{title}</h2>
        <div className="questions" role="group" aria-label="Sample questions">
          {examples.map(({ question }, i) => (
            <button type="button" key={question} data-choice aria-pressed={i === 0}>
              {question}
              <Icon name="arrowRight" size={20} />
            </button>
          ))}
        </div>
      </div>
      <div className="chat-panel" data-agent={!!logo}>
        <div className="from">
          {logo ? (
            <>
              <img src={logo} width="40" height="40" alt="" />
              Claude
            </>
          ) : (
            <>
              <Mark size={40} />
              Ducat
            </>
          )}
        </div>
        <div className="messages" aria-live="polite" aria-atomic="true">
          {examples.map(({ question, answer, detail }, i) => (
            <div key={question} data-view={i} hidden={i !== 0}>
              <div className="bubble mine">{question}</div>
              <div className="bubble">{answer}</div>
              {detail && (
                <div className="message-detail">
                  {detail.label}
                  <span className="num">{detail.value}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function ProductScreen({ screen }: { screen: Screen }) {
  const { src, alt } = productScreens[screen];
  return (
    <a className="screen-preview" href={src} target="_blank" rel="noopener" aria-label={`Enlarge screenshot. ${alt}`}>
      <img src={src} alt={alt} loading="lazy" />
    </a>
  );
}

function ProductTour({ title, steps }: NonNullable<LandingPage['tour']>) {
  return (
    <section className="story walkthrough" data-deck={steps.length} data-index="0">
      <div className="copy">
        <h2>{title}</h2>
        <ol className="tour-steps">
          {steps.map((step, i) => (
            <li key={step.title}>
              <button type="button" data-choice aria-pressed={i === 0}>
                <strong>{step.title}</strong>
                <span>{step.text}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="tour-screens" aria-live="polite">
        {steps.map((step, i) => (
          <div key={step.screen} data-view={i} hidden={i !== 0}>
            <ProductScreen screen={step.screen} />
          </div>
        ))}
      </div>
    </section>
  );
}

function Runway() {
  const { spending, received, cash } = budget;
  return (
    <section className="story runway">
      <div className="answer">
        <h2>How long will your cash last?</h2>
        <output htmlFor="monthly-spending" data-runway>
          {runway(cash, spending - received)}
        </output>
        <p>With {dollars(cash)} in the bank</p>
      </div>
      <div className="assumptions">
        <label htmlFor="monthly-spending">
          Monthly spending{' '}
          <span className="num" data-spending>
            {dollars(spending)}
          </span>
        </label>
        <input type="range" id="monthly-spending" min="55000" max="195000" defaultValue={spending} step="1000" />
        <div className="monthly-total">
          Monthly receipts<span className="num">{dollars(received)}</span>
        </div>
        <div className="monthly-total">
          Net burn
          <span className="num" data-burn>
            {dollars(spending - received)}
          </span>
        </div>
      </div>
    </section>
  );
}

function Comparison({ demo }: { demo: Extract<Demo, { kind: 'compare' }> }) {
  return (
    <section className="story runway" data-deck={demo.rows.length} data-index="0">
      <div className="answer">
        <h2>{demo.title}</h2>
        <div aria-live="polite">
          {demo.rows.map(({ name, note, result }, i) => (
            <div key={name} data-view={i} hidden={i !== 0}>
              <strong>{result}</strong>
              <p>{note}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="comparisons" role="group" aria-label={demo.title}>
        {demo.rows.map(({ name, share, label }, i) => (
          <button type="button" key={name} data-choice aria-pressed={i === 0}>
            {name}
            <span className="num">{label}</span>
            <span className="bar">
              <span style={{ width: `${share * 100}%` }} />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Example({ page }: { page: LandingPage }) {
  const demo = DEMOS[page.path];
  const logo = LOGOS[page.path];
  const shot = page.shot && SHOTS[page.shot];
  const points = page.points ?? [];
  if (page.tour) return <ProductTour {...page.tour} />;
  if ((shot || demo?.kind === 'screen') && !points.length) throw new Error(`Missing annotations on ${page.path}`);
  if (shot)
    return (
      <section className="story product-example product-shot">
        <Breakdown title={shot.title} points={points} />
        <a
          className="site-shot"
          href={shot.src}
          target="_blank"
          rel="noopener"
          aria-label={`Open full screenshot. ${shot.alt}`}
        >
          <picture>
            <source media="(max-width: 800px)" srcSet={shot.phone} width="780" height="1580" />
            <img src={shot.src} alt={shot.alt} loading="lazy" width="2448" height="1560" />
          </picture>
          <span>
            <Icon name="arrowUpRight" size={20} />
          </span>
        </a>
      </section>
    );
  if (!demo) throw new Error(`Missing example on ${page.path}`);
  switch (demo.kind) {
    case 'screen':
      return (
        <section className="story product-example">
          <Breakdown title={demo.title} points={points} />
          <ProductScreen screen={demo.screen} />
        </section>
      );
    case 'match':
      return <Match demo={demo} />;
    case 'chat':
      return <Conversation {...demo} logo={logo} />;
    case 'runway':
      return <Runway />;
    case 'compare':
      return <Comparison demo={demo} />;
  }
}

function Gallery({ section }: { section: LandingPage['sections'][number] }) {
  if ('screen' in section) {
    return (
      <section className="story walkthrough setup-guide">
        <div className="copy">
          <h2>{section.title}</h2>
          <ol className="connection-steps">
            {section.items.map(({ title, text }) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </div>
        <ProductScreen screen={section.screen} />
      </section>
    );
  }
  const { title, items, link } = section;
  return (
    <section className="story features">
      <h2>{title}</h2>
      <div className="feature-grid" data-count={items.length}>
        {items.map((item) => (
          <article key={item.title}>
            <ProductScreen screen={item.screen} />
            <h3>{item.title}</h3>
            <p>{item.text}</p>
          </article>
        ))}
      </div>
      {link && (
        <a className="site-text-link" href={link.path}>
          {link.label} <Icon name="arrowRight" />
        </a>
      )}
    </section>
  );
}

export function LandingStories({ page }: { page: LandingPage }) {
  useEffect(startStories, [page.path]);
  const gallery = page.sections.map((section) => <Gallery section={section} key={section.title} />);
  const chatExample = DEMOS[page.path]?.kind === 'chat';
  return (
    <div id="how" className="site-how">
      {chatExample && gallery}
      <Example page={page} />
      {page.conversation && <Conversation {...page.conversation} />}
      {!chatExample && gallery}
      <dialog className="screen-viewer" aria-label="Product screenshot">
        <form method="dialog">
          <button type="submit" aria-label="Close screenshot"><Icon name="x" size={21} /></button>
        </form>
      </dialog>
    </div>
  );
}
