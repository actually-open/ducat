import { useState } from 'react';
import { Link } from 'react-router-dom';
import claude from '../assets/agents/claude.svg';
import grok from '../assets/agents/grokbot.svg';
import gemini from '../assets/landing/gemini.svg';
import muse from '../assets/agents/muse.svg';
import openai from '../assets/agents/openai.png';
import awaken from '../assets/landing/awaken.png';
import motion from '../assets/landing/florence-motion.svg';
import florence from '../assets/landing/florence-panorama.webp';
import portalHome from '../assets/landing/portal-home.webp';
import phoneHome from '../assets/landing/phone-home.webp';
import portalTransactions from '../assets/landing/portal-transactions.webp';
import portalReview from '../assets/landing/portal-review.webp';
import phoneTransactions from '../assets/landing/phone-transactions.webp';
import phoneReview from '../assets/landing/phone-approvals.webp';
import amex from '../assets/providers/amex.svg';
import bankOfAmerica from '../assets/providers/bankofamerica.svg';
import brex from '../assets/providers/brex.svg';
import chase from '../assets/providers/chase.svg';
import coinbase from '../assets/providers/coinbase.svg';
import mercury from '../assets/providers/mercury.svg';
import quickbooks from '../assets/providers/quickbooks.svg';
import ramp from '../assets/providers/ramp.svg';
import shopify from '../assets/providers/shopify.svg';
import stripe from '../assets/providers/stripe.svg';
import wellsFargo from '../assets/providers/wellsfargo.svg';
import sunset from '../assets/paintings/florence.webp';
import { CHAIN_LOGO } from '../lib/chainLogos';
import { useDocumentTitle } from '../lib/hooks';
import { GITHUB_URL, GitHubIcon } from '../site/github';
import { QUESTIONS } from '../site/home';
import { Plans } from '../site/Plans';
import { SiteFooter, SiteHeader } from '../site/SiteFrame';
import { Icon } from '../ui/Icon';
import { ChannelIcon, LandingChat } from './LandingChat';
import '../styles/home.css';

const STEPS = [
  {
    icon: 'sparkle',
    title: 'Agents',
    text: 'Ask the agent you already use about your books. It reads your ledger through Ducat.',
    portal: null,
    phone: null,
    description: 'Claude answering a question about spending from the Ducat ledger',
  },
  {
    icon: 'accounts',
    title: 'Accounts',
    text: 'Connect your bank, cards, or Stripe account to see your cash in one place.',
    portal: portalHome,
    phone: phoneHome,
    description: 'Cash balance and three months of activity',
  },
  {
    icon: 'transactions',
    title: 'Transactions',
    text: 'Your AI agent categorizes expenses and flags anything that needs a second look.',
    portal: portalTransactions,
    phone: phoneTransactions,
    description: 'Recent transactions with suggested categories',
  },
  {
    icon: 'proposals',
    title: 'Approvals',
    text: 'Review the entries your agent drafts, then approve or reject each one.',
    portal: portalReview,
    phone: phoneReview,
    description: 'Journal entries and rules awaiting approval',
  },
] as const;

/** The OpenAI logo is a PNG on a white ground, which `knockout` blends into the paper. */
const AGENTS = [
  { name: 'Claude', logo: claude, how: 'MCP connector' },
  { name: 'Codex', logo: openai, how: 'MCP server', knockout: true },
  { name: 'Muse', logo: muse, how: 'MCP server' },
  { name: 'Grok Bot', logo: grok, how: 'MCP server' },
  { name: 'Gemini', logo: gemini, how: 'MCP server' },
] as const;

const SOURCE_ROWS = [
  [
    ['Mercury', mercury],
    ['Tempo', CHAIN_LOGO.tempo],
    ['Chase', chase],
    ['Solana', CHAIN_LOGO.solana],
    ['Brex', brex],
    ['Ethereum', CHAIN_LOGO.ethereum],
    ['Stripe', stripe],
    ['Base', CHAIN_LOGO.base],
    ['American Express', amex],
    ['Arbitrum', CHAIN_LOGO.arbitrum],
  ],
  [
    ['Ramp', ramp],
    ['Coinbase', coinbase],
    ['Shopify', shopify],
    ['Hyperliquid', CHAIN_LOGO.hyperevm],
    ['QuickBooks', quickbooks],
    ['Polygon', CHAIN_LOGO.polygon],
    ['Bank of America', bankOfAmerica],
    ['Optimism', CHAIN_LOGO.optimism],
    ['Wells Fargo', wellsFargo],
    ['Avalanche', CHAIN_LOGO.avalanche],
  ],
] as const;

function GitHubLink({ children, className }: { children: string; className?: string }) {
  return (
    <a className={className} href={GITHUB_URL} target="_blank" rel="noopener">
      <GitHubIcon size={17} /> {children} <Icon name="arrowUpRight" size={15} />
    </a>
  );
}

/** Florence along the Arno, with the painted clouds drifting behind the skyline. */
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

/** The tools Ducat works with, floating around the headline. */
function Tiles() {
  return (
    <div className="home-tiles" aria-hidden="true">
      <span><img src={claude} alt="" /></span>
      <span><img className="home-knockout" src={openai} alt="" /></span>
      <span><ChannelIcon channel="iMessage" size={38} /></span>
      <span><ChannelIcon channel="Telegram" size={38} /></span>
      <span><img src={muse} alt="" /></span>
      <span><img src={grok} alt="" /></span>
    </div>
  );
}

const SOFTWARE = [
  ['Amazon Web Services', '$18,412.60', '+$1,140.00'],
  ['Anthropic', '$7,200.00', 'no change'],
  ['Datadog', '$3,945.00', 'no change'],
  ['Slack', '$2,625.00', 'no change'],
  ['Six others', '$7,739.70', '+$320.00'],
] as const;

/** An agent of the person's own, asking Ducat about the books: a drawing, not a picture of anybody's product. */
function AgentChat() {
  return (
    <div className="home-agent" role="img" aria-label={STEPS[0].description}>
      <aside aria-hidden="true">
        <span className="home-agent-brand"><img src={claude} alt="" width="20" height="20" /> Claude</span>
        <span className="home-agent-new"><Icon name="plus" size={15} /> New chat</span>
        <small>Recents</small>
        <span data-current="true">Software spend last quarter</span>
        <span>Is the Acme invoice paid?</span>
        <span>Close the books for November</span>
        <span>Runway if we hire two more</span>
        <span>Categorize the new card charges</span>
      </aside>
      <div className="home-agent-main" aria-hidden="true">
        <div className="home-agent-thread">
          <p className="home-agent-you">How much did we spend on software last quarter, and what changed?</p>
          <span className="home-agent-tool">
            <img src="/favicon.svg" alt="" width="16" height="16" /> Ducat <code>run_report</code>
            <Icon name="check" size={14} />
          </span>
          <div className="home-agent-answer">
            <p>
              You spent <strong>$39,922.30</strong> on software from October through December, up $1,460.00 from the
              quarter before. Almost all of the increase is AWS.
            </p>
            <table>
              <tbody>
                {SOFTWARE.map(([vendor, total, change]) => (
                  <tr key={vendor}>
                    <td>{vendor}</td>
                    <td>{total}</td>
                    <td>{change}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>Two December charges from Vercel are still in review, so they are not counted yet. Want me to propose categories for them?</p>
          </div>
        </div>
        <div className="home-agent-compose">
          <span>Reply to Claude</span>
          <div>
            <span className="home-agent-chip"><Icon name="plug" size={14} /> Ducat</span>
            <i><Icon name="arrowRight" size={15} /></i>
          </div>
        </div>
      </div>
    </div>
  );
}

function ProductTour() {
  const [step, setStep] = useState<(typeof STEPS)[number]>(STEPS[0]);

  return (
    <div className="home-tour lp-wrap" id="how">
      <div className="home-window">
        <div className="home-window-bar">
          <div className="home-tabs" role="group" aria-label="Explore Ducat">
            {STEPS.map((item) => (
              <button type="button" key={item.title} aria-pressed={step === item} onClick={() => setStep(item)}>
                <Icon name={item.icon} size={17} />
                {item.title}
              </button>
            ))}
          </div>
          <p aria-live="polite">{step.text}</p>
        </div>
        {step.portal ? (
          <picture>
            <source media="(max-width: 800px)" srcSet={step.phone} width="780" height="1580" />
            <img src={step.portal} width="2448" height="1560" alt={step.description} />
          </picture>
        ) : (
          <AgentChat />
        )}
      </div>
    </div>
  );
}

function Sources() {
  return (
    <section className="home-section" aria-labelledby="sources-title">
      <div className="lp-wrap">
        <h2 id="sources-title">Works with the accounts you already have</h2>
        <p className="home-sub">Connect banks, cards, payment processors and crypto wallets, or import a CSV.</p>
      </div>
      <div className="home-marquees">
        {SOURCE_ROWS.map((items, rowIndex) => (
          <div
            key={rowIndex}
            className={rowIndex % 2 === 1 ? 'home-marquee home-marquee-reverse' : 'home-marquee'}
          >
            {[false, true, true].map((hidden, copyIndex) => (
              <ul key={copyIndex} aria-hidden={hidden || undefined}>
                {items.map(([name, logo]) => (
                  <li key={name}>
                    <img src={logo} width="22" height="22" alt="" loading="lazy" /> {name}
                  </li>
                ))}
              </ul>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Agents() {
  return (
    <section className="home-section lp-wrap" aria-labelledby="agents-title">
      <h2 id="agents-title">Use the agent you already pay for</h2>
      <p className="home-sub">
        Ducat doesn’t resell tokens on the free plan. Point Claude, Codex, or any agent that speaks the Model Context
        Protocol at your ledger, or paste in an API key.
      </p>
      <ul className="home-agents">
        {AGENTS.map((agent) => (
          <li key={agent.name}>
            <img className={'knockout' in agent ? 'home-knockout' : undefined} src={agent.logo} width="24" height="24" alt="" loading="lazy" />
            <div>
              <strong>{agent.name}</strong>
              <code>{agent.how}</code>
            </div>
          </li>
        ))}
        <li>
          <Icon name="code" size={24} />
          <div>
            <strong>API key</strong>
            <code>Bring your own</code>
          </div>
        </li>
      </ul>
    </section>
  );
}

function Texting() {
  return (
    <section className="home-section home-split lp-wrap" aria-labelledby="text-title">
      <LandingChat />
      <div>
        <h2 id="text-title">Text your accountant. It texts back.</h2>
        <p className="home-sub">
          Ask a question on iMessage or Telegram and Ducat answers from your own transactions and reports. Follow-ups
          stay in the same chat.
        </p>
        <ul className="home-checks">
          <li><Icon name="check" size={17} /> Charts and reports sent to the chat</li>
          <li><Icon name="check" size={17} /> Send a receipt as a photo</li>
          <li><Icon name="check" size={17} /> Approve entries by text, up to a limit you set</li>
          <li><Icon name="check" size={17} /> Review every change, or only the unusual ones</li>
        </ul>
      </div>
    </section>
  );
}

function Source() {
  return (
    <section className="home-section lp-wrap" aria-labelledby="source-title">
      <h2 className="home-center" id="source-title">Run the whole thing yourself.</h2>
      <div className="home-fork">
        <div className="home-terminal">
          <div className="home-terminal-bar" aria-hidden="true">
            <i /><i /><i />
            <span>~/code</span>
          </div>
          <pre>
            <b>$</b> git clone {GITHUB_URL}{'\n'}
            <b>$</b> cd florin && pnpm install{'\n'}
            <b>$</b> pnpm dev:docker{'\n'}
            <span>▲ Ducat → </span><em>http://localhost:5173</em>{'\n'}
            <b>$</b> <u />
          </pre>
        </div>
      </div>
      <GitHubLink className="home-github">View on GitHub</GitHubLink>
    </section>
  );
}

export function LandingPage() {
  useDocumentTitle('Get your books done for free');

  return (
    <div className="lp home" id="top">
      <SiteHeader />

      <main>
        <section className="home-hero" aria-labelledby="lp-title">
          <div className="home-hero-inner lp-wrap">
            <Tiles />
            <a className="home-trust" href="https://awaken.tax" target="_blank" rel="noopener">
              <img src={awaken} width="17" height="17" alt="" />
              <strong>By Awaken Tax</strong>
              <span>Trusted by 40,000+ taxpayers</span>
            </a>
            <h1 id="lp-title">
              Get your books<br />
              done for free.
            </h1>
            <p className="home-lede">
              Chat with your AI accountant on iMessage or Telegram. Works across your banks, cards, crypto and more, with Claude, Codex, or your own AI agent.
            </p>
            <Link className="home-primary" to="/signup">
              Get started <Icon name="arrowRight" size={18} strokeWidth={1.9} />
            </Link>
            <GitHubLink className="home-github">Read the source on GitHub</GitHubLink>
            <p className="home-also">
              Also: <a href="#pricing">we file business taxes</a>
            </p>
          </div>
          <ProductTour />
          <Panorama />
        </section>

        <Sources />
        <Agents />
        <Texting />
        <Source />

        <section className="home-section lp-pricing lp-wrap" id="pricing" aria-labelledby="pricing-title">
          <h2 id="pricing-title">Pricing</h2>
          <Plans heading="h3" />
        </section>

        <section className="home-section lp-faq lp-wrap" id="faq" aria-labelledby="faq-title">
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

        <section className="home-section home-final lp-wrap" aria-labelledby="final-title">
          <img src={sunset} alt="" loading="lazy" />
          <h2 id="final-title">
            Hand the busywork<br />
            to your agent.
          </h2>
          <p className="home-sub">
            Ducat is free with your own AI agent or API key. Connect an account and let your agent get to work.
          </p>
          <div className="home-actions">
            <Link className="home-primary" to="/signup">
              Get started <Icon name="arrowRight" size={18} strokeWidth={1.9} />
            </Link>
            <a className="home-secondary" href={GITHUB_URL} target="_blank" rel="noopener">
              <GitHubIcon size={17} /> View on GitHub
            </a>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
