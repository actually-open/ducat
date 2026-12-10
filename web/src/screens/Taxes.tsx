import { Link } from 'react-router-dom';
import { plural } from '../lib/format';
import { useDocumentTitle } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon, type IconName } from '../ui/Icon';
import { PageHeader } from '../ui/primitives';

const STEPS: { icon: IconName; title: string; detail: string }[] = [
  { icon: 'ledger', title: 'You keep the books in Ducat', detail: 'Connect your accounts and approve what Ducat categorizes. That is all we need from you.' },
  { icon: 'taxes', title: 'We prepare your return', detail: 'Your return is drawn up from the books you already keep here.' },
  { icon: 'check', title: 'An enrolled professional files it', detail: 'A credentialed tax professional reviews the return and files it for you.' },
];

/** Taxes: what Ducat does with the books at tax time. */
export function Taxes() {
  useDocumentTitle('Taxes');
  const { company, path } = useCompany();
  const waiting = company.counts.needs_review;

  return (
    <>
      <PageHeader title="Taxes" />
      <section className="taxes-hero">
        <span className="taxes-hero-icon" aria-hidden="true">
          <Icon name="taxes" size={26} />
        </span>
        <h2>We’ll do your taxes.</h2>
        <p>Ducat prepares {company.name}’s return from your books, and an enrolled professional does the filing.</p>
      </section>

      <ol className="taxes-steps">
        {STEPS.map((step, i) => (
          <li key={step.title} className="taxes-step">
            <span className="taxes-step-icon" aria-hidden="true">
              <Icon name={step.icon} size={18} />
            </span>
            <span className="taxes-step-n">Step {i + 1}</span>
            <h3>{step.title}</h3>
            <p>{step.detail}</p>
          </li>
        ))}
      </ol>

      <div className={waiting > 0 ? 'taxes-ready is-waiting' : 'taxes-ready'}>
        <Icon name={waiting > 0 ? 'history' : 'check'} size={16} />
        {waiting > 0 ? (
          <span>
            {plural(waiting, 'transaction')} still {waiting === 1 ? 'needs' : 'need'} review before your books are ready.{' '}
            <Link to={path('transactions')}>Review them</Link>
          </span>
        ) : (
          <span>Your books are up to date. Nothing is waiting on you.</span>
        )}
      </div>
    </>
  );
}
