import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { betweenWallets } from '@florin/shared';
import type { Connection, CryptoLedgerAccount, CryptoTransactionView, SourceTransaction } from '@florin/shared';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { CategoryPicker } from '../shell/AddAccount';
import { Badge, Button, Card, ErrorState, Field, FormError, Money, Notice, PageHeader, Select, SkeletonRows } from '../ui/primitives';
import { plural } from '../lib/format';
import { Modal, useToast } from '../ui/overlay';
import '../styles/quickbooks.css';

/**
 * Crypto booked from Awaken's ledger (see packages/core/src/crypto-ledger.ts): what moved in a wallet transaction,
 * the lines Awaken booked for it, and where each of Awaken's accounts goes in this chart.
 */

const STATUS: Record<CryptoTransactionView['status'], { label: string; tone: 'pos' | 'warn' | 'neutral' | 'neg' }> = {
  booked: { label: 'Booked', tone: 'pos' },
  needs_mapping: { label: 'Needs mapping', tone: 'warn' },
  closed: { label: 'In a closed month', tone: 'neutral' },
  excluded: { label: 'Not booked', tone: 'neutral' },
  unbalanced: { label: 'Its lines do not balance', tone: 'neg' },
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
 * What left the wallet and what came into it, told from the side of the wallet the row belongs to, or of them all when
 * it went from one to another. Awaken's transfers
 * say it best (a logo, a value, tokens with no price); a row without them has the tokens it was read with.
 */
function tokenFlow(txn: SourceTransaction, crypto: CryptoTransactionView | undefined): { label: string; sign: string; tokens: TokenLine[] }[] {
  const sent: TokenLine[] = [];
  const received: TokenLine[] = [];
  const fees: TokenLine[] = [];
  const across = betweenWallets(txn);
  for (const x of crypto?.transfers ?? []) {
    if (across) {
      if (x.from?.sourceAccountId === x.to?.sourceAccountId) continue;
      const line: TokenLine = { symbol: x.assetSymbol, amount: x.amount, logo: x.assetLogo, value: x.value };
      if (x.kind === 'fee') {
        fees.push(line);
        continue;
      }
      if (x.from) sent.push(line);
      if (x.to) received.push(line);
      continue;
    }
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

/** What was sent or received was for something: the account that side is booked to, chosen here. */
function PaymentCategory({ id, payment }: { id: string; payment: NonNullable<CryptoTransactionView['payment']> }) {
  const { api, accounts, invalidate, canPost } = useCompany();
  const toast = useToast();
  const action = useAction();
  const sent = payment.direction === 'sent';
  const choose = (accountId: string, name: string) =>
    void action.run(async () => {
      await api.categorizeCrypto(id, accountId);
      invalidate('transactions', 'entries');
      toast({ tone: 'success', key: 'txn', title: `Booked to ${name}` });
    });
  return (
    <Field
      label={sent ? 'What was this for?' : 'What was this from?'}
      hint={
        payment.chosen
          ? 'The gain or loss and the network fee are booked on their own.'
          : `Until you choose, it stays in ${payment.account?.name ?? 'Crypto Clearing'}. Leave it there if it moved to or from your own bank or exchange.`
      }
      error={action.error}
    >
      <CategoryPicker
        accounts={accounts}
        value={payment.chosen ? (payment.account?.id ?? null) : null}
        placeholder="Choose a category"
        label={sent ? 'What was this for?' : 'What was this from?'}
        disabled={!canPost || action.busy}
        lead={sent ? ['expense', 'cogs', 'other_expense'] : ['income', 'other_income']}
        onChange={(accountId, a) => accountId !== payment.account?.id && choose(accountId, a.name)}
      />
    </Field>
  );
}

/** The other side of a transfer or bridge, and the way to take the two apart. */
function LinkedWith({ id, txn }: { id: string; txn: CryptoTransactionView }) {
  const { api, path, invalidate, canPost } = useCompany();
  const toast = useToast();
  const action = useAction();
  const { link, recalculating } = txn;
  if (!link) return recalculating ? <Notice>The cost basis is being recalculated. This updates by itself when it is done.</Notice> : null;
  const what = link.type === 'bridge' ? 'bridge' : 'transfer';
  const other = link.with;
  const unlink = () =>
    void action.run(async () => {
      await api.unlinkCrypto(id);
      invalidate('transactions', 'entries');
      toast({ tone: 'success', key: 'txn', title: 'Unlinked. Your books update once the cost basis is recalculated' });
    });
  return (
    <>
      <Notice
        title={`Linked as a ${what}`}
        action={
          canPost && (
            <Button size="sm" onClick={unlink} busy={action.busy}>
              Unlink
            </Button>
          )
        }
      >
        {recalculating ? 'The cost basis is being recalculated. This updates by itself when it is done.' : 'The cost carries over to the other side, so it does not count as a sale.'}{' '}
        {other?.sourceTransactionId && (
          <Link to={path(`transactions?tab=all&txn=${other.sourceTransactionId}`)} className="link">
            See the other side
          </Link>
        )}
      </Notice>
      <FormError message={action.error} />
    </>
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
      <LinkedWith id={id} txn={t} />
      {t.payment && !t.link && t.status !== 'excluded' && <PaymentCategory id={id} payment={t.payment} />}
      <div className="crypto-breakdown-head">
        <span className="section-label">Transfers</span>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      {t.status === 'needs_mapping' && (
        <Notice tone="warn" title="Waiting on account mapping" action={<Link className="btn btn-secondary btn-sm" to={path('crypto')}><span>Map accounts</span></Link>}>
          A crypto account in this transaction has no account in your chart yet. Map it once and every transaction that uses it is booked.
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
            <th>Account</th>
            <th className="num">Debit</th>
            <th className="num">Credit</th>
          </tr>
        </thead>
        <tbody>
          {t.lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.account ? `${l.account.code} ${l.account.name}` : <Badge tone="warn">Not mapped</Badge>}
                <div className="muted small">{[l.awakenAccount.name, l.amount && l.assetSymbol ? tokens(l.amount, l.assetSymbol) : null].filter(Boolean).join(' · ')}</div>
              </td>
              <td className="num">{l.debit ? <Money value={l.debit} currency={currency} /> : ''}</td>
              <td className="num">{l.credit ? <Money value={l.credit} currency={currency} /> : ''}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td className="muted">
              When its cost basis is recalculated, this is reversed and booked again.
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

type CryptoTarget = Parameters<ReturnType<typeof useCompany>['api']['mapCryptoAccount']>[1];

/** What a sale brought in, and what the assets sold had cost: in one account they leave only the gain or loss. */
const isGain = (a: CryptoLedgerAccount) =>
  a.type === 'cost_of_goods_sold' ? !a.subType : a.classification === 'revenue' && (a.subType === 'investments' || a.subType === 'sales');

const mappedCount = (rows: CryptoLedgerAccount[]) => `${rows.filter((a) => a.target !== null).length} of ${rows.length} mapped`;

/** More → Crypto: each of Awaken's accounts with the one it books to here, those in use first. */
export function CryptoMapping() {
  const { api, accounts, versions, invalidate, canPost } = useCompany();
  const toast = useToast();
  const action = useAction();
  useDocumentTitle('Crypto');
  const query = useQuery(() => api.cryptoAccounts(), [api, versions.accounts, versions.transactions]);
  const [separately, setSeparately] = useState(false);
  const rows = query.data ?? [];
  const chart = accounts.filter((x) => x.isActive);

  const map = (group: CryptoLedgerAccount[], name: string, to: CryptoTarget) =>
    void action.run(async () => {
      const done = await api.mapCryptoAccount(group[0]!.id, to, group.slice(1).map((a) => a.id));
      invalidate('transactions', 'entries', 'accounts');
      const said = [done.booked && `${done.booked} booked`, done.rebooked && `${done.rebooked} booked again`, done.waiting && `${done.waiting} still waiting`].filter(Boolean);
      toast({ tone: 'success', title: `${name} mapped`, ...(said.length ? { body: said.join(', ') } : {}) });
    });

  const gain = rows.filter(isGain);
  // already sent to different accounts by someone: shown as they are
  const differ = new Set(gain.filter((a) => a.target !== null).map((a) => a.accountId ?? a.target)).size > 1;
  const joined = gain.length > 1 && !differ && !separately;
  const single = joined ? rows.filter((a) => !isGain(a)) : rows;
  const used = single.filter((a) => a.lines > 0);
  const unused = single.filter((a) => a.lines === 0);

  const line = (key: string, name: string, about: ReactNode, group: CryptoLedgerAccount[]) => {
    const first = group.find((a) => a.target !== null) ?? group[0]!;
    const unmapped = group.some((a) => a.target === null);
    // the others in a waiting transaction have a place already: only the one without is what it waits on
    const waiting = unmapped ? Math.max(...group.map((a) => a.waiting)) : 0;
    return (
      <div className="qb-map" key={key}>
        <span>
          {name}
          <span className="qb-muted"> · {about}</span>
          {waiting > 0 && (
            <>
              {' '}
              <Badge tone="warn">{waiting.toLocaleString('en-US')} waiting</Badge>
            </>
          )}
        </span>
        <Select
          disabled={!canPost || action.busy}
          aria-label={`Ducat account for ${name}`}
          value={unmapped ? '' : first.target === 'wallet' ? 'wallet' : (first.accountId ?? '')}
          onChange={(e) => {
            const v = e.target.value;
            if (v) map(group, name, v === 'wallet' ? { target: 'wallet' } : { target: 'account', accountId: v });
          }}
        >
          {unmapped && <option value="">Choose an account</option>}
          {group.every((a) => a.classification === 'asset') && <option value="wallet">Each wallet’s own account</option>}
          {chart.map((x) => (
            <option key={x.id} value={x.id}>
              {x.code} · {x.name}
            </option>
          ))}
        </Select>
      </div>
    );
  };
  const one = (a: CryptoLedgerAccount) => line(a.id, a.name, CLASS_LABEL[a.classification] ?? a.classification, [a]);

  return (
    <>
      <PageHeader title="Crypto" subtitle="Where each kind of crypto activity is booked." actions={rows.length > 0 && <Badge tone={rows.some((a) => a.target === null && a.waiting > 0) ? 'warn' : 'neutral'}>{mappedCount(rows)}</Badge>} />
      <div className="qb">
        <FormError message={action.error} />
        {query.loading ? (
          <SkeletonRows rows={6} height={44} />
        ) : query.error !== undefined ? (
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        ) : !rows.length ? (
          <Notice>Once a wallet syncs, its coins, fees, income and gains show here, each with where it goes in your chart.</Notice>
        ) : (
          <>
            {(gain.length > 0 || used.length > 0) && (
              <Card title="In use">
                <p className="qb-muted">Changing one books its past transactions again to match.</p>
                {joined && line('gain', 'Gain or loss on sales and swaps', 'what it sold for, less what it cost', gain)}
                {used.map(one)}
                {gain.length > 1 && !differ && (
                  <p className="qb-muted">
                    <button type="button" className="link" onClick={() => setSeparately(!separately)}>
                      {separately ? 'Map the gain or loss as one' : 'Map sales and cost separately'}
                    </button>
                  </p>
                )}
              </Card>
            )}
            {unused.length > 0 && (
              <Card title="Not used yet">
                <p className="qb-muted">None of your transactions use these. They matter only if one ever does.</p>
                <details>
                  <summary>Show {plural(unused.length, 'account')}</summary>
                  {unused.map(one)}
                </details>
              </Card>
            )}
          </>
        )}
      </div>
    </>
  );
}
