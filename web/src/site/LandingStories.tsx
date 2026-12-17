import { useEffect, type CSSProperties } from 'react';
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
import { ConnectionArt, Connections, Statement } from './Illustrations';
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

function Folio({ demo, points }: { demo: Extract<Demo, { kind: 'folio' }>; points: Item[] }) {
  return (
    <section className="story filing" data-deck={points.length} data-index="0">
      <div className="folios" aria-hidden="true">
        <div className="folder">
          {demo.sheets.map(({ heading, rows }, i) => (
            <div key={i} className="paper" data-view={i} hidden={i !== 0}>
              <div className="folio-brand">
                <Mark />
                Ducat <span>{demo.period}</span>
              </div>
              <h3>{heading}</h3>
              {rows.map(({ label, value }) => (
                <div className="line" key={label}>
                  {label}
                  <b>{value}</b>
                </div>
              ))}
            </div>
          ))}
          <div className="pocket" />
        </div>
      </div>
      <div className="filing-copy">
        <h2>{demo.title}</h2>
        <div className="phase" aria-live="polite" aria-atomic="true">
          {points.map(({ title, text }, i) => (
            <div key={title} data-view={i} hidden={i !== 0}>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
        <div className="switches">
          <button type="button" aria-label="Previous step" data-turn="-1">
            <Icon name="arrowLeft" size={20} />
          </button>
          <span className="num" data-counter>
            1 of {points.length}
          </span>
          <button type="button" aria-label="Next step" data-turn="1">
            <Icon name="arrowRight" size={20} />
          </button>
        </div>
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
  if ((shot || demo?.kind === 'statement') && !points.length) throw new Error(`Missing annotations on ${page.path}`);
  if (shot)
    return (
      <section className="story scenic product-shot">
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
    case 'statement':
      return (
        <section className="story scenic">
          <Breakdown title={demo.title} points={points} />
          <Statement demo={demo} logo={logo} />
        </section>
      );
    case 'match':
      return <Match demo={demo} />;
    case 'folio':
      if (points.length !== demo.sheets.length) throw new Error(`Missing document or step on ${page.path}`);
      return <Folio demo={demo} points={points} />;
    case 'chat':
      return <Conversation {...demo} logo={logo} />;
    case 'runway':
      return <Runway />;
    case 'compare':
      return <Comparison demo={demo} />;
  }
}

function Gallery({ section, logo }: { section: LandingPage['sections'][number]; logo?: string }) {
  const { title, items, link } = section;
  const position = (i: number) => ({ '--pos': `${(100 * i) / (items.length - 1)}%` }) as CSSProperties;
  return (
    <section className="story loggia" data-deck={logo && items.length} data-index="0">
      <h2>{title}</h2>
      {logo ? (
        <>
          <div className="bays" role="group" aria-label="Connection steps">
            {items.map((item, i) => (
              <button className="bay" type="button" key={item.title} data-choice aria-pressed={i === 0}>
                <span className="fresco" style={position(i)} aria-hidden="true">
                  <ConnectionArt index={i} logo={logo} />
                </span>
                <span className="caption">{item.title}</span>
              </button>
            ))}
          </div>
          <div className="step-text" aria-live="polite">
            {items.map((item, i) => (
              <p key={item.title} data-view={i} hidden={i !== 0}>
                {item.text}
              </p>
            ))}
          </div>
        </>
      ) : (
        <div className="panorama" data-count={items.length}>
          {items.map(({ title, text }, i) => (
            <div key={title}>
              <div className="fresco" style={position(i)} />
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      )}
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
  return (
    <div id="how" className="site-how">
      <Example page={page} />
      {page.conversation && <Conversation {...page.conversation} />}
      {page.sections.map((section) => (
        <Gallery section={section} logo={LOGOS[page.path]} key={section.title} />
      ))}
    </div>
  );
}
