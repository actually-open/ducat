import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { parseMoney } from '@florin/shared';
import type { ApiToken, BalanceCheck, Company, Connection, MessagingLink, ProviderInfo, Scope, SyncOutcome } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { dateTime, decimal, plural, scopeLabel, sourceKindLabel, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Icon, type IconName } from '../ui/Icon';
import { useConfirm, useToast } from '../ui/overlay';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  CopyField,
  cx,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  Input,
  Loadable,
  Money,
  Notice,
  PageHeader,
  Select,
  SkeletonRows,
  Switch,
  Tabs,
  Textarea,
} from '../ui/primitives';

const SECTIONS = [
  { key: 'company', label: 'Company' },
  { key: 'connections', label: 'Connections' },
  { key: 'agents', label: 'Claude and agents' },
  { key: 'imessage', label: 'iMessage' },
] as const;
type SectionKey = (typeof SECTIONS)[number]['key'];
const ALIASES: Record<string, SectionKey> = {
  claude: 'agents',
  mcp: 'agents',
  tokens: 'agents',
  banks: 'connections',
  bank: 'connections',
  messages: 'imessage',
  messaging: 'imessage',
  phone: 'imessage',
};

export function Settings() {
  const { section } = useParams();
  const { path } = useCompany();
  const navigate = useNavigate();
  // the names people guess for a section lead to it
  const current = (ALIASES[section ?? ''] ?? section ?? 'company') as SectionKey;
  useDocumentTitle(`Settings · ${SECTIONS.find((s) => s.key === current)?.label ?? ''}`);
  if (!SECTIONS.some((s) => s.key === current)) return <Navigate to={path('settings')} replace />;

  return (
    <>
      <PageHeader title="Settings" />
      <Tabs<SectionKey>
        value={current}
        onChange={(key) => navigate(path(key === 'company' ? 'settings' : `settings/${key}`))}
        items={SECTIONS.map((s) => ({ key: s.key, label: s.label }))}
      />
      {current === 'company' && <CompanySection />}
      {current === 'connections' && <ConnectionsSection />}
      {current === 'agents' && <AgentsSection />}
      {current === 'imessage' && <MessagingSection />}
    </>
  );
}

function SettingsBlock({ title, description, wide, children }: { title: string; description?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <section className={cx('settings-block', wide && 'is-wide')}>
      <div className="settings-block-head">
        <h2>{title}</h2>
        {description && <p className="muted">{description}</p>}
      </div>
      <div className="settings-block-body">{children}</div>
    </section>
  );
}

// ------------------------------------------------------------------ company

const POLICIES: { key: Company['postingPolicy']; title: string; detail: string }[] = [
  {
    key: 'review_all',
    title: 'Review everything',
    detail: 'Nothing is posted until a person accepts it. Every transaction waits in the review inbox, even when a rule matches.',
  },
  {
    key: 'auto_confident',
    title: 'Post what is certain',
    detail: 'Transactions that match a rule or a strong history are posted automatically. Anything uncertain waits for you.',
  },
  {
    key: 'auto_all',
    title: 'Post everything',
    detail: 'Every transaction is posted with the best available guess, including low-confidence ones. Fastest, but expect to correct some entries.',
  },
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const moneyField = (minor: number | undefined): string => (minor == null ? '' : decimal(minor));

function CompanySection() {
  const { api, company, setCompany, isOwner, currency } = useCompany();
  const { refresh } = useSession();
  const toast = useToast();
  const [name, setName] = useState(company.name);
  const [policy, setPolicy] = useState(company.postingPolicy);
  const [fiscal, setFiscal] = useState(company.fiscalYearStartMonth);
  const [alert, setAlert] = useState(moneyField(company.settings.alertThreshold));
  const [low, setLow] = useState(moneyField(company.settings.lowBalance));
  const [limit, setLimit] = useState(moneyField(company.settings.messageApprovalLimit));
  const action = useAction();

  const parse = (text: string): number | null | undefined => (text.trim() ? parseMoney(text) : undefined);
  // on leaving a field, show the amount the way it will be saved: "2500" becomes "2500.00"
  const tidy = (text: string): string => {
    const value = parse(text);
    return value != null && value >= 0 ? decimal(value) : text;
  };
  const alertC = parse(alert);
  const lowC = parse(low);
  const limitC = parse(limit);
  const bad = (v: number | null | undefined) => v === null || (v != null && v < 0);
  const invalid = bad(alertC) || bad(lowC) || bad(limitC);
  // a setting that was saved cannot be emptied again, only changed
  const cleared =
    (company.settings.alertThreshold != null && alertC === undefined) ||
    (company.settings.lowBalance != null && lowC === undefined) ||
    (company.settings.messageApprovalLimit != null && limitC === undefined);

  const settingsPatch = {
    ...(alertC != null && alertC !== company.settings.alertThreshold ? { alertThreshold: alertC } : {}),
    ...(lowC != null && lowC !== company.settings.lowBalance ? { lowBalance: lowC } : {}),
    ...(limitC != null && limitC !== company.settings.messageApprovalLimit ? { messageApprovalLimit: limitC } : {}),
  };
  const changed =
    name.trim() !== company.name || policy !== company.postingPolicy || fiscal !== company.fiscalYearStartMonth || Object.keys(settingsPatch).length > 0;

  const save = () =>
    action.run(async () => {
      const next = await api.update({
        ...(name.trim() !== company.name ? { name: name.trim() } : {}),
        ...(policy !== company.postingPolicy ? { postingPolicy: policy } : {}),
        ...(fiscal !== company.fiscalYearStartMonth ? { fiscalYearStartMonth: fiscal } : {}),
        ...(Object.keys(settingsPatch).length ? { settings: settingsPatch } : {}),
      });
      setCompany(next);
      if (next.name !== company.name) void refresh();
      toast({ tone: 'success', title: 'Settings saved' });
    });

  const amountError = (v: number | null | undefined) => (v === null ? 'Enter an amount, like 5,000.00.' : v != null && v < 0 ? 'This cannot be negative.' : null);

  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !invalid && !cleared && name.trim()) void save();
      }}
    >
      {!isOwner && <Notice icon="close">Only an owner of {company.name} can change these settings. You can see them but not edit them.</Notice>}
      <fieldset disabled={!isOwner || action.busy} className="settings-fieldset">
        <SettingsBlock title="Company" description={`Books are kept in ${currency}, on the accrual basis.`}>
          <Field label="Company name">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Fiscal year starts in" hint="Used for year-to-date reports and for closing net income into equity.">
            <Select value={fiscal} onChange={(e) => setFiscal(Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
        </SettingsBlock>

        <SettingsBlock title="Posting policy">
          <div className="choice-list" role="radiogroup" aria-label="Posting policy">
            {POLICIES.map((p) => (
              <label key={p.key} className={cx('choice', policy === p.key && 'is-selected')}>
                <input type="radio" name="policy" value={p.key} checked={policy === p.key} onChange={() => setPolicy(p.key)} />
                <span>
                  <span className="choice-title">{p.title}</span>
                  <span className="choice-detail">{p.detail}</span>
                </span>
              </label>
            ))}
          </div>
        </SettingsBlock>

        <SettingsBlock title="Alerts and limits">
          <Field label="Alert threshold" hint="Money in or out at or above this amount is worth a text. Defaults to $5,000.00." error={amountError(alertC)}>
            <Input className="num input-money" inputMode="decimal" value={alert} onChange={(e) => setAlert(e.target.value)} onBlur={() => setAlert(tidy)} placeholder="5,000.00" />
          </Field>
          <Field label="Low-balance floor" hint="When cash in an account drops below this, Ducat raises a low-balance alert. Leave empty for no alert." error={amountError(lowC)}>
            <Input className="num input-money" inputMode="decimal" value={low} onChange={(e) => setLow(e.target.value)} onBlur={() => setLow(tidy)} placeholder="No floor" />
          </Field>
          <Field
            label="Limit for approving by text"
            hint="The largest proposal that can be approved by replying to an iMessage. Bigger ones must be approved here. Defaults to $500.00."
            error={amountError(limitC)}
          >
            <Input className="num input-money" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} onBlur={() => setLimit(tidy)} placeholder="500.00" />
          </Field>
          {cleared && (
            <p className="field-error">A saved amount cannot be emptied, only changed. Enter 0 to turn a limit down to nothing.</p>
          )}
        </SettingsBlock>
      </fieldset>

      {isOwner && (
        <div className="settings-save">
          <FormError message={action.error} />
          <Button variant="primary" type="submit" busy={action.busy} disabled={!changed || invalid || cleared || !name.trim()}>
            Save changes
          </Button>
        </div>
      )}
    </form>
  );
}

// ------------------------------------------------------------------ connections

const PROVIDER_ICON: Record<string, IconName> = { mercury: 'bank', brex: 'card', stripe: 'swap', plaid: 'bank', demo: 'sparkle', csv: 'download' };

interface PlaidHandler {
  open: () => void;
  destroy?: () => void;
}
declare global {
  interface Window {
    Plaid?: {
      create: (config: {
        token: string;
        onSuccess: (publicToken: string, metadata: { institution?: { name?: string } | null }) => void;
        onExit: (error: { display_message?: string; error_message?: string } | null) => void;
      }) => PlaidHandler;
    };
  }
}

const PLAID_SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
let plaidLoading: Promise<void> | null = null;
function loadPlaid(): Promise<void> {
  if (window.Plaid) return Promise.resolve();
  plaidLoading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PLAID_SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      plaidLoading = null;
      script.remove();
      reject(new Error('Plaid could not be loaded. Check your connection, or whether a content blocker is stopping it.'));
    };
    document.head.appendChild(script);
  });
  return plaidLoading;
}

/**
 * What a sync or an import brought in. The two endpoints answer differently: a sync reports `newTransactions`,
 * a CSV import reports `imported` and `duplicates`.
 */
type Outcome = Partial<SyncOutcome> & { imported?: number; duplicates?: number };

function describeOutcome(outcome: Outcome): string {
  const added = outcome.imported ?? outcome.newTransactions ?? 0;
  const skipped = outcome.duplicates ?? 0;
  const skippedNote = skipped > 0 ? `${plural(skipped, 'row')} already imported, skipped` : null;
  if (added === 0) return skippedNote ? `Nothing new: ${skippedNote}.` : 'No new transactions.';
  const parts = [`${plural(added, 'new transaction')}`];
  const posted = outcome.posted?.length ?? 0;
  const queued = outcome.queued?.length ?? 0;
  const unsure = Math.min(queued, outcome.needsInput?.length ?? 0);
  if (posted) parts.push(`${posted} posted automatically`);
  // one count each, so the numbers add up: some come with a suggestion, the rest need a person
  if (queued - unsure) parts.push(`${queued - unsure} with a suggestion to accept`);
  if (unsure) parts.push(`${unsure} ${unsure === 1 ? 'needs' : 'need'} a category from you`);
  if (skippedNote) parts.push(skippedNote);
  return `${parts.join(', ')}.`;
}

function ConnectionsSection() {
  const { api, versions, invalidate, canPost, path, quietInbox } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [params] = useSearchParams();
  const query = useQuery(() => api.connections(), [api, versions.connections, versions.transactions, versions.entries]);
  const [busy, setBusy] = useState<Record<string, 'sync' | 'disconnect'>>({});
  const importRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (params.get('import') && query.data) importRef.current?.scrollIntoView({ block: 'start' });
  }, [params, query.data]);

  const done = (title: string, outcome: Outcome) => {
    invalidate('connections', 'transactions', 'entries', 'accounts');
    toast({
      tone: 'success',
      title,
      body: describeOutcome(outcome),
      action: outcome.queued?.length ? { label: 'Review', to: path('transactions') } : undefined,
    });
  };

  const sync = async (c: Connection) => {
    setBusy((b) => ({ ...b, [c.id]: 'sync' }));
    quietInbox();
    try {
      done(`${c.displayName} synced`, await api.sync(c.id));
    } catch (err) {
      invalidate('connections');
      toast({ tone: 'error', title: `${c.displayName} could not sync`, body: errorMessage(err) });
    } finally {
      setBusy(({ [c.id]: _, ...rest }) => rest);
    }
  };

  const disconnect = async (c: Connection) => {
    const ok = await confirm({
      title: `Disconnect ${c.displayName}?`,
      body: 'New transactions will stop arriving. Everything already imported, and every entry posted from it, stays in your books.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    setBusy((b) => ({ ...b, [c.id]: 'disconnect' }));
    try {
      await api.disconnect(c.id);
      invalidate('connections');
      toast({ tone: 'success', title: `${c.displayName} disconnected` });
    } catch (err) {
      toast({ tone: 'error', title: `${c.displayName} could not be disconnected`, body: errorMessage(err) });
    } finally {
      setBusy(({ [c.id]: _, ...rest }) => rest);
    }
  };

  return (
    <div className="settings">
      <Loadable query={query} skeleton={<Card flush><SkeletonRows rows={5} /></Card>}>
        {(data) => {
          const active = data.connections.filter((c) => c.status !== 'disconnected');
          return (
            <>
              <SettingsBlock wide title="Connected">
                {active.length === 0 ? (
                  <Card>
                    <EmptyState icon="plug" title="Nothing is connected yet">
                      Add a bank, card or processor below, or import a statement as a CSV.
                    </EmptyState>
                  </Card>
                ) : (
                  <div className="stack">
                    {active.map((c) => (
                      <ConnectionCard
                        key={c.id}
                        connection={c}
                        balances={data.balances}
                        busy={busy[c.id]}
                        canEdit={canPost}
                        onSync={() => void sync(c)}
                        onDisconnect={() => void disconnect(c)}
                      />
                    ))}
                  </div>
                )}
              </SettingsBlock>

              <SettingsBlock title="Add a connection">
                <div className="provider-grid">
                  {data.providerInfo
                    // sample data is added once, and never beside a real bank feed
                    .filter((p) => p.id !== 'demo' || active.length === 0)
                    .map((p) => (
                    <ProviderCard key={p.id} provider={p} canEdit={canPost} onConnected={(outcome) => done(`${p.name} connected`, outcome)} />
                  ))}
                </div>
              </SettingsBlock>

              <div ref={importRef}>
                <SettingsBlock
                  title="Import a CSV"
                  description="For accounts you cannot connect. The file needs a header row with a date, a description, and either one signed amount or separate debit and credit columns."
                >
                  <CsvImport canEdit={canPost} onImported={(outcome, name) => done(`Imported into ${name}`, outcome)} />
                </SettingsBlock>
              </div>
            </>
          );
        }}
      </Loadable>
    </div>
  );
}

function ConnectionCard({
  connection,
  balances,
  busy,
  canEdit,
  onSync,
  onDisconnect,
}: {
  connection: Connection;
  balances: BalanceCheck[];
  busy: 'sync' | 'disconnect' | undefined;
  canEdit: boolean;
  onSync: () => void;
  onDisconnect: () => void;
}) {
  const { currency, money } = useCompany();
  const failed = connection.status === 'error';
  return (
    <Card flush className="connection-card">
      <div className="connection-head">
        <span className={cx('provider-icon', failed && 'tone-neg')}>
          <Icon name={PROVIDER_ICON[connection.provider] ?? 'bank'} size={18} />
        </span>
        <div className="connection-head-text">
          <p className="connection-name">
            {connection.displayName}
            <Badge tone={failed ? 'neg' : 'pos'}>{failed ? 'Needs attention' : 'Active'}</Badge>
          </p>
          <p className="muted small">
            {connection.lastSyncedAt ? (
              <>
                Last synced{' '}
                <time dateTime={connection.lastSyncedAt} title={dateTime(connection.lastSyncedAt)}>
                  {timeAgo(connection.lastSyncedAt)}
                </time>
              </>
            ) : connection.provider === 'csv' ? (
              'Updated when you import a file'
            ) : (
              'Not synced yet'
            )}
          </p>
        </div>
        {canEdit && (
          <div className="connection-actions">
            {connection.provider !== 'csv' && (
              <Button size="sm" icon="refresh" onClick={onSync} busy={busy === 'sync'} disabled={!!busy}>
                Sync
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={onDisconnect} busy={busy === 'disconnect'} disabled={!!busy}>
              Disconnect
            </Button>
          </div>
        )}
      </div>
      {failed && connection.lastError && (
        <div className="connection-error">
          <Notice tone="neg" title="The last sync failed">
            {connection.lastError}
          </Notice>
        </div>
      )}
      {connection.accounts.length > 0 && (
        <div className="table-scroll">
          <table className="table table-compact">
            <thead>
              <tr>
                <th>Account</th>
                <th className="num">Bank says</th>
                <th className="num">In the ledger</th>
                <th className="num">Still in review</th>
                <th className="num">Difference</th>
              </tr>
            </thead>
            <tbody>
              {connection.accounts.map((a) => {
                const check = balances.find((b) => b.sourceAccountId === a.id);
                const agrees = check?.difference === 0;
                return (
                  <tr key={a.id}>
                    <td className="txn-desc">
                      <span className="txn-title">
                        {a.name}
                        {a.mask && <span className="faint"> ••{a.mask}</span>}
                      </span>
                      <span className="txn-sub">
                        {sourceKindLabel(a.kind)} · posts to {a.ledgerAccountName}
                      </span>
                    </td>
                    <td className="num">{check?.reported == null ? <span className="faint" title="The institution has not reported a balance">—</span> : <Money value={check.reported} currency={currency} />}</td>
                    <td className="num">{check ? <Money value={check.ledger} currency={currency} /> : <span className="faint">—</span>}</td>
                    <td className="num">{check ? <Money value={check.unposted} currency={currency} blankZero /> : <span className="faint">—</span>}</td>
                    <td className="num">
                      {check?.difference == null ? (
                        <span className="faint">—</span>
                      ) : agrees ? (
                        <span className="balance-ok" title="The books agree with the bank once unposted transactions are counted">
                          <Icon name="check" size={13} />
                          Agrees
                        </span>
                      ) : (
                        <span className="neg num" title="Bank balance, less the ledger balance, less unposted transactions">
                          {money(check.difference, { sign: true })}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ProviderCard({ provider, canEdit, onConnected }: { provider: ProviderInfo; canEdit: boolean; onConnected: (outcome: SyncOutcome) => void }) {
  const { api, company, quietInbox } = useCompany();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const action = useAction();
  const disabled = !provider.available || !canEdit;

  const connect = (credentials: Record<string, string> = {}) =>
    action.run(async () => {
      if (provider.id === 'demo') {
        const ok = await confirm({
          title: `Add sample data to ${company.name}?`,
          body: 'This fills these books with three months of made-up bank and card transactions. Use it to try Ducat out, not in books you will keep.',
          confirmLabel: 'Add sample data',
        });
        if (!ok) return;
      }
      quietInbox();
      const outcome = await api.connect(provider.id, credentials);
      setOpen(false);
      setValues({});
      onConnected(outcome);
    });

  const startPlaid = () =>
    action.run(async () => {
      const [{ linkToken }] = await Promise.all([api.plaidLinkToken(), loadPlaid()]);
      if (!window.Plaid) throw new Error('Plaid could not be loaded.');
      await new Promise<void>((resolve, reject) => {
        const handler = window.Plaid!.create({
          token: linkToken,
          onSuccess: (publicToken) => {
            quietInbox();
            api
              .connect('plaid', { publicToken })
              .then((outcome) => {
                onConnected(outcome);
                resolve();
              })
              .catch(reject);
          },
          onExit: (error) => {
            if (error) reject(new Error(error.display_message || error.error_message || 'The bank connection was not completed.'));
            else resolve();
          },
        });
        handler.open();
      });
    });

  const start = () => {
    if (provider.flow === 'instant') void connect();
    else if (provider.flow === 'plaid_link') void startPlaid();
    else setOpen(true);
  };

  const complete = provider.fields.every((f) => (values[f.key] ?? '').trim());

  return (
    <div className={cx('provider-card', !provider.available && 'is-unavailable')}>
      <div className="provider-head">
        <span className="provider-icon">
          <Icon name={PROVIDER_ICON[provider.id] ?? 'bank'} size={18} />
        </span>
        <div>
          <p className="provider-name">{provider.name}</p>
          <p className="muted small">{provider.description}</p>
        </div>
      </div>
      {!provider.available && (
        <p className="provider-note">
          <Icon name="info" size={13} />
          {provider.note ?? 'Not available on this server.'}
        </p>
      )}
      {open && provider.flow === 'credentials' ? (
        <form
          className="form provider-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (complete) void connect(Object.fromEntries(provider.fields.map((f) => [f.key, (values[f.key] ?? '').trim()])));
          }}
        >
          {provider.fields.map((f, i) => (
            <Field key={f.key} label={f.label} hint={f.help}>
              <Input
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                autoFocus={i === 0}
                placeholder={f.placeholder}
                value={values[f.key] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </Field>
          ))}
          <FormError message={action.error} />
          <div className="provider-form-actions">
            <Button
              size="sm"
              onClick={() => {
                setOpen(false);
                setValues({});
                action.setError(null);
              }}
              disabled={action.busy}
            >
              Cancel
            </Button>
            <Button size="sm" variant="primary" type="submit" busy={action.busy} disabled={!complete}>
              Connect
            </Button>
          </div>
        </form>
      ) : (
        <>
          <FormError message={action.error} />
          <Button size="sm" onClick={start} disabled={disabled} busy={action.busy} className="provider-connect">
            {provider.id === 'demo' ? 'Add sample data' : provider.flow === 'instant' ? 'Connect in one click' : 'Connect'}
          </Button>
        </>
      )}
    </div>
  );
}

function CsvImport({ canEdit, onImported }: { canEdit: boolean; onImported: (outcome: Outcome, accountName: string) => void }) {
  const { api, quietInbox } = useCompany();
  const [accountName, setAccountName] = useState('');
  const [kind, setKind] = useState<'checking' | 'savings' | 'credit_card'>('checking');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const action = useAction();

  const rows = useMemo(() => csv.split(/\r?\n/).filter((l) => l.trim()).length, [csv]);
  const ready = !!accountName.trim() && rows >= 2;

  const read = async (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      setFileError('That file is larger than 5 MB. Split it into smaller exports.');
      return;
    }
    try {
      setCsv(await f.text());
      setFileName(f.name);
      if (!accountName.trim()) setAccountName(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    } catch {
      setFileError('That file could not be read.');
    }
  };

  const submit = () =>
    action.run(async () => {
      const name = accountName.trim();
      quietInbox();
      const outcome = await api.importCsv({ accountName: name, kind, csv });
      setCsv('');
      setFileName(null);
      if (file.current) file.current.value = '';
      onImported(outcome, name);
    });

  return (
    <Card>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void submit();
        }}
      >
        <fieldset disabled={!canEdit || action.busy} className="settings-fieldset">
          <div className="form-row">
            <Field label="Account name" hint="Importing again under the same name adds to that account and skips rows it already has." className="grow">
              <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Chase Business Checking" maxLength={120} />
            </Field>
            <Field label="Kind" className="field-narrow-md">
              <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="checking">Checking</option>
                <option value="savings">Savings</option>
                <option value="credit_card">Credit card</option>
              </Select>
            </Field>
          </div>
          <Field
            label="Statement"
            hint={rows >= 2 ? `${plural(rows - 1, 'row')} after the header${fileName ? `, from ${fileName}` : ''}.` : 'Choose a file, or paste the rows below.'}
            error={fileError}
          >
            <span className="file-row">
              <input ref={file} type="file" accept=".csv,text/csv,text/plain" className="file-input" onChange={(e) => void read(e.target.files?.[0])} />
            </span>
          </Field>
          <Textarea
            rows={6}
            className="mono"
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setFileName(null);
            }}
            placeholder={'Date,Description,Amount\n2026-12-01,OFFICE SUPPLY CO,-84.20\n2026-12-03,CLIENT PAYMENT,2500.00'}
            aria-label="CSV contents"
            spellCheck={false}
          />
          <FormError message={action.error} />
          <div>
            <Button variant="primary" type="submit" icon="download" busy={action.busy} disabled={!ready}>
              Import
            </Button>
          </div>
        </fieldset>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ Claude and agents

function AgentsSection() {
  const { api, isOwner, canPost, company } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery(() => api.tokens(), [api]);
  const [name, setName] = useState('');
  const [propose, setPropose] = useState(true);
  const [post, setPost] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const action = useAction();

  const mcpUrl = query.data?.mcpUrl ?? '';
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(mcpUrl);
  const command = `claude mcp add --transport http ducat ${mcpUrl} --header "Authorization: Bearer ${created?.token ?? '<token>'}"`;

  const create = () =>
    action.run(async () => {
      const scopes: Scope[] = ['ledger:read'];
      if (propose && canPost) scopes.push('ledger:propose');
      if (post && isOwner) scopes.push('ledger:post');
      const label = name.trim();
      const result = await api.createToken(label, scopes);
      setCreated({ name: label, token: result.token });
      setName('');
      setPost(false);
      await query.reload();
    });

  const revoke = async (token: ApiToken) => {
    const label = token.name ?? token.clientName ?? 'this access';
    const ok = await confirm({
      title: `Revoke ${label}?`,
      body:
        token.kind === 'oauth_access'
          ? 'The app is signed out of Ducat straight away. It can ask to connect again, and you would have to allow it.'
          : 'Anything using this token stops working straight away. This cannot be undone; you would need to create a new token.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    setRevoking(token.id);
    try {
      await api.revokeToken(token.id);
      await query.reload();
      toast({ tone: 'success', title: `Revoked ${label}` });
    } catch (err) {
      toast({ tone: 'error', title: 'Could not revoke', body: errorMessage(err) });
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div className="settings">
      <SettingsBlock
        title="Connect Claude"
      >
        <Loadable query={query} rows={2}>
          {() => (
            <div className="stack">
              <Card>
                <CopyField label="MCP server URL" value={mcpUrl} />
              </Card>
              <div className="stack setup-grid">
                <Card title="Claude desktop and web">
                  <ol className="steps">
                    <li>Open Settings, then Connectors.</li>
                    <li>Choose Add custom connector.</li>
                    <li>Paste the MCP server URL above and connect.</li>
                    <li>Ducat opens a consent screen: sign in, pick the company and what Claude may do, then press Allow.</li>
                  </ol>
                  {local ? (
                    <Notice tone="warn">
                      This server is only reachable from your own computer. Claude on the web connects from Anthropic’s servers, so it needs a publicly
                      reachable URL, not localhost.
                    </Notice>
                  ) : (
                    <p className="muted small">No token is needed for this route. Claude on the web can only reach a publicly reachable URL.</p>
                  )}
                </Card>
                <Card title="Claude Code">
                  <p className="muted">Create a token below, then run this in your terminal:</p>
                  <div className="code-block">
                    <code>{command}</code>
                  </div>
                  <div className="code-actions">
                    <CopyButton text={command} label="Copy command" />
                    {!created && <span className="muted small">Replace &lt;token&gt; with your token.</span>}
                    {created && <span className="muted small">Includes the token you just created.</span>}
                  </div>
                </Card>
              </div>
            </div>
          )}
        </Loadable>
      </SettingsBlock>

      <SettingsBlock title="Access tokens">
        {created && (
          <Notice tone="pos" icon="key" title={`Token “${created.name}” created. Copy it now; it will not be shown again.`}>
            <CopyField value={created.token} secret />
            <Button size="sm" variant="ghost" onClick={() => setCreated(null)}>
              I have saved it
            </Button>
          </Notice>
        )}
        <Card>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) void create();
            }}
          >
            <Field label="Token name" hint="Where it will be used, so you can recognise it later.">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on my laptop" maxLength={80} />
            </Field>
            <fieldset className="scopes">
              <legend className="field-label">Access</legend>
              <label className="check-row is-locked">
                <input type="checkbox" className="checkbox" checked disabled readOnly />
                <span>
                  <span className="check-row-title">Read</span>
                  <span className="check-row-detail">See accounts, transactions, entries and reports. Always included.</span>
                </span>
              </label>
              <label className={cx('check-row', !canPost && 'is-locked')}>
                <input type="checkbox" className="checkbox" checked={propose && canPost} disabled={!canPost} onChange={(e) => setPropose(e.target.checked)} />
                <span>
                  <span className="check-row-title">Propose</span>
                  <span className="check-row-detail">Suggest categories, entries and rules as proposals for a person to approve.</span>
                </span>
              </label>
              <label className={cx('check-row', 'check-row-danger', !isOwner && 'is-locked')}>
                <input type="checkbox" className="checkbox" checked={post && isOwner} disabled={!isOwner} onChange={(e) => setPost(e.target.checked)} />
                <span>
                  <span className="check-row-title">
                    Post <Badge tone="warn">No review</Badge>
                  </span>
                  <span className="check-row-detail">
                    {isOwner
                      ? 'Lets the client post to the ledger directly, without anyone approving it first. Only for automation you fully trust.'
                      : 'Only an owner can create a token that posts to the ledger.'}
                  </span>
                </span>
              </label>
            </fieldset>
            {post && isOwner && <Notice tone="warn">Whoever holds this token can write journal entries to {company.name} with no approval step.</Notice>}
            <FormError message={action.error} />
            <div>
              <Button variant="primary" type="submit" icon="key" busy={action.busy} disabled={!name.trim()}>
                Create token
              </Button>
            </div>
          </form>
        </Card>

        <Card flush title="Active access">
          {query.loading ? (
            <SkeletonRows rows={2} />
          ) : query.error !== undefined ? (
            <ErrorState error={query.error} onRetry={() => void query.reload()} />
          ) : (query.data?.tokens ?? []).length === 0 ? (
            <EmptyState icon="key" title="No tokens or connected apps">
              Tokens you create and apps you allow through the consent screen are listed here.
            </EmptyState>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Access</th>
                    <th>Last used</th>
                    <th>Created</th>
                    <th className="col-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {(query.data?.tokens ?? []).map((t) => (
                    <tr key={t.id} className={cx(revoking === t.id && 'is-busy')}>
                      <td>{t.name ?? t.clientName ?? 'Unnamed'}</td>
                      <td className="muted">{t.kind === 'oauth_access' ? 'Connected app' : t.kind === 'api_token' ? 'Access token' : t.kind}</td>
                      <td>
                        <span className="scope-list">
                          {t.scopes.map((s) => (
                            <Badge key={s} tone={s === 'ledger:post' ? 'warn' : 'neutral'}>
                              {scopeLabel(s)}
                            </Badge>
                          ))}
                        </span>
                      </td>
                      <td className="muted nowrap">{t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Never'}</td>
                      <td className="muted nowrap">{dateTime(t.createdAt)}</td>
                      <td className="col-actions">
                        <Button size="sm" variant="ghost" onClick={() => void revoke(t)} disabled={revoking === t.id}>
                          Revoke
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </SettingsBlock>
    </div>
  );
}

// ------------------------------------------------------------------ iMessage

const hourLabel = (h: number): string => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'AM' : 'PM'}`;

function MessagingSection() {
  const { api, company } = useCompany();
  const query = useQuery(() => api.messaging(), [api]);
  const [handle, setHandle] = useState('');
  const [started, setStarted] = useState<(MessagingLink & { textTo: string | null }) | null>(null);
  const action = useAction();

  const start = () =>
    action.run(async () => {
      const link = await api.startLink(handle.trim() || undefined);
      setStarted(link);
      setHandle('');
      await query.reload();
    });

  // while a code is waiting to be texted, look for the phone to appear
  const reload = query.reload;
  const waiting = !!started && (query.data?.links ?? []).some((l) => l.id === started.id && l.status === 'pending');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void reload(), 4000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  const justLinked = !!started && (query.data?.links ?? []).some((l) => l.id === started.id && l.status === 'linked');

  const links = (query.data?.links ?? []).filter((l) => l.status !== 'revoked');

  return (
    <div className="settings">
      <SettingsBlock
        title="Ducat over iMessage"
        description="Text Ducat the way you would text a bookkeeper. Ask what cash is or what you spent on software, get a text when a transaction needs a category, and reply to categorize it or approve a proposal. Reply STOP at any time."
      >
        <Loadable query={query} rows={2}>
          {(data) => (
            <div className="stack">
              {!data.configured && (
                <Notice tone="warn" title="iMessage is not turned on yet">
                  There is no number to text until whoever runs this server adds its iMessage keys (the PHOTON settings in .env.example). You
                  can create a link code now; it will work once the line is on.
                </Notice>
              )}
              {data.configured && !company.features.ask && (
                <Notice tone="warn" title="Claude is not connected">
                  Without it Ducat can still text you alerts and link codes, but it answers questions with a short cash and inbox summary
                  only.
                </Notice>
              )}
              <Card title="Link a phone">
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void start();
                  }}
                >
                  <Field label="Your phone number" hint="The number or Apple ID email you send iMessages from. Include the country code.">
                    <Input type="tel" autoComplete="tel" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="+1 415 555 0134" maxLength={120} />
                  </Field>
                  <FormError message={action.error} />
                  <div>
                    <Button variant="primary" type="submit" icon="phone" busy={action.busy} disabled={handle.trim().length > 0 && handle.trim().length < 3}>
                      Get a link code
                    </Button>
                  </div>
                </form>
                {started && !justLinked && (
                  <div className="link-code">
                    <p className="muted">From that phone, send this message:</p>
                    <p className="link-code-line">
                      Text <code className="link-code-value">{started.linkCode}</code>
                      {started.textTo ? (
                        <>
                          {' '}
                          to <strong className="nowrap">{started.textTo}</strong>
                        </>
                      ) : null}
                    </p>
                    <div className="link-code-actions">
                      <CopyButton text={started.linkCode} label="Copy code" />
                      {started.textTo && <CopyButton text={started.textTo} label="Copy number" />}
                    </div>
                    {started.textTo ? (
                      <p className="muted small">Waiting for your text. This page updates when the phone is linked.</p>
                    ) : (
                      <Notice tone="warn">The iMessage line is not configured on this server, so there is no number to send the code to yet.</Notice>
                    )}
                  </div>
                )}
                {justLinked && (
                  <Notice tone="pos" icon="check" title="Phone linked">
                    Ducat will reply to that number from now on.
                  </Notice>
                )}
              </Card>
            </div>
          )}
        </Loadable>
      </SettingsBlock>

      <SettingsBlock title="Linked phones">
        {query.loading ? (
          <Card flush>
            <SkeletonRows rows={2} />
          </Card>
        ) : query.error !== undefined ? null : links.length === 0 ? (
          <Card>
            <EmptyState icon="phone" title="No phones linked">
              Link a phone above to start texting with Ducat.
            </EmptyState>
          </Card>
        ) : (
          <div className="stack">
            {links.map((link) => (
              <LinkCard key={link.id} link={link} onChanged={() => void query.reload()} onRemoved={() => (started?.id === link.id ? setStarted(null) : undefined)} />
            ))}
          </div>
        )}
      </SettingsBlock>
    </div>
  );
}

function LinkCard({ link, onChanged, onRemoved }: { link: MessagingLink; onChanged: () => void; onRemoved: () => void }) {
  const { api } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const s = link.settings;
  const quietOn = s.quietStart !== undefined && s.quietEnd !== undefined && s.quietStart !== s.quietEnd;
  const [quiet, setQuiet] = useState(quietOn);
  const [quietStart, setQuietStart] = useState(quietOn ? s.quietStart! : 22);
  const [quietEnd, setQuietEnd] = useState(quietOn ? s.quietEnd! : 7);
  const [minAmount, setMinAmount] = useState(s.minAmount ? decimal(s.minAmount) : '');
  const action = useAction();
  const [pausing, setPausing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const minCents = minAmount.trim() ? parseMoney(minAmount) : 0;
  const minError = minCents === null ? 'Enter an amount, like 250.00.' : minCents < 0 ? 'This cannot be negative.' : null;
  const changed =
    quiet !== quietOn ||
    (quiet && (quietStart !== s.quietStart || quietEnd !== s.quietEnd || s.timeZone !== zone)) ||
    (minCents ?? 0) !== (s.minAmount ?? 0);

  const save = () =>
    action.run(async () => {
      // equal start and end means no quiet hours
      await api.updateLink(link.id, {
        quietStart: quiet ? quietStart : 0,
        quietEnd: quiet ? quietEnd : 0,
        // quiet hours mean this person's evening, not the server's
        timeZone: zone,
        minAmount: minCents ?? 0,
      });
      toast({ tone: 'success', title: 'Phone settings saved' });
      onChanged();
    });

  const togglePause = async (paused: boolean) => {
    setPausing(true);
    try {
      await api.updateLink(link.id, { paused });
      onChanged();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not change that', body: errorMessage(err) });
    } finally {
      setPausing(false);
    }
  };

  const unlink = async () => {
    const pending = link.status === 'pending';
    const ok = await confirm({
      title: pending ? 'Cancel this link code?' : `Unlink ${link.handle ?? 'this phone'}?`,
      body: pending ? 'The code stops working.' : 'Ducat stops texting this phone and no longer answers messages from it.',
      confirmLabel: pending ? 'Cancel code' : 'Unlink',
      cancelLabel: pending ? 'Keep it' : 'Cancel',
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    try {
      await api.revokeLink(link.id);
      onRemoved();
      onChanged();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not unlink', body: errorMessage(err) });
      setRemoving(false);
    }
  };

  const pending = link.status === 'pending';

  return (
    <Card className={cx(removing && 'is-busy')}>
      <div className="connection-head link-head">
        <span className="provider-icon">
          <Icon name="phone" size={18} />
        </span>
        <div className="connection-head-text">
          <p className="connection-name">
            {link.handle ?? (pending ? `Code ${link.linkCode}` : 'Linked phone')}
            <Badge tone={pending ? 'warn' : s.paused ? 'neutral' : 'pos'}>{pending ? 'Waiting for a text' : s.paused ? 'Paused' : 'Linked'}</Badge>
          </p>
          <p className="muted small">{pending ? `Send ${link.linkCode} from the phone to finish linking.` : `Linked ${dateTime(link.linkedAt)}`}</p>
        </div>
        <div className="connection-actions">
          {!pending && (
            <label className="toggle-label">
              <Switch checked={!!s.paused} onChange={(on) => void togglePause(on)} disabled={pausing} label={s.paused ? 'Resume texts' : 'Pause texts'} />
              <span>Pause</span>
            </label>
          )}
          <Button size="sm" variant="ghost" onClick={() => void unlink()} disabled={removing}>
            {pending ? 'Cancel' : 'Unlink'}
          </Button>
        </div>
      </div>
      {!pending && (
        <form
          className="link-settings"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed && !minError) void save();
          }}
        >
          <div className="link-setting">
            <label className="toggle-label">
              <Switch checked={quiet} onChange={setQuiet} label="Quiet hours" />
              <span>Quiet hours</span>
            </label>
            {quiet ? (
              <span className="quiet-range">
                <Select value={quietStart} onChange={(e) => setQuietStart(Number(e.target.value))} aria-label="Quiet hours start">
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </Select>
                <span className="muted">to</span>
                <Select value={quietEnd} onChange={(e) => setQuietEnd(Number(e.target.value))} aria-label="Quiet hours end">
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </Select>
                <span className="muted small">{zone.replace(/_/g, ' ')} time</span>
              </span>
            ) : (
              <span className="muted small">Texts can arrive at any time.</span>
            )}
            {quiet && quietStart === quietEnd && <span className="field-error">Start and end are the same, which means no quiet hours.</span>}
          </div>
          <Field label="Only text about amounts of at least" hint="Smaller movements are left for the app. Leave empty to hear about everything above the company threshold." error={minError}>
            <Input className="num input-money" inputMode="decimal" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} placeholder="0.00" />
          </Field>
          <div className="link-settings-foot">
            <FormError message={action.error} />
            <Button type="submit" size="sm" busy={action.busy} disabled={!changed || !!minError}>
              Save
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
