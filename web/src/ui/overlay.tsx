import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useOverlayLock } from '../lib/hooks';
import { DrawerResizer, useDrawerWidth } from './DrawerResizer';
import { Icon } from './Icon';
import { Button, cx, IconButton } from './primitives';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Shared behaviour for modals and drawers: escape to close, focus kept inside, focus restored after. */
function useDialog(onClose: () => void, busy = false) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useOverlayLock();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const first = node?.querySelector<HTMLElement>('[data-autofocus]') ?? node?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node)?.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const node = ref.current;
      if (!node) return;
      // only the topmost dialog answers
      const dialogs = document.querySelectorAll('[data-dialog]');
      if (dialogs[dialogs.length - 1] !== node) return;
      if (e.key === 'Escape' && !e.defaultPrevented && !busyRef.current) {
        e.preventDefault();
        close.current();
        return;
      }
      if (e.key !== 'Tab') return;
      if (document.activeElement?.closest('[data-popover]')) return;
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || !node.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !node.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return ref;
}

export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  width = 480,
  busy = false,
  hidden = false,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  busy?: boolean;
  /** Out of sight and out of the way, but still mounted: for a step that hands over to another window and comes back. */
  hidden?: boolean;
}) {
  const ref = useDialog(onClose, busy);
  return createPortal(
    <div
      className="overlay"
      style={hidden ? { display: 'none' } : undefined}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      {/* a hidden dialog is not the topmost one: it must not answer the keyboard */}
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-label={title} data-dialog={hidden ? undefined : true} tabIndex={-1} style={{ width }}>
        <div className="modal-head">
          <div>
            <h2 className="modal-title">{title}</h2>
            {description && <p className="modal-description">{description}</p>}
          </div>
          <IconButton icon="x" label="Close" onClick={onClose} disabled={busy} />
        </div>
        {children && <div className="modal-body">{children}</div>}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 460,
  widthKey,
  modal = true,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** Lets the drawer be dragged wider than `width`, and remembers the choice on this device under this key. */
  widthKey?: string;
  /** A modal drawer dims the page; a non-modal one sits beside it. */
  modal?: boolean;
}) {
  const ref = useDialog(onClose);
  const size = useDrawerWidth(width, widthKey);
  return createPortal(
    <div
      className={cx('overlay', 'overlay-drawer', !modal && 'overlay-clear')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside ref={ref} className="drawer" role="dialog" aria-modal="true" data-dialog tabIndex={-1} style={{ width: size.width }}>
        <div className="drawer-head">
          <div className="drawer-head-text">
            <h2 className="drawer-title">{title}</h2>
            {subtitle && <p className="drawer-subtitle">{subtitle}</p>}
          </div>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
        {/* last, so that opening the drawer focuses something in it and not its edge */}
        {widthKey && <DrawerResizer {...size} />}
      </aside>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ confirm

interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

const ConfirmContext = createContext<(options: ConfirmOptions) => Promise<boolean>>(async () => false);

/** `await confirm({...})` resolves true only when the person presses the confirm button. */
export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback(
    (options: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ ...options, resolve })),
    [],
  );
  const settle = (ok: boolean) => {
    pending?.resolve(ok);
    setPending(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <Modal
          title={pending.title}
          onClose={() => settle(false)}
          width={420}
          footer={
            <>
              <Button onClick={() => settle(false)}>{pending.cancelLabel ?? 'Cancel'}</Button>
              <Button variant={pending.danger ? 'danger' : 'primary'} onClick={() => settle(true)} data-autofocus>
                {pending.confirmLabel ?? 'Confirm'}
              </Button>
            </>
          }
        >
          {pending.body && <div className="confirm-body">{pending.body}</div>}
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

// ------------------------------------------------------------------ toasts

export interface ToastOptions {
  title: string;
  body?: string;
  tone?: 'neutral' | 'success' | 'error';
  action?: ToastAction;
  /** A quieter second choice, shown after the first (for example Undo). */
  secondary?: ToastAction;
  /** A third, as quiet as the second. */
  tertiary?: ToastAction;
  /** A later toast with the same key replaces this one instead of stacking. */
  key?: string;
}

/** Either a place to go or something to do. */
export type ToastAction = { label: string; to: string } | { label: string; onClick: () => void };

interface ToastItem extends ToastOptions {
  id: number;
}

const ToastContext = createContext<(options: ToastOptions) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems((list) => list.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (options: ToastOptions) => {
      const id = nextId.current++;
      setItems((list) => [...list.filter((t) => !options.key || t.key !== options.key), { ...options, id }].slice(-4));
      timers.current.set(
        id,
        // something to act on stays long enough to be read and reached
        setTimeout(() => dismiss(id), options.tone === 'error' || options.secondary ? 9000 : options.action ? 7500 : 5500),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const timer of all.values()) clearTimeout(timer);
    };
  }, []);

  const value = useMemo(() => toast, [toast]);

  const actionOf = (id: number, a: ToastAction | undefined, i: number) =>
    !a ? null : 'to' in a ? (
      <Link key={i} to={a.to} className={cx('toast-action', i >= 1 && 'is-secondary')} onClick={() => dismiss(id)}>
        {a.label}
      </Link>
    ) : (
      <button
        key={i}
        type="button"
        className={cx('toast-action', i >= 1 && 'is-secondary')}
        onClick={() => {
          dismiss(id);
          a.onClick();
        }}
      >
        {a.label}
      </button>
    );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className={cx('toast', t.tone === 'error' && 'toast-error', t.tone === 'success' && 'toast-success')} role="status">
              <span className="toast-icon">
                <Icon name={t.tone === 'error' ? 'alert' : t.tone === 'success' ? 'check' : 'dot'} size={t.tone ? 15 : 18} />
              </span>
              <div className="toast-text">
                <p className="toast-title">{t.title}</p>
                {t.body && <p className="toast-body">{t.body}</p>}
                {/* two choices sit under the text, where there is room for both */}
                {t.secondary && <div className="toast-actions">{[t.action, t.secondary, t.tertiary].map((a, i) => actionOf(t.id, a, i))}</div>}
              </div>
              {!t.secondary && actionOf(t.id, t.action, 0)}
              <IconButton icon="x" label="Dismiss" size={14} onClick={() => dismiss(t.id)} />
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

// ------------------------------------------------------------------ tooltip

/**
 * Words shown above something the moment the pointer is on it or it takes focus. The browser's own
 * `title` waits a second and is easy to miss; this does not, and tables and cards cannot clip it.
 */
export function Tip({ text, children, className }: { text: string; children: ReactNode; className?: string }) {
  const [at, setAt] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    // above, unless that would run off the top of the window
    const below = r.top < 44;
    setAt({ x: Math.max(8, Math.min(window.innerWidth - 8, r.left + r.width / 2)), y: below ? r.bottom + 6 : r.top - 6, below });
  };
  const hide = () => setAt(null);
  const clamp = (el: HTMLSpanElement | null) => {
    if (!el || !at) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    if (rect.right > window.innerWidth - pad) {
      el.style.left = `${at.x - (rect.right - (window.innerWidth - pad))}px`;
    } else if (rect.left < pad) {
      el.style.left = `${at.x + (pad - rect.left)}px`;
    }
  };
  return (
    <span className={cx('tip-anchor', className)} aria-label={text} onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide} onFocus={(e) => show(e.currentTarget)} onBlur={hide}>
      {children}
      {at &&
        createPortal(
          <span ref={clamp} className={cx('tip', at.below && 'is-below')} role="tooltip" style={{ left: at.x, top: at.y }}>
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}
