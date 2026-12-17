import { Link } from 'react-router-dom';
import type { CryptoLedgerAccount, CryptoTransactionView } from '@florin/shared';
import { useAction, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AccountPicker } from '../ui/AccountPicker';
import { Badge, Button, ErrorState, FormError, Money, Notice, SkeletonRows } from '../ui/primitives';
import { useToast } from '../ui/overlay';

/**
 * Crypto booked from Awaken's ledger (see packages/core/src/crypto-ledger.ts): what moved in a wallet transaction,
 * the lines Awaken booked for it, and where each of Awaken's accounts goes in this chart.
 */

const STATUS: Record<CryptoTransactionView['status'], { label: string; tone: 'pos' | 'warn' | 'neutral' | 'neg' }> = {
  booked: { label: "Booked from Awaken's ledger", tone: 'pos' },
  needs_mapping: { label: 'Needs mapping', tone: 'warn' },
  closed: { label: 'In a closed month', tone: 'neutral' },
  excluded: { label: 'Not booked', tone: 'neutral' },
  unbalanced: { label: "Awaken's lines do not balance", tone: 'neg' },
};

const tokens = (amount: string | null, symbol: string | null) =>
  amount == null ? (symbol ?? '') : `${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${symbol ?? ''}`.trim();

const where = (side: { name: string } | null, fallback: string) => side?.name ?? fallback;

/** The transfers and ledger impact of one wallet transaction, in its drawer. */
export function CryptoBreakdown({ id }: { id: string }) {
  const { api, versions, path, currency } = useCompany();
  const query = useQuery(() => api.cryptoTransaction(id), [api, id, versions.transactions, versions.accounts]);
  const t = query.data;
  if (query.loading) return <SkeletonRows rows={3} height={36} />;
  if (query.error !== undefined) return <ErrorState error={query.error} onRetry={() => void query.reload()} title="The crypto details could not be loaded" />;
  if (!t) return null;
  const status = STATUS[t.status];
  const debits = t.lines.reduce((n, l) => n + l.debit, 0);
  return (
    <div className="crypto-breakdown">
      <div className="crypto-breakdown-head">
        <span className="section-label">Transfers</span>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {t.status === 'needs_mapping' && (
        <Notice tone="warn" title="Waiting on account mapping" action={<Link className="btn btn-secondary btn-sm" to={path('settings/crypto')}><span>Map accounts</span></Link>}>
          One of Awaken's accounts in this transaction has no account in your chart yet. Map it once and every transaction that uses it is booked.
        </Notice>
      )}
      {t.status === 'closed' && <Notice>It falls in a closed month, so it is not booked. Reopen the month to book it.</Notice>}
      <table className="table crypto-transfers">
        <thead>
          <tr>
            <th>Moved</th>
            <th>From → to</th>
            <th className="num">Value</th>
            <th className="num">Cost basis</th>
            <th className="num">Gain</th>
          </tr>
        </thead>
        <tbody>
          {t.transfers.map((x, i) => (
            <tr key={i}>
              <td>
                <span className="crypto-token">
                  {x.assetLogo ? <img src={x.assetLogo} alt="" width={18} height={18} /> : <span className="crypto-token-blank" />}
                  {tokens(x.amount, x.assetSymbol)}
                  {x.kind === 'fee' && <Badge>Fee</Badge>}
                  {x.income ? <Badge tone="pos">Income</Badge> : null}
                </span>
              </td>
              <td className="muted">
                {where(x.from, x.kind === 'fee' ? 'Wallet' : 'Outside')} → {where(x.to, x.kind === 'fee' ? 'Network' : 'Outside')}
              </td>
              <td className="num">{x.value == null ? '—' : <Money value={x.value} currency={currency} />}</td>
              <td className="num">{x.basis == null ? '—' : <Money value={x.basis} currency={currency} />}</td>
              <td className="num">{x.gain == null ? '—' : <Money value={x.gain} currency={currency} colored sign />}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="crypto-breakdown-head">
        <span className="section-label">Ledger impact</span>
        {t.entryId && (
          <Link to={path(`ledger/${t.entryId}`)} className="link">
            View the entry
          </Link>
        )}
      </div>
      <table className="table crypto-lines">
        <thead>
          <tr>
            <th>Awaken account</th>
            <th>Booked to</th>
            <th className="num">Debit</th>
            <th className="num">Credit</th>
          </tr>
        </thead>
        <tbody>
          {t.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.awakenAccount.name}
                {l.amount && l.assetSymbol && <div className="muted small">{tokens(l.amount, l.assetSymbol)}</div>}
              </td>
              <td>{l.account ? `${l.account.code} ${l.account.name}` : <Badge tone="warn">Not mapped</Badge>}</td>
              <td className="num">{l.debit ? <Money value={l.debit} currency={currency} /> : ''}</td>
              <td className="num">{l.credit ? <Money value={l.credit} currency={currency} /> : ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={2} className="muted">
              Cost basis follows Awaken: when it recalculates, this is reversed and booked again.
            </td>
            <td className="num">
              <Money value={debits} currency={currency} />
            </td>
            <td className="num">
              <Money value={t.lines.reduce((n, l) => n + l.credit, 0)} currency={currency} />
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

const CLASS_LABEL: Record<string, string> = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', revenue: 'Revenue', expense: 'Expenses' };

/** Settings → Crypto: Awaken's chart beside Ducat's, unmapped first. */
export function CryptoMapping() {
  const { api, accounts, versions, invalidate, canPost } = useCompany();
  const toast = useToast();
  const action = useAction();
  const query = useQuery(() => api.cryptoAccounts(), [api, versions.accounts, versions.transactions]);
  const rows = query.data ?? [];

  const map = (a: CryptoLedgerAccount, to: Parameters<typeof api.mapCryptoAccount>[1]) =>
    void action.run(async () => {
      const done = await api.mapCryptoAccount(a.id, to);
      invalidate('transactions', 'entries', 'accounts');
      const said = [done.booked && `${done.booked} booked`, done.rebooked && `${done.rebooked} booked again`, done.waiting && `${done.waiting} still waiting`].filter(Boolean);
      toast({ tone: 'success', title: `${a.name} mapped`, ...(said.length ? { body: said.join(', ') } : {}) });
    });

  if (query.loading) return <SkeletonRows rows={6} height={44} />;
  if (query.error !== undefined) return <ErrorState error={query.error} onRetry={() => void query.reload()} />;
  if (!rows.length)
    return <Notice>Once a wallet syncs through Awaken, its accounts (coins, fees, income, sales) show here, each with where it goes in your chart.</Notice>;

  const waiting = rows.filter((a) => a.target === null);
  return (
    <div className="crypto-mapping">
      <FormError message={action.error} />
      {waiting.length > 0 && (
        <Notice tone="warn" title={`${waiting.length} of Awaken's accounts ${waiting.length === 1 ? 'needs' : 'need'} a place in your chart`}>
          Their transactions wait, unbooked, until they are mapped.
        </Notice>
      )}
      <table className="table">
        <thead>
          <tr>
            <th>Awaken account</th>
            <th>Kind</th>
            <th>Books to</th>
            <th className="num">Waiting</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td>{a.name}</td>
              <td className="muted">
                {CLASS_LABEL[a.classification] ?? a.classification}
                {a.subType ? ` · ${a.subType.replaceAll('_', ' ')}` : ''}
              </td>
              <td>
                <div className="crypto-map-cell">
                  {a.classification === 'asset' && (
                    <Button size="sm" variant={a.target === 'wallet' ? 'primary' : 'secondary'} disabled={!canPost || action.busy} onClick={() => map(a, { target: 'wallet' })}>
                      Each wallet's account
                    </Button>
                  )}
                  <AccountPicker
                    accounts={accounts.filter((x) => x.isActive)}
                    value={a.target === 'account' ? a.accountId : null}
                    onChange={(accountId) => map(a, { target: 'account', accountId })}
                    placeholder={a.target === 'wallet' ? 'Or one account' : 'Choose an account'}
                    disabled={!canPost || action.busy}
                    variant="inline"
                    invalid={a.target === null}
                  />
                  {a.mappedBy === 'default' && a.target !== null && <Badge>Default</Badge>}
                </div>
              </td>
              <td className="num">{a.waiting ? <Badge tone="warn">{a.waiting}</Badge> : <span className="muted">0</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
