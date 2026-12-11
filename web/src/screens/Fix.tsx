import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import type { FixRun, Problem } from '@florin/shared';
import { timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { Button, Card, cx, EmptyState, FormError, Loadable, PageHeader, SkeletonRows, Spinner } from '../ui/primitives';

const SEVERITY: Record<Problem['severity'], string> = { high: 'Wrong in the reports', medium: 'Out of place', low: 'Housekeeping' };

/**
 * Fixing the books: what the checks find now, a button that has the assistant correct it, and what each
 * run did. A run's corrections are applied for whoever pressed the button and keep their reasons.
 */
export function FixScreen() {
  const { api, canPost, invalidate } = useCompany();
  const checks = useQuery(() => api.checks(), []);
  const runs = useQuery(() => api.fixRuns(), []);
  const start = useAction();
  const running = runs.data?.runs.find((r) => r.status === 'running') ?? null;
  useDocumentTitle('Fix the books');

  // while a run works, look in on it every few seconds; when it ends, everything it touched is reloaded
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const now = await api.fixRun(running.id).catch(() => null);
      if (now && now.status !== 'running') {
        clearInterval(timer);
        invalidate('transactions', 'entries', 'connections');
        void runs.reload();
        void checks.reload();
      }
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running?.id]);

  const fix = () =>
    start.run(async () => {
      await api.startFix();
      await runs.reload();
    });

  return (
    <div className="page fix-page">
      <PageHeader
        title="Fix the books"
        subtitle="Ducat checks the books for what is wrong, and the assistant corrects what can be corrected. Every change keeps its reason and can be reversed."
        actions={
          canPost && (
            <Button variant="primary" icon="sparkle" busy={start.busy || !!running} disabled={!!running || !checks.data?.problems.length} onClick={() => void fix()}>
              {running ? 'Fixing…' : 'Fix everything'}
            </Button>
          )
        }
      />
      <FormError message={start.error} />

      {running && (
        <Card className="fix-running">
          <Spinner size={18} />
          <div>
            <div className="fix-running-title">Fixing {running.problems.length} problem{running.problems.length === 1 ? '' : 's'}</div>
            <div className="muted">The assistant is looking into each one. This takes a few minutes; you can leave this page.</div>
          </div>
        </Card>
      )}

      <Card title="What the checks find" flush>
        <Loadable query={checks} rows={3}>
          {({ problems }) =>
            problems.length === 0 ? (
              <EmptyState icon="check" title="Nothing wrong">
                The books agree with the banks, nothing is parked in Uncategorized and the review queue is current.
              </EmptyState>
            ) : (
              <ul className="fix-problems">
                {problems.map((p) => (
                  <li key={p.code + p.title} className="fix-problem">
                    <span className={cx('fix-dot', `fix-${p.severity}`)} title={SEVERITY[p.severity]} />
                    <span className="fix-problem-text">
                      <span className="fix-problem-title">{p.title}</span>
                      <span className="fix-problem-detail">{p.detail}</span>
                    </span>
                    <span className="fix-severity">{SEVERITY[p.severity]}</span>
                  </li>
                ))}
              </ul>
            )
          }
        </Loadable>
      </Card>

      <Loadable query={runs} skeleton={<SkeletonRows rows={2} />}>
        {({ runs: list }) => (
          <>
            {list
              .filter((r) => r.status !== 'running')
              .map((r) => (
                <RunCard key={r.id} run={r} />
              ))}
          </>
        )}
      </Loadable>
    </div>
  );
}

function RunCard({ run }: { run: FixRun }) {
  const { path } = useCompany();
  return (
    <Card
      title={
        <span className="fix-run-title">
          {run.status === 'failed' ? <Icon name="alert" size={15} /> : <Icon name="check" size={15} />}
          {run.status === 'failed' ? 'Fix did not finish' : run.applied ? `${run.applied} change${run.applied === 1 ? '' : 's'} applied` : 'Nothing to change'}
        </span>
      }
      actions={<span className="muted fix-run-when">{run.startedBy} · {timeAgo(run.startedAt)}</span>}
    >
      {run.status === 'failed' ? (
        <p className="muted">{run.error}</p>
      ) : (
        <div className="fix-report">
          <Markdown text={run.summary ?? ''} />
          {run.proposed > run.applied && (
            <p>
              <Link to={path('proposals')}>{run.proposed - run.applied} left open under Proposals</Link>
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
