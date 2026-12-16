import { useCallback, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { client } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useSession } from '../state/session';
import { Wordmark } from '../ui/Icon';
import { DebouncedSearch, EmptyState, ErrorState, Spinner } from '../ui/primitives';

/**
 * For customer service: the companies whose owners let Ducat's staff see their books. A company that has the
 * setting off is not listed and cannot be opened, whoever asks.
 */
export function Support() {
  const { session } = useSession();
  const [q, setQ] = useState('');
  const commit = useCallback((text: string) => setQ(text.trim()), []);
  const superuser = !!session?.user.superuser;
  const companies = useQuery(() => client.supportCompanies(q || undefined), ['support-companies', q], superuser);
  if (!superuser) return <Navigate to="/" replace />;
  const own = session?.companies[0];

  return (
    <div className="auth">
      <div className="auth-brand">
        <Wordmark size={26} />
      </div>
      <div className="auth-card support-card">
        <h1 className="auth-title">Customer service</h1>
        <p className="muted small">
          Companies that allow customer service to see their books. You can read them and change nothing, and every visit is written to the company’s audit log.
        </p>
        <div style={{ marginTop: 16 }}>
          <DebouncedSearch value={q} onCommit={commit} placeholder="Company name, or a member’s email" />
        </div>
        {companies.error !== undefined ? (
          <ErrorState error={companies.error} onRetry={() => void companies.reload()} />
        ) : !companies.data ? (
          <div className="center-pad">
            <Spinner size={20} />
          </div>
        ) : companies.data.length === 0 ? (
          <EmptyState icon="search" title={q ? 'No company matches' : 'No company allows this yet'}>
            A company appears here only while its owner has the customer service setting on.
          </EmptyState>
        ) : (
          <div className="support-list">
            {companies.data.map((c) => (
              <Link key={c.id} to={`/c/${c.id}`} className="support-row">
                <span className="support-row-name">{c.name}</span>
                <span className="muted small">{c.owners.join(', ') || 'No owner'}{c.plan === 'verified' ? ' · Verified plan, reviewed by us' : ''}</span>
              </Link>
            ))}
          </div>
        )}
        {own && (
          <p className="auth-switch">
            <Link to={`/c/${own.id}`}>Back to {own.name}</Link>
          </p>
        )}
      </div>
    </div>
  );
}
