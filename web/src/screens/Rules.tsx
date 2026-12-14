import { useEffect, useMemo, useState } from 'react';
import { parseMoney } from '@florin/shared';
import type { Rule, RuleConditions, SourceAccount } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day, describeConditions, plural } from '../lib/format';
import { useAction, useDebounced, useDocumentTitle, useQuery } from '../lib/hooks';
import { q } from '../lib/queries';
import { useCompany } from '../state/company';
import { CategoryPicker } from '../shell/AddAccount';
import { Icon } from '../ui/Icon';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import {
  Button,
  Card,
  cx,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  IconButton,
  Input,
  Money,
  PageHeader,
  Segmented,
  Select,
  SkeletonRows,
  Spinner,
  Switch,
} from '../ui/primitives';

export function Rules() {
  useDocumentTitle('Rules');
  const { api, versions, invalidate, canPost, currency, accountById } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const query = useQuery(...q.rules(api, versions));
  const sources = useQuery(...q.connections(api, versions));
  const sourceAccounts = useMemo(() => sources.data?.connections.flatMap((c) => c.accounts) ?? [], [sources.data]);
  const sourceName = (id?: string) => sourceAccounts.find((a) => a.id === id)?.name;

  const withBusy = async (id: string, fn: () => Promise<void>) => {
    setBusy((b) => new Set(b).add(id));
    try {
      await fn();
      invalidate('rules');
    } catch (err) {
      toast({ tone: 'error', title: 'That did not go through', body: errorMessage(err) });
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(id);
        return next;
      });
    }
  };

  // the switch flips at once; the server's answer replaces it, and a refusal flips it back
  const toggle = (rule: Rule, isActive: boolean) => {
    const before = query.data ?? [];
    query.setData(before.map((r) => (r.id === rule.id ? { ...r, isActive } : r)));
    return withBusy(rule.id, async () => {
      try {
        const updated = await api.updateRule(rule.id, { isActive });
        query.setData((query.data ?? before).map((r) => (r.id === rule.id ? updated : r)));
      } catch (err) {
        query.setData((query.data ?? before).map((r) => (r.id === rule.id ? rule : r)));
        throw err;
      }
    });
  };

  const remove = async (rule: Rule) => {
    const ok = await confirm({
      title: `Delete the rule “${rule.name}”?`,
      body: 'New transactions will no longer be categorized by it. Entries it already posted are not affected.',
      confirmLabel: 'Delete rule',
      danger: true,
    });
    if (!ok) return;
    await withBusy(rule.id, async () => {
      await api.deleteRule(rule.id);
      toast({ tone: 'success', title: `Deleted “${rule.name}”` });
    });
  };

  const rules = query.data ?? [];

  return (
    <>
      <PageHeader
        title="Rules"
        actions={
          canPost && (
            <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
              New rule
            </Button>
          )
        }
      />

      <Card flush className="table-card">
        {query.loading ? (
          <SkeletonRows rows={8} />
        ) : query.error !== undefined ? (
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        ) : rules.length === 0 ? (
          <EmptyState
            columns={['Rule', 'Categorize to', 'Matches', 'Created by', 'Enabled']}
            icon="rules"
            title="No rules yet"
            action={
              canPost && (
                <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                  New rule
                </Button>
              )
            }
          >
            Start with the merchants you see every month: payroll, rent, software subscriptions.
          </EmptyState>
        ) : (
          <div className={cx('table-scroll', query.refreshing && 'is-refreshing')}>
            <table className="table">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Categorize to</th>
                  <th className="num">Matches</th>
                  <th className="col-created">Created by</th>
                  <th className="col-switch">Enabled</th>
                  <th className="col-actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rules.map((rule) => {
                  const target = accountById.get(rule.actions.accountId);
                  return (
                    <tr key={rule.id} className={cx(!rule.isActive && 'is-inactive', busy.has(rule.id) && 'is-busy')}>
                      <td className="txn-desc">
                        <span className="txn-title">{rule.name}</span>
                        <span className="txn-sub">{describeConditions(rule.conditions, currency, sourceName(rule.conditions.sourceAccountId))}</span>
                      </td>
                      <td>
                        {target ? (
                          <span className="report-account">
                            <span className="picker-code">{target.code}</span>
                            {target.name}
                          </span>
                        ) : (
                          <span className="faint">Unknown account</span>
                        )}
                      </td>
                      <td className="num">{rule.matchCount.toLocaleString('en-US')}</td>
                      <td className="col-created muted nowrap">{rule.createdBy}</td>
                      <td className="col-switch">
                        <Switch
                          checked={rule.isActive}
                          disabled={!canPost}
                          onChange={(on) => void toggle(rule, on)}
                          label={rule.isActive ? `Disable ${rule.name}` : `Enable ${rule.name}`}
                        />
                      </td>
                      <td className="col-actions">
                        {canPost && <IconButton icon="trash" label={`Delete ${rule.name}`} className="row-action" disabled={busy.has(rule.id)} onClick={() => void remove(rule)} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {creating && <NewRuleModal sourceAccounts={sourceAccounts} onClose={() => setCreating(false)} />}
    </>
  );
}

function NewRuleModal({ sourceAccounts, onClose }: { sourceAccounts: SourceAccount[]; onClose: () => void }) {
  const { api, accounts, invalidate, currency, path } = useCompany();
  const toast = useToast();
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [text, setText] = useState('');
  const [direction, setDirection] = useState<'any' | 'out' | 'in'>('any');
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [contact, setContact] = useState('');
  const action = useAction();

  const minCents = min.trim() ? parseMoney(min) : undefined;
  const maxCents = max.trim() ? parseMoney(max) : undefined;
  const amountError =
    minCents === null || maxCents === null
      ? 'Enter amounts as numbers, like 250.00.'
      : (minCents ?? 0) < 0 || (maxCents ?? 0) < 0
        ? 'Amounts are compared without their sign. Use the direction to tell money in from money out.'
        : minCents != null && maxCents != null && minCents > maxCents
          ? 'The minimum is larger than the maximum.'
          : null;

  const conditions = useMemo<RuleConditions | null>(() => {
    if (amountError) return null;
    const c: RuleConditions = {};
    if (text.trim()) c.textContains = text.trim();
    if (direction !== 'any') c.direction = direction;
    if (minCents != null) c.amountMin = minCents;
    if (maxCents != null) c.amountMax = maxCents;
    if (sourceAccountId) c.sourceAccountId = sourceAccountId;
    return Object.keys(c).length ? c : null;
  }, [text, direction, minCents, maxCents, sourceAccountId, amountError]);

  // the preview follows the form, a moment behind the typing
  const conditionsKey = useDebounced(conditions ? JSON.stringify(conditions) : '', 300);
  const [preview, setPreview] = useState<{ key: string; matchCount: number; sample: { id: string; date: string; description: string; amount: number }[] } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    if (!conditionsKey) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewing(true);
    api
      .previewRule(JSON.parse(conditionsKey) as RuleConditions)
      .then((result) => {
        if (cancelled) return;
        setPreview({ key: conditionsKey, ...result });
        setPreviewError(null);
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPreviewing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conditionsKey, api]);

  const effectiveName = nameTouched ? name : text.trim() ? text.trim().replace(/\b\w+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()) : '';
  const ready = !!conditions && !!accountId && !!effectiveName.trim();

  const submit = () =>
    action.run(async () => {
      const rule = await api.createRule({
        name: effectiveName.trim(),
        conditions: conditions!,
        actions: { accountId: accountId!, ...(contact.trim() ? { contactName: contact.trim() } : {}) },
      });
      invalidate('rules', 'transactions', 'entries');
      const { suggested, posted } = rule.applied;
      toast({
        tone: 'success',
        title: `Rule “${rule.name}” created`,
        body:
          posted + suggested === 0
            ? 'Nothing waiting in the inbox matches it yet. It applies to new transactions as they arrive.'
            : [
                posted ? `Posted ${plural(posted, 'waiting transaction')}.` : '',
                suggested ? `${plural(suggested, 'transaction')} in the inbox now ${suggested === 1 ? 'suggests' : 'suggest'} this category.` : '',
              ]
                .filter(Boolean)
                .join(' '),
        action: suggested ? { label: 'Open inbox', to: path('transactions') } : undefined,
      });
      onClose();
    });

  return (
    <Modal
      title="New rule"
      onClose={onClose}
      width={880}
      busy={action.busy}
      footer={
        <>
          <FormError message={action.error} />
          <span className="spacer" />
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="new-rule" busy={action.busy} disabled={!ready}>
            Create rule
          </Button>
        </>
      }
    >
      <div className="rule-layout">
        <form
          id="new-rule"
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void submit();
          }}
        >
          <p className="section-label">When</p>
          <Field label="Text contains" hint="Matched against the merchant name and the bank description, ignoring case.">
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="AMAZON" data-autofocus />
          </Field>
          <Field label="Direction">
            <Segmented
              label="Direction"
              value={direction}
              onChange={setDirection}
              items={[
                { key: 'any', label: 'Either' },
                { key: 'out', label: 'Money out' },
                { key: 'in', label: 'Money in' },
              ]}
            />
          </Field>
          <div className="form-row">
            <Field label="Amount at least" optional className="grow" error={amountError}>
              <Input className="num" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label="Amount at most" optional className="grow">
              <Input className="num" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="No limit" />
            </Field>
          </div>
          {sourceAccounts.length > 0 && (
            <Field label="Only in this account" optional>
              <Select value={sourceAccountId} onChange={(e) => setSourceAccountId(e.target.value)}>
                <option value="">Any account</option>
                {sourceAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.mask ? ` ••${a.mask}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <p className="section-label section-gap">Then</p>
          <Field label="Categorize to">
            <CategoryPicker accounts={accounts} value={accountId} onChange={(id) => setAccountId(id)} placeholder="Choose an account" />
          </Field>
          <Field label="Set the vendor or customer to" optional>
            <Input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Amazon" />
          </Field>
          <Field label="Rule name">
            <Input
              value={effectiveName}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
              placeholder="Amazon purchases"
              maxLength={120}
            />
          </Field>
        </form>

        <aside className="rule-preview" aria-live="polite">
          <div className="rule-preview-head">
            <p className="section-label">Preview</p>
            {previewing && <Spinner size={13} />}
          </div>
          {!conditions ? (
            <p className="muted">{amountError ?? 'Add at least one condition to see which transactions it would match.'}</p>
          ) : previewError ? (
            <p className="field-error">{previewError}</p>
          ) : !preview ? (
            <p className="muted">Checking your transactions…</p>
          ) : (
            <div className={cx(preview.key !== conditionsKey && 'is-refreshing')}>
              <p className="rule-preview-count">
                {preview.matchCount === 0 ? 'No transactions match' : `${plural(preview.matchCount, 'transaction')} match${preview.matchCount === 1 ? 'es' : ''}`}
              </p>
              <p className="muted small">
                {preview.matchCount === 0
                  ? 'Nothing received so far fits. The rule would still apply to future transactions.'
                  : `Out of everything received so far, already categorized or not.${preview.matchCount > preview.sample.length ? ` Showing the latest ${preview.sample.length}.` : ''}`}
              </p>
              {preview.sample.length > 0 && (
                <ul className="rule-sample">
                  {preview.sample.map((s) => (
                    <li key={s.id}>
                      <span className="muted nowrap">{day(s.date)}</span>
                      <span className="rule-sample-desc">{s.description}</span>
                      <Money value={s.amount} currency={currency} colored />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <p className="rule-preview-note">
            <Icon name="info" size={13} />
            Rules run in priority order; the first match wins.
          </p>
        </aside>
      </div>
    </Modal>
  );
}
