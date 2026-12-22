import { useEffect, useRef, useState } from 'react';
import claude from '../assets/agents/claude.svg';
import openai from '../assets/agents/openai.png';
import gemini from '../assets/landing/gemini.svg';
import { Icon } from '../ui/Icon';
import { ChannelIcon } from './LandingChat';

interface Scene {
  id: 'iMessage' | 'Claude' | 'Codex' | 'Gemini';
  /** The heading of the sidebar, and its first row. */
  app: string;
  start: string;
  recents: readonly string[];
  placeholder: string;
  question: string;
  description: string;
  /** A text conversation answers in bubbles; an agent calls a Ducat tool and writes an answer. */
  bubbles?: readonly string[];
  tool?: string;
  lead?: string;
  rows?: readonly (readonly [string, string, string])[];
  tail?: string;
}

const SCENES: readonly Scene[] = [
  {
    id: 'iMessage',
    app: 'Messages',
    start: 'New message',
    recents: ['Ducat', 'Han Solo', 'Leia Organa', 'Lando Calrissian', 'Obi-Wan Kenobi'],
    placeholder: 'iMessage',
    question: 'how much cash do we have right now?',
    description: 'Ducat answering a text message about the cash balance',
    bubbles: [
      'You have $284,310 across Mercury, Chase and Stripe.',
      'That’s about 14 months of runway at what you’ve spent lately.',
    ],
  },
  {
    id: 'Claude',
    app: 'Claude',
    start: 'New chat',
    recents: [
      'Software spend last quarter',
      'Is the Acme invoice paid?',
      'Close the books for November',
      'Runway if we hire two more',
      'Categorize the new card charges',
    ],
    placeholder: 'Reply to Claude',
    question: 'How much did we spend on software last quarter, and what changed?',
    description: 'Claude answering a question about software spending from the Ducat ledger',
    tool: 'run_report',
    lead: 'You spent $39,922.30 on software from July through September, up $1,460.00 from the quarter before. Almost all of the increase is AWS.',
    rows: [
      ['Amazon Web Services', '$18,412.60', '+$1,140.00'],
      ['Anthropic', '$7,200.00', 'no change'],
      ['Datadog', '$3,945.00', 'no change'],
      ['Seven others', '$10,364.70', '+$320.00'],
    ],
    tail: 'Two Vercel charges are still in review, so they are not counted yet.',
  },
  {
    id: 'Codex',
    app: 'Codex',
    start: 'New task',
    recents: [
      'Categorize the new card charges',
      'Match the Stripe payouts',
      'Draft the December accruals',
      'Find duplicate vendor bills',
      'Export the trial balance',
    ],
    placeholder: 'Ask Codex',
    question: 'Categorize last week’s card charges.',
    description: 'Codex proposing categories for card charges through Ducat',
    tool: 'propose_bulk_categorization',
    lead: 'I proposed categories for 23 of the 26 charges. Nothing is posted until you approve it.',
    rows: [
      ['Software', '9 charges', '$2,140.00'],
      ['Travel', '8 charges', '$1,386.45'],
      ['Meals', '6 charges', '$412.80'],
      ['Left for you', '3 charges', '$951.00'],
    ],
    tail: 'The three I left are new vendors I could not place. They are in your review inbox.',
  },
  {
    id: 'Gemini',
    app: 'Gemini',
    start: 'New chat',
    recents: [
      'Profit so far this month',
      'Who still owes us money?',
      'Largest expenses this year',
      'Compare payroll to last year',
      'Cash forecast for the spring',
    ],
    placeholder: 'Ask Gemini',
    question: 'Are we profitable so far this month?',
    description: 'Gemini answering a question about profit from the Ducat ledger',
    tool: 'run_report',
    lead: 'Yes. You are $15,150.00 ahead for December so far, on the entries posted through yesterday.',
    rows: [
      ['Revenue', '$86,400.00', '+$4,200.00'],
      ['Expenses', '$71,250.00', '+$1,900.00'],
      ['Net income', '$15,150.00', '+$2,300.00'],
    ],
    tail: 'The last column compares with the same days of November.',
  },
];

type Phase = 'typing' | 'thinking' | 'done';

function Logo({ id, size }: { id: Scene['id']; size: number }) {
  if (id === 'iMessage') return <ChannelIcon channel="iMessage" size={size} />;
  if (id === 'Claude') return <img src={claude} alt="" width={size} height={size} />;
  if (id === 'Codex') return <img className="home-knockout" src={openai} alt="" width={size} height={size} />;
  return <img src={gemini} alt="" width={size} height={size} />;
}

/**
 * Four agents in turn, each asked about the books: the question is typed, sent, and answered from Ducat.
 * A drawing of each, not a picture of anybody's product.
 */
export function AgentChat() {
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<Phase>('typing');
  const [typed, setTyped] = useState(0);
  const [playing, setPlaying] = useState(false);
  const still = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const scene = SCENES[index]!;

  function show(next: number) {
    setIndex(next);
    setTyped(0);
    setPhase(still.current ? 'done' : 'typing');
  }

  // Play only while the window is on screen; with reduced motion, show each finished exchange instead.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      still.current = true;
      setPhase('done');
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setPlaying(!!entry?.isIntersecting), { threshold: 0.3 });
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let timer: ReturnType<typeof setTimeout>;
    if (phase === 'typing') {
      const more = typed < scene.question.length;
      timer = setTimeout(() => (more ? setTyped(typed + 1) : setPhase('thinking')), more ? (typed ? 30 : 650) : 420);
    } else if (phase === 'thinking') {
      timer = setTimeout(() => setPhase('done'), 1300);
    } else {
      timer = setTimeout(() => show((index + 1) % SCENES.length), 4400);
    }
    return () => clearTimeout(timer);
  }, [playing, phase, typed, index]);

  const sent = phase !== 'typing';
  const draft = sent ? '' : scene.question.slice(0, typed);

  return (
    <div className="home-agent" ref={root} data-agent={scene.id}>
      <div className="home-agent-switch" role="group" aria-label="Choose an agent">
        {SCENES.map(({ id }, i) => (
          <button type="button" key={id} aria-pressed={i === index} onClick={() => show(i)}>
            <Logo id={id} size={17} />
            <span>{id}</span>
          </button>
        ))}
      </div>
      <div className="home-agent-stage" key={scene.id} role="img" aria-label={scene.description}>
        <aside aria-hidden="true">
          <span className="home-agent-brand"><Logo id={scene.id} size={20} /> {scene.app}</span>
          <span className="home-agent-new"><Icon name="plus" size={15} /> {scene.start}</span>
          <small>Recents</small>
          {scene.recents.map((title, i) => (
            <span key={title} data-current={i === 0 || undefined}>{title}</span>
          ))}
        </aside>
        <div className="home-agent-main" aria-hidden="true">
          <div className="home-agent-thread">
            {sent && <p className="home-agent-you">{scene.question}</p>}
            {sent && scene.bubbles && phase === 'thinking' && (
              <p className="home-agent-bubble home-agent-dots"><i /><i /><i /></p>
            )}
            {phase === 'done' && scene.bubbles?.map((text) => (
              <p className="home-agent-bubble" key={text}>{text}</p>
            ))}
            {sent && scene.tool && (
              <span className="home-agent-tool" data-running={phase === 'thinking'}>
                <img src="/favicon.svg" alt="" width="16" height="16" /> Ducat <code>{scene.tool}</code>
                {phase === 'thinking' ? <b /> : <Icon name="check" size={14} />}
              </span>
            )}
            {phase === 'done' && scene.rows && (
              <div className="home-agent-answer">
                <p>{scene.lead}</p>
                <table>
                  <tbody>
                    {scene.rows.map(([label, amount, note]) => (
                      <tr key={label}>
                        <td>{label}</td>
                        <td>{amount}</td>
                        <td>{note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p>{scene.tail}</p>
              </div>
            )}
          </div>
          <div className="home-agent-compose">
            <span data-empty={!draft}>
              {draft || scene.placeholder}
              {draft && <u />}
            </span>
            <div>
              <span className="home-agent-chip"><Icon name="plug" size={14} /> Ducat</span>
              <i data-ready={!!draft}><Icon name="arrowRight" size={15} /></i>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
