import { Fragment } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { SourceTransaction, ViewBlockOut, ViewSummary } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day, plural, timeAgo } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { FiguresChart, FiguresLegend } from '../ui/charts';
import { Icon } from '../ui/Icon';
import { Markdown } from '../ui/Markdown';
import { useConfirm, useToast } from '../ui/overlay';
import { Button, Card, cx, EmptyState, LinkButton, Loadable, Money, PageHeader, SkeletonRows } from '../ui/primitives';
import { TxnAvatar } from './Transactions';

type TxnBlock = Extract<ViewBlockOut, { type: 'transactions' }>;
type StatBlock = Extract<ViewBlockOut, { type: 'stat' }>;
type LinkBlock = Extract<ViewBlockOut, { type: 'link' }>;

const TAB_STATUS: Record<TxnBlock['tab'], string | undefined> = {
  review: 'needs_review',
  proposed: 'proposed',
  posted: 'posted',
  excluded: 'excluded',
  all: undefined,
};

/** Stats and links side by side read as one row: consecutive ones are put together. */
type Group = { kind: 'stats'; items: StatBlock[] } | { kind: 'links'; items: LinkBlock[] } | { kind: 'one'; block: ViewBlockOut };
function group(blocks: ViewBlockOut[]): Group[] {
  const out: Group[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.type === 'stat') {
      if (last?.kind === 'stats') last.items.push(b);
      else out.push({ kind: 'stats', items: [b] });
    } else if (b.type === 'link') {
      if (last?.kind === 'links') last.items.push(b);
      else out.push({ kind: 'links', items: [b] });
    } else out.push({ kind: 'one', block: b });
  }
  return out;
}

/**
 * A view the assistant wrote for an answer, opened from a link in a message: its text, figures and
 * charts as they were made, and its transactions as they are now.
 */
export function ViewScreen() {
  const { viewId = '' } = useParams();
  const { api, path } = useCompany();
  const view = useQuery(() => api.view(viewId), [viewId]);
  const navigate = useNavigate();
  const remove = useDeleteView(() => navigate(path('views')));
  useDocumentTitle(view.data?.title ?? 'View');
  return (
    <div className="page view-page">
      <Loadable query={view} skeleton={<SkeletonRows rows={5} height={64} />}>
        {(v) => (
          <>
            <PageHeader
              title={v.title}
              subtitle={
                <span className="view-byline">
                  <Icon name="sparkle" size={13} />
                  Made by {v.createdBy} · {day(v.createdAt.slice(0, 10))}
                </span>
              }
              back={{ to: path('views'), label: 'Views' }}
              actions={remove && <Button variant="ghost" icon="trash" onClick={() => void remove(v)}>Delete</Button>}
            />
            <div className="view-blocks">
              {group(v.blocks).map((g, i) => (
                <Fragment key={i}>
                  {g.kind === 'stats' && (
                    <div className="view-stats">
                      {g.items.map((s) => (
                        <div key={s.label} className="view-stat">
                          <span className="view-stat-label">{s.label}</span>
                          <span className={cx('view-stat-value num', s.tone === 'up' && 'pos', s.tone === 'down' && 'neg')}>{s.value}</span>
                          {s.note && <span className="view-stat-note">{s.note}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                  {g.kind === 'links' && (
                    <div className="view-links">
                      {g.items.map((l) => (
                        <LinkButton key={l.path + l.label} to={l.path} icon="arrowRight">
                          {l.label}
                        </LinkButton>
                      ))}
                    </div>
                  )}
                  {g.kind === 'one' && <Block block={g.block} />}
                </Fragment>
              ))}
            </div>
          </>
        )}
      </Loadable>
    </div>
  );
}

function Block({ block }: { block: ViewBlockOut }) {
  switch (block.type) {
    case 'text':
      return (
        <div className="view-text">
          <Markdown text={block.text.replace(/\[([^\]\n]+)\]\((?!\/c\/)[^)\s]*\)/g, '$1')} />
        </div>
      );
    case 'chart':
      return (
        <Card className="view-chart">
          <div className="view-chart-head">
            <h2 className="card-title">{block.spec.title}</h2>
            {block.spec.subtitle && <p className="muted">{block.spec.subtitle}</p>}
            <FiguresLegend spec={block.spec} />
          </div>
          <FiguresChart spec={block.spec} height={block.spec.kind === 'bar' ? undefined : 260} />
        </Card>
      );
    case 'transactions':
      return <TransactionsBlock block={block} />;
    default:
      return null;
  }
}

/** A search, run each time the view is opened: what the person may see, as it is now. */
function TransactionsBlock({ block }: { block: TxnBlock }) {
  const { api, path, currency, company } = useCompany();
  const companyId = company.id;
  const query = useQuery(
    () =>
      api.transactions({
        status: TAB_STATUS[block.tab],
        text: block.text,
        from: block.from,
        to: block.to,
        sourceAccountId: block.sourceAccountId,
        minAmount: block.minAmount ? Math.round(block.minAmount * 100) : undefined,
        limit: block.limit,
      }),
    [block.path, block.limit],
  );
  return (
    <Card
      flush
      title={block.title ?? 'Transactions'}
      actions={
        <LinkButton to={block.path} size="sm" variant="ghost">
          {query.data && query.data.total > block.limit ? `See all ${query.data.total.toLocaleString('en-US')}` : 'Open'}
        </LinkButton>
      }
    >
      <Loadable query={query} rows={Math.min(block.limit, 5)}>
        {({ transactions }) =>
          transactions.length === 0 ? (
            <EmptyState title="No transactions match">Nothing matches these filters right now.</EmptyState>
          ) : (
            <ul className="view-txns">
              {transactions.map((t: SourceTransaction) => {
                const name = t.merchantName ?? t.description;
                return (
                  <li key={t.id}>
                    <Link to={path(`transactions?tab=all&txn=${t.id}`)} className="view-txn">
                      <TxnAvatar name={name} logo={t.logo} companyId={companyId} />
                      <span className="view-txn-main">
                        <span className="view-txn-name">{name}</span>
                        <span className="view-txn-meta">
                          {day(t.date)} · {t.sourceAccountName}
                          {t.status === 'needs_review' ? ' · Needs review' : ''}
                        </span>
                      </span>
                      <Money value={t.amount} currency={t.currency ?? currency} colored />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )
        }
      </Loadable>
      {query.data && query.data.total > 0 && <p className="view-txns-foot muted">{plural(query.data.total, 'transaction')} in all</p>}
    </Card>
  );
}

/** Ask, then delete a view and its link. Null for someone who cannot change the books. */
function useDeleteView(after: () => void): ((v: { id: string; title: string }) => Promise<void>) | null {
  const { api, canPost } = useCompany();
  const confirm = useConfirm();
  const toast = useToast();
  if (!canPost) return null;
  return async (v) => {
    const ok = await confirm({
      title: 'Delete this view?',
      body: `“${v.title}” will be deleted, and the link to it will stop working everywhere it was sent, previews included.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteView(v.id);
      toast({ tone: 'success', title: 'View deleted' });
      after();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not delete the view', body: errorMessage(err) });
    }
  };
}

/** Every view the assistant made for this company, newest first. */
export function ViewsScreen() {
  const { api, path, company } = useCompany();
  const views = useQuery(() => api.views(), []);
  const remove = useDeleteView(() => void views.reload());
  useDocumentTitle('Views');
  return (
    <div className="page">
      <PageHeader
        title="Views"
        subtitle="Pages the assistant made to answer a question: charts and transactions together, opened from a link in a message."
      />
      <Loadable query={views} skeleton={<SkeletonRows rows={4} height={72} />}>
        {({ views: list }) =>
          list.length === 0 ? (
            <EmptyState icon="sparkle" title="No views yet">
              Text Ducat or ask the assistant something like “show me Stripe over time with the latest payouts”, and the page it makes appears here.
            </EmptyState>
          ) : (
            <div className="views-grid">
              {list.map((v: ViewSummary) => (
                <div key={v.id} className="view-tile">
                  <Link to={path(`v/${v.id}`)} className="view-tile-link">
                    <span className="view-tile-thumb">
                      {v.chartId ? (
                        <img src={`/api/c/${company.id}/charts/${v.chartId}/image.png`} alt="" loading="lazy" />
                      ) : (
                        <span className="view-tile-card">{v.title}</span>
                      )}
                    </span>
                    <span className="view-tile-title">{v.title}</span>
                    {v.description && <span className="view-tile-desc">{v.description}</span>}
                    <span className="view-tile-meta">
                      {v.createdBy} · {timeAgo(v.createdAt)}
                      {v.charts ? ` · ${plural(v.charts, 'chart')}` : ''}
                      {v.transactionLists ? ` · ${plural(v.transactionLists, 'list')}` : ''}
                    </span>
                  </Link>
                  {remove && (
                    <button type="button" className="view-tile-delete" title="Delete this view" aria-label={`Delete ${v.title}`} onClick={() => void remove(v)}>
                      <Icon name="trash" size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )
        }
      </Loadable>
    </div>
  );
}
