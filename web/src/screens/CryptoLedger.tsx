import { Link } from 'react-router-dom';
import type { Connection, CryptoLedgerAccount, CryptoTransactionView, SourceTransaction } from '@florin/shared';
import { useAction, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AccountPicker } from '../ui/AccountPicker';
import { Badge, Button, ErrorState, FormError, Money, Notice, SkeletonRows } from '../ui/primitives';
import { plural } from '../lib/format';
import { Modal, useToast } from '../ui/overlay';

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

interface TokenLine {
  symbol: string | null;
  amount: string | null;
  logo: string | null;
  value: number | null;
}

/**
 * What left the wallet and what came into it, told from the side of the wallet the row belongs to. Awaken's transfers
 * say it best (a logo, a value, tokens with no price); a row without them has the tokens it was read with.
 */
function tokenFlow(txn: SourceTransaction, crypto: CryptoTransactionView | undefined): { label: string; sign: string; tokens: TokenLine[] }[] {
  const sent: TokenLine[] = [];
  const received: TokenLine[] = [];
  const fees: TokenLine[] = [];
  for (const x of crypto?.transfers ?? []) {
    const out = x.from?.sourceAccountId === txn.sourceAccountId;
    const into = x.to?.sourceAccountId === txn.sourceAccountId;
    // within this wallet, or between others
    if (out === into) continue;
    (x.kind === 'fee' ? fees : out ? sent : received).push({ symbol: x.assetSymbol, amount: x.amount, logo: x.assetLogo, value: x.value });
  }
  if (!sent.length && !received.length)
    for (const t of txn.tokens) (t.amount < 0 ? sent : received).push({ symbol: t.symbol, amount: String(Math.abs(t.amount)), logo: null, value: t.value });
  return [
    { label: 'Sent', sign: '−', tokens: sent },
    { label: 'Received', sign: '+', tokens: received },
    { label: 'Network fee', sign: '−', tokens: fees },
  ].filter((side) => side.tokens.length > 0);
}

/** The tokens a wallet sent and received, at the top of the transaction's drawer. */
export function TokenFlow({ txn }: { txn: SourceTransaction }) {
  const { api, versions, currency } = useCompany();
  const id = txn.cryptoTransactionId;
  // the same ask as CryptoBreakdown's, so it is fetched once
  const query = useQuery(() => api.cryptoTransaction(id!), [api, id, versions.transactions, versions.accounts], !!id);
  if (query.loading) return <SkeletonRows rows={2} height={36} />;
  const sides = tokenFlow(txn, query.data);
  if (!sides.length) return null;
  return (
    <dl className="token-flow">
      {sides.map((side) => (
        <div key={side.label} className="token-flow-side">
          <dt>{side.label}</dt>
          <dd>
            {side.tokens.map((t, i) => (
              <div key={i} className="token-flow-line">
                <span className="crypto-token">
                  {t.logo ? <img src={t.logo} alt="" width={18} height={18} /> : <span className="crypto-token-blank" />}
                  <span className={side.label === 'Received' ? 'pos' : undefined}>
                    {side.sign}
                    {tokens(t.amount, t.symbol)}
                  </span>
                </span>
                {t.value != null && (
                  <span className="muted">
                    <Money value={Math.abs(t.value)} currency={currency} />
                  </span>
                )}
              </div>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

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

/** Deleting a crypto wallet: what it takes out of the books, read first, then done exactly as shown. */
export function DeleteWalletDialog({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const { api, money, invalidate } = useCompany();
  const toast = useToast();
  const action = useAction();
  const query = useQuery(() => api.walletDeletion(connection.id), [api, connection.id]);
  const d = query.data;
  const closed = (d?.closedMonths.length ?? 0) > 0;

  const remove = () =>
    void action.run(async () => {
      try {
        const done = await api.deleteWallet(connection.id, d!.revision);
        invalidate('connections', 'accounts', 'transactions', 'entries', 'proposals');
        toast({
          tone: 'success',
          title: `${done.name} deleted`,
          body: `${plural(done.entries, 'entry', 'entries')} reversed and ${plural(done.transactions, 'transaction')} removed. Connect it again to start fresh.`,
        });
        onClose();
      } catch (err) {
        // the books may have moved on since: show what it would do now
        void query.reload();
        throw err;
      }
    });

  return (
    <Modal
      title={`Delete ${connection.displayName}?`}
      width={480}
      busy={action.busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={remove} busy={action.busy} disabled={!d || closed || query.refreshing}>
            Delete wallet
          </Button>
        </>
      }
    >
      {query.loading && <SkeletonRows rows={4} height={24} />}
      {query.error !== undefined && <ErrorState error={query.error} onRetry={() => void query.reload()} title="What this would change could not be worked out" />}
      {d && (
        <div className="delete-wallet">
          <p>It comes out of your books as if it had never been connected. Connect it again to read its history from the start.</p>
          <ul>
            <li>
              {plural(d.transactions, 'transaction')} removed{d.files > 0 && `, with ${plural(d.files, 'attached file')}`}
            </li>
            <li>
              {plural(d.entries, 'ledger entry', 'ledger entries')} reversed
              {d.byHand > 0 && `, ${d.byHand.toLocaleString('en-US')} of them posted by a person`}
            </li>
            {d.otherEntryCount > 0 && (
              <li>
                {d.otherEntryCount === 1 ? 'One of those is not from a transaction:' : `${d.otherEntryCount.toLocaleString('en-US')} of those are not from its transactions:`}{' '}
                {d.otherEntries.map((e) => `#${e.number} ${e.memo}`).join(', ')}
                {d.otherEntryCount > d.otherEntries.length && ' and more'}
              </li>
            )}
            {d.backToReview > 0 && <li>{plural(d.backToReview, 'matched transaction')} in your other accounts will need review again</li>}
            {d.netIncomeChange !== 0 && (
              <li>
                Net income goes {d.netIncomeChange > 0 ? 'up' : 'down'} by {money(Math.abs(d.netIncomeChange))}
              </li>
            )}
          </ul>
          {closed ? (
            <Notice tone="warn" title="Some of it is in closed months">
              Reopen {d.closedMonths.join(', ')} first, then delete the wallet.
            </Notice>
          ) : (
            <p className="muted">This cannot be undone. The old entries and their reversals stay in the ledger to look back on.</p>
          )}
        </div>
      )}
      <FormError message={action.error} />
    </Modal>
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
