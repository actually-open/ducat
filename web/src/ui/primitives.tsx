import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { formatMoney } from '@florin/shared';
import { errorMessage } from '../lib/api';
import type { Query } from '../lib/hooks';
import { Icon, type IconName } from './Icon';

const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ');
export { cx };

// ------------------------------------------------------------------ buttons

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md';
  icon?: IconName;
  busy?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', icon, busy, children, className, disabled, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? 'button'}
      className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', busy && 'is-busy', className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner size={14} /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 15} /> : null}
      {children != null && <span>{children}</span>}
    </button>
  );
}

export function LinkButton({
  variant = 'secondary',
  size = 'md',
  icon,
  children,
  className,
  ...rest
}: LinkProps & { variant?: Variant; size?: 'sm' | 'md'; icon?: IconName }) {
  return (
    <Link className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', className)} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 14 : 15} />}
      <span>{children}</span>
    </Link>
  );
}

export function IconButton({
  icon,
  label,
  className,
  size = 16,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: number }) {
  return (
    <button type="button" className={cx('icon-btn', className)} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} role="status" aria-label="Loading" />;
}

// ------------------------------------------------------------------ text and badges

export type Tone = 'neutral' | 'accent' | 'pos' | 'neg' | 'warn';

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={cx('badge', `badge-${tone}`)} title={title}>
      {children}
    </span>
  );
}

/**
 * An amount in minor units. `colored` tints money in; money out stays the
 * text colour, with a true minus sign.
 */
export function Money({
  value,
  currency = 'USD',
  colored = false,
  sign = false,
  muted = false,
  blankZero = false,
  className,
}: {
  value: number;
  currency?: string;
  colored?: boolean;
  sign?: boolean;
  muted?: boolean;
  blankZero?: boolean;
  className?: string;
}) {
  if (blankZero && value === 0) return <span className={cx('num', 'faint', className)}>—</span>;
  return (
    <span className={cx('num', colored && value > 0 && 'pos', muted && 'muted', className)}>
      {formatMoney(value, currency, { sign })}
    </span>
  );
}

/** A large balance with the cents set quieter than the dollars. */
export function BigMoney({ value, currency = 'USD', size = 'lg' }: { value: number; currency?: string; size?: 'lg' | 'md' }) {
  const text = formatMoney(value, currency);
  const dot = text.lastIndexOf('.');
  const whole = dot === -1 ? text : text.slice(0, dot);
  const cents = dot === -1 ? '' : text.slice(dot);
  return (
    <span className={cx('big-money', `big-money-${size}`)}>
      {whole}
      {cents && <span className="big-money-cents">{cents}</span>}
    </span>
  );
}

// ------------------------------------------------------------------ layout

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        {back && (
          <Link to={back.to} className="back-link">
            <Icon name="arrowLeft" size={14} />
            {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Card({
  title,
  actions,
  children,
  className,
  flush = false,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={cx('card', flush && 'card-flush', className)}>
      {(title || actions) && (
        <div className="card-head">
          {title && <h2 className="card-title">{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** How wide each placeholder bar is, as a share of its cell; rows differ so it reads as data, not stripes. */
const GHOST_ROWS = [
  [62, 80, 48, 70],
  [48, 58, 66, 52],
  [70, 72, 40, 64],
  [54, 64, 58, 46],
  [66, 50, 52, 60],
  [44, 76, 62, 56],
];
const NUMERIC = new Set(['Amount', 'Debit', 'Credit', 'Balance', 'Total', 'Running total', 'Matches']);

/**
 * What a list shows when it has nothing in it. Given a table's `columns`, the message sits over a faint
 * placeholder of that table, so the page shows what will be here once there is something.
 */
export function EmptyState({
  icon = 'check',
  title,
  children,
  action,
  columns,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  columns?: string[];
}) {
  const message = (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={18} />
      </span>
      <p className="empty-title">{title}</p>
      {children && <p className="empty-body">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
  if (!columns) return message;
  return (
    <div className="empty-table">
      <table className="table empty-table-ghost" aria-hidden="true">
        <thead>
          <tr>
            {columns.map((label, i) => (
              <th key={i} className={NUMERIC.has(label) ? 'num' : undefined}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {GHOST_ROWS.map((widths, row) => (
            <tr key={row}>
              {columns.map((label, i) => (
                <td key={i} className={NUMERIC.has(label) ? 'num' : undefined}>
                  <span className="ghost-bar" style={{ width: `${widths[i % widths.length]}%` }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="empty-table-over">{message}</div>
    </div>
  );
}

export function ErrorState({ error, onRetry, title = 'This did not load' }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div className="empty" role="alert">
      <span className="empty-icon empty-icon-neg">
        <Icon name="alert" size={18} />
      </span>
      <p className="empty-title">{title}</p>
      <p className="empty-body">{errorMessage(error)}</p>
      {onRetry && (
        <div className="empty-action">
          <Button onClick={onRetry} icon="refresh">
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

export function Notice({
  tone = 'neutral',
  icon,
  children,
  title,
  action,
}: {
  tone?: Tone;
  icon?: IconName;
  children?: ReactNode;
  title?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={cx('notice', `notice-${tone}`)} role={tone === 'neg' ? 'alert' : undefined}>
      <Icon name={icon ?? (tone === 'neg' || tone === 'warn' ? 'alert' : 'info')} size={16} className="notice-icon" />
      <div className="notice-body">
        {title && <p className="notice-title">{title}</p>}
        {children && <div className="notice-text">{children}</div>}
      </div>
      {action && <div className="notice-action">{action}</div>}
    </div>
  );
}

/** Inline error under a form. Renders nothing when there is no message. */
export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      <Icon name="alert" size={14} />
      <span>{message}</span>
    </p>
  );
}

export function SkeletonRows({ rows = 6, height = 52 }: { rows?: number; height?: number }) {
  return (
    <div className="skeleton-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton-row" style={{ height }}>
          <span className="skeleton" style={{ width: `${12 + ((i * 7) % 10)}%` }} />
          <span className="skeleton" style={{ width: `${28 + ((i * 13) % 22)}%` }} />
          <span className="skeleton skeleton-end" style={{ width: '9%' }} />
        </div>
      ))}
    </div>
  );
}

/** Loading, error and loaded states for one query, in the same footprint. */
export function Loadable<T>({
  query,
  children,
  rows = 6,
  skeleton,
}: {
  query: Query<T>;
  children: (data: T) => ReactNode;
  rows?: number;
  skeleton?: ReactNode;
}) {
  if (query.data !== undefined) return <div className={cx('loadable', query.refreshing && 'is-refreshing')}>{children(query.data)}</div>;
  if (query.error !== undefined) return <ErrorState error={query.error} onRetry={() => void query.reload()} />;
  return <>{skeleton ?? <SkeletonRows rows={rows} />}</>;
}

// ------------------------------------------------------------------ form controls

export function Field({
  label,
  hint,
  error,
  children,
  className,
  optional,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
  optional?: boolean;
}) {
  return (
    <label className={cx('field', className)}>
      <span className="field-label">
        {label}
        {optional && <span className="field-optional">Optional</span>}
      </span>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx('input', className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx('input', 'textarea', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cx('select-wrap', className)}>
      <select className="input select" {...rest}>
        {children}
      </select>
      <Icon name="chevronDown" size={14} className="select-chevron" />
    </span>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search',
  autoFocus,
  width,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  width?: number;
}) {
  return (
    <span className="search-input" style={width ? { width } : undefined}>
      <Icon name="search" size={15} />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
      />
    </span>
  );
}

/** A text box that keeps what is typed locally and reports it after a pause. */
export function DebouncedSearch({
  value,
  onCommit,
  placeholder,
  width,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  width?: number;
}) {
  const [text, setText] = useState(value);
  const committed = useRef(value);
  useEffect(() => {
    if (value !== committed.current) {
      committed.current = value;
      setText(value);
    }
  }, [value]);
  useEffect(() => {
    if (text === committed.current) return;
    const timer = setTimeout(() => {
      committed.current = text;
      onCommit(text);
    }, 280);
    return () => clearTimeout(timer);
  }, [text, onCommit]);
  return <SearchInput value={text} onChange={setText} placeholder={placeholder} width={width} />;
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={cx('switch', checked && 'is-on')}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function Checkbox({
  checked,
  onChange,
  disabled,
  label,
  indeterminate,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label: string;
  indeterminate?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate && !checked;
  }, [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="checkbox"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

export interface TabItem<K extends string> {
  key: K;
  label: string;
  count?: number;
  /** A red dot: something here is waiting on someone. */
  alert?: boolean;
}

export function Tabs<K extends string>({
  items,
  value,
  onChange,
}: {
  items: TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={item.key === value}
          className={cx('tab', item.key === value && 'is-active')}
          onClick={() => onChange(item.key)}
        >
          {item.alert && <span className="tab-dot" aria-hidden="true" />}
          {item.label}
          {item.count !== undefined && item.count > 0 && <span className="tab-count">{item.count.toLocaleString('en-US')}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<K extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="radio"
          aria-checked={item.key === value}
          className={cx('segment', item.key === value && 'is-active')}
          onClick={() => onChange(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'md' }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied && !failed) return;
    const timer = setTimeout(() => {
      setCopied(false);
      setFailed(false);
    }, 1800);
    return () => clearTimeout(timer);
  }, [copied, failed]);
  return (
    <Button
      size={size}
      icon={copied ? 'check' : 'copy'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          setFailed(true);
        }
      }}
    >
      {copied ? 'Copied' : failed ? 'Select and copy' : label}
    </Button>
  );
}

/** A value meant to be copied: a URL, a command, a token. */
export function CopyField({ value, label, secret = false }: { value: string; label?: string; secret?: boolean }) {
  const id = useId();
  return (
    <div className="copy-field">
      {label && (
        <label htmlFor={id} className="field-label">
          {label}
        </label>
      )}
      <div className="copy-field-row">
        <code id={id} className={cx('copy-field-value', secret && 'is-secret')} tabIndex={0}>
          {value}
        </code>
        <CopyButton text={value} />
      </div>
    </div>
  );
}

export function Pagination({
  offset,
  limit,
  total,
  onChange,
  noun = 'row',
}: {
  offset: number;
  limit: number;
  total: number;
  onChange: (offset: number) => void;
  noun?: string;
}) {
  if (total === 0) return null;
  const first = offset + 1;
  const last = Math.min(offset + limit, total);
  return (
    <div className="pagination">
      <span className="muted">
        {first.toLocaleString('en-US')}–{last.toLocaleString('en-US')} of {total.toLocaleString('en-US')} {total === 1 ? noun : `${noun}s`}
      </span>
      <div className="pagination-buttons">
        <Button size="sm" icon="chevronLeft" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          Previous
        </Button>
        <Button size="sm" disabled={last >= total} onClick={() => onChange(offset + limit)}>
          Next
        </Button>
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** A definition list for detail panes: label on the left, value on the right. */
export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="facts">
      {items.map((item) => (
        <div key={item.label} className="fact">
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ConfidenceMeter({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="faint">—</span>;
  const pct = Math.round(value * 100);
  const tone = pct >= 85 ? 'pos' : pct >= 60 ? 'warn' : 'neg';
  return (
    <span className="confidence" title={`${pct}% confident`}>
      <span className="confidence-track">
        <span className={cx('confidence-fill', `confidence-${tone}`)} style={{ width: `${pct}%` }} />
      </span>
      <span className="num">{pct}%</span>
    </span>
  );
}
