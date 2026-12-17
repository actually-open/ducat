import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Account, Connection, MigrationRequest, QbAllocation, QbCandidate, QbDecision, QbMapping, QbReview, QbRun, QbStatus, QbSuggestions, SourceAccount, TrackingCategory } from '@florin/shared';
import { toIso } from '../lib/dates';
import { dateTime, fullDay, plural } from '../lib/format';
import { useAction, useDocumentTitle, usePolling, useQuery } from '../lib/hooks';
import { setQuickBooksStarted } from '../lib/quickbooks-start';
import { useCompany } from '../state/company';
import { useConfirm } from '../ui/overlay';
import { firstSyncRunning } from './Settings';
import {
  Badge, Button, Card, Checkbox, ErrorState, Field, FormError, Input, LinkButton, Notice, PageHeader, Select, SkeletonRows, Textarea,
} from '../ui/primitives';
import '../styles/quickbooks.css';

type Item = QbReview['rows'][number];
type Choice = Record<string, QbDecision>;
type ImpactRow = { before: QbAllocation[]; after: QbAllocation[]; amount: number; posted: boolean };
const steps = ['Source','Map','Review','Confirm','Results'];
const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const unique = (a: string[]) => [...new Set(a)].sort();
const pick = (item: Item, t: QbCandidate, keep = false): QbDecision => ({
  key: item.row.key, transactionId: t.id, action: keep ? 'keep' : 'apply', usePayee: false, useMemo: false, revision: t.revision,
});
// 'other' is money held outside a bank account, such as Mercury Treasury
const isFeed = (f: SourceAccount) => ['checking','savings','credit_card','other'].includes(f.kind);

/** The choices for one scan: every QuickBooks bank or card paired with a Ducat one, and one set of categories for all of them. */
interface Plan {
  banks: { name: string; count: number; feed: string }[];
  categories: QbMapping['categories'];
  tracking: QbMapping['tracking'];
}
type Row = Item & { plan: QbMapping };
/** The first pass at the plan: what it chose, so a choice can be marked until the person changes it. */
type FirstPass = { state: 'working' | 'done' | 'off' | 'failed'; banks: QbSuggestions['banks']; categories: QbSuggestions['categories'] };
type Batch = { batch: string; mapping: QbMapping; decisions: QbDecision[] };
type Group = 'ready' | 'sole' | 'several' | 'journal' | 'separate' | 'missing' | 'done';

const BATCH = 100;
const PAGE = 50;
const groups: { key: Group; label: string; about: string }[] = [
  { key: 'ready', label: 'Ready', about: 'One bank transaction fits, with the same payee and date or the same reference. These are selected for you.' },
  { key: 'sole', label: 'One possible match', about: 'Only one bank transaction has this amount within three days, but the payee or date differs. Check them, or select them all.' },
  { key: 'several', label: 'Needs your pick', about: 'More than one transaction fits, or someone already changed it in Ducat. Choose each one yourself.' },
  { key: 'journal', label: 'Needs a journal', about: 'QuickBooks books these to payroll liabilities, prepaid expenses or a similar account, then moves the cost with journal entries. The import does not read journal entries, so using these would take the cost off your profit and loss. Keep Ducat for these unless you post those entries yourself.' },
  { key: 'separate', label: 'Left out', about: 'Transfers, linked or taxed payments, closed months and payments with no mapped category. The import does not change these.' },
  { key: 'missing', label: 'No bank match', about: 'In QuickBooks, with no transaction in Ducat for that amount within three days.' },
  { key: 'done', label: 'Already imported', about: 'Brought in by an earlier import, with nothing changed since.' },
];
const groupOf = ({ candidates, issue }: Item): Group => {
  if (candidates.some(c => c.blocked === 'Already reviewed')) return 'done';
  if (issue) return 'separate';
  if (!candidates.length) return 'missing';
  if (candidates.every(c => c.blocked)) return 'separate';
  if (candidates.some(c => c.suggested)) return 'ready';
  if (candidates.every(c => c.blocked || c.caution)) return 'journal';
  return candidates.some(c => c.sole) ? 'sole' : 'several';
};
const choose = (rows: Row[], flag: 'suggested' | 'sole'): Choice => Object.fromEntries(rows.flatMap(item => {
  const candidate = item.candidates.find(c => c[flag]);
  return candidate ? [[item.row.key, pick(item, candidate)]] : [];
}));

function planFor(run: QbRun, status: QbStatus, accounts: Account[], feeds: SourceAccount[], tracking: TrackingCategory[]): Plan {
  const counts = new Map<string, number>();
  for (const r of run.source.rows) counts.set(r.bank, (counts.get(r.bank) ?? 0) + 1);
  const lines = run.source.rows.filter(r => !r.issue).flatMap(r => r.lines);
  const tags = (kind: 'class' | 'department') => unique(lines.map(l => (kind === 'class' ? l.className : l.department) ?? '').filter(Boolean))
    .map(name => {
      const saved = status.mappings.flatMap(m => m.tracking).find(t => t.name === name && t.kind === kind);
      const match = tracking.find(t => t.kind === kind && (saved ? saved.id === t.id : normal(t.name) === normal(name)));
      return { name, kind, id: match?.id ?? '' };
    });
  return {
    banks: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => {
      const saved = feeds.find(f => status.mappings.some(m => m.bank === name && m.sourceAccountId === f.id));
      // the account's last digits in its QuickBooks name are a good guess, shown for the person to confirm
      const numbered = feeds.filter(f => f.mask && new RegExp(`(?<!\\d)${f.mask.replace(/\D/g, '') || '$^'}(?!\\d)`).test(name));
      return { name, count, feed: (saved ?? (numbered.length === 1 ? numbered[0] : undefined))?.id ?? '' };
    }),
    categories: unique(lines.map(l => l.category)).map(name => {
      const saved = status.mappings.flatMap(m => m.categories).find(c => c.name === name);
      const matches = accounts.filter(a => saved ? a.id === saved.id :
        [a.name, a.code, a.code + ' ' + a.name].some(s => normal(s) === normal(name)));
      return { name, id: matches.length === 1 ? matches[0]!.id : '' };
    }),
    tracking: [...tags('class'), ...tags('department')],
  };
}

/** What one account needs from the plan. An empty selection stays editable in the form but is not an account to post to. */
function mappingFor(run: QbRun, plan: Plan, bank: Plan['banks'][number]): QbMapping {
  const lines = run.source.rows.filter(r => r.bank === bank.name).flatMap(r => r.lines);
  const categories = new Set(lines.map(l => l.category));
  const tags = new Set(lines.flatMap(l => ['class:' + l.className, 'department:' + l.department]));
  return {
    bank: bank.name, sourceAccountId: bank.feed,
    categories: plan.categories.filter(c => c.id && categories.has(c.name)),
    tracking: plan.tracking.filter(t => t.id && tags.has(t.kind + ':' + t.name)),
  };
}

function Feeds({ connections, reload }: { connections: Connection[]; reload: () => void }) {
  const { api, path } = useCompany();
  const action = useAction();
  const banks = connections.map(c => ({ c, accounts: c.accounts.filter(isFeed) })).filter(b => b.accounts.length || firstSyncRunning(b.c));
  const older = banks.filter(({ c }) => c.historyPending && c.lastSyncedAt && c.status === 'active' && !c.paused).map(b => b.c);
  return <Card title={banks.length ? 'Banks and cards in Ducat' : 'First, connect your banks and cards'}>
    <p>Ducat brings in the transactions from your banks, then QuickBooks fills in their categories and splits. Add every bank and card you used in QuickBooks.</p>
    {banks.map(({ c, accounts }) => <div className="qb-between qb-rule" key={c.id}>
      <div><strong>{c.displayName}</strong>
        <div className="qb-muted">{accounts.map(a => a.name).join(' · ') || 'Reading your accounts'}</div></div>
      {firstSyncRunning(c) ? <Badge>Bringing in transactions</Badge> : c.paused ? <Badge tone="warn">Paused</Badge> :
        c.status === 'error' ? <Badge tone="warn">Needs reconnecting</Badge> :
        c.historyPending ? <Badge tone="warn">Last 12 months only</Badge> : <Badge tone="pos">Ready</Badge>}
    </div>)}
    {older.length > 0 && <Notice title="Older transactions are still to come">
      Ducat reads the last 12 months first. Bring in the rest now so your older QuickBooks years have something to match.
      <div className="qb-first"><Button size="sm" busy={action.busy} onClick={() => action.run(async () => {
        for (const c of older) await api.sync(c.id);
        reload();
      })}>Bring in older transactions</Button></div>
    </Notice>}
    <FormError message={action.error} />
    <div className="qb-inline qb-first">
      <LinkButton variant={banks.length ? 'secondary' : 'primary'} icon="plug" to={path('accounts?for=quickbooks')}>
        {banks.length ? 'Connect another' : 'Connect a bank'}</LinkButton>
      <LinkButton to={path('accounts?for=quickbooks&import=1')}>Import a statement</LinkButton>
    </div>
  </Card>;
}

const periods = [['all', 'All history'], ['this', 'This year'], ['last', 'Last year'], ['custom', 'Choose dates']] as const;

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
  const [plan, setPlan] = useState<Plan>();
  const [pass, setPass] = useState<FirstPass>();
  const [openFirst, setOpenFirst] = useState(new Set<string>());
  // moves on when a scan is opened or matched, so a late answer does not change choices already in use
  const asking = useRef(0);
  const [rows, setRows] = useState<Row[]>([]);
  const [unmatched, setUnmatched] = useState<QbReview['unmatched']>([]);
  const [choices, setChoices] = useState<Choice>({});
  const [group, setGroup] = useState<Group>('ready');
  const [shown, setShown] = useState(PAGE);
  // the batches still to send, kept after a failure so trying again repeats none of them
  const queue = useRef<Batch[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [results, setResults] = useState<QbRun[]>([]);
  const [step, setStep] = useState(0);
  const [undo, setUndo] = useState(false);
  const today = toIso(new Date());
  const year = Number(today.slice(0, 4));
  const [period, setPeriod] = useState<(typeof periods)[number][0]>('all');
  const [custom, setCustom] = useState({ from: `${year - 1}-01-01`, to: today });
  const { from, to } = {
    all: { from: '2000-01-01', to: today }, this: { from: `${year}-01-01`, to: today },
    last: { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` }, custom,
  }[period];
  const [file, setFile] = useState<File>();
  const [method, setMethod] = useState<'file' | 'online' | null>(null);
  const heading = <PageHeader title="Import from QuickBooks" back={{ to: path('transactions'), label: 'Transactions' }}
    subtitle={`${company.name} · Update existing transactions`} />;
  if (!canPost || currency !== 'USD') return <>{heading}<Notice>Imports require an owner or accountant and USD books.</Notice></>;
  if (!data.data) return <>{heading}{data.error ? <ErrorState error={data.error} onRetry={data.reload} /> : <SkeletonRows />}</>;
  const { status, connections: { connections }, tracking } = data.data;
  const online = (method ?? (status.connection ? 'online' : 'file')) === 'online';
  const feeds = connections.flatMap(c => c.accounts).filter(isFeed);
  const chart = accounts.filter(a => a.isActive && !['bank','credit_card','clearing','processor'].includes(a.subtype ?? '') &&
    !feeds.some(f => f.ledgerAccountId === a.id));
  const go = (where: number) => {
    action.setError(null);
    setStep(where);
    setShown(PAGE);
    setUndo(false);
    if (params.size) setParams({}, { replace: true });
  };
  const suggest = async (next: QbRun, names: string[]) => {
    setOpenFirst(new Set(names));
    const turn = ++asking.current;
    setPass({ state: 'working', banks: [], categories: [] });
    try {
      const found = await api.suggestQuickBooksMapping(next.id, names);
      if (turn !== asking.current) return;
      setPass({ state: found.failed ? 'failed' : found.asked || !names.length ? 'done' : 'off', banks: found.banks, categories: found.categories });
      // fills the gaps only: whatever the person chose while it worked stays
      setPlan(now => {
        if (!now) return now;
        const taken = new Set(now.banks.map(b => b.feed));
        return {
          ...now,
          banks: now.banks.map(b => {
            const hit = found.banks.find(f => f.name === b.name);
            return b.feed || !hit || taken.has(hit.sourceAccountId) ? b : { ...b, feed: hit.sourceAccountId };
          }),
          categories: now.categories.map(c => c.id ? c : { ...c, id: found.categories.find(f => f.name === c.name)?.id ?? '' }),
        };
      });
    } catch {
      if (turn === asking.current) setPass({ state: 'failed', banks: [], categories: [] });
    }
  };
  const open = (next: QbRun) => {
    queue.current = null;
    setProgress(undefined);
    setResults([]);
    setRun(next);
    setRows([]);
    setChoices({});
    const start = planFor(next, status, chart, feeds, tracking);
    setPlan(start);
    go(1);
    void suggest(next, start.categories.filter(c => !c.id).map(c => c.name));
  };
  const showResults = (batches: QbRun[]) => {
    setResults(batches);
    go(4);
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
  const paired = plan?.banks.filter(b => b.feed) ?? [];
  const pairedTwice = new Set(paired.map(b => b.feed)).size < paired.length;
  const find = () => action.run(async () => {
    asking.current++;
    setPass(now => now?.state === 'working' ? undefined : now);
    queue.current = null;
    setProgress(undefined);
    const found: Row[] = [];
    const bankOnly: QbReview['unmatched'] = [];
    for (const bank of paired) {
      const mapping = mappingFor(run!, plan!, bank);
      const review = await api.previewQuickBooks(run!.id, mapping);
      found.push(...review.rows.map(item => ({ ...item, plan: mapping })));
      bankOnly.push(...review.unmatched);
    }
    setRows(found);
    setUnmatched(bankOnly);
    setChoices(choose(found, 'suggested'));
    const first = groups.find(g => found.some(item => groupOf(item) === g.key));
    setGroup(first?.key ?? 'ready');
    go(2);
  });
  const selected = rows.flatMap(item => {
    const d = choices[item.row.key];
    const t = item.candidates.find(c => c.id === d?.transactionId);
    if (!d || !t) return [];
    const posted = d.action === 'apply' && (!t.same || d.useMemo || d.usePayee);
    return [{ item, d, t, posted, before: t.current, after: posted ? item.target : t.current, amount: item.row.amount }];
  });
  const updates = selected.filter(r => r.posted).length;
  const duplicated = new Set(selected.map(r => r.d.transactionId)).size < selected.length;
  const changed = () => {
    invalidate('transactions','entries','accounts','proposals','connections','periods');
    void data.reload();
  };
  const apply = () => action.run(async () => {
    if (!queue.current) {
      queue.current = paired.flatMap(bank => {
        const mine = selected.filter(r => r.item.row.bank === bank.name).sort((a, b) => a.item.row.date.localeCompare(b.item.row.date));
        return Array.from({ length: Math.ceil(mine.length / BATCH) }, (_, i) => ({
          batch: crypto.randomUUID(), mapping: mine[0]!.item.plan, decisions: mine.slice(i * BATCH, (i + 1) * BATCH).map(r => r.d),
        }));
      });
    }
    const batches = queue.current;
    const finished = [...results];
    let done = finished.reduce((n, r) => n + (r.receipt?.changes.length ?? 0), 0);
    const total = done + batches.reduce((n, b) => n + b.decisions.length, 0);
    setProgress({ done, total });
    try {
      while (batches.length) {
        const next = batches[0]!;
        finished.push(await api.applyQuickBooks(run!.id, next.batch, next.mapping, next.decisions));
        batches.shift();
        done += next.decisions.length;
        setProgress({ done, total });
      }
    } catch (error) {
      setResults(finished);
      if (finished.length) changed();
      throw error;
    }
    setQuickBooksStarted(company.id, false);
    changed();
    showResults(finished);
  });
  const revert = () => action.run(async () => {
    const left = [...results];
    try {
      // the newest batch first, each one whole
      for (let i = left.length - 1; i >= 0; i--) {
        if (!left[i]!.undone) left[i] = await api.undoQuickBooks(left[i]!.id);
      }
      setUndo(false);
    } finally {
      setResults(left);
      changed();
    }
  });
  const title = online ? (status.connection ? 'Scan QuickBooks' : 'Connect QuickBooks') : 'Read export';
  const mapped = plan?.categories.filter(c => c.id).length ?? 0;
  const fits = (b: Plan['banks'][number]) => pass?.banks.find(f => f.name === b.name && f.sourceAccountId === b.feed);
  // what AI left open comes first; the order holds still while the person fills them in
  const guessed = new Set(pass?.categories.map(c => c.name));
  const left = (name: string) => pass?.state === 'done' && guessed.size > 0 && openFirst.has(name) && !guessed.has(name) ? 0 : 1;
  const order = (plan?.categories ?? []).map((c, i) => ({ c, i })).sort((a, b) => left(a.c.name) - left(b.c.name) || a.i - b.i);
  const unmapped = plan?.banks.filter(b => !b.feed) ?? [];
  const counts = new Map<Group, number>();
  for (const item of rows) counts.set(groupOf(item), (counts.get(groupOf(item)) ?? 0) + 1);
  const visible = rows.filter(item => groupOf(item) === group);
  const sole = choose(rows, 'sole');
  const partly = step === 3 && results.length > 0;
  const changes = results.flatMap(r => r.undone ? [] : r.receipt?.changes ?? []);
  const allChanges = results.flatMap(r => r.receipt?.changes ?? []);
  const undone = results.length > 0 && results.every(r => r.undone);
  const more = (total: number) => total > shown && <div className="qb-first">
    <Button size="sm" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, total - shown)} more of {(total - shown).toLocaleString('en-US')}</Button></div>;
  return <div className="qb">
    {heading}
    <ol className="qb-steps" aria-label="Import progress">{steps.map((name, i) =>
      <li key={name} aria-current={step === i ? 'step' : undefined}><span>{i + 1}</span>{name}</li>)}</ol>
    {step === 0 && <>
      {params.get('connection') === 'failed' && <Notice tone="warn">Could not connect. Verify this is a USD company and disconnect any other linked company first.</Notice>}
      {params.get('connection') === 'cancelled' && <Notice>QuickBooks authorization cancelled.</Notice>}
      <Feeds connections={connections} reload={() => { invalidate('transactions', 'connections'); void data.reload(); }} />
      <Card title="Import source">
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
            <Field label="Period"><Select value={period} onChange={e => setPeriod(e.target.value as typeof period)}>
              {periods.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </Select></Field>
            {period === 'custom' && <div className="qb-fields">
              <Field label="From"><Input type="date" value={from} onChange={e => setCustom({ ...custom, from: e.target.value })} /></Field>
              <Field label="Through"><Input type="date" value={to} onChange={e => setCustom({ ...custom, to: e.target.value })} /></Field>
            </div>}
            <p className="qb-muted">Reads purchases, checks, card charges and direct deposits from all your QuickBooks banks and cards. Nothing is written to QuickBooks.</p>
          </> : <p>Sign in to Intuit and choose the QuickBooks company for {company.name}. Ducat only reads your accounting data.</p>}
        </> : <>
          <Field label="QuickBooks report" hint="One worksheet · CSV or XLSX · Up to 4 MB">
            <Input type="file" accept=".csv,.xlsx" onChange={e => { setFile(e.target.files?.[0]); action.setError(null); }} />
          </Field>
          <p className="qb-muted">In QuickBooks, open Reports, then General Ledger, set the dates to All, and export. One file can cover several years and all your banks and cards. Include Date, Account, Name, Split or Category, and Debit and Credit or signed Amount, in USD. Money out must be negative.</p>
          <details><summary>Split payments and example file</summary>
            <p>Use one row per category with the same Transaction ID for a split. Include the account and date on each line. A summary labeled “Split” stays out of the books.</p>
            <a className="link" download="quickbooks-example.csv" href="data:text/csv;charset=utf-8,Date%2CAccount%2CName%2CCategory%2CAmount%2CTransaction%20ID%2CMemo%0A2026-11-09%2CChecking%2CHarbor%20Supply%2COffice%20Supplies%2C-180.00%2C203%2COffice%0A2026-11-09%2CChecking%2CHarbor%20Supply%2CSoftware%2C-60.00%2C203%2COffice">Download example CSV</a>
          </details>
        </>}
        <div className="qb-between"><span className="qb-muted">{syncing ? 'Wait for your bank transactions to finish coming in.' :
          !feeds.length && (!online || status.connection) ? 'Connect a bank or card first.' : 'Nothing posts until you confirm.'}</span>
          <Button variant="primary" busy={action.busy} onClick={scan} disabled={online && !status.connection ? !status.configured :
            !feeds.length || syncing || (online ? !status.configured || !from || !to || from > to : !file)}>{title}</Button>
        </div>
      </Card>
      <HelpCard asked={status.help ?? null} connected={!!status.connection} configured={status.configured}
        onAsked={() => void data.reload()} connect={connect} />
      {status.runs.length > 0 && <Card title="Recent imports">
        {status.runs.map(r => <div className="qb-between qb-rule" key={r.id + r.applied + r.undone}>
          <div><strong>{r.label}</strong><div className="qb-muted">{dateTime(r.created)} · {r.undone ? 'Undone' :
            r.applied ? plural(r.matches, 'match', 'matches') + ' imported' : 'Scan · available for 24 hours'}</div></div>
          <Button size="sm" disabled={action.busy} onClick={() => action.run(async () => r.applied ?
            showResults(await Promise.all(r.batches.map(id => api.quickBooksRun(id)))) : open(await api.quickBooksRun(r.id)))}>
            {r.applied ? 'View results' : 'Resume'}</Button>
        </div>)}
      </Card>}
    </>}
    {step > 0 && step < 4 && run && <div className="qb-between qb-source">
      <span>{run.source.label} · {plural(run.source.rows.length, 'payment')}</span>
      <Button size="sm" variant="ghost" disabled={action.busy} onClick={() => { go(0); setFile(undefined); }}>Start over</Button>
    </div>}
    {step === 1 && run && plan && <>
      {run.source.warnings.length > 0 && <Notice tone="warn"><details><summary>{plural(run.source.warnings.length, 'row')} left out</summary>
        {run.source.warnings.slice(0, 200).map((w,i) => <div key={i}>{w}</div>)}</details></Notice>}
      <Card title="Match your banks and cards" actions={<Badge>{paired.length} of {plan.banks.length} matched</Badge>}>
        <p className="qb-muted">Choose the Ducat account for each QuickBooks one. Check that each pair is the same bank or card.</p>
        {plan.banks.map((b, i) => <div className="qb-map" key={b.name}>
          <span>{b.name}<span className="qb-muted"> · {plural(b.count, 'payment')}{fits(b) &&
            ` · ${fits(b)!.matched.toLocaleString('en-US')} of ${fits(b)!.checked.toLocaleString('en-US')} found in this account`}</span></span>
          <Select disabled={action.busy} aria-label={`Ducat account for ${b.name}`} value={b.feed}
            onChange={e => setPlan({ ...plan, banks: plan.banks.map((v, j) => i === j ? { ...v, feed: e.target.value } : v) })}>
            <option value="">Leave out</option>
            {feeds.map(f => <option key={f.id} value={f.id}>{f.name}{f.mask && !f.name.includes(f.mask) ? ' · ' + f.mask : ''}{f.kind === 'other' ? '' : ' · ' + f.kind.replace('_',' ')}</option>)}
          </Select>
        </div>)}
        {unmapped.length > 0 && <p className="qb-muted">Is one missing from the list? <Link className="link" to={path('accounts?for=quickbooks')}>Connect it to Ducat</Link>, then resume this scan.</p>}
      </Card>
      {pairedTwice && <Notice tone="warn">Two QuickBooks accounts point to the same Ducat account. Choose a different one, or leave one out.</Notice>}
      {plan.categories.length + plan.tracking.length > 0 && <Card title="Match categories" actions={<Badge>{mapped} of {plan.categories.length} matched</Badge>}>
        <p className="qb-muted">Payments whose category is not matched stay out of this import. Your choices are remembered for next time.</p>
        {pass?.state === 'working' && <Notice title="AI is matching your categories">This takes a few seconds. You can start on them yourself; it only fills in the empty ones.</Notice>}
        {pass?.state === 'done' && pass.categories.length > 0 && <Notice title={`AI matched ${plural(pass.categories.length, 'category', 'categories')}`}>
          Check the ones marked AI before you go on.{mapped < plan.categories.length && ` It left ${plan.categories.length - mapped} for you, listed first.`}</Notice>}
        {pass?.state === 'failed' && <Notice tone="warn">AI could not match your categories this time. Match them yourself, or <button type="button" className="link" onClick={() =>
          suggest(run, plan.categories.filter(c => !c.id).map(c => c.name))}>try again</button>.</Notice>}
        {pass?.state === 'off' && <Notice>AI can match these for you with a plan that includes AI, or with your own AI key. <Link className="link" to={path('settings')}>Open Settings</Link></Notice>}
        {order.map(({ c, i }) => <div className="qb-map" key={c.name}>
          <span>{c.name}{c.id && pass?.categories.some(s => s.name === c.name && s.id === c.id) && <> <Badge>AI</Badge></>}</span>
          <Select disabled={action.busy} aria-label={`Ducat category for ${c.name}`} value={c.id}
            onChange={e => setPlan({ ...plan, categories: plan.categories.map((v,j) => i === j ? { ...v, id: e.target.value } : v) })}>
            <option value="">Leave unmatched</option>
            {chart.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
          </Select>
        </div>)}
        {plan.tracking.map((c,i) => <div className="qb-map" key={c.kind + c.name}>
          <span>{c.kind === 'class' ? 'Class' : 'Location'} · {c.name}</span>
          <Select disabled={action.busy} aria-label={`Ducat ${c.kind} for ${c.name}`} value={c.id}
            onChange={e => setPlan({ ...plan, tracking: plan.tracking.map((v,j) => i === j ? { ...v, id: e.target.value } : v) })}>
            <option value="">Leave unmatched</option>
            {tracking.filter(t => t.kind === c.kind).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </div>)}
      </Card>}
      <div className="qb-between"><Button onClick={() => { go(0); setFile(undefined); }} disabled={action.busy}>Back</Button>
        <Button variant="primary" disabled={!paired.length || pairedTwice} busy={action.busy} onClick={find}>Find matches</Button></div>
    </>}

    {step === 2 && <>
      <Card title={`Review ${plural(rows.length, 'payment')}`} actions={
        selected.length ? <Button size="sm" onClick={() => setChoices({})}>Clear selection</Button> :
          <Button size="sm" onClick={() => setChoices(choose(rows, 'suggested'))}>Select ready</Button>
      }>
        <div className="qb-inline qb-groups">{groups.filter(g => counts.get(g.key)).map(g =>
          <Button key={g.key} size="sm" variant={group === g.key ? 'primary' : 'secondary'} aria-pressed={group === g.key}
            onClick={() => { setGroup(g.key); setShown(PAGE); }}>{g.label} · {counts.get(g.key)!.toLocaleString('en-US')}</Button>)}</div>
        <p className="qb-muted">{groups.find(g => g.key === group)!.about} Bank dates and amounts never change.</p>
        {group === 'sole' && <div><Button size="sm" onClick={() => setChoices({ ...choose(visible, 'sole'), ...choices })}>
          Select all {visible.filter(item => sole[item.row.key]).length.toLocaleString('en-US')}</Button></div>}
        {visible.slice(0, shown).map(item => <MatchRow key={item.row.key} item={item} value={choices[item.row.key]} tracking={tracking}
          onChange={value => setChoices(before => {
            const next = { ...before };
            if (value) next[item.row.key] = value;
            else delete next[item.row.key];
            return next;
          })} />)}
        {more(visible.length)}
      </Card>
      {!!unmatched.length && <Card><details><summary>{plural(unmatched.length, 'bank transaction')} with no QuickBooks match</summary>
        {unmatched.slice(0, 200).map(t => <div className="qb-between qb-rule" key={t.id}>
          <Link target="_blank" className="link" to={path('transactions?txn=' + t.id)}>{fullDay(t.date)} · {t.name}</Link><span>{money(t.amount)}</span>
        </div>)}
        {unmatched.length > 200 && <p className="qb-muted">Showing the first 200.</p>}
      </details></Card>}
      {duplicated && <Notice tone="warn">One bank transaction was selected twice. Choose a different match or skip a row.</Notice>}
      <div className="qb-between qb-bar">
        <Button onClick={() => go(1)}>Back</Button>
        <span aria-live="polite">{plural(updates,'update')} · {plural(selected.length - updates,'link')} · {(rows.length - selected.length).toLocaleString('en-US')} unchanged</span>
        <Button variant="primary" disabled={!selected.length || duplicated} onClick={() => go(3)}>Review impact</Button>
      </div>
    </>}
    {step === 3 && <>
      <Card title="Confirm selected changes" actions={<Badge tone="pos">0 new bank rows</Badge>}>
        {selected.slice(0, shown).map(({ item, t, d, posted }) => <div className="qb-between qb-rule" key={d.key}>
          <div><strong>{t.merchant || t.description}</strong><div className="qb-muted">{fullDay(t.date)} · {money(item.row.amount)} · {item.row.reference}</div></div>
          <div>{posted ? <>{t.entryId ? 'Replace entry' : 'Post'} · <Allocation lines={item.target} tracking={tracking} /></> :
            d.action === 'keep' ? 'Keep Ducat and link' : 'Link only'}
            {d.usePayee && <div className="qb-muted">Use payee · {item.row.name}</div>}
            {d.useMemo && <div className="qb-muted">Use memo · {item.row.memo}</div>}
          </div>
        </div>)}
        {more(selected.length)}
      </Card>
      <Impact changes={selected} />
      <p className="qb-muted">Ducat checks each match again, then applies them {BATCH} at a time. You can undo the import afterwards.</p>
      {progress && <Notice title={`${progress.done.toLocaleString('en-US')} of ${progress.total.toLocaleString('en-US')} imported`}>
        {action.busy ? 'Keep this page open until it finishes.' : 'The import stopped partway. What was imported is saved.'}</Notice>}
      <div className="qb-between">
        {partly ? <Button disabled={action.busy} onClick={() => { setResults([]); void find(); }}>Find matches again</Button> :
          <Button disabled={action.busy} onClick={() => { queue.current = null; setProgress(undefined); go(2); }}>Back</Button>}
        <div className="qb-inline">
          {partly && <Button disabled={action.busy} onClick={() => showResults(results)}>View results</Button>}
          <Button variant="primary" busy={action.busy} onClick={apply}>{partly ? 'Continue' :
            `Apply ${plural(updates,'update')} and ${plural(selected.length - updates,'link')}`}</Button>
        </div>
      </div>
    </>}
    {step === 4 && results.length > 0 && <>
      <Card title={undo ? 'Preview undo' : undone ? 'Import undone' : 'Import complete'}
        actions={<Badge tone={undo ? 'warn' : 'pos'}>{plural(allChanges.length,'match','matches')}</Badge>}>
        <p className="qb-muted">Approved by {results[0]!.receipt!.actor} · {unique(results.map(r => r.receipt!.mapping.bank)).join(', ')}</p>
        {allChanges.slice(0, shown).map(change => <div className="qb-between qb-rule" key={change.transactionId}>
          <div><Link className="link" to={path('transactions?txn=' + change.transactionId)}>{change.name}</Link>
            <div className="qb-muted">{fullDay(change.date)} · {money(change.amount)}</div></div>
          <div>{undo ? (change.posted ? change.beforeId ? <>Restore <Allocation lines={change.before} tracking={tracking} /></> : 'Return to review' : 'Restore prior link state')
            : <Link className="link" to={path('ledger/' + change.entryId)}>{change.posted ? 'View posting' : 'Linked entry'}</Link>}
            {!undo && change.reversalId && <> · <Link className="link" to={path('ledger/' + change.reversalId)}>Reversal</Link></>}
          </div>
        </div>)}
        {more(allChanges.length)}
      </Card>
      {!undone && <Impact changes={changes} undo={undo} />}
      {undo && <Notice tone="warn">This reverses imported postings, restores prior categories and removes new links, {BATCH} matches at a time. If something in a batch changed or its period is protected, that batch stays as it is and the undo stops there.</Notice>}
      <div className="qb-between">
        {undo ? <><Button onClick={() => setUndo(false)} disabled={action.busy}>Cancel</Button>
          <Button variant="danger" busy={action.busy} onClick={revert}>Undo import</Button></> : <>
          {!undone && <Button disabled={action.busy} onClick={() => setUndo(true)}>Preview undo</Button>}
          <Button variant="primary" busy={action.busy} onClick={() => action.run(async () => {
            const source = results[0]!.source.online;
            if (source && status.connection) open(await api.scanQuickBooks({ ...source, connectionId: status.connection.id }));
            else { setFile(undefined); go(0); }
          })}>{results[0]!.source.online && status.connection ? 'Check for changes' : 'Back to imports'}</Button>
        </>}
      </div>
    </>}
    <FormError message={action.error} />
  </div>;
}

/** The done-for-you path: the person connects QuickBooks, and the Ducat team reviews and does the import. */
function HelpCard({ asked, connected, configured, onAsked, connect }: {
  asked: MigrationRequest | null; connected: boolean; configured: boolean; onAsked: () => void; connect: () => Promise<void>;
}) {
  const { api } = useCompany();
  const action = useAction();
  const [note, setNote] = useState('');
  const ask = () => action.run(async () => {
    await api.askQuickBooksHelp(note.trim() || null);
    onAsked();
    // the team needs QuickBooks connected to do the work, so the ask goes straight on to Intuit
    if (!connected && configured) await connect();
  });
  if (asked) return <Card title="Ducat is on it">
    <p>You asked the Ducat team to bring your books over on {new Date(asked.created).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.
      {connected ? ' We have your QuickBooks connection and will email you when everything is synced.' : ' Connect QuickBooks above so we can start.'}</p>
  </Card>;
  return <Card title="Want us to do this for you?">
    <p>Connect QuickBooks and the Ducat team will review your books, match everything up and get it synced. We'll email you when it's ready.</p>
    <Field label="Anything we should know?" hint="Optional">
      <Textarea rows={2} maxLength={2000} value={note} onChange={e => setNote(e.target.value)}
        placeholder="Years to bring over, accounts to skip, a deadline…" />
    </Field>
    <p className="qb-muted">Asking lets the Ducat team see your books. You can turn that off in Settings at any time.</p>
    <FormError message={action.error} />
    <div className="qb-between"><span />
      <Button variant="primary" busy={action.busy} onClick={ask}>{connected || !configured ? 'Have Ducat do it' : 'Connect QuickBooks and have Ducat do it'}</Button>
    </div>
  </Card>;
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
        {t.changed && <Badge tone="warn">{t.changed}</Badge>}
        {t.caution && <div className="qb-muted">{t.caution}</div>}</> :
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
