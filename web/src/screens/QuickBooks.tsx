import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Account, QbAllocation, QbCandidate, QbDecision, QbMapping, QbReview, QbRun, QbStatus, SourceAccount, TrackingCategory } from '@florin/shared';
import { addDays, addMonths, startOfMonth, toIso } from '../lib/dates';
import { dateTime, fullDay, plural } from '../lib/format';
import { useAction, useDocumentTitle, usePolling, useQuery } from '../lib/hooks';
import { setQuickBooksStarted } from '../lib/quickbooks-start';
import { useCompany } from '../state/company';
import { useConfirm } from '../ui/overlay';
import { firstSyncRunning } from './Settings';
import {
  Badge, Button, Card, Checkbox, ErrorState, Field, FormError, Input, LinkButton, Notice, PageHeader, Select, SkeletonRows,
} from '../ui/primitives';
import '../styles/quickbooks.css';

type Item = QbReview['rows'][number];
type Choice = Record<string, QbDecision>;
type ImpactRow = { before: QbAllocation[]; after: QbAllocation[]; amount: number; posted: boolean };
const steps = ['Source','Map','Review','Confirm','Results'];
const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const unique = (a: string[]) => [...new Set(a)].sort();
const pick = (item: Item, t: QbCandidate, keep = false): QbDecision => ({
  key: item.row.key, transactionId: t.id, action: keep ? 'keep' : 'apply', usePayee: false, useMemo: false,
});

function suggestions(preview: QbReview): Choice {
  const choices: Choice = {};
  let count = 0;
  for (const item of preview.rows) {
    const candidate = item.candidates.find(c => c.suggested);
    if (!candidate) continue;
    choices[item.row.key] = pick(item, candidate);
    if (++count === 100) break;
  }
  return choices;
}

function mappingFor(run: QbRun, bank: string, status: QbStatus, accounts: Account[], feeds: SourceAccount[], tracking: TrackingCategory[]): QbMapping {
  const previous = status.mappings.find(m => m.bank === bank && feeds.some(f => f.id === m.sourceAccountId));
  const lines = run.source.rows.filter(r => r.bank === bank && !r.issue).flatMap(r => r.lines);
  const tags = (kind: 'class' | 'department') => unique(lines.map(l => (kind === 'class' ? l.className : l.department) ?? '').filter(Boolean))
    .map(name => {
      const saved = previous?.tracking.find(t => t.name === name && t.kind === kind);
      const match = tracking.find(t => t.kind === kind && (saved ? saved.id === t.id : normal(t.name) === normal(name)));
      return { name, kind, id: match?.id ?? '' };
    });
  return {
    bank, sourceAccountId: previous?.sourceAccountId ?? '',
    categories: unique(lines.map(l => l.category)).map(name => {
      const saved = previous?.categories.find(c => c.name === name);
      const matches = accounts.filter(a => saved ? a.id === saved.id :
        [a.name, a.code, a.code + ' ' + a.name].some(s => normal(s) === normal(name)));
      return { name, id: matches.length === 1 ? matches[0]!.id : '' };
    }),
    tracking: [...tags('class'), ...tags('department')],
  };
}

export function QuickBooks() {
  const { canPost, currency, api, path, company, accounts, versions, invalidate, money } = useCompany();
  useDocumentTitle('Import from QuickBooks');
  const [params, setParams] = useSearchParams();
  const confirm = useConfirm();
  const action = useAction();
  const data = useQuery(async () => {
    const [status, connections, tracking] = await Promise.all([api.quickBooks(), api.connections(), api.tracking()]);
    return { status, connections, tracking };
  }, [api, versions.connections, 'quickbooks'], canPost);
  // a bank connected a moment ago is still pulling its history
  const syncing = (data.data?.connections.connections ?? []).some(firstSyncRunning);
  usePolling(data.reload, 3000, syncing);
  const [run, setRun] = useState<QbRun>();
  const [mapping, setMapping] = useState<QbMapping>();
  const [review, setReview] = useState<QbReview>();
  const [choices, setChoices] = useState<Choice>({});
  const [step, setStep] = useState(0);
  const [undo, setUndo] = useState(false);
  const first = startOfMonth(toIso(new Date()));
  const [from, setFrom] = useState(addMonths(first, -1));
  const [to, setTo] = useState(addDays(first, -1));
  const [file, setFile] = useState<File>();
  const [method, setMethod] = useState<'file' | 'online' | null>(null);
  const heading = <PageHeader title="Import from QuickBooks" back={{ to: path('transactions'), label: 'Transactions' }}
    subtitle={`${company.name} · Update existing transactions`} />;
  if (!canPost || currency !== 'USD') return <>{heading}<Notice>Imports require an owner or accountant and USD books.</Notice></>;
  if (!data.data) return <>{heading}{data.error ? <ErrorState error={data.error} onRetry={data.reload} /> : <SkeletonRows />}</>;
  const { status, connections, tracking } = data.data;
  const online = (method ?? (status.connection ? 'online' : 'file')) === 'online';
  const feeds = connections.connections.flatMap(c => c.accounts).filter(f => ['checking','savings','credit_card'].includes(f.kind));
  const chart = accounts.filter(a => a.isActive && !['bank','credit_card','clearing','processor'].includes(a.subtype ?? '') &&
    !feeds.some(f => f.ledgerAccountId === a.id));
  const go = (where: number) => {
    action.setError(null);
    setStep(where);
    setUndo(false);
    if (params.size) setParams({}, { replace: true });
  };
  const open = (next: QbRun) => {
    setRun(next);
    setReview(undefined);
    setChoices({});
    const banks = unique(next.source.rows.map(r => r.bank));
    setMapping(next.receipt?.mapping ?? mappingFor(next, banks.length === 1 ? banks[0]! : '', status, chart, feeds, tracking));
    go(next.receipt ? 4 : 1);
  };
  const connect = async () => {
    const { url } = await api.connectQuickBooks();
    window.location.assign(url);
  };
  const scan = () => action.run(async () => {
    if (online) {
      if (!status.connection) return connect();
      open(await api.scanQuickBooks({ connectionId: status.connection.id, from, to }));
    } else if (file) {
      const { readQuickBooksFile } = await import('../lib/quickbooks-file');
      open(await api.scanQuickBooks(await readQuickBooksFile(file)));
    }
    void data.reload();
  });
  const disconnect = async () => {
    if (await confirm({ title: 'Disconnect QuickBooks?', body: 'Future scans stop. Your entries and import history stay in Ducat.', confirmLabel:'Disconnect' })) {
      void action.run(async () => { await api.disconnectQuickBooks(); setMethod('file'); await data.reload(); });
    }
  };
  // Empty selections stay editable in the form but must not become account IDs in a review.
  const mappedAccounts = mapping && {
    ...mapping, categories: mapping.categories.filter(c => c.id), tracking: mapping.tracking.filter(t => t.id),
  };
  const find = () => action.run(async () => {
    const preview = await api.previewQuickBooks(run!.id, mappedAccounts!);
    setReview(preview);
    setChoices(suggestions(preview));
    go(2);
  });
  const selected = (review?.rows ?? []).flatMap(item => {
    const d = choices[item.row.key];
    const t = item.candidates.find(c => c.id === d?.transactionId);
    if (!d || !t) return [];
    const posted = d.action === 'apply' && (!t.same || d.useMemo || d.usePayee);
    return [{ item, d, t, posted, before: t.current, after: posted ? item.target : t.current, amount: item.row.amount }];
  });
  const decisions = selected.map(r => r.d);
  const updates = selected.filter(r => r.posted).length;
  const duplicated = new Set(decisions.map(d => d.transactionId)).size < decisions.length;
  const apply = () => action.run(async () => {
    open(await api.applyQuickBooks(run!.id, mappedAccounts!, review!.revision, decisions));
    setQuickBooksStarted(company.id, false);
    invalidate('transactions','entries','accounts','proposals','connections','periods');
    void data.reload();
  });
  const revert = () => action.run(async () => {
    open(await api.undoQuickBooks(run!.id));
    invalidate('transactions','entries','accounts','proposals','connections','periods');
    void data.reload();
  });
  const receipt = run?.receipt;
  const banks = unique(run?.source.rows.map(r => r.bank) ?? []);
  const feed = feeds.find(f => f.id === mapping?.sourceAccountId);
  const back = () => go(step - 1);
  const title = online ? (status.connection ? 'Scan QuickBooks' : 'Connect QuickBooks') : 'Read export';
  const mapped = mappedAccounts?.categories.length ?? 0;
  return <div className="qb">
    {heading}
    <ol className="qb-steps" aria-label="Import progress">{steps.map((name, i) =>
      <li key={name} aria-current={step === i ? 'step' : undefined}><span>{i + 1}</span>{name}</li>)}</ol>
    {step === 0 && <>
      {params.get('connection') === 'failed' && <Notice tone="warn">Could not connect. Verify this is a USD company and disconnect any other linked company first.</Notice>}
      {params.get('connection') === 'cancelled' && <Notice>QuickBooks authorization cancelled.</Notice>}
      {syncing && <Notice title="Bringing in your bank transactions">
        Wait for this to finish before you import, so QuickBooks has everything to match against.
      </Notice>}
      {!feeds.length && !syncing && <Card title="First, connect your bank or card">
        <p>Ducat brings in the transactions from your bank, then QuickBooks fills in their categories and splits. Connect the same bank or card you used in QuickBooks.</p>
        <div className="qb-inline qb-first">
          <LinkButton variant="primary" icon="plug" to={path('accounts?for=quickbooks')}>Connect a bank</LinkButton>
          <LinkButton to={path('accounts?for=quickbooks&import=1')}>Import a statement</LinkButton>
        </div>
      </Card>}
      {feeds.length > 0 && <Card title="Import source">
        <div className="qb-inline">
          <Button variant={!online ? 'primary' : 'secondary'} aria-pressed={!online} disabled={action.busy}
            onClick={() => { action.setError(null); setMethod('file'); }}>Upload an export</Button>
          <Button variant={online ? 'primary' : 'secondary'} aria-pressed={online} disabled={action.busy}
            onClick={() => { action.setError(null); setFile(undefined); setMethod('online'); }}>QuickBooks Online</Button>
        </div>
        {online ? <>
          {!status.configured ? <Notice tone="warn" title="QuickBooks Online needs setup">
            The server needs Intuit app credentials. You can import an Excel or CSV export now.
          </Notice> : status.connection ? <>
            <div className="qb-between"><div><strong>{status.connection.name}</strong><div className="qb-muted">
              Company ending {status.connection.realm.slice(-4)} · {status.connection.environment}</div></div>
              <div className="qb-inline">
                <Button size="sm" disabled={action.busy} onClick={() => action.run(connect)}>Reconnect</Button>
                <Button size="sm" disabled={action.busy} onClick={disconnect}>Disconnect</Button>
              </div>
            </div>
            <div className="qb-fields">
              <Field label="From"><Input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field>
              <Field label="Through"><Input type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>
            </div>
            <p className="qb-muted">Scan purchases, checks, card charges and direct deposits for up to 93 days. No writes to QuickBooks.</p>
          </> : <p>Sign in to Intuit and choose the QuickBooks company for {company.name}. Ducat only reads your accounting data.</p>}
        </> : <>
          <Field label="QuickBooks report" hint="One worksheet · CSV or XLSX · Up to 4 MB">
            <Input type="file" accept=".csv,.xlsx" onChange={e => { setFile(e.target.files?.[0]); action.setError(null); }} />
          </Field>
          <p className="qb-muted">Export a General Ledger or transaction register in USD. Include Date, Account, Name, Split or Category, and Debit and Credit or signed Amount. Money out must be negative. Use MM/DD/YYYY or YYYY-MM-DD.</p>
          <details><summary>Split payments and example file</summary>
            <p>Use one row per category with the same Transaction ID for a split. Include the account and date on each line. A summary labeled “Split” stays out of the books.</p>
            <a className="link" download="quickbooks-example.csv" href="data:text/csv;charset=utf-8,Date%2CAccount%2CName%2CCategory%2CAmount%2CTransaction%20ID%2CMemo%0A2026-11-09%2CChecking%2CHarbor%20Supply%2COffice%20Supplies%2C-180.00%2C203%2COffice%0A2026-11-09%2CChecking%2CHarbor%20Supply%2CSoftware%2C-60.00%2C203%2COffice">Download example CSV</a>
          </details>
        </>}
        <div className="qb-between"><span className="qb-muted">Nothing posts until you confirm.</span>
          <Button variant="primary" busy={action.busy} disabled={!feeds.length || (online ? !status.configured || !from || !to || from > to : !file)}
            onClick={scan}>{title}</Button>
        </div>
      </Card>}
      {status.runs.length > 0 && <Card title="Recent imports">
        {status.runs.map(r => <div className="qb-between qb-rule" key={r.id}>
          <div><strong>{r.label}</strong><div className="qb-muted">{dateTime(r.created)} · {r.undone ? 'Undone' : r.applied ? 'Applied' : 'Draft · available for 24 hours'}</div></div>
          <Button size="sm" disabled={action.busy} onClick={() => action.run(async () => open(await api.quickBooksRun(r.id)))}>
            {r.applied ? 'View results' : 'Resume'}</Button>
        </div>)}
      </Card>}
    </>}
    {step > 0 && run && <div className="qb-between qb-source">
      <span>{run.source.label}{mapping?.bank && step > 1 ? ` · ${mapping.bank} → ${feed?.name ?? 'Disconnected account'}` : ''}</span>
      <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => { go(0); setFile(undefined); }}>Start over</Button>
    </div>}
    {step === 1 && run && mapping && <>
      {run.source.warnings.length > 0 && <Notice tone="warn"><details><summary>{run.source.warnings.length} rows left out</summary>
        {run.source.warnings.map((w,i) => <div key={i}>{w}</div>)}</details></Notice>}
      <Card title="Match one bank or credit card">
        <div className="qb-fields">
          <Field label="QuickBooks account">
            <Select disabled={action.busy} value={mapping.bank} onChange={e => setMapping(mappingFor(run, e.target.value, status, chart, feeds, tracking))}>
              <option value="">Choose an account</option>
              {banks.map(b => <option value={b} key={b}>{b} ({run.source.rows.filter(r => r.bank === b).length})</option>)}
            </Select>
          </Field>
          <Field label="Ducat account">
            <Select disabled={action.busy} value={mapping.sourceAccountId} onChange={e => setMapping({ ...mapping, sourceAccountId: e.target.value })}>
              <option value="">Choose an account</option>
              {feeds.map(f => <option key={f.id} value={f.id}>{f.name} {f.mask && '· ' + f.mask} · {f.kind.replace('_',' ')}</option>)}
            </Select>
          </Field>
        </div>
        {mapping.bank && <p className="qb-muted">Confirm this is the same payment account. The scan compares existing USD transactions within three days of each QuickBooks date.</p>}
      </Card>
      {mapping.bank && <Card title="Map categories and tracking" actions={<Badge>{mapped} of {mapping.categories.length} categories</Badge>}>
        <p className="qb-muted">Confirm the suggestions. Transactions with missing mappings will stay out of this import.</p>
        {mapping.categories.map((c,i) => <div className="qb-map" key={c.name}>
          <span>{c.name}</span>
          <Select disabled={action.busy} aria-label={`Ducat category for ${c.name}`} value={c.id}
            onChange={e => setMapping({ ...mapping, categories: mapping.categories.map((v,j) => i === j ? { ...v, id: e.target.value } : v) })}>
            <option value="">Leave unmapped</option>
            {chart.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
          </Select>
        </div>)}
        {mapping.tracking.map((c,i) => <div className="qb-map" key={c.kind + c.name}>
          <span>{c.kind === 'class' ? 'Class' : 'Location'} · {c.name}</span>
          <Select disabled={action.busy} aria-label={`Ducat ${c.kind} for ${c.name}`} value={c.id}
            onChange={e => setMapping({ ...mapping, tracking: mapping.tracking.map((v,j) => i === j ? { ...v, id: e.target.value } : v) })}>
            <option value="">Leave unmapped</option>
            {tracking.filter(t => t.kind === c.kind).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </div>)}
      </Card>}
      <div className="qb-between"><Button onClick={() => { back(); setFile(undefined); }} disabled={action.busy}>Back</Button>
        <Button variant="primary" disabled={!mapping.bank || !feed} busy={action.busy} onClick={find}>Find matches</Button></div>
    </>}

    {step === 2 && review && <>
      <Card title={`Review ${plural(review.rows.length, 'payment')}`} actions={
        selected.length ? <Button size="sm" onClick={() => setChoices({})}>Clear selection</Button> :
          <Button size="sm" onClick={() => setChoices(suggestions(review))}>Select suggested</Button>
      }>
        <p className="qb-muted">Up to 100 unique matches with the same payee and date or reference are selected. Choose other matches individually. The original bank dates and amounts stay unchanged.</p>
        {review.rows.map(item => <MatchRow key={item.row.key} item={item} value={choices[item.row.key]} tracking={tracking}
          onChange={value => setChoices(before => {
            const next = { ...before };
            if (value) next[item.row.key] = value;
            else delete next[item.row.key];
            return next;
          })} />)}
      </Card>
      {!!review.unmatched.length && <Card><details><summary>{review.unmatched.length} bank rows with no QuickBooks match</summary>
        {review.unmatched.map(t => <div className="qb-between qb-rule" key={t.id}>
          <Link target="_blank" className="link" to={path('transactions?txn=' + t.id)}>{fullDay(t.date)} · {t.name}</Link><span>{money(t.amount)}</span>
        </div>)}
      </details></Card>}
      {duplicated && <Notice tone="warn">One bank transaction was selected twice. Choose a different match or skip a row.</Notice>}
      {selected.length > 100 && <Notice tone="warn">Apply up to 100 matches at a time. Clear the selection and choose a smaller batch.</Notice>}
      <div className="qb-between qb-bar">
        <Button onClick={back}>Back</Button>
        <span aria-live="polite">{plural(updates,'update')} · {plural(selected.length - updates,'link')} · {review.rows.length - selected.length} deferred</span>
        <Button variant="primary" disabled={!selected.length || selected.length > 100 || duplicated} onClick={() => go(3)}>Review impact</Button>
      </div>
    </>}
    {step === 3 && review && <>
      <Card title="Confirm selected changes" actions={<Badge tone="pos">0 new bank rows</Badge>}>
        {selected.map(({ item, t, d, posted }) => <div className="qb-between qb-rule" key={d.key}>
          <div><strong>{t.merchant || t.description}</strong><div className="qb-muted">{fullDay(t.date)} · {money(item.row.amount)} · {item.row.reference}</div></div>
          <div>{posted ? <>{t.entryId ? 'Replace entry' : 'Post'} · <Allocation lines={item.target} tracking={tracking} /></> :
            d.action === 'keep' ? 'Keep Ducat and link' : 'Link only'}
            {d.usePayee && <div className="qb-muted">Use payee · {item.row.name}</div>}
            {d.useMemo && <div className="qb-muted">Use memo · {item.row.memo}</div>}
          </div>
        </div>)}
      </Card>
      <Impact changes={selected} />
      <p className="qb-muted">Ducat rechecks these matches before applying them together. The other {review.rows.length - selected.length} rows stay unchanged.</p>
      <div className="qb-between"><Button disabled={action.busy} onClick={back}>Back</Button>
        <Button variant="primary" busy={action.busy} onClick={apply}>Apply {plural(updates,'update')} and {plural(selected.length - updates,'link')}</Button></div>
    </>}
    {step === 4 && receipt && run && <>
      <Card title={undo ? 'Preview undo' : run.undone ? 'Import undone' : 'Import complete'}
        actions={<Badge tone={undo ? 'warn' : 'pos'}>{plural(receipt.changes.length,'match','matches')} · {receipt.deferred} deferred</Badge>}>
        <p className="qb-muted">Approved by {receipt.actor} · {receipt.mapping.bank}</p>
        {receipt.changes.map(change => <div className="qb-between qb-rule" key={change.transactionId}>
          <div><Link className="link" to={path('transactions?txn=' + change.transactionId)}>{change.name}</Link>
            <div className="qb-muted">{fullDay(change.date)} · {money(change.amount)}</div></div>
          <div>{undo ? (change.posted ? change.beforeId ? <>Restore <Allocation lines={change.before} tracking={tracking} /></> : 'Return to review' : 'Restore prior link state')
            : <Link className="link" to={path('ledger/' + change.entryId)}>{change.posted ? 'View posting' : 'Linked entry'}</Link>}
            {!undo && change.reversalId && <> · <Link className="link" to={path('ledger/' + change.reversalId)}>Reversal</Link></>}
          </div>
        </div>)}
      </Card>
      {!run.undone && <Impact changes={receipt.changes} undo={undo} />}
      {undo && <Notice tone="warn">This reverses imported postings, restores prior categories and removes new links. If anything changed or the period is protected, the whole undo stops.</Notice>}
      <div className="qb-between">
        {undo ? <><Button onClick={() => setUndo(false)} disabled={action.busy}>Cancel</Button>
          <Button variant="danger" busy={action.busy} onClick={revert}>Undo import</Button></> : <>
          {!run.undone && <Button onClick={() => setUndo(true)}>Preview undo</Button>}
          <Button variant="primary" busy={action.busy} onClick={() => action.run(async () => {
            if (run.source.online) open(await api.scanQuickBooks(run.source.online));
            else { setFile(undefined); setMethod('file'); go(0); }
          })}>{run.source.online ? 'Check for changes' : 'Import another export'}</Button>
        </>}
      </div>
    </>}
    <FormError message={action.error} />
  </div>;
}

function Allocation({ lines, tracking }: { lines: QbAllocation[]; tracking: TrackingCategory[] }) {
  const { accountById, money } = useCompany();
  const text = lines.map(l => [
    accountById.get(l.accountId)?.name,
    lines.length > 1 && money(l.amount),
    ...[l.classId, l.departmentId].map(id => id && tracking.find(t => t.id === id)?.name),
  ].filter(Boolean).join(' · '));
  return <>{text.join(' + ')}</>;
}

function MatchRow({ item, value, onChange, tracking }: {
  item: Item; value?: QbDecision; onChange: (v?: QbDecision) => void; tracking: TrackingCategory[];
}) {
  const { row, candidates, issue, target } = item;
  const { money, path } = useCompany();
  const chosen = candidates.find(c => c.id === value?.transactionId);
  const t = chosen ?? (candidates.length === 1 ? candidates[0] : undefined);
  const active = candidates.filter(c => !c.blocked);
  const block = issue || (!candidates.length ? 'QuickBooks only' : !active.length ? t?.blocked || 'Protected' : undefined);
  const update = value?.action === 'apply';
  const payee = row.name && row.name !== t?.contact;
  const memo = row.memo && row.memo !== t?.memo;
  return <div className="qb-match">
    <div>
      <strong>{row.name || row.memo || row.reference}</strong>
      <div className="qb-muted">{fullDay(row.date)} · {money(row.amount)}</div>
      <div className="qb-muted">{row.reference}</div>
    </div>
    <div>
      {t ? <><Link target="_blank" className="link" to={path('transactions?txn=' + t.id)}>{t.merchant || t.description}</Link>
        <div className="qb-muted">{fullDay(t.date)} · {t.status === 'posted' ? <Allocation lines={t.current} tracking={tracking} /> : t.status.replace('_',' ')}</div>
        {t.changed && <Badge tone="warn">{t.changed}</Badge>}</> :
        <span>{candidates.length ? `${candidates.length} possible matches` : 'No bank match'}</span>}
      <div>{issue ? row.lines.map(l => l.category).join(' + ') : <>→ <Allocation lines={target} tracking={tracking} /></>}</div>
      {t && <details><summary>Compare details</summary>
        <div className="qb-muted">Bank · {t.description} · {t.reference}</div>
        <div className="qb-muted">Ducat · {t.contact || 'No payee'} · {t.memo || 'No memo'}</div>
        <div className="qb-muted">QuickBooks · {row.name || 'No payee'} · {row.memo || 'No memo'}</div>
      </details>}
      {candidates.length > 1 && <details><summary>Inspect candidates</summary>
        {candidates.map(c => <div key={c.id}><Link className="link" target="_blank" to={path('transactions?txn=' + c.id)}>
          {fullDay(c.date)} · {c.description} · {c.reference}</Link> {c.blocked}</div>)}
      </details>}
    </div>
    <div className="qb-choice">
      {block ? <Badge tone={block === 'Already reviewed' ? 'pos' : 'warn'}>{block}</Badge> : <>
        <Select aria-label={'Decision for ' + (row.name || row.reference)} value={value ? value.action + ':' + value.transactionId : ''}
          onChange={e => {
            const [action, id] = e.target.value.split(':');
            const match = active.find(c => c.id === id);
            onChange(match && pick(item,match,action === 'keep'));
          }}>
          <option value="">Skip for now</option>
          {active.flatMap(c => {
            const suffix = candidates.length === 1 ? '' : ` · ${fullDay(c.date)} · ${c.merchant || c.description} · ${c.reference}`;
            return [
              <option key={c.id} value={'apply:' + c.id}>{c.same ? 'Link only' : target.length > 1 ? 'Use split' : 'Use QuickBooks'}{suffix}</option>,
              ...(c.entryId && !c.same ? [<option key={'keep' + c.id} value={'keep:' + c.id}>Keep Ducat{suffix}</option>] : []),
            ];
          })}
        </Select>
        {t && update && !!payee && <label><Checkbox label="Use QuickBooks payee" checked={value.usePayee}
          onChange={usePayee => onChange({ ...value, usePayee })} />Use payee “{row.name}”</label>}
        {t && update && !!memo && <label><Checkbox label="Use QuickBooks memo" checked={value.useMemo}
          onChange={useMemo => onChange({ ...value, useMemo })} />Use memo “{row.memo}”</label>}
      </>}
    </div>
  </div>;
}

function Impact({ changes, undo = false }: { changes: ImpactRow[]; undo?: boolean }) {
  const { accountById, money } = useCompany();
  const deltas = new Map<string, number>();
  let cash = 0, pnl = 0, reversals = 0, postings = 0;
  for (const change of changes) {
    if (!change.posted) continue;
    const direction = undo ? -1 : 1;
    if (!change.before.length) cash += direction * change.amount;
    if (undo || change.before.length) reversals++;
    if (!undo || change.before.length) postings++;
    const add = (lines: QbAllocation[], sign: number) => {
      for (const line of lines) {
        const type = accountById.get(line.accountId)?.type ?? '';
        const debit = -sign * direction * Math.sign(change.amount) * line.amount;
        if (['expense','cogs','other_expense','income','other_income'].includes(type)) pnl -= debit;
        const amount = ['asset','expense','cogs','other_expense'].includes(type) ? debit : -debit;
        deltas.set(line.accountId, (deltas.get(line.accountId) ?? 0) + amount);
      }
    };
    add(change.before,-1);
    add(change.after,1);
  }
  return <Card title={undo ? 'Undo impact' : 'Ledger impact'} actions={<span className="qb-muted">{plural(reversals,'reversal')} · {plural(postings,'posting')}</span>}>
    {[...deltas].filter(([, amount]) => amount).map(([id,amount]) => <div className="qb-between qb-rule" key={id}>
      <span>{accountById.get(id)?.name}</span><span>{money(amount,{ sign:true })}</span></div>)}
    <div className="qb-between qb-rule"><span>Bank or card movement</span><span>{money(cash,{ sign:true })}</span></div>
    <div className="qb-between qb-rule"><strong>Net income change</strong><strong>{money(pnl,{ sign:true })}</strong></div>
  </Card>;
}
