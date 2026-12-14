import { useEffect, useState } from 'react';
import type { ReviewGroup } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { plural } from '../lib/format';
import { useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { CategoryPicker } from '../shell/AddAccount';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/overlay';
import { Button, cx, Money } from '../ui/primitives';

const SHOWN = 5;
const keyOf = (g: ReviewGroup) => `${g.direction}:${g.text.toLowerCase()}`;

/**
 * What is waiting, by what the transactions have in common: one decision posts a whole group, and makes the rule
 * that keeps the next ones from waiting. Shown above the inbox when a group of three or more exists.
 */
export function ReviewGroups() {
  const { api, accounts, versions, invalidate, canPost, currency } = useCompany();
  const toast = useToast();
  const groups = useQuery(() => api.reviewGroups(), [api, versions.transactions, versions.rules]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, number>>({});
  const [all, setAll] = useState(false);
  const [remember, setRemember] = useState(true);

  const list = (groups.data ?? []).filter((g) => g.count >= 3);
  // a group that has gone takes its choice with it
  useEffect(() => {
    const live = new Set(list.map(keyOf));
    setChosen((c) => (Object.keys(c).every((k) => live.has(k)) ? c : Object.fromEntries(Object.entries(c).filter(([k]) => live.has(k)))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups.data]);

  if (!canPost || list.length === 0) return null;
  const waiting = list.reduce((n, g) => n + g.count, 0);
  const shown = all ? list : list.slice(0, SHOWN);

  const post = async (g: ReviewGroup) => {
    const key = keyOf(g);
    const accountId = chosen[key] ?? g.suggestion?.accountId;
    if (!accountId) return;
    const accountName = accounts.find((a) => a.id === accountId)?.name ?? 'that category';
    setBusy((b) => ({ ...b, [key]: 0 }));
    let posted = 0;
    let skipped = 0;
    try {
      // a few hundred a call, so thousands neither time out nor leave the page guessing
      for (;;) {
        const r = await api.categorizeGroup({ text: g.text, direction: g.direction, accountId, makeRule: remember });
        posted += r.posted;
        skipped += r.skipped.length;
        setBusy((b) => ({ ...b, [key]: posted }));
        if (r.remaining === 0 || r.posted === 0) break;
      }
      toast({
        tone: posted ? 'success' : 'error',
        title: posted ? `Posted ${plural(posted, 'transaction')} from ${g.text} to ${accountName}` : `Nothing from ${g.text} could be posted`,
        body: [remember && posted ? 'A rule does it from now on.' : '', skipped ? `${plural(skipped, 'transaction')} skipped.` : ''].filter(Boolean).join(' ') || undefined,
      });
    } catch (err) {
      toast({ tone: 'error', title: `Stopped after ${plural(posted, 'transaction')}`, body: errorMessage(err) });
    } finally {
      setBusy((b) => {
        const { [key]: _done, ...rest } = b;
        return rest;
      });
      invalidate('transactions', 'entries', 'rules');
    }
  };

  return (
    <section className="transfers">
      <header className="transfers-head">
        <span className="transfers-icon">
          <Icon name="rules" size={16} />
        </span>
        <span className="transfers-text">
          <span className="transfers-title">
            {plural(waiting, 'transaction')} in {plural(list.length, 'group')} can be decided together
          </span>
          <span className="transfers-sub">Pick a category once and the whole group is posted.</span>
        </span>
        <span className="transfers-actions">
          <label className="group-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Make a rule for each
          </label>
          {list.length > SHOWN && (
            <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${list.length}`}
            </Button>
          )}
        </span>
      </header>
      <ul className="transfers-list">
        {shown.map((g) => {
          const key = keyOf(g);
          const working = key in busy;
          const accountId = chosen[key] ?? g.suggestion?.accountId ?? null;
          return (
            <li key={key} className={cx('transfer-row group-row', working && 'is-busy')}>
              <Money value={g.total} currency={currency} className="transfer-row-amount" />
              <span className="transfer-row-route" title={g.example}>
                <span className="transfer-row-account">
                  <strong>{g.text}</strong>
                </span>
                <span className="transfer-row-when">
                  {plural(g.count, 'transaction')} · money {g.direction}
                </span>
              </span>
              <span className="group-row-pick">
                <CategoryPicker
                  accounts={accounts}
                  value={accountId}
                  onChange={(id) => setChosen((c) => ({ ...c, [key]: id }))}
                  placeholder="Choose a category"
                  disabled={working}
                  lead={g.direction === 'out' ? ['expense', 'cogs'] : ['income']}
                />
              </span>
              <span className="transfer-row-actions">
                <Button size="sm" variant={accountId ? 'primary' : undefined} disabled={!accountId} busy={working} onClick={() => void post(g)}>
                  {working && busy[key] ? `Posted ${busy[key]}…` : `Post all ${g.count}`}
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
