import { type FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import awaken from '../assets/landing/awaken.png';
import motion from '../assets/landing/florence-motion.svg';
import florence from '../assets/landing/florence-panorama.webp';
import income from '../assets/landing/income.jpg';
import payments from '../assets/landing/payments.jpg';
import summary from '../assets/landing/summary.jpg';
import { client } from '../lib/api';
import { useAction, useDocumentTitle } from '../lib/hooks';
import { Icon, Mark } from '../ui/Icon';
import { LandingChat } from './LandingChat';
import '../styles/landing.css';

const STEPS = [
  {
    art: payments,
    title: 'Link your accounts',
    text: 'Connect your bank, cards, or Stripe account. You can also import a CSV.',
  },
  {
    art: income,
    title: 'Use your AI agent',
    text: 'Your agent categorizes expenses and drafts journal entries.',
  },
  {
    art: summary,
    title: 'Review by text',
    text: 'Check your balance or approve an entry in iMessage or Telegram.',
  },
];

const QUESTIONS = [
  {
    question: 'What’s free?',
    answer: 'Ducat’s bookkeeping is free, from importing transactions to closing the month. Your AI provider may charge separately.',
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
      <Mark size={38} />
      Ducat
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

function Waitlist() {
  const { busy, error, run, setError } = useAction();
  const [joined, setJoined] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const email = String(new FormData(event.currentTarget).get('email')).trim();
    void run(async () => {
      const result = await client.joinWaitlist(email);
      if (!result?.joined) throw new Error('We couldn’t confirm your spot. Please try again.');
      setJoined(true);
    });
  }

  return (
    <div className="lp-waitlist">
      {joined ? (
        <p className="lp-confirm" role="status" id="waitlist" tabIndex={-1}>
          <Icon name="check" size={22} /> You’re on the waitlist.
        </p>
      ) : (
        <form onSubmit={submit} aria-label="Join the waitlist" aria-busy={busy}>
          <input
            id="waitlist"
            type="email"
            name="email"
            aria-label="Email address"
            placeholder="Enter your email"
            autoComplete="email"
            maxLength={254}
            required
            readOnly={busy}
            onChange={() => setError(null)}
            aria-describedby={error ? 'waitlist-error' : undefined}
          />
          <button type="submit" disabled={busy}>
            {busy ? 'Joining…' : 'Join waitlist'} <Icon name="arrowRight" size={19} strokeWidth={1.9} />
          </button>
        </form>
      )}
      {error && <p className="lp-error" id="waitlist-error" role="alert">{error}</p>}
    </div>
  );
}

export function LandingPage() {
  useDocumentTitle('Get your books done for free');

  return (
    <div className="lp" id="top">
      <header className="lp-nav lp-wrap">
        <Brand />
        <nav aria-label="Main">
          <a href="#how">How it works</a>
          <a href="#faq">FAQ</a>
          <Link className="lp-sign-in" to="/login">
            Sign in <Icon name="arrowUpRight" size={17} strokeWidth={1.9} />
          </Link>
        </nav>
        <FlorentineLily />
      </header>

      <main>
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-hero-inner lp-wrap">
            <div className="lp-intro">
              <h1 id="lp-title">
                Get your books<br />
                done <span>for free.</span>
              </h1>
              <p className="lp-lede">
                Chat with your AI accountant on iMessage or Telegram. Use Ducat with Claude, Codex, or your own AI agent.
              </p>
              <Waitlist />
            </div>
            <div className="lp-panorama" aria-hidden="true">
              <img src={florence} fetchPriority="high" alt="" />
              <img className="lp-motion" src={motion} alt="" />
            </div>
            <LandingChat />
          </div>
        </section>

        <section className="lp-how lp-wrap" id="how" aria-labelledby="how-title">
          <h2 id="how-title">How it works</h2>
          <ol>
            {STEPS.map(({ art, title, text }) => (
              <li key={title}>
                <img src={art} width="112" height="112" alt="" loading="lazy" />
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </section>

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
        <a className="lp-by" href="https://awaken.tax" target="_blank" rel="noopener">
          by <img src={awaken} alt="" width="14" height="14" /> Awaken
        </a>
        <nav aria-label="Footer">
          <a href="#waitlist">
            Join waitlist <Icon name="arrowUpRight" size={15} />
          </a>
          <Link to="/login">Sign in</Link>
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
        <small>© {new Date().getFullYear()} Ducat. Ducat does not provide tax or accounting advice.</small>
      </footer>
    </div>
  );
}
