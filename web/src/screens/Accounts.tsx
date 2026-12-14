import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { Account, AccountType } from '@florin/shared';
import { downloadCsv } from '../lib/csv';
import { isIsoDay, rangePresets, startOfFiscalYear } from '../lib/dates';
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_ORDER, ACCOUNT_TYPE_SINGULAR, day, decimal, fullDay, humanize } from '../lib/format';
import { useAction, useDocumentTitle, useQuery, useQueryParams } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AddAccountModal } from '../shell/AddAccount';
import { Modal, useToast } from '../ui/overlay';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  IconButton,
  Input,
  Loadable,
  Money,
  PageHeader,
  SearchInput,
  Select,
  SkeletonRows,
  Switch,
} from '../ui/primitives';

export function Accounts() {
  useDocumentTitle('Chart of accounts');
  const { api, versions, currency, canPost, path } = useCompany();
  const navigate = useNavigate();
  const [showInactive, setShowInactive] = useState(false);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);

  const query = useQuery(() => api.accounts({ includeInactive: true }), [api], true, [versions.accounts, versions.entries]);

  const groups = useMemo(() => {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = (query.data ?? []).filter((a) => (showInactive || a.isActive) && words.every((w) => `${a.code} ${a.name} ${a.description ?? ''}`.toLowerCase().includes(w)));
    return ACCOUNT_TYPE_ORDER.map((type) => {
      const list = all.filter((a) => a.type === type).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
      return { type, list, total: list.reduce((sum, a) => sum + a.balance, 0) };
    }).filter((g) => g.list.length > 0);
  }, [query.data, showInactive, text]);

  const inactiveCount = (query.data ?? []).filter((a) => !a.isActive).length;

  return (
    <>
      <PageHeader
        title="Chart of accounts"
        actions={
          canPost && (
            <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
              Add account
            </Button>
          )
        }
      />
      <div className="toolbar">
        <SearchInput value={text} onChange={setText} placeholder="Filter by name or code" width={280} />
        {inactiveCount > 0 && (
          <label className="toggle-label">
            <Switch checked={showInactive} onChange={setShowInactive} label="Show inactive accounts" />
            <span>Show {inactiveCount} inactive</span>
          </label>
        )}
      </div>

      <Loadable query={query} skeleton={<Card flush><SkeletonRows rows={10} /></Card>}>
        {() =>
          groups.length === 0 ? (
            <Card>
              <EmptyState icon="search" title="No accounts match">
                Try a different name or code.
              </EmptyState>
            </Card>
          ) : (
            <div className="stack">
              {groups.map((group) => (
                <Card key={group.type} flush>
                  <div className="group-head">
                    <h2 className="card-title">{ACCOUNT_TYPE_LABEL[group.type]}</h2>
                    <Money value={group.total} currency={currency} className="group-total" />
                  </div>
                  <table className="table accounts-table">
                    <tbody>
                      {group.list.map((a) => (
                        <tr
                          key={a.id}
                          className={cx('row-click', !a.isActive && 'is-inactive')}
                          tabIndex={0}
                          onClick={() => navigate(path(`chart/${a.id}`))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') navigate(path(`chart/${a.id}`));
                          }}
                        >
                          <td className="col-code muted">{a.code}</td>
                          <td className="txn-desc">
                            <span className={cx('txn-title', a.parentId && 'is-child')}>
                              {a.name}
                              {!a.isActive && <Badge>Inactive</Badge>}
                            </span>
                            {a.description && <span className="txn-sub">{a.description}</span>}
                          </td>
                          <td className="muted col-subtype">{a.subtype ? humanize(a.subtype) : ''}</td>
                          <td className="num col-amount">
                            <Money value={a.balance} currency={currency} className={a.balance === 0 ? 'faint' : undefined} />
                          </td>
                          <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                            {canPost && <IconButton icon="more" label={`Edit ${a.name}`} className="row-action" onClick={() => setEditing(a)} />}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              ))}
            </div>
          )
        }
      </Loadable>

      {adding && <AddAccountModal existing={query.data ?? []} onClose={() => setAdding(false)} />}
      {editing && <EditAccountModal account={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function EditAccountModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const { api, invalidate } = useCompany();
  const toast = useToast();
  const [name, setName] = useState(account.name);
  const [description, setDescription] = useState(account.description ?? '');
  const [active, setActive] = useState(account.isActive);
  const action = useAction();

  const changed = name.trim() !== account.name || (description.trim() || null) !== (account.description ?? null) || active !== account.isActive;

  const submit = () =>
    action.run(async () => {
      await api.updateAccount(account.id, {
        ...(name.trim() !== account.name ? { name: name.trim() } : {}),
        ...((description.trim() || null) !== (account.description ?? null) ? { description: description.trim() || null } : {}),
        ...(active !== account.isActive ? { isActive: active } : {}),
      });
      invalidate('accounts');
      toast({ tone: 'success', title: active || !account.isActive ? `Saved ${name.trim()}` : `${name.trim()} deactivated` });
      onClose();
    });

  return (
    <Modal
      title={`${account.code} ${account.name}`}
      description={`${ACCOUNT_TYPE_SINGULAR[account.type]} account${account.isSystem ? '. Ducat relies on this account, so some changes may be refused.' : ''}`}
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant={!active && account.isActive ? 'danger' : 'primary'} type="submit" form="edit-account" busy={action.busy} disabled={!changed || !name.trim()}>
            {!active && account.isActive ? 'Save and deactivate' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id="edit-account"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && name.trim()) void submit();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} data-autofocus />
        </Field>
        <Field label="Description" optional>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="check-row">
          <Switch checked={active} onChange={setActive} label="Active" />
          <span>
            <span className="check-row-title">{active ? 'Active' : 'Inactive'}</span>
            <span className="check-row-detail">
              An inactive account keeps its history and still appears in reports that include it, but it can no longer be chosen for new entries.
            </span>
          </span>
        </label>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ one account's general ledger

const ALL_TIME = '1970-01-01';

export function AccountLedger() {
  const { accountId = '' } = useParams();
  return <AccountLedgerInner key={accountId} accountId={accountId} />;
}

function AccountLedgerInner({ accountId }: { accountId: string }) {
  const { api, company, accountById, versions, currency, canPost, path } = useCompany();
  const navigate = useNavigate();
  const [params, setParams] = useQueryParams();
  const account = accountById.get(accountId);
  const [editing, setEditing] = useState(false);
  useDocumentTitle(account ? `${account.code} ${account.name}` : 'Account');

  const today = isoToday();
  const balanceSheet = account ? ['asset', 'liability', 'equity'].includes(account.type) : false;
  const defaultFrom = startOfFiscalYear(today, company.fiscalYearStartMonth);
  const from = isIsoDay(params.get('from')) ? params.get('from')! : defaultFrom;
  const to = isIsoDay(params.get('to')) ? params.get('to')! : today;

  const presets = useMemo(
    () => [...rangePresets(today, company.fiscalYearStartMonth), { key: 'all', label: 'All time', from: ALL_TIME, to: today }],
    [today, company.fiscalYearStartMonth],
  );
  const preset = presets.find((p) => p.from === from && p.to === to)?.key ?? 'custom';

  const query = useQuery(() => api.reports.generalLedger({ from, to, accountId }), [api, from, to, accountId], !!account, [versions.entries]);
  const ledger = query.data?.accounts.find((a) => a.accountId === accountId) ?? query.data?.accounts[0];
  // The API's running balance is cumulative since the first entry. That is what a balance-sheet account wants; an
  // income or expense account is read per period, so its running total starts from zero at the start of the range
  // and ends on the same figure the profit and loss shows.
  const base = balanceSheet ? 0 : (ledger?.openingBalance ?? 0);
  const closing = (ledger?.closingBalance ?? ledger?.openingBalance ?? 0) - base;

  if (!account) {
    return (
      <>
        <PageHeader title="Account" back={{ to: path('chart'), label: 'Chart of accounts' }} />
        <Card>
          <EmptyState icon="search" title="This account does not exist">
            It may belong to another company, or the link may be wrong.
          </EmptyState>
        </Card>
      </>
    );
  }

  const exportCsv = () => {
    if (!ledger) return;
    downloadCsv(`${account.code}-${account.name.replace(/[^\w]+/g, '-').toLowerCase()}-${from}-to-${to}.csv`, [
      [`${account.code} ${account.name}`, `${from} to ${to}`],
      [],
      ['Date', 'Entry', 'Memo', 'Contact', 'Debit', 'Credit', balanceSheet ? 'Balance' : 'Running total'],
      ...(balanceSheet ? [['', '', 'Opening balance', '', '', '', decimal(ledger.openingBalance)]] : []),
      ...ledger.lines.map((l) => [
        l.date,
        l.entryNumber,
        [l.memo, l.lineMemo].filter(Boolean).join(' / '),
        l.contactName ?? '',
        l.debit ? decimal(l.debit) : '',
        l.credit ? decimal(l.credit) : '',
        decimal(l.balance - base),
      ]),
      ['', '', balanceSheet ? 'Closing balance' : 'Total for the period', '', decimal(ledger.totalDebit), decimal(ledger.totalCredit), decimal(closing)],
    ]);
  };

  return (
    <>
      <PageHeader
        back={{ to: path('chart'), label: 'Chart of accounts' }}
        title={
          <span className="title-row">
            <span className="muted title-code">{account.code}</span>
            {account.name}
            {!account.isActive && <Badge>Inactive</Badge>}
          </span>
        }
        subtitle={`${ACCOUNT_TYPE_SINGULAR[account.type]} account${account.description ? ` · ${account.description}` : ''}`}
        actions={
          <>
            <Button icon="download" onClick={exportCsv} disabled={!ledger}>
              CSV
            </Button>
            {canPost && <Button onClick={() => setEditing(true)}>Edit</Button>}
          </>
        }
      />

      <div className="toolbar">
        <Select
          value={preset}
          aria-label="Period"
          onChange={(e) => {
            const p = presets.find((x) => x.key === e.target.value);
            if (p) setParams({ from: p.from, to: p.to });
          }}
        >
          {preset === 'custom' && <option value="custom">Custom range</option>}
          {presets.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </Select>
        <label className="date-range">
          <span className="muted">From</span>
          <Input type="date" value={from === ALL_TIME ? '' : from} max={to} onChange={(e) => setParams({ from: e.target.value || ALL_TIME })} aria-label="From date" />
        </label>
        <label className="date-range">
          <span className="muted">to</span>
          <Input type="date" value={to} min={from === ALL_TIME ? undefined : from} onChange={(e) => e.target.value && setParams({ to: e.target.value })} aria-label="To date" />
        </label>
      </div>

      {query.loading ? (
        <Card flush>
          <SkeletonRows rows={8} />
        </Card>
      ) : query.error !== undefined ? (
        <Card>
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        </Card>
      ) : (
        <>
          <div className={cx('grid stat-strip', balanceSheet ? 'grid-4' : 'grid-3')}>
            {balanceSheet && (
              <div className="stat-tile">
                <p className="stat-label">Opening balance</p>
                <Money value={ledger?.openingBalance ?? 0} currency={currency} className="stat-figure" />
              </div>
            )}
            <div className="stat-tile">
              <p className="stat-label">Debits</p>
              <Money value={ledger?.totalDebit ?? 0} currency={currency} className="stat-figure" />
            </div>
            <div className="stat-tile">
              <p className="stat-label">Credits</p>
              <Money value={ledger?.totalCredit ?? 0} currency={currency} className="stat-figure" />
            </div>
            <div className="stat-tile">
              <p className="stat-label">{balanceSheet ? 'Closing balance' : 'Total for this period'}</p>
              <Money value={closing} currency={currency} className="stat-figure" />
            </div>
          </div>

          <Card flush className="table-card">
            {!ledger || ledger.lines.length === 0 ? (
              <EmptyState columns={['Date', 'Entry', 'Memo', 'Debit', 'Credit', balanceSheet ? 'Balance' : 'Running total']} icon="ledger" title="No activity in this period">
                Nothing was posted to this account between {fullDay(from === ALL_TIME ? to : from)} and {fullDay(to)}.
              </EmptyState>
            ) : (
              <div className={cx('table-scroll', query.refreshing && 'is-refreshing')}>
                <table className="table">
                  <thead>
                    <tr>
                      <th className="col-date">Date</th>
                      <th className="col-number">Entry</th>
                      <th>Memo</th>
                      <th className="num">Debit</th>
                      <th className="num">Credit</th>
                      <th className="num">{balanceSheet ? 'Balance' : 'Running total'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {balanceSheet && (
                      <tr className="row-quiet">
                        <td colSpan={5} className="muted">
                          Opening balance
                        </td>
                        <td className="num">
                          <Money value={ledger.openingBalance} currency={currency} muted />
                        </td>
                      </tr>
                    )}
                    {ledger.lines.map((l, i) => (
                      <tr
                        key={`${l.entryId}-${i}`}
                        className="row-click"
                        tabIndex={0}
                        onClick={() => navigate(path(`ledger/${l.entryId}`))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') navigate(path(`ledger/${l.entryId}`));
                        }}
                      >
                        <td className="col-date muted nowrap">{day(l.date)}</td>
                        <td className="col-number muted">#{l.entryNumber}</td>
                        <td className="txn-desc">
                          <span className="txn-title">{l.memo || l.lineMemo || 'No memo'}</span>
                          {(() => {
                            const title = l.memo || l.lineMemo;
                            const sub = [l.contactName, l.memo ? l.lineMemo : null].filter((x) => x && x !== title).join(' · ');
                            return sub ? <span className="txn-sub">{sub}</span> : null;
                          })()}
                        </td>
                        <td className="num">
                          <Money value={l.debit} currency={currency} blankZero />
                        </td>
                        <td className="num">
                          <Money value={l.credit} currency={currency} blankZero />
                        </td>
                        <td className="num">
                          <Money value={l.balance - base} currency={currency} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={3}>{balanceSheet ? `Closing balance, ${fullDay(to)}` : 'Total for this period'}</td>
                      <td className="num">
                        <Money value={ledger.totalDebit} currency={currency} />
                      </td>
                      <td className="num">
                        <Money value={ledger.totalCredit} currency={currency} />
                      </td>
                      <td className="num">
                        <Money value={closing} currency={currency} />
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {editing && <EditAccountModal account={account} onClose={() => setEditing(false)} />}
    </>
  );
}
