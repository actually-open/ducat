import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { preloadPage } from '../lib/queries';
import { useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { client } from '../lib/api';
import { initials } from '../lib/format';
import { Avatar } from '../ui/Avatar';
import { useAction, useQuery, useQueryParams } from '../lib/hooks';
import { formatPhone } from '../lib/phone';
import { readTheme, setTheme, type ThemeChoice } from '../lib/theme';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Popover } from '../ui/AccountPicker';
import { Icon, type IconName, Mark } from '../ui/Icon';
import { Modal } from '../ui/overlay';
import { FiguresChart, FiguresLegend } from '../ui/charts';
import { Button, Card, cx, Field, FormError, IconButton, Input, Kbd, LinkButton, Notice, Spinner } from '../ui/primitives';
import { AskPanel, type AskMessage } from './AskPanel';
import { CommandPalette } from './CommandPalette';
import { ConfirmEmailNotice } from './ConfirmEmail';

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

const COLLAPSED_KEY = 'ducat.sidebar.collapsed';
const MORE_KEY = 'ducat.sidebar.more';
const readFlag = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};
const readCollapsed = (): boolean => {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
};

export function Shell() {
  const queryClient = useQueryClient();
  const { company, path, api: companyApi, versions, canPost } = useCompany();
  // the page under the pointer starts loading before the click, so it is usually there when the click lands
  const latestCtx = useRef({ api: companyApi, versions, company, canPost });
  latestCtx.current = { api: companyApi, versions, company, canPost };
  const warm = useCallback(
    (to: string) => {
      const { api: a, versions: v, company: c, canPost: post } = latestCtx.current;
      const page = to.slice(path().length).replace(/^\//, '').split('/')[0] ?? '';
      preloadPage(queryClient, page, c.id, a, v, { fiscalYearStartMonth: c.fiscalYearStartMonth, canPost: post });
    },
    [path, queryClient],
  );
  // and once the first page is up, what people open most is fetched while nothing else is going on
  useEffect(() => {
    const run = () => {
      for (const page of ['', 'transactions', 'proposals', 'accounts']) warm(page ? path(page) : path());
    };
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(run, { timeout: 3000 });
      return () => cancelIdleCallback(handle);
    }
    const timer = globalThis.setTimeout(run, 1500);
    return () => globalThis.clearTimeout(timer);
  }, [warm, path]);
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askSeed, setAskSeed] = useState<{ id: number; question: string } | null>(null);
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [creating, setCreating] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  // on a narrow screen the sidebar is a slide-over, opened from the header
  const [navOpen, setNavOpen] = useState(false);
  // on a wide one it can fold down to its icons; the choice is remembered on this device
  const [collapsed, setCollapsed] = useState(() => readCollapsed());
  const toggleCollapsed = () =>
    setCollapsed((was) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, was ? '0' : '1');
      } catch {
        // private browsing: the choice lasts until the page is closed
      }
      return !was;
    });
  const [switcherAnchor, setSwitcherAnchor] = useState<HTMLElement | null>(null);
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
      icon: 'transactions',
      count: company.counts.needs_review,
      countLabel: 'waiting for review',
    },
    { to: path('accounts'), label: 'Accounts', icon: 'accounts' },
    { to: path('reports'), label: 'Reports', icon: 'reports' },
    { to: path('views'), label: 'Views', icon: 'sparkle' },
    { to: path('taxes'), label: 'Taxes', icon: 'taxes' },
    { to: path('api-keys'), label: 'API keys', icon: 'code' },
    { to: path('settings'), label: 'Settings', icon: 'settings' },
  ];
  // what the bookkeeping is made of, for the days someone needs it: folded away under "More"
  const more: NavItem[] = [
    { to: path('chart'), label: 'Chart of accounts', icon: 'chart' },
    { to: path('ledger'), label: 'Ledger', icon: 'ledger' },
    { to: path('vendors'), label: 'Vendors', icon: 'building' },
    { to: path('rules'), label: 'Rules', icon: 'rules' },
    { to: path('close'), label: 'Close books', icon: 'close' },
  ];
  const inMore = more.some((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`));
  const [moreOpen, setMoreOpen] = useState(() => inMore || readFlag(MORE_KEY));
  useEffect(() => {
    if (inMore) setMoreOpen(true);
  }, [inMore]);
  const toggleMore = () =>
    setMoreOpen((was) => {
      try {
        localStorage.setItem(MORE_KEY, was ? '0' : '1');
      } catch {
        // private browsing: the choice lasts until the page is closed
      }
      return !was;
    });
  // A slow website's icon is still being fetched when the company is saved: look again a few times until it is here.
  const { api, setCompany } = useCompany();
  const awaitingIcon = !!company.website && !company.icon;
  useEffect(() => {
    if (!awaitingIcon) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries >= 8) clearInterval(timer);
      void api
        .get()
        .then((fresh) => {
          if (fresh.icon) setCompany(fresh);
        })
        .catch(() => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [awaitingIcon, company.website, api, setCompany]);

  const userName = session?.user.name ?? '';
  const go = (to: string) => () => {
    setUserOpen(false);
    navigate(to);
  };

  const companies = session?.companies ?? [];
  /** The company and the menu to change it; drawn in the top bar, or under it while the sidebar is folded. */
  const switcherButton = (place: string) => (
    <button
      type="button"
      className={cx('switcher', place)}
      aria-haspopup="menu"
      aria-expanded={switcherOpen}
      title={collapsed ? company.name : undefined}
      onClick={(e) => {
        setSwitcherAnchor(e.currentTarget);
        setSwitcherOpen((o) => !o);
      }}
    >
      <CompanyAvatar name={company.name} icon={company.icon} />
      <span className="switcher-name">{company.name}</span>
      <Icon name="chevronsUpDown" size={15} />
    </button>
  );
  const closeSwitcher = useCallback(() => setSwitcherOpen(false), []);
  const closeUser = useCallback(() => setUserOpen(false), []);

  return (
    <ShellContext.Provider value={actions}>
      <div className={cx('shell', navOpen && 'is-nav-open', collapsed && 'is-collapsed')}>
        <div className="nav-scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
        <nav className="sidebar" aria-label="Main">
          <div className="sidebar-top">
            {/* a bar as tall as the header: the mark in a square of its own, then the company, as Render lays it out */}
            <div className="sidebar-bar">
              <Link to={path()} className="sidebar-logo" aria-label="Home">
                {/* the same size as the company's avatar beside it */}
                <Mark size={24} />
              </Link>
              {switcherButton('switcher-in-bar')}
            </div>
            {/* folded, the bar has room for the mark only: the company goes under it */}
            {switcherButton('switcher-below')}
            {switcherOpen && (
              <Popover anchor={switcherAnchor} onClose={closeSwitcher} width={260}>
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
                      <CompanyAvatar name={c.name} icon={c.id === company.id ? company.icon : c.icon} />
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
          </div>

          <div className="sidebar-nav">
            {nav.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onMouseEnter={() => warm(item.to)}
                onFocus={() => warm(item.to)}
                onTouchStart={() => warm(item.to)}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) => cx('nav-item', isActive && 'is-active')}
              >
                <Icon name={item.icon} size={20} />
                <span className="nav-label">{item.label}</span>
                {!!item.count && (
                  <span className="nav-count" aria-label={`${item.count} ${item.countLabel ?? ''}`}>
                    {item.count > 999 ? '999+' : item.count}
                  </span>
                )}
              </NavLink>
            ))}
            <button type="button" className="nav-item nav-more" aria-expanded={moreOpen} onClick={toggleMore}>
              <Icon name="more" size={20} strokeWidth={2.6} />
              <span className="nav-label">More</span>
              <Icon name="chevronDown" size={14} className="nav-more-chevron" />
            </button>
            {/* folded to icons there is no "More" to open, so what is under it is simply shown */}
            {(moreOpen || collapsed) && (
              <div className="nav-sub">
                {more.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    title={collapsed ? item.label : undefined}
                    onMouseEnter={() => warm(item.to)}
                    onFocus={() => warm(item.to)}
                    className={({ isActive }) => cx('nav-item', isActive && 'is-active')}
                  >
                    <Icon name={item.icon} size={20} />
                    <span className="nav-label">{item.label}</span>
                  </NavLink>
                ))}
              </div>
            )}
          </div>

          <div className="sidebar-bottom">
            <TextDucat />
            {/* ruled off at the very foot: what changed lately, and folding the sidebar away */}
            <div className="sidebar-foot">
              <NavLink to={path('changelog')} title={collapsed ? 'Changelog' : undefined} className={({ isActive }) => cx('nav-item', 'foot-item', isActive && 'is-active')}>
                <Icon name="changelog" size={18} />
                <span className="nav-label">Changelog</span>
              </NavLink>
              <button
                type="button"
                className="nav-item foot-item foot-collapse"
                title={collapsed ? 'Expand' : undefined}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-pressed={collapsed}
                onClick={toggleCollapsed}
              >
                <Icon name={collapsed ? 'panelOpen' : 'panelClose'} size={18} />
                <span className="nav-label">Collapse</span>
              </button>
            </div>
          </div>
        </nav>

        <div className="shell-body">
          <header className="header">
            <IconButton className="header-menu" icon="menu" label="Open menu" size={20} aria-expanded={navOpen} onClick={() => setNavOpen(true)} />
            <button type="button" className="header-search" onClick={() => setPaletteOpen(true)}>
              <Icon name="search" size={15} />
              <span>Search</span>
              <span className="header-search-keys">
                <Kbd>{MOD_KEY}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
            <button
              ref={userRef}
              type="button"
              className="user-button"
              aria-haspopup="menu"
              aria-expanded={userOpen}
              aria-label={`Account: ${userName}`}
              onClick={() => setUserOpen((o) => !o)}
            >
              <Avatar className="user-avatar" name={userName} url={session?.user.avatarUrl} />
              <span className="user-name">{userName}</span>
              <Icon name="chevronDown" size={14} />
            </button>
            {userOpen && (
              <Popover anchor={userRef.current} onClose={closeUser} width={250}>
                <div className="menu" role="menu">
                  <div className="menu-profile">
                    <Avatar className="user-avatar" name={userName} url={session?.user.avatarUrl} />
                    <span className="menu-item-text">
                      <span>{userName}</span>
                      <span className="menu-item-detail">{session?.user.email}</span>
                    </span>
                  </div>
                  <div className="menu-divider" />
                  <button type="button" role="menuitem" className="menu-item" onClick={go(path('settings/profile'))}>
                    <Icon name="user" size={15} />
                    <span>Profile</span>
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={go(path('settings'))}>
                    <Icon name="settings" size={15} />
                    <span>Settings</span>
                  </button>
                  <button type="button" role="menuitem" className="menu-item" onClick={go(path('settings/signin'))}>
                    <Icon name="shield" size={15} />
                    <span>Sign-in and security</span>
                  </button>
                  {session?.user.superuser && (
                    <button type="button" role="menuitem" className="menu-item" onClick={go('/support')}>
                      <Icon name="search" size={15} />
                      <span>Customer service</span>
                    </button>
                  )}
                  <div className="menu-divider" />
                  <ThemePicker />
                  <div className="menu-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      void signOut();
                      navigate('/login', { replace: true });
                    }}
                  >
                    <Icon name="logout" size={15} />
                    <span>Sign out</span>
                  </button>
                </div>
              </Popover>
            )}
          </header>
          <main className="main" ref={mainRef} id="main">
            <div className="main-inner">
              <ConfirmEmailNotice />
              {company.support && (
                <Notice tone="warn" icon="shield" title={`You are viewing ${company.name} as customer service`} action={<LinkButton to="/support" size="sm">Other companies</LinkButton>}>
                  Its owner allows this. You can read these books and change nothing, and this visit is in their audit log.
                </Notice>
              )}
              <LinkedChart />
              {/* a screen loaded on first use waits here, inside the app's frame */}
              <Suspense
                fallback={
                  <div className="center-pad">
                    <Spinner size={20} />
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </div>
          </main>
        </div>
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

/** A company's tile: the icon from its website when it has one, its initials otherwise. */
/** A filled speech bubble, as on the Messages icon. */
/** The Messages app's bubble: a wide oval with its tail at the lower left, white on the green tile. */
const Bubble = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 3.6C17.2 3.6 21.2 6.9 21.2 11S17.2 18.4 12 18.4c-1.1 0-2.1-.15-3.05-.45-1.05.95-2.65 1.65-4.65 1.8.9-.8 1.5-1.8 1.75-2.9C4 15.5 2.8 13.4 2.8 11c0-4.1 4-7.4 9.2-7.4z"
    />
  </svg>
);

/**
 * The number to text Ducat, at the foot of the sidebar. With a phone linked it opens Messages on that
 * number; until then it leads to where a phone is linked.
 */
function TextDucat() {
  const { api, company, path } = useCompany();
  const location = useLocation();
  // linking happens in settings: look again on the way in and out of it
  const inSettings = location.pathname.includes('/settings');
  const query = useQuery(() => api.messaging(), [api, inSettings], company.features.messaging);

  const data = query.data;
  if (!company.features.messaging || !data?.configured) return null;
  const number = data.textTo;
  const linked = data.links.some((l) => l.status === 'linked' && l.provider === 'photon');
  const body = (
    <>
      <span className="side-text-icon">
        <Bubble />
      </span>
      <span className="side-text-text">
        <span className="side-text-title">Text Ducat</span>
        <span className="side-text-number">{number ? formatPhone(number) : 'via iMessage or Telegram'}</span>
      </span>
    </>
  );
  return (
    <div className="side-text">
      {linked && number ? (
        <a className="side-text-main" href={`sms:${number}`} title={`Text Ducat at ${formatPhone(number)}`}>
          {body}
        </a>
      ) : (
        <NavLink className="side-text-main" to={path('settings/channels')} title="Text Ducat via iMessage or Telegram">
          {body}
        </NavLink>
      )}
    </div>
  );
}

const THEMES: { id: ThemeChoice; label: string; icon: IconName }[] = [
  { id: 'system', label: 'System', icon: 'monitor' },
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
];

/** Light, dark, or whatever the system is set to, in the account menu. */
function ThemePicker() {
  const [theme, setShown] = useState<ThemeChoice>(readTheme);
  // another tab can change it too
  useEffect(() => {
    const sync = () => setShown(readTheme());
    window.addEventListener('ducat-theme', sync);
    return () => window.removeEventListener('ducat-theme', sync);
  }, []);
  return (
    <div className="menu-theme">
      <span className="menu-theme-label">Theme</span>
      <div className="menu-theme-options" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={theme === t.id}
            className={cx('menu-theme-option', theme === t.id && 'is-active')}
            onClick={() => setTheme(t.id)}
          >
            <Icon name={t.icon} size={14} />
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function CompanyAvatar({ name, icon }: { name: string; icon?: string | null }) {
  // an icon that will not draw falls back to the initials
  const [broken, setBroken] = useState<string | null>(null);
  if (icon && broken !== icon) {
    return (
      <span className="switcher-avatar has-icon">
        <img src={icon} alt="" onError={() => setBroken(icon)} />
      </span>
    );
  }
  return <span className="switcher-avatar">{initials(name)}</span>;
}

export function NewCompanyModal({ onClose }: { onClose: () => void }) {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const action = useAction();

  const submit = () =>
    action.run(async () => {
      const company = await client.createCompany(name.trim(), website.trim() || undefined);
      await refresh();
      onClose();
      // a new company starts with the same setup steps as the first one
      navigate(`/setup/${company.id}/banks`);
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
            Create company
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
        <Field label="Website" hint="Optional. Ducat uses its icon as the company’s logo.">
          <Input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="acme.com" maxLength={300} inputMode="url" autoCapitalize="none" spellCheck={false} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

const CHART_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The chart a link was sent with, above the page the link opens: the same chart as the preview's picture,
 * drawn live so its figures can be read under the pointer. Named in the address as ?chart=<id>; closing it
 * takes it out of the address. A chart that is gone, or another company's, shows nothing.
 */
function LinkedChart() {
  const { api } = useCompany();
  const [params, setParams] = useQueryParams();
  const raw = params.get('chart');
  const chartId = raw && CHART_ID.test(raw) ? raw : null;
  const chart = useQuery(() => api.chart(chartId!), [api, chartId], !!chartId);
  if (!chartId || !chart.data) return null;
  const spec = chart.data.spec;
  return (
    <Card className="view-chart linked-chart">
      <div className="view-chart-head">
        <div className="linked-chart-title">
          <h2 className="card-title">{spec.title}</h2>
          <IconButton icon="x" label="Hide chart" onClick={() => setParams({ chart: null })} />
        </div>
        {spec.subtitle && <p className="muted">{spec.subtitle}</p>}
        <FiguresLegend spec={spec} />
      </div>
      <FiguresChart spec={spec} height={spec.kind === 'bar' ? undefined : 260} />
    </Card>
  );
}
