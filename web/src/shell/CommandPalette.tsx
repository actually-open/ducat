import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import type { Entry, SourceTransaction } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { day } from '../lib/format';
import { useDebounced, useOverlayLock } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Icon, type IconName } from '../ui/Icon';
import { cx, Kbd, Spinner } from '../ui/primitives';
import { useShell } from './Shell';

interface Item {
  id: string;
  group: string;
  icon: IconName;
  label: string;
  detail?: string;
  trailing?: string;
  keywords?: string;
  run: () => void;
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { api, path, money, company } = useCompany();
  const { session } = useSession();
  const shell = useShell();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [found, setFound] = useState<{ q: string; transactions: SourceTransaction[]; entries: Entry[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useOverlayLock();

  const query = text.trim();
  const debounced = useDebounced(query, 220);

  useEffect(() => {
    if (debounced.length < 2) {
      setFound(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    Promise.all([api.transactions({ text: debounced, limit: 6 }), api.entries({ text: debounced, limit: 6 })])
      .then(([t, e]) => {
        if (cancelled) return;
        setFound({ q: debounced, transactions: t.transactions, entries: e.entries });
        setSearchError(null);
      })
      .catch((err) => {
        if (!cancelled) setSearchError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, api]);

  const items = useMemo<Item[]>(() => {
    const go = (to: string) => () => {
      onClose();
      navigate(to);
    };
    const nav: Item[] = [
      { id: 'home', group: 'Go to', icon: 'home', label: 'Home', keywords: 'dashboard cash overview', run: go(path()) },
      { id: 'inbox', group: 'Go to', icon: 'transactions', label: 'Review inbox', keywords: 'transactions needs review categorize', run: go(path('transactions?tab=review')) },
      { id: 'posted', group: 'Go to', icon: 'transactions', label: 'Posted transactions', keywords: 'transactions categorized', run: go(path('transactions')) },
      { id: 'all-txn', group: 'Go to', icon: 'transactions', label: 'All transactions', keywords: 'bank card feed', run: go(path('transactions?tab=all')) },
      { id: 'proposals', group: 'Go to', icon: 'proposals', label: 'Proposals', keywords: 'agents claude approve review', run: go(path('proposals')) },
      { id: 'ledger', group: 'Go to', icon: 'ledger', label: 'Ledger', keywords: 'journal entries', run: go(path('ledger')) },
      { id: 'history', group: 'Go to', icon: 'history', label: 'History', keywords: 'undo restore rollback revert versions save point go back', run: go(path('history')) },
      { id: 'new-entry', group: 'Go to', icon: 'plus', label: 'New journal entry', keywords: 'post manual debit credit', run: go(path('ledger/new')) },
      { id: 'accounts', group: 'Go to', icon: 'accounts', label: 'Accounts', keywords: 'bank card link connect connections plaid mercury brex stripe csv import sync', run: go(path('accounts')) },
      { id: 'quickbooks', group: 'Go to', icon: 'upload', label: 'Import from QuickBooks', keywords: 'qbo migrate move categories', run: go(path('transactions/quickbooks')) },
      { id: 'chart', group: 'Go to', icon: 'chart', label: 'Chart of accounts', keywords: 'accounts balances general ledger categories', run: go(path('chart')) },
      { id: 'pnl', group: 'Go to', icon: 'reports', label: 'Profit and loss', keywords: 'report income statement p&l', run: go(path('reports/profit-and-loss')) },
      { id: 'bs', group: 'Go to', icon: 'reports', label: 'Balance sheet', keywords: 'report assets liabilities equity', run: go(path('reports/balance-sheet')) },
      { id: 'tb', group: 'Go to', icon: 'reports', label: 'Trial balance', keywords: 'report debits credits', run: go(path('reports/trial-balance')) },
      { id: 'cash', group: 'Go to', icon: 'reports', label: 'Cash report', keywords: 'report runway burn', run: go(path('reports/cash')) },
      { id: 'fix', group: 'Go to', icon: 'sparkle', label: 'Fix the books', keywords: 'check problems wrong repair clean up health', run: go(path('fix')) },
      { id: 'vendors', group: 'Go to', icon: 'building', label: 'Vendors', keywords: 'contacts payees suppliers merchants who we pay', run: go(path('vendors')) },
      { id: 'crypto', group: 'Go to', icon: 'bitcoin', label: 'Crypto', keywords: 'wallet mapping gains losses digital assets', run: go(path('crypto')) },
      { id: 'views', group: 'Go to', icon: 'sparkle', label: 'Views', keywords: 'assistant answers pages charts made', run: go(path('views')) },
      { id: 'rules', group: 'Go to', icon: 'rules', label: 'Rules', keywords: 'auto categorize automation', run: go(path('rules')) },
      { id: 'close', group: 'Go to', icon: 'close', label: 'Close the books', keywords: 'period lock month end', run: go(path('close')) },
      { id: 'settings', group: 'Go to', icon: 'settings', label: 'Company settings', keywords: 'posting policy alerts', run: go(path('settings')) },
      { id: 'agents', group: 'Go to', icon: 'code', label: 'API keys', keywords: 'mcp token claude agents codex cursor oauth connect', run: go(path('api-keys')) },
      { id: 'profile', group: 'Go to', icon: 'user', label: 'Profile', keywords: 'name email account me', run: go(path('settings/profile')) },
      { id: 'signin', group: 'Go to', icon: 'shield', label: 'Sign-in and security', keywords: 'passkey security key password 2fa', run: go(path('settings/signin')) },
      { id: 'channels', group: 'Go to', icon: 'message', label: 'Channels', keywords: 'imessage telegram phone text sms photon chat bot', run: go(path('settings/channels')) },
    ];
    for (const c of session?.companies ?? []) {
      if (c.id === company.id) continue;
      nav.push({ id: `co-${c.id}`, group: 'Companies', icon: 'building', label: `Switch to ${c.name}`, keywords: 'company switch', run: go(`/c/${c.id}`) });
    }
    nav.push({
      id: 'new-company',
      group: 'Companies',
      icon: 'plus',
      label: 'New company',
      keywords: 'create add demo',
      run: () => {
        onClose();
        shell.newCompany();
      },
    });

    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (item: Item) => {
      const hay = `${item.label} ${item.keywords ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    const out: Item[] = words.length ? nav.filter(matches) : nav.slice(0, 9);

    if (found && found.q === debounced && query.length >= 2) {
      for (const t of found.transactions) {
        out.push({
          id: `t-${t.id}`,
          group: 'Transactions',
          icon: t.sourceAccountKind === 'credit_card' ? 'card' : 'bank',
          label: t.merchantName ?? t.description,
          detail: `${day(t.date)} · ${t.sourceAccountName}`,
          trailing: money(t.amount),
          run: go(path(`transactions?tab=all&txn=${t.id}`)),
        });
      }
      for (const e of found.entries) {
        out.push({
          id: `e-${e.id}`,
          group: 'Journal entries',
          icon: 'ledger',
          label: e.memo || `Entry #${e.entryNumber}`,
          detail: `#${e.entryNumber} · ${day(e.date)}`,
          trailing: money(e.total),
          run: go(path(`ledger/${e.id}`)),
        });
      }
    }

    if (query) {
      out.push({
        id: 'ask',
        group: 'Assistant',
        icon: 'sparkle',
        label: `Ask Ducat: ${query}`,
        run: () => shell.ask(query),
      });
    }
    return out;
  }, [query, debounced, found, path, navigate, onClose, shell, session, company.id, money]);

  useEffect(() => {
    setCursor(0);
  }, [query]);
  useEffect(() => {
    if (cursor >= items.length) setCursor(Math.max(0, items.length - 1));
  }, [items.length, cursor]);
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  let lastGroup = '';

  return createPortal(
    <div
      className="overlay overlay-palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search and commands"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setCursor((c) => Math.min(items.length - 1, c + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setCursor((c) => Math.max(0, c - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            items[cursor]?.run();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="palette-input">
          <Icon name="search" size={17} />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Jump to a screen, find a transaction or entry, or ask a question"
            aria-label="Search and commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
          />
          {searching && <Spinner size={14} />}
        </div>
        <div className="palette-list" ref={list} id="palette-list" role="listbox">
          {items.map((item, index) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <div key={item.id}>
                {header && <p className="palette-group">{header}</p>}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === cursor}
                  data-active={index === cursor}
                  className={cx('palette-item', index === cursor && 'is-active')}
                  onMouseMove={() => index !== cursor && setCursor(index)}
                  onClick={item.run}
                  tabIndex={-1}
                >
                  <Icon name={item.icon} size={16} />
                  <span className="palette-item-label">{item.label}</span>
                  {item.detail && <span className="palette-item-detail">{item.detail}</span>}
                  {item.trailing && <span className="palette-item-trailing num">{item.trailing}</span>}
                </button>
              </div>
            );
          })}
          {items.length === 0 && <p className="palette-empty">Nothing matches. Keep typing to search transactions and entries.</p>}
          {searchError && <p className="palette-empty">Search is unavailable: {searchError}</p>}
        </div>
        <div className="palette-foot">
          <span>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> to move
          </span>
          <span>
            <Kbd>↵</Kbd> to open
          </span>
          <span>
            <Kbd>esc</Kbd> to close
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
