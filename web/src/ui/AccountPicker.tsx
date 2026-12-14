import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Account, AccountType } from '@florin/shared';
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_ORDER } from '../lib/format';
import { Icon } from './Icon';
import { cx } from './primitives';

const PANEL_HEIGHT = 340;

/** Where to put a floating panel so it stays on screen, below its trigger when there is room. */
function place(trigger: HTMLElement, width: number): CSSProperties {
  const rect = trigger.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const below = window.innerHeight - rect.bottom;
  if (below < PANEL_HEIGHT + 12 && rect.top > below) {
    return { left, bottom: window.innerHeight - rect.top + 4, width, maxHeight: Math.min(PANEL_HEIGHT, rect.top - 12) };
  }
  return { left, top: rect.bottom + 4, width, maxHeight: Math.min(PANEL_HEIGHT, below - 12) };
}

/**
 * A floating panel anchored to a trigger. It is positioned against the
 * viewport so tables and cards cannot clip it, and closes on outside click,
 * scroll or resize.
 */
export function Popover({
  anchor,
  onClose,
  children,
  width = 320,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (anchor) setStyle(place(anchor, Math.max(width, Math.min(anchor.offsetWidth, 420))));
  }, [anchor, width]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    const onScroll = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  if (!anchor || !style) return null;
  return createPortal(
    <div ref={panel} className="popover" data-popover style={style}>
      {children}
    </div>,
    document.body,
  );
}

export interface AccountPickerProps {
  accounts: Account[];
  value: string | null | undefined;
  onChange: (accountId: string, account: Account) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 'field' looks like a form input; 'inline' is a quiet button for table rows. */
  variant?: 'field' | 'inline';
  /** Narrow the list, for example to exclude the account on the other side. */
  filter?: (account: Account) => boolean;
  label?: string;
  autoFocus?: boolean;
  invalid?: boolean;
  /** Show only the chevron, for a row that already has a primary action. */
  compact?: boolean;
  /** Account types to list first, for example expenses when categorizing spending. */
  lead?: AccountType[];
  /** Given, typing a name no account has offers to create it; called with what was typed. */
  onCreate?: (name: string) => void;
}

/** Choose a ledger account by typing part of its name or code. */
export function AccountPicker({
  accounts,
  value,
  onChange,
  placeholder = 'Choose an account',
  disabled,
  variant = 'field',
  filter,
  label,
  autoFocus,
  invalid,
  compact,
  lead,
  onCreate,
}: AccountPickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);

  const selected = useMemo(() => accounts.find((a) => a.id === value) ?? null, [accounts, value]);

  const options = useMemo(() => {
    const q = text.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const pool = accounts.filter((a) => (a.isActive || a.id === value) && (!filter || filter(a)));
    // Names and codes win; the account type is only a fallback, so "rent" finds Rent and not every current asset.
    const byName = pool.filter((a) => {
      const hay = `${a.code} ${a.name}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    const matched = !words.length
      ? pool
      : byName.length
        ? byName
        : pool.filter((a) => {
            const hay = `${a.code} ${a.name} ${ACCOUNT_TYPE_LABEL[a.type]} ${(a.subtype ?? '').replace(/_/g, ' ')}`.toLowerCase();
            return words.every((w) => hay.includes(w));
          });
    const order = lead?.length ? [...lead, ...ACCOUNT_TYPE_ORDER.filter((t) => !lead.includes(t))] : ACCOUNT_TYPE_ORDER;
    return [...matched].sort(
      (a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.code.localeCompare(b.code, 'en', { numeric: true }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, text, filter, value, lead?.join()]);

  // offered for any name no account already has, after the accounts that only resemble it
  const newName = text.trim().replace(/\s+/g, ' ');
  const canCreate = !!onCreate && newName.length > 0 && !accounts.some((a) => a.name.trim().toLowerCase() === newName.toLowerCase());
  const last = options.length - (canCreate ? 0 : 1);

  useEffect(() => {
    setCursor(0);
  }, [text, open]);

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const close = (refocus = true) => {
    setOpen(false);
    setText('');
    if (refocus) trigger.current?.focus();
  };

  const choose = (account: Account) => {
    close();
    onChange(account.id, account);
  };

  const create = () => {
    setOpen(false);
    setText('');
    onCreate?.(newName);
  };

  let lastType: string | null = null;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={cx(variant === 'field' ? 'input picker-trigger' : 'picker-inline', compact && 'is-compact', !selected && 'is-empty', invalid && 'is-invalid')}
        title={compact ? (label ?? placeholder) : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label ?? placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {!compact && (
        <span className="picker-value">
          {selected ? (
            <>
              <span className="picker-code">{selected.code}</span>
              {selected.name}
            </>
          ) : (
            placeholder
          )}
        </span>
        )}
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <Popover anchor={trigger.current} onClose={() => close(false)}>
          <div
            className="picker"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(last, c + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const option = options[cursor];
                if (option) choose(option);
                else if (canCreate && cursor === options.length) create();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
              } else if (e.key === 'Tab') {
                close(false);
              }
            }}
          >
            <div className="picker-search">
              <Icon name="search" size={14} />
              <input
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Search accounts"
                aria-label="Search accounts"
                role="combobox"
                aria-expanded="true"
                aria-controls="account-options"
              />
            </div>
            <div ref={list} className="picker-list" role="listbox" id="account-options">
              {options.length === 0 && !canCreate && <p className="picker-empty">No account matches “{text.trim()}”.</p>}
              {options.map((account, index) => {
                const header = account.type !== lastType ? ACCOUNT_TYPE_LABEL[account.type] : null;
                lastType = account.type;
                return (
                  <div key={account.id}>
                    {header && <div className="picker-group">{header}</div>}
                    <button
                      type="button"
                      role="option"
                      aria-selected={account.id === value}
                      data-active={index === cursor}
                      className={cx('picker-option', index === cursor && 'is-active')}
                      onMouseMove={() => index !== cursor && setCursor(index)}
                      onClick={() => choose(account)}
                      tabIndex={-1}
                    >
                      <span className="picker-code">{account.code}</span>
                      <span className="picker-name">{account.name}</span>
                      {account.id === value && <Icon name="check" size={14} />}
                    </button>
                  </div>
                );
              })}
              {canCreate && (
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  data-active={cursor === options.length}
                  className={cx('picker-option picker-create', cursor === options.length && 'is-active')}
                  onMouseMove={() => cursor !== options.length && setCursor(options.length)}
                  onClick={create}
                  tabIndex={-1}
                >
                  <Icon name="plus" size={14} />
                  <span className="picker-name">Create “{newName}”</span>
                </button>
              )}
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}
