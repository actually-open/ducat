import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { client, errorMessage } from '../lib/api';
import { initials } from '../lib/format';
import { useAction } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Popover } from '../ui/AccountPicker';
import { Icon, type IconName, Wordmark } from '../ui/Icon';
import { Modal, useToast } from '../ui/overlay';
import { Button, cx, Field, FormError, IconButton, Input, Kbd } from '../ui/primitives';
import { AskPanel, type AskMessage } from './AskPanel';
import { CommandPalette } from './CommandPalette';

interface ShellActions {
  /** Open the assistant, optionally sending a question straight away. */
  ask: (question?: string) => void;
  openPalette: () => void;
  newCompany: () => void;
}

const ShellContext = createContext<ShellActions>({ ask: () => {}, openPalette: () => {}, newCompany: () => {} });
export const useShell = () => useContext(ShellContext);

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD_KEY = isMac ? '⌘' : 'Ctrl';

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  end?: boolean;
  count?: number;
  countLabel?: string;
}

export function Shell() {
  const { company, path } = useCompany();
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askSeed, setAskSeed] = useState<{ id: number; question: string } | null>(null);
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [creating, setCreating] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  // on a narrow screen the sidebar is a slide-over, opened from the top bar
  const [navOpen, setNavOpen] = useState(false);
  const switcherRef = useRef<HTMLButtonElement>(null);
  const userRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  const actions = useMemo<ShellActions>(
    () => ({
      ask: (question) => {
        setPaletteOpen(false);
        setAskOpen(true);
        if (question?.trim()) setAskSeed({ id: Date.now(), question: question.trim() });
      },
      openPalette: () => setPaletteOpen(true),
      newCompany: () => setCreating(true),
    }),
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // a new screen starts at the top
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    setNavOpen(false);
  }, [location.pathname]);

  // the menu gets out of the way of anything it opens
  useEffect(() => {
    if (askOpen || paletteOpen || creating) setNavOpen(false);
  }, [askOpen, paletteOpen, creating]);

  const nav: NavItem[] = [
    { to: path(), label: 'Home', icon: 'home', end: true },
    {
      to: path('transactions'),
      label: 'Transactions',
      icon: 'inbox',
      count: company.counts.needs_review,
      countLabel: 'waiting for review',
    },
    {
      to: path('proposals'),
      label: 'Proposals',
      icon: 'proposals',
      count: company.counts.openProposals,
      countLabel: 'open',
    },
    { to: path('ledger'), label: 'Ledger', icon: 'ledger' },
    { to: path('accounts'), label: 'Accounts', icon: 'accounts' },
    { to: path('reports'), label: 'Reports', icon: 'reports' },
    { to: path('rules'), label: 'Rules', icon: 'rules' },
    { to: path('close'), label: 'Close', icon: 'close' },
  ];

  const companies = session?.companies ?? [];
  const closeSwitcher = useCallback(() => setSwitcherOpen(false), []);
  const closeUser = useCallback(() => setUserOpen(false), []);

  return (
    <ShellContext.Provider value={actions}>
      <div className={cx('shell', navOpen && 'is-nav-open')}>
        <header className="topbar">
          <IconButton icon="menu" label="Open menu" size={20} aria-expanded={navOpen} onClick={() => setNavOpen(true)} />
          <Wordmark />
          <IconButton icon="search" label="Search" size={18} onClick={() => setPaletteOpen(true)} />
        </header>
        <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
        <nav className="sidebar" aria-label="Main">
          <div className="sidebar-top">
            <div className="sidebar-brand">
              <Wordmark />
            </div>
            <button
              ref={switcherRef}
              type="button"
              className="switcher"
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((o) => !o)}
            >
              <span className="switcher-avatar">{initials(company.name)}</span>
              <span className="switcher-name">{company.name}</span>
              <Icon name="chevronDown" size={14} />
            </button>
            {switcherOpen && (
              <Popover anchor={switcherRef.current} onClose={closeSwitcher} width={260}>
                <div className="menu" role="menu">
                  <p className="menu-label">Companies</p>
                  {companies.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (c.id !== company.id) navigate(`/c/${c.id}`);
                      }}
                    >
                      <span className="switcher-avatar">{initials(c.name)}</span>
                      <span className="menu-item-text">
                        <span>{c.name}</span>
                        <span className="menu-item-detail">{c.role}</span>
                      </span>
                      {c.id === company.id && <Icon name="check" size={14} />}
                    </button>
                  ))}
                  <div className="menu-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setSwitcherOpen(false);
                      setCreating(true);
                    }}
                  >
                    <Icon name="plus" size={15} />
                    <span>New company</span>
                  </button>
                </div>
              </Popover>
            )}

            <button type="button" className="sidebar-search" onClick={() => setPaletteOpen(true)}>
              <Icon name="search" size={15} />
              <span>Search</span>
              <span className="sidebar-search-keys">
                <Kbd>{MOD_KEY}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
          </div>

          <div className="sidebar-nav">
            {nav.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => cx('nav-item', isActive && 'is-active')}>
                <Icon name={item.icon} size={17} />
                <span className="nav-label">{item.label}</span>
                {!!item.count && (
                  <span className="nav-count" aria-label={`${item.count} ${item.countLabel ?? ''}`}>
                    {item.count > 999 ? '999+' : item.count}
                  </span>
                )}
              </NavLink>
            ))}
          </div>

          <div className="sidebar-bottom">
            <button type="button" className="nav-item nav-ask" onClick={() => actions.ask()}>
              <Icon name="sparkle" size={17} />
              <span className="nav-label">Ask Florin</span>
            </button>
            <NavLink to={path('settings')} className={({ isActive }) => cx('nav-item', isActive && 'is-active')}>
              <Icon name="settings" size={17} />
              <span className="nav-label">Settings</span>
            </NavLink>
            <button
              ref={userRef}
              type="button"
              className="user-button"
              aria-haspopup="menu"
              aria-expanded={userOpen}
              onClick={() => setUserOpen((o) => !o)}
            >
              <span className="user-avatar">{initials(session?.user.name ?? '')}</span>
              <span className="user-text">
                <span className="user-name">{session?.user.name}</span>
                <span className="user-email">{session?.user.email}</span>
              </span>
            </button>
            {userOpen && (
              <Popover anchor={userRef.current} onClose={closeUser} width={220}>
                <div className="menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={async () => {
                      setUserOpen(false);
                      try {
                        await signOut();
                        navigate('/login');
                      } catch (err) {
                        toast({ tone: 'error', title: 'Could not sign out', body: errorMessage(err) });
                      }
                    }}
                  >
                    <Icon name="logout" size={15} />
                    <span>Sign out</span>
                  </button>
                </div>
              </Popover>
            )}
          </div>
        </nav>

        <main className="main" ref={mainRef} id="main">
          <div className="main-inner">
            <Outlet />
          </div>
        </main>
      </div>

      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      {askOpen && (
        <AskPanel
          messages={messages}
          setMessages={setMessages}
          seed={askSeed}
          onSeedUsed={() => setAskSeed(null)}
          onClose={() => setAskOpen(false)}
        />
      )}
      {creating && <NewCompanyModal onClose={() => setCreating(false)} />}
    </ShellContext.Provider>
  );
}

export function NewCompanyModal({ onClose }: { onClose: () => void }) {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [demo, setDemo] = useState(false);
  const action = useAction();

  const submit = () =>
    action.run(async () => {
      const company = await client.createCompany(name.trim(), demo);
      await refresh();
      onClose();
      navigate(`/c/${company.id}`);
    });

  return (
    <Modal
      title="New company"
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" form="new-company" type="submit" busy={action.busy} disabled={!name.trim()}>
            {demo ? 'Create with sample data' : 'Create company'}
          </Button>
        </>
      }
    >
      <form
        id="new-company"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void submit();
        }}
      >
        <Field label="Company name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme, Inc." maxLength={120} data-autofocus />
        </Field>
        <label className="check-row">
          <input type="checkbox" className="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
          <span>
            <span className="check-row-title">Fill it with sample data</span>
            <span className="check-row-detail">Three months of made-up bank activity, so you can explore before connecting anything.</span>
          </span>
        </label>
        {action.busy && demo && <p className="muted small">Building three months of activity. This takes a few seconds.</p>}
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}
