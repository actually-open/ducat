import { Link } from 'react-router-dom';
import claudeLogo from '../assets/agents/claude.svg';
import { useDocumentTitle } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon, type IconName } from '../ui/Icon';
import { CopyButton, PageHeader } from '../ui/primitives';

const STEPS: { title: string; detail: string }[] = [
  {
    title: 'Connect Claude to Ducat',
    detail: 'Add Ducat as a connector in Claude, sign in, and choose this company. Read access is all a dashboard needs. It takes about a minute.',
  },
  {
    title: 'Say what you want to see',
    detail: 'Describe the dashboard in plain words: the numbers, the periods, the charts. No formulas, no exports, no spreadsheet to keep in step.',
  },
  {
    title: 'Claude builds it from your books',
    detail: 'Claude reads your accounts, transactions and reports through Ducat and builds the page. Ask for changes the way you would ask a person.',
  },
];

const PROMPTS = [
  'Build me a dashboard from Ducat of monthly spending and cash for the last 12 months, with a chart of each and how many months of runway we have.',
  'Show our top 10 vendors this quarter from Ducat, what we paid each, and how that changed from last quarter.',
  'Make a page of everything waiting for my review in Ducat, grouped by account, with the largest amounts first.',
  'Compare this month’s profit and loss in Ducat with the same month last year, line by line, and point out anything that moved a lot.',
];

const SEES: { icon: IconName; title: string; detail: string }[] = [
  { icon: 'bank', title: 'Accounts and balances', detail: 'Every connected bank, card, processor and wallet, and whether its balance agrees with the bank.' },
  { icon: 'transactions', title: 'Transactions', detail: 'Searchable by date, amount, account, vendor or category.' },
  { icon: 'ledger', title: 'Journal entries', detail: 'The double-entry ledger behind every number.' },
  { icon: 'reports', title: 'Reports', detail: 'Profit and loss, balance sheet and cash, for any period.' },
  { icon: 'inbox', title: 'Review queue', detail: 'What is still waiting to be categorized or approved.' },
  { icon: 'rules', title: 'Rules and contacts', detail: 'How Ducat categorizes, and who you pay and get paid by.' },
];

/** Build your own: how to have Claude make the dashboard you want from these books. */
export function BuildOwn() {
  useDocumentTitle('Build your own');
  const { company, path } = useCompany();

  return (
    <>
      <PageHeader title="Build your own" back={{ to: path(), label: 'Home' }} />

      <section className="build-hero">
        <span className="build-hero-icon" aria-hidden="true">
          <Icon name="hammer" size={24} />
        </span>
        <h2>Don’t like our dashboard? Build your own.</h2>
        <p>
          Ask Claude for the view of {company.name} you actually want. It reads your live books through Ducat and builds the dashboard for you, in minutes,
          with no code.
        </p>
        <div className="build-hero-actions">
          <Link to={path('api-keys')} className="btn btn-primary">
            <img src={claudeLogo} alt="" className="build-claude" />
            <span>Connect Claude</span>
          </Link>
          <span className="muted small">Codex, Cursor and other MCP agents work too.</span>
        </div>
      </section>

      <section className="build-section">
        <h3 className="build-section-title">How it works</h3>
        <ol className="build-steps">
          {STEPS.map((step, i) => (
            <li key={step.title} className="build-step">
              <span className="build-step-n">{i + 1}</span>
              <h4>{step.title}</h4>
              <p>{step.detail}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="build-section">
        <h3 className="build-section-title">Things to ask for</h3>
        <ul className="build-prompts">
          {PROMPTS.map((prompt) => (
            <li key={prompt} className="build-prompt">
              <Icon name="sparkle" size={15} className="build-prompt-icon" />
              <p>“{prompt}”</p>
              <CopyButton text={prompt} />
            </li>
          ))}
        </ul>
      </section>

      <section className="build-section">
        <h3 className="build-section-title">What Claude can read</h3>
        <ul className="build-sees">
          {SEES.map((item) => (
            <li key={item.title}>
              <span className="build-sees-icon" aria-hidden="true">
                <Icon name={item.icon} size={16} />
              </span>
              <span>
                <b>{item.title}</b>
                <span className="muted">{item.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <div className="build-safe">
        <Icon name="shield" size={18} />
        <p>
          <b>Your books stay yours.</b> With read access Claude can look but not change anything. If you also allow it to propose, every change still waits for
          your approval. You can disconnect it any time from <Link to={path('api-keys')}>API keys</Link>.
        </p>
      </div>
    </>
  );
}
