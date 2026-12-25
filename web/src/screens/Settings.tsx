import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DeleteWalletDialog } from './CryptoLedger';
import { Popover } from '../ui/AccountPicker';
import { QuickBooksBanner } from './QuickBooksBanner';
import { Bank, TemplePage } from './Temple';
import { TrackingBlock } from './Tracking';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { parseMoney } from '@florin/shared';
import type { BalanceCheck, Company, Connection, MessagingLink, ProviderInfo, SourceAccount, SyncOutcome } from '@florin/shared';
import { client, errorMessage } from '../lib/api';
import { fileToBase64, xlsxToCsv } from '../lib/spreadsheet';
import { dateTime, day, decimal, plural, sourceKindLabel, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, usePolling, useQuery } from '../lib/hooks';
import { q as queries } from '../lib/queries';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Icon, type IconName } from '../ui/Icon';
import { Avatar } from '../ui/Avatar';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  cx,
  EmptyState,
  Field,
  IconButton,
  FormError,
  Input,
  Loadable,
  Money,
  Notice,
  PageHeader,
  SearchInput,
  Select,
  SkeletonRows,
  Spinner,
  Switch,
  Tabs,
  Textarea,
} from '../ui/primitives';

import { SecuritySection } from './SecuritySettings';
import { TxnAvatar } from './Transactions';
import { CHAIN_LOGO } from '../lib/chainLogos';
import amexLogo from '../assets/providers/amex.svg';
import bankOfAmericaLogo from '../assets/providers/bankofamerica.svg';
import brexLogo from '../assets/providers/brex.svg';
import chaseLogo from '../assets/providers/chase.svg';
import { PeopleSection } from './People';
import { ConnectionLimitNotice, PlanSection } from './Plan';
import { AiIntegrationsSection } from './AiIntegrations';
import { SchedulesSection } from './SchedulesSettings';
import citiLogo from '../assets/providers/citi.svg';
import meowLogo from '../assets/providers/meow.svg';
import mercuryLogo from '../assets/providers/mercury.svg';
import bankLogo from '../assets/providers/bank.svg';
import rampLogo from '../assets/providers/ramp.svg';
import shopifyLogo from '../assets/providers/shopify.svg';
import stripeLogo from '../assets/providers/stripe.svg';
import coinbaseLogo from '../assets/providers/coinbase.svg';
import rhoLogo from '../assets/providers/rho.svg';
import slashLogo from '../assets/providers/slash.png';
import whopLogo from '../assets/providers/whop.svg';
import wellsFargoLogo from '../assets/providers/wellsfargo.svg';

const SECTIONS = [
  { key: 'company', label: 'Company' },
  { key: 'plan', label: 'Plan' },
  { key: 'people', label: 'People' },
  { key: 'channels', label: 'Channels' },
  { key: 'schedules', label: 'Schedules' },
  { key: 'ai', label: 'AI Integrations' },
  { key: 'profile', label: 'Profile' },
  { key: 'signin', label: 'Account Security' },
] as const;
type SectionKey = (typeof SECTIONS)[number]['key'];
const ALIASES: Record<string, SectionKey> = {
  plans: 'plan',
  pricing: 'plan',
  billing: 'plan',
  upgrade: 'plan',
  messages: 'channels',
  messaging: 'channels',
  phone: 'channels',
  imessage: 'channels',
  telegram: 'channels',
  security: 'signin',
  'account-security': 'signin',
  password: 'signin',
  delete: 'signin',
  passkeys: 'signin',
  passkey: 'signin',
  keys: 'signin',
  '2fa': 'signin',
  account: 'profile',
  team: 'people',
  members: 'people',
  users: 'people',
  invite: 'people',
  invites: 'people',
  me: 'profile',
  byok: 'ai',
  openrouter: 'ai',
  openai: 'ai',
  chatgpt: 'ai',
  anthropic: 'ai',
  model: 'ai',
  models: 'ai',
  integrations: 'ai',
  cron: 'schedules',
  crons: 'schedules',
  schedule: 'schedules',
};
/** The keys and the agent setup steps have a page of their own now; old links still land on it. */
const MOVED_TO_API_KEYS = new Set(['agents', 'claude', 'mcp', 'tokens', 'api-keys']);
/** Where crypto is booked is a page under More now. */
const MOVED_TO_CRYPTO = new Set(['crypto', 'wallets']);
/** Linking a bank is the Accounts page now. */
const MOVED_TO_ACCOUNTS = new Set(['connections', 'banks', 'bank']);

const SECTION_BODIES: Record<SectionKey, () => ReactElement> = {
  company: () => (
    <>
      <CompanySection />
      <TrackingBlock />
    </>
  ),
  plan: () => <PlanSection />,
  people: () => <PeopleSection />,
  channels: () => <MessagingSection />,
  schedules: () => <SchedulesSection />,
  ai: () => <AiIntegrationsSection />,
  profile: () => <ProfileSection />,
  signin: () => <SecuritySection />,
};

/** Sections whose first card already carries the section's name: their own title is kept for screen readers only. */
const SELF_TITLED = new Set<SectionKey>(['company', 'plan', 'channels', 'ai']);

/**
 * How far below the top of the scrolling area a section's top must reach to count as the one being read: a third
 * of the way down, and never less than this. A third, so a short last section counts once it fills the lower part
 * of the view, even when the page cannot scroll it any higher.
 */
const SPY_OFFSET = 120;
const SPY_FRACTION = 1 / 3;

export function Settings() {
  const { section } = useParams();
  const { path } = useCompany();
  const { search } = useLocation();
  // the names people guess for a section lead to it
  const requested = (ALIASES[section ?? ''] ?? section ?? 'company') as SectionKey;
  const known = SECTIONS.some((s) => s.key === requested);
  const { active, scrollTo, setRef, mainRef } = useSectionSpy(known ? requested : 'company', section != null && known);
  useDocumentTitle(`Settings · ${SECTIONS.find((s) => s.key === active)?.label ?? ''}`);

  // the address follows the section being read, without telling the router: a new route would scroll the page to the top
  useEffect(() => {
    // on its way to the page this section moved to
    if (!known) return;
    const url = path(active === 'company' ? 'settings' : `settings/${active}`) + window.location.search;
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, '', url);
  }, [active, known, path]);

  if (MOVED_TO_API_KEYS.has(section ?? '')) return <Navigate to={path('api-keys')} replace />;
  if (MOVED_TO_CRYPTO.has(section ?? '')) return <Navigate to={path('crypto')} replace />;
  if (MOVED_TO_ACCOUNTS.has(section ?? '')) return <Navigate to={`${path('accounts')}${search}`} replace />;
  if (!known) return <Navigate to={path('settings')} replace />;

  return (
    <>
      <PageHeader title="Settings" />
      <div className="settings-page">
        {/* every section on the one page, read by scrolling */}
        <div className="settings-main" ref={mainRef}>
          {SECTIONS.map((s) => (
            <section key={s.key} id={`settings-${s.key}`} ref={setRef(s.key)} className="settings-section" aria-labelledby={`settings-${s.key}-title`}>
              <h2 className={cx('settings-section-title', SELF_TITLED.has(s.key) && 'is-hidden')} id={`settings-${s.key}-title`}>
                {s.label}
              </h2>
              {SECTION_BODIES[s.key]()}
            </section>
          ))}
        </div>
        {/* the sections, down the right like a table of contents; the one in view is marked */}
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <a
              key={s.key}
              href={path(s.key === 'company' ? 'settings' : `settings/${s.key}`)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                scrollTo(s.key);
              }}
              className={cx('settings-nav-item', s.key === active && 'is-active')}
              aria-current={s.key === active ? 'true' : undefined}
            >
              {s.label}
            </a>
          ))}
        </nav>
      </div>
    </>
  );
}

/** The element that scrolls the page: the shell's main area, or the window when there is none. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/**
 * Marks the section being read as the page scrolls, and scrolls to one when asked. A link to a section lands on it
 * and stays on it while the sections above finish loading and grow, until the person scrolls themselves.
 */
function useSectionSpy(initial: SectionKey, landOnInitial: boolean) {
  const [active, setActive] = useState<SectionKey>(initial);
  const refs = useRef(new Map<SectionKey, HTMLElement>());
  const mainRef = useRef<HTMLDivElement>(null);
  // while a click's smooth scroll runs, the section clicked stays marked instead of each one it passes
  const target = useRef<SectionKey | null>(null);

  const setRef = useCallback(
    (key: SectionKey) => (el: HTMLElement | null) => {
      if (el) refs.current.set(key, el);
      else refs.current.delete(key);
    },
    [],
  );

  const scrollTo = useCallback((key: SectionKey, behavior: ScrollBehavior = 'smooth') => {
    const el = refs.current.get(key);
    if (!el) return;
    target.current = key;
    setActive(key);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : behavior, block: 'start' });
  }, []);

  useEffect(() => {
    const scroller = scrollParent(mainRef.current);
    const source: HTMLElement | Window = scroller ?? window;
    const viewTop = () => (scroller ? scroller.getBoundingClientRect().top : 0);

    const measure = () => {
      if (target.current) return;
      const top = viewTop();
      const line = Math.max(SPY_OFFSET, (scroller ? scroller.clientHeight : window.innerHeight) * SPY_FRACTION);
      const atBottom = scroller
        ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
        : window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let next: SectionKey = 'company';
      if (atBottom) next = 'signin';
      else
        for (const s of SECTIONS) {
          const el = refs.current.get(s.key);
          if (el && el.getBoundingClientRect().top - top <= line) next = s.key;
        }
      setActive(next);
    };

    let frame = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      // a click's scroll is over once the page stops moving
      if (target.current) {
        clearTimeout(settle);
        settle = setTimeout(() => {
          target.current = null;
          measure();
        }, 120);
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    // a link to a section holds it in view while the page above it loads, until the person takes over
    let pinned = landOnInitial;
    const release = () => {
      pinned = false;
    };
    const pin = () => {
      if (pinned) refs.current.get(initial)?.scrollIntoView({ block: 'start' });
    };
    const grow = new ResizeObserver(() => (pinned ? pin() : onScroll()));
    if (mainRef.current) grow.observe(mainRef.current);
    // counted from the first frame: a tab in the background draws none, and would let go before it was ever seen
    let unpin: ReturnType<typeof setTimeout> | undefined;
    const pinFrame = requestAnimationFrame(() => {
      pin();
      unpin = setTimeout(release, 4000);
    });

    source.addEventListener('scroll', onScroll, { passive: true });
    for (const kind of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) source.addEventListener(kind, release, { passive: true });
    if (!landOnInitial) measure();
    return () => {
      source.removeEventListener('scroll', onScroll);
      for (const kind of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) source.removeEventListener(kind, release);
      grow.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(pinFrame);
      clearTimeout(settle);
      clearTimeout(unpin);
    };
    // the page is set up once; a later change of address comes from this hook itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { active, scrollTo, setRef, mainRef };
}

export function SettingsBlock({ title, description, wide, children }: { title?: string; description?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <section className={cx('settings-block', wide && 'is-wide')}>
      {title && (
        <div className="settings-block-head">
          <h2>{title}</h2>
          {description && <p className="muted">{description}</p>}
        </div>
      )}
      <div className="settings-block-body">{children}</div>
    </section>
  );
}

// ------------------------------------------------------------------ company

/** The three ways transactions get approved, the recommended one first. */
export const POLICIES: {
  key: Company['postingPolicy'];
  title: string;
  detail: string;
  recommended?: boolean;
}[] = [
  {
    key: 'auto_all',
    title: 'Ducat handles everything',
    detail: 'Every transaction goes in straight away. You correct any that Ducat gets wrong.',
    recommended: true,
  },
  {
    key: 'auto_confident',
    title: 'I approve only the unclear ones',
    detail: 'Ducat adds the transactions it is sure about. The rest wait for you.',
  },
  {
    key: 'review_all',
    title: 'I approve everything',
    detail: 'Nothing goes into your books until you say yes.',
  },
];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const COMMON_TIME_ZONES: { value: string; label: string }[] = [
  { value: 'America/Los_Angeles', label: 'Pacific Time — America/Los_Angeles' },
  { value: 'America/Denver', label: 'Mountain Time — America/Denver' },
  { value: 'America/Chicago', label: 'Central Time — America/Chicago' },
  { value: 'America/New_York', label: 'Eastern Time — America/New_York' },
  { value: 'America/Anchorage', label: 'Alaska Time — America/Anchorage' },
  { value: 'Pacific/Honolulu', label: 'Hawaii Time — Pacific/Honolulu' },
  { value: 'UTC', label: 'UTC' },
  { value: 'Europe/London', label: 'London — Europe/London' },
  { value: 'Europe/Berlin', label: 'Central European — Europe/Berlin' },
  { value: 'Europe/Paris', label: 'Paris — Europe/Paris' },
  { value: 'Asia/Dubai', label: 'Dubai — Asia/Dubai' },
  { value: 'Asia/Kolkata', label: 'India — Asia/Kolkata' },
  { value: 'Asia/Singapore', label: 'Singapore — Asia/Singapore' },
  { value: 'Asia/Tokyo', label: 'Tokyo — Asia/Tokyo' },
  { value: 'Australia/Sydney', label: 'Sydney — Australia/Sydney' },
];

function teamTimeZones(saved: string | null): { value: string; label: string }[] {
  const list = [...COMMON_TIME_ZONES];
  const seen = new Set(list.map((z) => z.value));
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const extra of [saved, browser]) {
    if (extra && !seen.has(extra)) {
      list.unshift({ value: extra, label: extra });
      seen.add(extra);
    }
  }
  return list;
}

const moneyField = (minor: number | undefined): string => (minor == null ? '' : decimal(minor));

/**
 * Saving without a button. `soon()` is called as a change is made, and the save goes once that change is in
 * state: one at a time, so a change made while one runs goes in the next.
 */
function useAutoSave(busy: boolean, ready: boolean, save: () => unknown): () => void {
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!asked || busy) return;
    setAsked(0);
    if (ready) void save();
    // the save is the one from the render that asked: it holds what was just changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, busy]);
  return useCallback(() => setAsked((n) => n + 1), []);
}

/** Where a save button would be: what went wrong, or a quiet word that the change is kept. */
function SaveStatus({ action, saved }: { action: { busy: boolean; error: string | null }; saved: boolean }) {
  return (
    <span aria-live="polite">
      <FormError message={action.error} />
      {!action.error && (action.busy || saved) && <span className="muted small">{action.busy ? 'Saving…' : 'Saved'}</span>}
    </span>
  );
}

function CompanySection() {
  const { api, company, setCompany, isOwner, currency } = useCompany();
  const { refresh } = useSession();
  const toast = useToast();
  const [name, setName] = useState(company.name);
  const savedWebsite = (company.website ?? '').replace(/^https:\/\//, '');
  const [website, setWebsite] = useState(savedWebsite);
  const savedAbout = company.about?.text ?? '';
  const [about, setAbout] = useState(savedAbout);
  // what the form last showed as saved: a description that lands later replaces it only if nobody has typed over it
  const shownAbout = useRef(savedAbout);
  useEffect(() => {
    setAbout((current) => (current === shownAbout.current ? savedAbout : current));
    shownAbout.current = savedAbout;
  }, [savedAbout]);
  // after a new website is saved the server reads it in the background: look in on it until the description turns up
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!reading) return;
    const was = company.about?.at ?? null;
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      void api
        .get()
        .then((next) => {
          if ((next.about?.at ?? null) !== was) {
            setCompany(next);
            setReading(false);
          } else if (tries >= 12) setReading(false);
        })
        .catch(() => setReading(false));
    }, 3000);
    return () => clearInterval(timer);
  }, [reading, api, company.about?.at, setCompany]);
  const research = useAction();
  const [policy, setPolicy] = useState(company.postingPolicy);
  const [fiscal, setFiscal] = useState(company.fiscalYearStartMonth);
  const [timeZone, setTimeZone] = useState(company.timeZone ?? '');
  const [low, setLow] = useState(moneyField(company.settings.lowBalance));
  const [limit, setLimit] = useState(moneyField(company.settings.messageApprovalLimit));
  const [support, setSupport] = useState(company.supportAccess);
  const action = useAction();

  const parse = (text: string): number | null | undefined => (text.trim() ? parseMoney(text) : undefined);
  // on leaving a field, show the amount the way it will be saved: "2500" becomes "2500.00"
  const tidy = (text: string): string => {
    const value = parse(text);
    return value != null && value >= 0 ? decimal(value) : text;
  };
  const lowC = parse(low);
  const limitC = parse(limit);
  // a setting that was saved cannot be emptied again, only changed
  const cleared =
    (company.settings.lowBalance != null && lowC === undefined) ||
    (company.settings.messageApprovalLimit != null && limitC === undefined);

  const settingsPatch = {
    ...(lowC != null && lowC >= 0 && lowC !== company.settings.lowBalance ? { lowBalance: lowC } : {}),
    ...(limitC != null && limitC >= 0 && limitC !== company.settings.messageApprovalLimit ? { messageApprovalLimit: limitC } : {}),
  };
  // only what has changed and can be saved as it stands: a field that is half-typed or wrong waits, the rest goes
  const patch = {
    ...(name.trim() && name.trim() !== company.name ? { name: name.trim() } : {}),
    ...(website.trim() !== savedWebsite ? { website: website.trim() || null } : {}),
    ...(about.trim() !== savedAbout ? { about: about.trim() || null } : {}),
    ...(policy !== company.postingPolicy ? { postingPolicy: policy } : {}),
    ...(fiscal !== company.fiscalYearStartMonth ? { fiscalYearStartMonth: fiscal } : {}),
    ...((timeZone || null) !== company.timeZone ? { timeZone: timeZone || null } : {}),
    ...(support !== company.supportAccess ? { supportAccess: support } : {}),
    ...(Object.keys(settingsPatch).length ? { settings: settingsPatch } : {}),
  };
  const changed = Object.keys(patch).length > 0;
  const [saved, setSaved] = useState(false);

  const save = () =>
    action.run(async () => {
      const sent = { website, timeZone, support };
      const next = await api.update(patch);
      setCompany(next);
      // the server's word for what was sent, unless it has been changed again while this was saving
      setTimeZone((now) => (now === sent.timeZone ? (next.timeZone ?? '') : now));
      setSupport((now) => (now === sent.support ? next.supportAccess : now));
      setWebsite((now) => (now === sent.website ? (next.website ?? '').replace(/^https:\/\//, '') : now));
      // a different website is being read for what the business does, unless the owner has said so themselves
      if (next.website && next.website !== company.website && next.about?.source !== 'owner') setReading(true);
      if (next.name !== company.name || next.icon !== company.icon) void refresh();
      setSaved(true);
    });

  // nothing to press: a choice saves as it is made, and typing saves on leaving the field
  const saveSoon = useAutoSave(action.busy, changed && isOwner, save);

  const amountError = (v: number | null | undefined) => (v === null ? 'Enter an amount, like 5,000.00.' : v != null && v < 0 ? 'This cannot be negative.' : null);

  return (
    <form
      className="settings"
      onSubmit={(e) => {
        e.preventDefault();
        saveSoon();
      }}
      onBlur={saveSoon}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) saveSoon();
      }}
    >
      {!isOwner && <Notice icon="close">Only an owner of {company.name} can change these settings. You can see them but not edit them.</Notice>}
      <fieldset disabled={!isOwner} className="settings-fieldset">
        <SettingsBlock title="Company" description={`Books are kept in ${currency}, on the accrual basis.`}>
          <Field label="Company name" error={name.trim() ? null : 'A company needs a name.'}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </Field>
          <Field label="Website" hint="Optional. Ducat uses its icon as the company’s logo, and reads the site to learn what the business does.">
            <Input value={website} onChange={(e) => setWebsite(e.target.value)} maxLength={300} placeholder="acme.com" inputMode="url" autoCapitalize="none" spellCheck={false} />
          </Field>
          <Field
            label="What the business does"
            hint={
              reading
                ? 'Reading the website…'
                : company.about?.source === 'website'
                  ? `Ducat wrote this from ${savedWebsite || 'the website'} on ${day(company.about.at.slice(0, 10))}. It decides how transactions are categorized, so correct anything that is wrong.`
                  : company.about
                    ? 'In your words. It decides how transactions are categorized.'
                    : 'What the company sells, who to, and how it is paid. It decides how transactions are categorized.'
            }
          >
            <div className="about-control">
              <Textarea value={about} onChange={(e) => setAbout(e.target.value)} maxLength={1500} rows={6} placeholder="We sell accounting software to small companies by monthly subscription, paid through Stripe…" />
              {isOwner && company.website && (
                <div className="about-actions">
                  <Button
                    size="sm"
                    icon="refresh"
                    busy={research.busy}
                    disabled={website.trim() !== savedWebsite}
                    title={website.trim() !== savedWebsite ? 'The new website is still being saved' : undefined}
                    onClick={() =>
                      void research.run(async () => {
                        const next = await api.researchCompany();
                        setCompany(next);
                        shownAbout.current = next.about?.text ?? '';
                        setAbout(next.about?.text ?? '');
                        toast({ tone: 'success', title: 'Read the website again', body: 'Run the categorizer to apply it to transactions waiting for review.' });
                      })
                    }
                  >
                    Read the website again
                  </Button>
                  <FormError message={research.error} />
                </div>
              )}
            </div>
          </Field>
          <Field label="Fiscal year starts in" hint="Used for year-to-date reports and for closing net income into equity.">
            <Select value={fiscal} onChange={(e) => {
                setFiscal(Number(e.target.value));
                saveSoon();
              }}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Time zone" hint="Times across the web app, phone app, messages, and scheduled jobs are rendered in this time zone.">
            <Select
              value={timeZone}
              onChange={(e) => {
                setTimeZone(e.target.value);
                saveSoon();
              }}
            >
              <option value="">Browser / device default</option>
              {teamTimeZones(company.timeZone).map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </Select>
          </Field>
        </SettingsBlock>

        <SettingsBlock title="Approving transactions" description="Ducat suggests a category for every transaction. This is what happens next.">
          <div className="choice-list" role="radiogroup" aria-label="Posting policy">
            {POLICIES.map((p) => (
              <label key={p.key} className={cx('choice', policy === p.key && 'is-selected')}>
                <input type="radio" name="policy" value={p.key} checked={policy === p.key}
                  onChange={() => {
                    setPolicy(p.key);
                    saveSoon();
                  }}
                />
                <span>
                  <span className="choice-title">
                    {p.title}
                    {p.recommended && <Badge tone="pos">Recommended</Badge>}
                  </span>
                  <span className="choice-detail">{p.detail}</span>
                </span>
              </label>
            ))}
          </div>
        </SettingsBlock>

        <SettingsBlock title="Alerts and limits">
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

        <SettingsBlock title="Customer service" description="Who at Ducat can see these books when you ask for help.">
          <div className="support-setting">
            <label className="toggle-label">
              <Switch
                checked={support}
                onChange={(on) => {
                  setSupport(on);
                  saveSoon();
                }}
                disabled={!isOwner}
                label="Let customer service see these books" />
              <span>Let customer service see these books</span>
            </label>
            <span className="muted small">
              {support
                ? 'Ducat’s support staff can look at this company’s books to help you. They cannot change anything, and each visit is recorded in the audit log.'
                : 'Nobody at Ducat can open these books, support staff included. Turn this on while you need help, and off again after.'}
            </span>
          </div>
        </SettingsBlock>
      </fieldset>

      {isOwner && (
        <div className="settings-save">
          <SaveStatus action={action} saved={saved && !changed} />
        </div>
      )}
    </form>
  );
}

// ------------------------------------------------------------------ connections

const PROVIDER_ICON: Record<string, IconName> = {
  mercury: 'bank',
  brex: 'card',
  stripe: 'swap',
  stripe_treasury: 'bank',
  shopify: 'swap',
  whop: 'swap',
  coinbase: 'key',
  slash: 'bank',
  rho: 'bank',
  meow: 'bank',
  ramp: 'card',
  plaid: 'bank',
  demo: 'sparkle',
  csv: 'download',
  wallet: 'key',
  'chain-portfolio': 'chart',
};
/** Each provider's own mark in its own colours, on a white tile so the dark ones still show in dark mode. */
const PROVIDER_LOGO: Record<string, string> = {
  mercury: mercuryLogo,
  meow: meowLogo,
  brex: brexLogo,
  ramp: rampLogo,
  stripe: stripeLogo,
  stripe_treasury: stripeLogo,
  shopify: shopifyLogo,
  whop: whopLogo,
  coinbase: coinbaseLogo,
  slash: slashLogo,
  rho: rhoLogo,
  // any bank through Plaid: a bank, not Plaid's own mark
  plaid: bankLogo,
  chase: chaseLogo,
  bankofamerica: bankOfAmericaLogo,
  citi: citiLogo,
  wellsfargo: wellsFargoLogo,
  amex: amexLogo,
  // wallets: one tile a chain
  ...Object.fromEntries(Object.entries(CHAIN_LOGO).map(([id, logo]) => [`chain-${id}`, logo])),
};
/** The banks people look for by name. Each one opens the same Plaid window as "Other banks", where they pick it. */
const BANKS = [
  { mark: 'chase', name: 'Chase', description: 'Checking, savings and cards.', also: 'jpmorgan jp morgan ink' },
  { mark: 'bankofamerica', name: 'Bank of America', description: 'Checking, savings and cards.', also: 'bofa boa merrill' },
  { mark: 'citi', name: 'Citi', description: 'Checking, savings and cards.', also: 'citibank' },
  { mark: 'wellsfargo', name: 'Wells Fargo', description: 'Checking, savings and cards.', also: 'wf wellsfargo' },
  { mark: 'amex', name: 'American Express', description: 'Business and corporate cards.', also: 'amex' },
];
/** What a portfolio asks for: a name, and its addresses one a line. */
const PORTFOLIO_FIELDS: ProviderInfo['fields'] = [
  { key: 'addresses', label: 'Wallet addresses', secret: false, multiline: true, placeholder: '0x…\n6Ze9BM…' },
  { key: 'name', label: 'Name (optional)', secret: false, optional: true, placeholder: 'Treasury' },
];
/** The sections of the Add account list, in order. Crypto sits below the money accounts. */
const PROVIDER_GROUPS = [
  { id: 'banks', title: 'Banks' },
  { id: 'cards', title: 'Credit cards' },
  { id: 'processors', title: 'Payment processors' },
  { id: 'chains', title: 'Wallets and blockchains' },
  { id: 'other', title: 'Other' },
] as const;
type ProviderGroup = (typeof PROVIDER_GROUPS)[number]['id'];
/** Which section a choice goes in, by its key: a provider, a named bank, or a wallet's chain. */
function groupOf(key: string): ProviderGroup {
  if (key.startsWith('chain-') || key === 'coinbase') return 'chains';
  if (key === 'brex' || key === 'ramp' || key === 'amex') return 'cards';
  if (key === 'stripe' || key === 'shopify' || key === 'whop') return 'processors';
  if (key === 'mercury' || key === 'meow' || key === 'slash' || key === 'rho' || key === 'stripe_treasury' || key === 'plaid' || BANKS.some((b) => b.mark === key)) return 'banks';
  return 'other';
}
/**
 * The ways to connect in their sections, each a whole card to click. The Add account pop-up scrolls the list;
 * the setup step lays it out on the page.
 */
function ProviderGroups({
  listed,
  csv,
  onCsv,
  canPost,
  scroll = false,
}: {
  listed: ReactElement[];
  csv: boolean;
  onCsv: () => void;
  canPost: boolean;
  scroll?: boolean;
}) {
  return (
    <div className={cx('provider-list', scroll && 'is-scrolling')}>
      {PROVIDER_GROUPS.map((group) => {
        const rows = listed.filter((el) => groupOf(String(el.key)) === group.id);
        const withCsv = group.id === 'other' && csv;
        if (!rows.length && !withCsv) return null;
        return (
          <section key={group.id} className="provider-group">
            <h3 className="provider-group-title">{group.title}</h3>
            <div className="provider-grid">
              {rows}
              {withCsv && (
                <div className="provider-row">
                  <button type="button" className="provider-row-main" disabled={!canPost} onClick={onCsv}>
                    <ProviderMark provider="csv" />
                    <span className="provider-row-text">
                      <span className="provider-name">Import a CSV</span>
                      <span className="muted small">A statement export, for accounts you cannot connect.</span>
                    </span>
                    <Icon name="chevronRight" size={16} className="provider-row-go" />
                  </button>
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
/** The same sections while the choices load: a title, then cards with a mark and two lines, as many as usually come. */
const SKELETON_GROUPS: [string, number][] = [
  ['Banks', 8],
  ['Credit cards', 3],
  ['Payment processors', 1],
  ['Wallets and blockchains', 4],
];
function ProviderGroupsSkeleton() {
  return (
    <div className="provider-list" aria-busy="true" aria-label="Loading">
      {SKELETON_GROUPS.map(([title, count], g) => (
        <section key={title} className="provider-group">
          <h3 className="provider-group-title">{title}</h3>
          <div className="provider-grid">
            {Array.from({ length: count }, (_, i) => (
              <div key={i} className="provider-row-main provider-skeleton">
                <span className="skeleton provider-skeleton-mark" />
                <span className="provider-row-text">
                  <span className="skeleton provider-skeleton-name" style={{ width: `${34 + ((g * 5 + i * 11) % 24)}%` }} />
                  <span className="skeleton" style={{ width: `${58 + ((g * 7 + i * 13) % 30)}%` }} />
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
/**
 * What a person actually does to connect, one step to a line. The steps and the names in bold were checked
 * against each provider's own help pages on 2026-12-10 (docs.mercury.com getting-started, developer.brex.com
 * authentication, docs.stripe.com keys); they will need another look when those dashboards change.
 */
interface Guide {
  /** Where the first step happens, opened in a new tab. */
  open?: { label: string; href: string };
  steps: ReactNode[];
  /** The step that grants the key its permissions: the list of them shows under it. */
  permissionsAt?: number;
}
const GUIDES: Record<string, Guide> = {
  mercury: {
    open: { label: 'Open Mercury', href: 'https://app.mercury.com/settings/tokens' },
    steps: [
      <>
        In Mercury, click your organization at the top left, then <b>All Settings</b>, then <b>Tokens</b>.
      </>,
      <>
        Click <b>Create an API Token</b> and choose <b>Read Only</b>. Ducat can then see transactions and never move money.
      </>,
      <>Copy the token. Mercury shows it only once.</>,
    ],
  },
  brex: {
    open: { label: 'Open Brex', href: 'https://dashboard.brex.com/settings/developer' },
    steps: [
      <>
        Sign in to Brex as an account admin or card admin and go to <b>Developer</b>, then <b>Settings</b>.
      </>,
      <>
        Click <b>Create Token</b> and name it Ducat.
      </>,
      <>
        Under data access, turn on the four permissions below, then select <b>Allow Access</b>. Ducat tries each one before it saves the token and
        says which are missing.
      </>,
      <>Copy the token. Brex shows it only once.</>,
    ],
    permissionsAt: 2,
  },
  stripe: {
    open: { label: 'Open Stripe', href: 'https://dashboard.stripe.com/apikeys' },
    steps: [
      <>
        On Stripe's <b>API keys</b> page, click <b>Create secret key</b>.
      </>,
      <>
        When it asks for permissions, pick custom permissions, not full access. Set <b>Read</b> on Balance and on Balance transactions, and leave the rest on <b>None</b>.
      </>,
      <>
        Name it Ducat, click <b>Create key</b> and complete Stripe's verification.
      </>,
      <>
        Copy the key. It starts with <code>rk_live_</code> and is shown only once.
      </>,
    ],
  },
  shopify: {
    open: { label: 'Open the Dev Dashboard', href: 'https://dev.shopify.com/dashboard/' },
    steps: [
      <>
        In the Shopify admin, open <b>Settings</b>, then <b>Apps</b>, then <b>Develop apps</b> (it opens the Dev Dashboard). Click <b>Create app</b>, choose{' '}
        <b>Start from Dev Dashboard</b> and name it Ducat.
      </>,
      <>
        On the app's <b>Versions</b> page, set the scopes to <code>read_shopify_payments_payouts</code> and <code>read_shopify_payments_accounts</code>, leave
        the redirect URLs empty and click <b>Release</b>. Ducat can then read your Shopify Payments balance and never change anything.
      </>,
      <>
        Click <b>Install app</b> and install it on your store.
      </>,
      <>
        Open the app's <b>Settings</b> and copy the <b>Client ID</b> and <b>Client secret</b>, and your store's <b>myshopify.com</b> address.
      </>,
    ],
  },
  whop: {
    open: { label: 'Open Whop', href: 'https://whop.com/dashboard/developer' },
    steps: [
      <>
        In your Whop dashboard, open <b>Developer</b> and, under <b>Account API Keys</b>, click <b>Create</b>. Name it Ducat.
      </>,
      <>
        Give it only the read permissions <code>company:balance:read</code> and <code>company:basic:read</code>. Ducat can then see your sales, fees and
        withdrawals and never move money.
      </>,
      <>Copy the key.</>,
    ],
  },
  slash: {
    open: { label: 'Open Slash', href: 'https://app.slash.com/global-settings/api-keys' },
    steps: [
      <>
        In Slash, open <b>Settings</b>, then <b>API keys</b>, and create a key named Ducat. Make it here, not on a company's own API page: Slash does not accept
        those keys for this.
      </>,
      <>
        Choose <b>Read-only</b>. Ducat can then see your accounts and transactions and never move money.
      </>,
      <>Copy the key. If your Slash login covers more than one company, paste the legal entity ID of the one to connect as well.</>,
    ],
  },
  rho: {
    open: { label: 'Open Rho', href: 'https://app.rho.co/settings/access-tokens' },
    steps: [
      <>
        As an account owner or admin in Rho, go to <b>Settings</b>, then <b>API</b>, then <b>Access Tokens</b>, and create a token named Ducat.
      </>,
      <>
        Turn on only the read scopes below. Ducat tries each one before it saves the token and says which are missing.
      </>,
      <>Set the expiration as far out as Rho allows, which is one year. When it expires, reconnect with a new token; nothing is lost.</>,
      <>Finish the two-factor check and copy the token. Rho shows it only once.</>,
    ],
    permissionsAt: 1,
  },
  coinbase: {
    open: { label: 'Open Coinbase API keys', href: 'https://portal.cdp.coinbase.com/api-keys/secret' },
    steps: [
      <>
        Sign in to the Coinbase Developer Platform with your Coinbase Business login. Under <b>Secret API keys</b>, click <b>Create secret API key</b> and name
        it Ducat.
      </>,
      <>
        Expand <b>API restrictions</b>, pick the portfolio to read and turn on only <b>View</b>. Ducat can then see your balances and transactions; it refuses a
        key that can trade or transfer.
      </>,
      <>
        Expand <b>Advanced Settings</b>, change the signature algorithm to <b>ECDSA</b> and click <b>Create</b>.
      </>,
      <>Copy the key name and the private key.</>,
    ],
  },
  stripe_treasury: {
    open: { label: 'Open Stripe', href: 'https://dashboard.stripe.com/apikeys' },
    steps: [
      <>
        On Stripe's <b>API keys</b> page, click <b>Create secret key</b>, and pick custom permissions, not full access.
      </>,
      <>
        Set <b>Read</b> on Treasury financial accounts and on Treasury transactions, and leave the rest on <b>None</b>. Name it Ducat and create it.
      </>,
      <>
        Copy the key; it starts with <code>rk_live_</code>. If the financial accounts belong to a connected account of your platform, copy its ID too (
        <code>acct_…</code>).
      </>,
    ],
  },
  meow: {
    open: { label: 'Open Meow', href: 'https://www.meow.com/dashboard' },
    steps: [
      <>In the Meow dashboard, create an API key.</>,
      <>
        Give it only the read scopes <b>accounts:read</b>, <b>accounts:balances</b> and <b>accounts:transactions</b>. Ducat can then see your accounts and never move money.
      </>,
      <>Copy the key.</>,
    ],
  },
  ramp: {
    open: { label: 'Open Ramp', href: 'https://app.ramp.com/settings/ramp-developer' },
    steps: [
      <>
        As a Ramp admin, go to <b>Company</b>, then <b>Developer</b>, and click <b>Create New App</b>. Name it Ducat.
      </>,
      <>
        Add the <b>Client Credentials</b> grant type, and allow the scopes <b>transactions:read</b>, <b>business:read</b>, <b>transfers:read</b> and <b>cashbacks:read</b>.
        Without the last two Ducat still reads card spending, but not your payments to Ramp.
      </>,
      <>Copy the client ID and the client secret.</>,
    ],
  },
};
/** bank: the named bank a Plaid card stands for, or null for "Other banks". */
function guideFor(provider: ProviderInfo, bank: string | null): Guide {
  if (provider.id === 'wallet' && provider.fields.some((f) => f.key === 'addresses')) {
    return {
      steps: [
        <>Paste the public addresses the business holds money in, one a line. Addresses that start with 0x are read on Ethereum, Base and Hyperliquid; the rest on Solana.</>,
        <>
          Each address becomes an account in the books on every chain it has been used on, with its history and what it holds today. Ducat
          never asks for a seed phrase or a private key, and cannot move anything.
        </>,
      ],
    };
  }
  if (provider.id === 'wallet') {
    return {
      steps: [
        <>Copy the wallet’s public address from your wallet app or exchange.</>,
        <>
          Ducat reads its history from the chain and values each transaction in dollars on the day. It never asks for a seed phrase or a private key, and cannot
          move anything.
        </>,
      ],
    };
  }
  if (provider.flow !== 'plaid_link') return GUIDES[provider.id] ?? { steps: [] };
  return {
    steps: [
      <>
        Press <b>Continue</b>. A secure window from Plaid opens.
      </>,
      bank ? (
        <>
          Search for <b>{bank}</b> and pick it.
        </>
      ) : (
        <>Search for your bank and pick it.</>
      ),
      <>Sign in the way you do for {bank ?? 'the bank'}'s online banking. Ducat never sees your password.</>,
      <>Choose the accounts the business uses. Their transactions arrive in Ducat a moment later.</>,
    ],
  };
}

/** The mark for a connection: a bank reached through Plaid shows its own, when it is one we have. */
const markFor = (provider: string, displayName: string) => {
  // a wallet is named for its chain: "Base wallet 0x12…34"
  if (provider === 'wallet') {
    const chain = [['ethereum', 'Ethereum'], ['base', 'Base'], ['arbitrum', 'Arbitrum'], ['polygon', 'Polygon'], ['bsc', 'BNB Chain'], ['optimism', 'Optimism'], ['hyperevm', 'Hyperliquid'], ['avalanche', 'Avalanche'], ['tempo', 'Tempo'], ['solana', 'Solana']].find(([, name]) => displayName.startsWith(`${name} `));
    return chain ? `chain-${chain[0]}` : provider;
  }
  return (provider === 'plaid' && BANKS.find((b) => displayName.toLowerCase().includes(b.name.toLowerCase()))?.mark) || provider;
};

function ProviderMark({ provider, failed }: { provider: string; failed?: boolean }) {
  const logo = PROVIDER_LOGO[provider];
  return (
    <span className={cx('provider-icon', logo && 'has-logo', failed && 'tone-neg')}>
      {logo ? (
        <img className="provider-logo" src={logo} alt="" />
      ) : (
        <Icon name={PROVIDER_ICON[provider] ?? 'bank'} size={18} />
      )}
    </span>
  );
}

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
type Outcome = Partial<SyncOutcome> & {
  imported?: number;
  duplicates?: number;
};

function describeOutcome(outcome: Outcome): string {
  if (outcome.syncing) return 'Bringing in your transactions now. This can take a minute.';
  const added = outcome.imported ?? outcome.newTransactions ?? 0;
  const skipped = outcome.duplicates ?? 0;
  const skippedNote = skipped > 0 ? `${plural(skipped, 'row')} already imported, skipped` : null;
  const more = outcome.arriving ? ' Still checking the wallet: anything more shows up here by itself.' : '';
  if (added === 0 && more) return more.trim();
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
  return `${parts.join(', ')}.${more}`;
}

/** Connected, credentials accepted, and the first pull of its history not finished yet. */
export const firstSyncRunning = (c: Connection) => c.status === 'active' && !c.lastSyncedAt && !c.paused && c.provider !== 'csv';

/** setup: as a step of setting a company up, where nothing is connected yet and the providers come first. */
/**
 * What is connected, and the way to connect more. In settings' old place and in setup the choices sit on
 * the page; as the Accounts page (`page`) there is one "Add account" button, and the choices are a pop-up.
 */
export function ConnectionsSection({ setup = false, page = false }: { setup?: boolean; page?: boolean } = {}) {
  const { api, company, versions, invalidate, canPost, path, quietInbox } = useCompany();
  const banks = company.features.banks;
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  // sent here by the QuickBooks import, which needs a bank first: the choices open at once, and connecting goes back to it
  const forQuickBooks = page && params.get('for') === 'quickbooks';
  const query = useQuery(...queries.connections(api, versions));
  const [busy, setBusy] = useState<Record<string, 'sync' | 'disconnect'>>({});
  const [syncingAll, setSyncingAll] = useState(false);
  // links such as "Import a statement" on the home page arrive with ?import and open the pop-up straight away
  const [importing, setImporting] = useState(() => !!params.get('import'));
  const [adding, setAdding] = useState(forQuickBooks && canPost && !params.get('import'));
  const [search, setSearch] = useState('');
  // a choice that has opened its own steps, or handed over to the bank's window: the list steps aside for it
  const [inFlow, setInFlow] = useState<Record<string, boolean>>({});
  const flowing = Object.values(inFlow).some(Boolean);

  // a new connection answers at once and pulls its history afterwards: watch for that to finish
  const syncing = (query.data?.connections ?? []).some(firstSyncRunning);
  const reload = query.reload;
  const wasSyncing = useRef(false);
  useEffect(() => {
    if (wasSyncing.current && !syncing) invalidate('transactions', 'entries', 'accounts');
    wasSyncing.current = syncing;
  }, [syncing, invalidate]);
  usePolling(reload, 3000, syncing);

  const report = (title: string, outcome: Outcome) => {
    setAdding(false);
    setInFlow({});
    invalidate('connections', 'transactions', 'entries', 'accounts');
    toast({
      tone: 'success',
      title,
      body: describeOutcome(outcome),
      action: outcome.queued?.length ? { label: 'Review', to: path('transactions?tab=review') } : undefined,
    });
  };
  const done = (title: string, outcome: Outcome) => {
    report(title, outcome);
    if (forQuickBooks) navigate(path('transactions/quickbooks'));
  };

  const syncable = (query.data?.connections ?? []).filter(
    (c) => c.status !== 'disconnected' && c.provider !== 'csv' && !c.paused,
  );
  const readyToSync = syncable.filter((c) => !busy[c.id] && !firstSyncRunning(c));
  const anyBusy = Object.keys(busy).length > 0;

  const syncAll = async () => {
    const targets = readyToSync;
    if (targets.length === 0 || syncingAll || anyBusy) return;
    setSyncingAll(true);
    setBusy((b) => {
      const next = { ...b };
      for (const c of targets) next[c.id] = 'sync';
      return next;
    });
    quietInbox();
    try {
      const outcome = await api.syncAll();
      invalidate('connections', 'transactions', 'entries', 'accounts');
      if (outcome.failed.length === 0) {
        toast({
          tone: 'success',
          title:
            outcome.synced === 0
              ? 'Nothing ready to sync'
              : outcome.synced === 1
                ? '1 account synced'
                : `All ${outcome.synced} accounts synced`,
          body: outcome.synced === 0 ? 'Your accounts are already syncing.' : describeOutcome(outcome),
          action: outcome.queued.length ? { label: 'Review', to: path('transactions?tab=review') } : undefined,
        });
      } else if (outcome.synced > 0) {
        const failedNames = outcome.failed.map((f) => f.displayName).join(', ');
        toast({
          tone: 'error',
          title: `${outcome.synced} of ${outcome.synced + outcome.failed.length} accounts synced`,
          body: `Could not sync ${failedNames}. ${describeOutcome(outcome)}`,
          action: outcome.queued.length ? { label: 'Review', to: path('transactions?tab=review') } : undefined,
        });
      } else {
        toast({
          tone: 'error',
          title: 'Accounts could not sync',
          body: `Could not sync ${outcome.failed.map((f) => f.displayName).join(', ')}.`,
        });
      }
    } catch (err) {
      invalidate('connections');
      toast({
        tone: 'error',
        title: 'Accounts could not sync',
        body: errorMessage(err),
      });
    } finally {
      setSyncingAll(false);
      setBusy((b) => {
        const next = { ...b };
        for (const c of targets) if (next[c.id] === 'sync') delete next[c.id];
        return next;
      });
    }
  };

  const sync = async (c: Connection) => {
    setBusy((b) => ({ ...b, [c.id]: 'sync' }));
    quietInbox();
    try {
      report(`${c.displayName} synced`, await api.sync(c.id));
    } catch (err) {
      invalidate('connections');
      toast({
        tone: 'error',
        title: `${c.displayName} could not sync`,
        body: errorMessage(err),
      });
    } finally {
      setBusy(({ [c.id]: _, ...rest }) => rest);
    }
  };

  // a wallet's Sync ledger: every transaction read again from Awaken, in batches, and booked to match
  const syncLedger = async (c: Connection) => {
    setBusy((b) => ({ ...b, [c.id]: 'sync' }));
    try {
      const { ledger } = await api.syncLedger(c.id);
      invalidate('transactions', 'entries', 'accounts', 'connections');
      const changed = ledger ? ledger.booked + ledger.rebooked : 0;
      toast({
        tone: 'success',
        title: `${c.displayName} ledger synced`,
        body: ledger
          ? [
              `${plural(ledger.read, 'transaction')} read again`,
              changed ? `${changed} booked` : 'the books already matched',
              ledger.removed ? `${ledger.removed} no longer on record, reversed` : null,
              ledger.waiting ? `${ledger.waiting} waiting on account mapping` : null,
            ]
              .filter(Boolean)
              .join(', ') + '.'
          : 'Nothing to read yet.',
        action: ledger?.waiting ? { label: 'Map accounts', to: path('crypto') } : undefined,
      });
    } catch (err) {
      toast({ tone: 'error', title: `${c.displayName} ledger could not sync`, body: errorMessage(err) });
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
      toast({
        tone: 'error',
        title: `${c.displayName} could not be disconnected`,
        body: errorMessage(err),
      });
    } finally {
      setBusy(({ [c.id]: _, ...rest }) => rest);
    }
  };

  const importModal = importing && (
    <Modal title="Import a CSV" width={600} onClose={() => setImporting(false)}>
      <CsvImport
        canEdit={canPost}
        onImported={(outcome, name) => {
          setImporting(false);
          done(`Imported into ${name}`, outcome);
        }}
      />
    </Modal>
  );

  /** Every way to connect, as cards on the page or as rows in the pop-up. */
  const choices = (data: { providerInfo: ProviderInfo[] }, hasActive: boolean, row: boolean, keep: (choice: { id: string; name: string; description: string }) => boolean = () => true) =>
    data.providerInfo
      // sample data is added once, never beside a real bank feed, and is no part of setting up
      .filter((p) => p.id !== 'demo' || (!setup && !hasActive))
      // with every connection the plan includes in use, only CSV import and the sample data are left
      .filter((p) => banks || p.id === 'demo')
      .flatMap((p) => [
        // the named banks sit in front of "Other banks"; without Plaid's keys only that one card explains why
        ...(p.id === 'plaid' && p.available
          ? BANKS.filter((bank) => keep({ id: bank.mark, name: bank.name, description: `${bank.description} ${bank.also}` })).map((bank) => (
              <ProviderCard
                key={bank.mark}
                row={row}
                provider={{ ...p, name: bank.name, description: bank.description }}
                mark={bank.mark}
                canEdit={canPost}
                onActive={(active) => setInFlow((f) => (!!f[bank.mark] === active ? f : { ...f, [bank.mark]: active }))}
                onConnected={(outcome) => done(`${bank.name} connected`, outcome)}
              />
            ))
          : []),
        // a wallet is a choice a chain: Ethereum, Base, Hyperliquid, Solana
        ...(p.id === 'wallet'
          ? (p.networks ?? [])
              .filter((n) => keep({ id: n.id, name: n.name, description: `${n.name} crypto wallet blockchain chain onchain` }))
              .map((n) => (
                <ProviderCard
                  key={`chain-${n.id}`}
                  row={row}
                  provider={{
                    ...p,
                    name: n.name,
                    description: `A wallet on ${n.name}, read from its public address.`,
                    available: n.available,
                    note: n.note,
                    fields: p.fields.filter((f) => f.key !== 'network'),
                  }}
                  mark={`chain-${n.id}`}
                  preset={{ network: n.id }}
                  canEdit={canPost}
                  onActive={(active) => setInFlow((f) => (!!f[`chain-${n.id}`] === active ? f : { ...f, [`chain-${n.id}`]: active }))}
                  onConnected={(outcome) => done(`${n.name} wallet connected`, outcome)}
                />
              ))
          : []),
        // a portfolio: many addresses across chains in one connection
        ...(p.id === 'wallet' && keep({ id: 'chain-portfolio', name: 'Crypto portfolio', description: 'portfolio many wallets addresses crypto multichain' })
          ? [
              <ProviderCard
                key="chain-portfolio"
                row={row}
                provider={{
                  ...p,
                  name: 'Crypto portfolio',
                  description: 'Several wallet addresses across Ethereum, Base, Hyperliquid and Solana, in one connection.',
                  fields: PORTFOLIO_FIELDS,
                }}
                mark="chain-portfolio"
                canEdit={canPost}
                onActive={(active) => setInFlow((f) => (!!f['chain-portfolio'] === active ? f : { ...f, 'chain-portfolio': active }))}
                onConnected={(outcome) => done('Crypto portfolio connected', outcome)}
              />,
            ]
          : []),
        ...(p.id !== 'wallet' && keep(p)
          ? [
              <ProviderCard
                key={p.id}
                row={row}
                provider={p}
                canEdit={canPost}
                onActive={(active) => setInFlow((f) => (!!f[p.id] === active ? f : { ...f, [p.id]: active }))}
                onConnected={(outcome) => done(`${p.name} connected`, outcome)}
              />,
            ]
          : []),
      ]);

  if (page) {
    // with nothing linked, the page is one picture and one button, which has the page's heading
    const empty = !!query.data && query.data.connections.every((c) => c.status === 'disconnected');
    const addButton = (
      <Button
        variant="primary"
        icon="plus"
        onClick={() => {
          setSearch('');
          setAdding(true);
        }}
        disabled={!canPost}
      >
        Add account
      </Button>
    );
    return (
      <>
        {!empty && <PageHeader title="Accounts" actions={<>
          {canPost && syncable.length > 0 && (
            <Button icon="refresh" busy={syncingAll} disabled={readyToSync.length === 0 || anyBusy} onClick={() => void syncAll()}>
              Sync all
            </Button>
          )}
          {addButton}
        </>} />}
        <QuickBooksBanner />
        <Loadable query={query} skeleton={<Card flush><SkeletonRows rows={5} /></Card>}>
          {(data) => {
            const active = data.connections.filter((c) => c.status !== 'disconnected');
            // the one open on the right: the one clicked, else the first. On a narrow screen there is only the list until one is
            const picked = active.find((c) => c.id === params.get('connection'));
            const shown = picked ?? active[0];
            const pick = (id: string | null) =>
              setParams((was) => {
                const next = new URLSearchParams(was);
                if (id) next.set('connection', id);
                else next.delete('connection');
                return next;
              }, { replace: true });
            const asked = search.trim().toLowerCase();
            const has = (text: string) => !asked || text.toLowerCase().includes(asked);
            const found = choices(data, active.length > 0, true, (choice) => has(`${choice.name} ${choice.description}`));
            const csvFound = has('Import a CSV statement export file spreadsheet');
            // a bank that is not on the list is almost always one Plaid reaches, so that is what an empty search offers
            const none = banks && found.length === 0 && !csvFound;
            const listed = none ? choices(data, active.length > 0, true, (choice) => choice.id === 'plaid') : found;
            return (
              <>
                {!banks && <ConnectionLimitNotice paused={active.filter((c) => c.paused).length} />}
                {active.length === 0 ? (
                  <TemplePage picture={<Bank />} title="Add your first account" action={addButton}>
                    Link a bank, card or processor and Ducat brings in its transactions.
                  </TemplePage>
                ) : (
                  <div className={cx('connections-split', picked && 'is-picked')}>
                    <Card flush className="connections-list">
                      <ul>
                        {active.map((c) => (
                          <ConnectionRow
                            key={c.id}
                            connection={c}
                            current={c.id === shown!.id}
                            busy={busy[c.id]}
                            canEdit={canPost}
                            onOpen={() => pick(c.id)}
                            onSync={() => void sync(c)}
                          />
                        ))}
                      </ul>
                    </Card>
                    <div className="connections-detail">
                      <Button size="sm" variant="ghost" icon="chevronLeft" className="connections-back" onClick={() => pick(null)}>
                        All accounts
                      </Button>
                      <ConnectionCard
                        key={shown!.id}
                        detail
                        connection={shown!}
                        provider={data.providerInfo.find((p) => p.id === shown!.provider)}
                        balances={data.balances}
                        busy={busy[shown!.id]}
                        canEdit={canPost}
                        onSync={() => void sync(shown!)}
                        onSyncLedger={() => void syncLedger(shown!)}
                        onDisconnect={() => void disconnect(shown!)}
                      />
                    </div>
                  </div>
                )}

                {adding && (
                  <Modal title="Add account" description="Choose where the account is held." width={820} hidden={flowing} onClose={() => setAdding(false)}>
                    <div className="provider-search">
                      <SearchInput value={search} onChange={setSearch} placeholder="Search banks, cards, processors and chains" autoFocus />
                    </div>
                    {none && (
                      <p className="provider-none">
                        Nothing called “{search.trim()}” here. Most other banks and cards connect through <strong>Other banks</strong>.
                      </p>
                    )}
                    <ProviderGroups
                      scroll
                      listed={listed}
                      csv={csvFound || none}
                      canPost={canPost}
                      onCsv={() => {
                        setAdding(false);
                        setImporting(true);
                      }}
                    />
                  </Modal>
                )}
                {importModal}
              </>
            );
          }}
        </Loadable>
      </>
    );
  }

  return (
    <div className="settings">
      <Loadable query={query} skeleton={<ProviderGroupsSkeleton />}>
        {(data) => {
          const active = data.connections.filter((c) => c.status !== 'disconnected');
          return (
            <>
              {!banks && <ConnectionLimitNotice paused={active.filter((c) => c.paused).length} />}
              {(!setup || active.length > 0) && (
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
                          provider={data.providerInfo.find((p) => p.id === c.provider)}
                          balances={data.balances}
                          compact={setup}
                          busy={busy[c.id]}
                          canEdit={canPost}
                          onSync={() => void sync(c)}
                          onSyncLedger={() => void syncLedger(c)}
                          onDisconnect={() => void disconnect(c)}
                        />
                      ))}
                    </div>
                  )}
                </SettingsBlock>
              )}

              <SettingsBlock wide={setup} title={setup && active.length === 0 ? undefined : setup ? 'Add another' : 'Add a connection'}>
                <ProviderGroups listed={choices(data, active.length > 0, true)} csv canPost={canPost} onCsv={() => setImporting(true)} />
              </SettingsBlock>

              {importModal}
            </>
          );
        }}
      </Loadable>
    </div>
  );
}

/** A name to change, saved by the caller. */
function RenameDialog({
  title,
  hint,
  name,
  onClose,
  onSave,
}: {
  title: string;
  hint?: string;
  name: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const action = useAction();
  const ok = value.trim().length > 0 && value.trim() !== name;
  return (
    <Modal
      title={title}
      width={440}
      busy={action.busy}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rename-form" busy={action.busy} disabled={!ok}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="rename-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) void action.run(() => onSave(value.trim()));
        }}
      >
        <Field label="Name" hint={hint}>
          <Input value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.currentTarget.select()} maxLength={80} autoFocus />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

/**
 * Connect a connection again without losing anything it brought in: a new key for a provider that takes
 * one, checked with the provider before it is saved, or the bank's own sign-in again through Plaid.
 */
function useReconnect(connection: Connection, provider: ProviderInfo | undefined) {
  const { api, invalidate } = useCompany();
  const toast = useToast();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const available = !!provider?.available && (provider.flow === 'credentials' || provider.flow === 'plaid_link') && provider.id !== 'wallet';

  const finished = (c: Connection) => {
    setOpen(false);
    setValues({});
    invalidate('connections');
    toast({ tone: 'success', title: `${c.displayName} reconnected`, body: 'It is syncing now.' });
  };

  const viaPlaid = () =>
    action.run(async () => {
      const [{ linkToken }] = await Promise.all([api.plaidLinkToken(connection.id), loadPlaid()]);
      if (!window.Plaid) throw new Error('Plaid could not be loaded.');
      await new Promise<void>((resolve, reject) => {
        const handler = window.Plaid!.create({
          token: linkToken,
          // update mode repairs the login it was opened for: nothing new to exchange
          onSuccess: () => {
            api.reconnect(connection.id, null).then((c) => {
              finished(c);
              resolve();
            }, reject);
          },
          onExit: (error) => {
            if (error) reject(new Error(error.display_message || error.error_message || 'The bank sign-in was not completed.'));
            else resolve();
          },
        });
        handler.open();
      });
    });

  const start = () => {
    action.setError(null);
    if (provider?.flow === 'plaid_link') void viaPlaid();
    else setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setValues({});
    action.setError(null);
  };
  const complete = !!provider && provider.fields.every((f) => f.optional || (values[f.key] ?? '').trim());
  const formId = `reconnect-${connection.id}`;

  const dialog =
    open && provider ? (
      <Modal
        title={`Reconnect ${connection.displayName}`}
        description="Its accounts, transactions and categories stay as they are. The new key replaces the old one once it passes the checks."
        width={520}
        busy={action.busy}
        onClose={close}
        footer={
          <>
            <Button onClick={close} disabled={action.busy}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" form={formId} busy={action.busy} disabled={!complete}>
              Check and save
            </Button>
          </>
        }
      >
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (!complete) return;
            void action.run(async () => {
              finished(await api.reconnect(connection.id, Object.fromEntries(provider.fields.map((f) => [f.key, (values[f.key] ?? '').trim()]))));
            });
          }}
        >
          <CredentialSteps
            provider={provider}
            guide={guideFor(provider, null)}
            values={values}
            onChange={(key, value) => setValues((v) => ({ ...v, [key]: value }))}
          />
          <FormError message={action.error} />
        </form>
      </Modal>
    ) : null;

  return { available, start, busy: action.busy, error: open ? null : action.error, dialog };
}

function ConnectionStatus({ connection }: { connection: Connection }) {
  const failed = connection.status === 'error';
  const syncing = firstSyncRunning(connection);
  return (
    <Badge tone={connection.paused ? 'neutral' : failed ? 'neg' : syncing ? 'neutral' : 'pos'}>
      {connection.paused ? 'Paused' : failed ? 'Needs attention' : syncing ? 'Syncing' : 'Active'}
    </Badge>
  );
}

function LastSynced({ connection }: { connection: Connection }) {
  const syncing = firstSyncRunning(connection);
  return (
    <>
      {connection.lastSyncedAt ? (
        <>
          Last synced{' '}
          <time dateTime={connection.lastSyncedAt} title={dateTime(connection.lastSyncedAt)}>
            {timeAgo(connection.lastSyncedAt)}
          </time>
        </>
      ) : connection.provider === 'csv' ? (
        'Updated when you import a file'
      ) : syncing ? (
        <span className="connection-syncing">
          <Spinner size={12} /> Bringing in your transactions
        </span>
      ) : (
        'Not synced yet'
      )}
    </>
  );
}

/** Nothing for a CSV import, which has nowhere to sync from, or a connection past the plan. */
function SyncButton({ connection, busy, onSync }: { connection: Connection; busy: 'sync' | 'disconnect' | undefined; onSync: () => void }) {
  if (connection.provider === 'csv' || connection.paused) return null;
  if (busy === 'sync')
    return (
      <span className="icon-btn">
        <Spinner size={14} />
      </span>
    );
  return <IconButton icon="refresh" label={`Sync ${connection.displayName}`} disabled={!!busy || firstSyncRunning(connection)} onClick={onSync} />;
}

/** One connection in the list on the left of the Accounts page; clicking it opens what is in it on the right. */
function ConnectionRow({
  connection,
  current,
  busy,
  canEdit,
  onOpen,
  onSync,
}: {
  connection: Connection;
  current: boolean;
  busy: 'sync' | 'disconnect' | undefined;
  canEdit: boolean;
  onOpen: () => void;
  onSync: () => void;
}) {
  return (
    <li className={cx('connection-row', current && 'is-current')}>
      <button type="button" className="connection-row-open" aria-current={current || undefined} onClick={onOpen}>
        <ProviderMark provider={markFor(connection.provider, connection.displayName)} failed={connection.status === 'error'} />
        <span className="connection-row-text">
          <span className="connection-row-name" title={connection.displayName}>{connection.displayName}</span>
          <span className="connection-row-sub">
            <ConnectionStatus connection={connection} />
            <span className="muted small">
              <LastSynced connection={connection} />
            </span>
          </span>
        </span>
      </button>
      {canEdit && <SyncButton connection={connection} busy={busy} onSync={onSync} />}
    </li>
  );
}

function ConnectionCard({
  connection,
  provider,
  balances,
  compact,
  detail,
  busy,
  canEdit,
  onSync,
  onSyncLedger,
  onDisconnect,
}: {
  connection: Connection;
  /** What connecting it takes, for reconnecting; missing when the server no longer offers it. */
  provider?: ProviderInfo;
  balances: BalanceCheck[];
  /** Only the connection's own row, without the balance of each account under it. */
  compact?: boolean;
  /** Beside the list, whose row already says when it last synced and syncs it. */
  detail?: boolean;
  busy: 'sync' | 'disconnect' | undefined;
  canEdit: boolean;
  onSync: () => void;
  /** A crypto wallet's: read its whole ledger again from Awaken. */
  onSyncLedger?: () => void;
  onDisconnect: () => void;
}) {
  const { api, currency, money, path, invalidate } = useCompany();
  const navigate = useNavigate();
  // an account opens its own transactions, every status, so nothing it holds is hidden behind a tab
  const transactionsOf = (accountId: string) => path(`transactions?tab=all&account=${encodeURIComponent(accountId)}`);
  const openAccount = (accountId: string) => navigate(transactionsOf(accountId));
  // coins have no bank to agree with, so they are listed apart from the cash an exchange may hold beside them
  const wallets = connection.accounts.filter((a) => a.kind === 'wallet');
  const banked = connection.accounts.filter((a) => a.kind !== 'wallet');
  const failed = connection.status === 'error';
  const syncing = firstSyncRunning(connection);
  const [renaming, setRenaming] = useState<{ kind: 'connection' | 'account'; id: string; name: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menuRef = useRef<HTMLSpanElement>(null);
  const reconnect = useReconnect(connection, provider);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  return (
    <Card flush className="connection-card">
      {reconnect.dialog}
      {deleting && <DeleteWalletDialog connection={connection} onClose={() => setDeleting(false)} />}
      {renaming && (
        <RenameDialog
          title={renaming.kind === 'connection' ? 'Rename connection' : 'Rename account'}
          hint={renaming.kind === 'account' ? 'The ledger account it posts to takes the same name.' : undefined}
          name={renaming.name}
          onClose={() => setRenaming(null)}
          onSave={async (name) => {
            if (renaming.kind === 'connection') await api.renameConnection(renaming.id, name);
            else await api.renameSourceAccount(renaming.id, name);
            invalidate('connections', 'accounts');
            setRenaming(null);
          }}
        />
      )}
      <div className="connection-head">
        <ProviderMark provider={markFor(connection.provider, connection.displayName)} failed={failed} />
        <div className="connection-head-text">
          <p className="connection-name">
            {connection.displayName}
            {canEdit && (
              <IconButton
                icon="pencil"
                size={14}
                label="Rename"
                className="connection-rename"
                onClick={() => setRenaming({ kind: 'connection', id: connection.id, name: connection.displayName })}
              />
            )}
            {!detail && <ConnectionStatus connection={connection} />}
          </p>
          <p className="muted small">
            {detail ? plural(connection.accounts.length, 'account') : <LastSynced connection={connection} />}
            {compact && connection.accounts.length > 0 && <> · {plural(connection.accounts.length, 'account')}</>}
          </p>
        </div>
        {canEdit && (
          <div className="connection-actions">
            {!detail && <SyncButton connection={connection} busy={busy} onSync={onSync} />}
            <span ref={menuRef} className="connection-more">
            <IconButton
              icon="more"
              label={`More for ${connection.displayName}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={!!busy || reconnect.busy}
              onClick={() => setMenuOpen((open) => !open)}
            />
            </span>
            {menuOpen && (
              <Popover anchor={menuRef.current} onClose={closeMenu} width={220}>
                <div className="menu" role="menu">
                  {reconnect.available && !connection.paused && (
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => {
                        setMenuOpen(false);
                        reconnect.start();
                      }}
                    >
                      <Icon name="refresh" size={15} />
                      <span className="menu-item-text">
                        <span>Reconnect</span>
                        <span className="menu-item-detail">{provider?.flow === 'plaid_link' ? 'Sign in to the bank again' : 'Save a new key'}</span>
                      </span>
                    </button>
                  )}
                  {connection.provider === 'wallet' && onSyncLedger && (
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onSyncLedger();
                      }}
                    >
                      <Icon name="refresh" size={15} />
                      <span className="menu-item-text">
                        <span>Sync ledger</span>
                        <span className="menu-item-detail">Read every transaction again</span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      setRenaming({ kind: 'connection', id: connection.id, name: connection.displayName });
                    }}
                  >
                    <Icon name="pencil" size={15} />
                    <span>Rename</span>
                  </button>
                  <div className="menu-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item is-danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onDisconnect();
                    }}
                  >
                    <Icon name="x" size={15} />
                    <span>Disconnect</span>
                  </button>
                  {connection.provider === 'wallet' && (
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item is-danger"
                      onClick={() => {
                        setMenuOpen(false);
                        setDeleting(true);
                      }}
                    >
                      <Icon name="trash" size={15} />
                      <span className="menu-item-text">
                        <span>Delete wallet</span>
                        <span className="menu-item-detail">Reverse its entries and start over</span>
                      </span>
                    </button>
                  )}
                </div>
              </Popover>
            )}
          </div>
        )}
      </div>
      {failed && !connection.paused && connection.lastError && (
        <div className="connection-error">
          <Notice tone="neg" title="The last sync failed">
            {connection.lastError}
            {canEdit && reconnect.available && (
              <div className="connection-error-actions">
                <Button size="sm" icon="refresh" onClick={reconnect.start} busy={reconnect.busy}>
                  {provider?.flow === 'plaid_link' ? 'Sign in to the bank again' : 'Reconnect with a new key'}
                </Button>
              </div>
            )}
            <FormError message={reconnect.error} />
          </Notice>
        </div>
      )}
      {!compact && wallets.length > 0 && (
        <WalletAccounts
          accounts={wallets}
          currency={currency}
          transactionsPath={transactionsOf}
          onRename={canEdit ? (a) => setRenaming({ kind: 'account', id: a.id, name: a.name }) : undefined}
        />
      )}
      {!compact && banked.length > 0 && (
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
              {banked.map((a) => {
                const check = balances.find((b) => b.sourceAccountId === a.id);
                const agrees = check?.difference === 0;
                return (
                  <tr
                    key={a.id}
                    className="row-click"
                    tabIndex={0}
                    title={`See the transactions in ${a.name}`}
                    onClick={() => openAccount(a.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') openAccount(a.id);
                    }}
                  >
                    <td className="txn-desc">
                      <span className="txn-title">
                        {a.name}
                        {a.mask && !a.name.includes(a.mask) && <span className="faint"> ••{a.mask}</span>}
                        {canEdit && (
                          <IconButton
                            icon="pencil"
                            size={13}
                            label={`Rename ${a.name}`}
                            className="connection-rename"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenaming({ kind: 'account', id: a.id, name: a.name });
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                          />
                        )}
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

const tokenAmount = (n: number): string => n.toLocaleString('en-US', n >= 1 ? { maximumFractionDigits: 4 } : { maximumSignificantDigits: 4 });

/**
 * A wallet's accounts, each opening to the tokens in it. There is no bank to agree with here: the books keep
 * each token at its price on the day it moved and this is today's, so the two are not set side by side.
 */
function WalletAccounts({
  accounts,
  currency,
  transactionsPath,
  onRename,
}: {
  accounts: SourceAccount[];
  currency: string;
  transactionsPath: (accountId: string) => string;
  onRename?: (account: SourceAccount) => void;
}) {
  const { company } = useCompany();
  const [open, setOpen] = useState<Set<string>>(new Set(accounts.length === 1 ? [accounts[0]!.id] : []));
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div className="table-scroll">
      <table className="table table-compact wallet-table">
        <thead>
          <tr>
            <th>Account</th>
            <th className="num">Amount</th>
            <th className="num">Value</th>
          </tr>
        </thead>
        {accounts.map((a) => {
          const expanded = open.has(a.id);
          return (
            <tbody key={a.id}>
              <tr
                className="row-click"
                tabIndex={0}
                aria-expanded={expanded}
                title={expanded ? 'Hide the tokens' : 'Show the tokens'}
                onClick={() => toggle(a.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                  e.preventDefault();
                  toggle(a.id);
                }}
              >
                <td className="txn-desc" colSpan={2}>
                  <span className="txn-title">
                    <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={13} /> {a.name}
                    {a.mask && !a.name.includes(a.mask) && <span className="faint"> ••{a.mask}</span>}
                    {onRename && (
                      <IconButton
                        icon="pencil"
                        size={13}
                        label={`Rename ${a.name}`}
                        className="connection-rename"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRename(a);
                        }}
                      />
                    )}
                  </span>
                  <span className="txn-sub wallet-links">
                    <Link className="chain-link" to={transactionsPath(a.id)} onClick={(e) => e.stopPropagation()}>
                      See transactions
                    </Link>
                    {a.explorer && (
                      <a
                        className="chain-link"
                        href={a.explorer.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        title={`See this address on ${a.explorer.name}`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        View on {a.explorer.name}
                        <Icon name="external" size={12} />
                      </a>
                    )}
                  </span>
                </td>
                <td className="num">
                  {a.reportedBalance == null ? <span className="faint" title="The balance has not been read yet">—</span> : <Money value={a.reportedBalance} currency={currency} />}
                </td>
              </tr>
              {expanded &&
                (a.holdings?.length ? (
                  a.holdings.map((h) => (
                    <tr key={h.token} className="wallet-token">
                      <td title={h.token === 'native' ? undefined : h.token}>
                        <span className="wallet-token-name">
                          <TxnAvatar name={h.symbol} logo={h.logo ? { url: h.logo, domain: null } : null} companyId={company.id} />
                          {h.symbol}
                        </span>
                      </td>
                      <td className="num muted">{tokenAmount(h.amount)}</td>
                      <td className="num">
                        <Money value={h.value} currency={currency} />
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr className="wallet-token">
                    <td colSpan={3} className="muted">
                      {a.holdings ? 'No tokens with a value in this wallet.' : 'Its tokens show here after the next sync.'}
                    </td>
                  </tr>
                ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

/** How to get a key, what it must be allowed to do, and where to paste it: for connecting and reconnecting. */
function CredentialSteps({
  provider,
  guide,
  values,
  onChange,
}: {
  provider: ProviderInfo;
  guide: Guide;
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
}) {
  const permissions = provider.permissions && provider.permissions.length > 0 && (
    <ul className="connect-permissions">
      {provider.permissions.map((p) => (
        <li key={p.scope}>
          <Icon name="check" size={13} />
          <span>{p.label}</span>
          <code>{p.scope}</code>
        </li>
      ))}
    </ul>
  );
  return (
    <ol className="connect-steps">
      {guide.steps.map((step, i) => (
        <li key={i}>
          <div className="connect-step-body">
            <p>{step}</p>
            {i === guide.permissionsAt && permissions}
            {i === 0 && guide.open && (
              <a className="btn btn-secondary btn-sm" href={guide.open.href} target="_blank" rel="noreferrer">
                <Icon name="external" size={14} />
                <span>{guide.open.label}</span>
              </a>
            )}
          </div>
        </li>
      ))}
      {guide.permissionsAt === undefined && permissions && (
        <li>
          <div className="connect-step-body">
            <p>Give it these permissions. Ducat tries each one before it saves it, and says which are missing.</p>
            {permissions}
          </div>
        </li>
      )}
      {provider.fields.length > 0 && (
        <li>
          <div className="connect-step-body">
            {provider.fields.map((f, i) => (
              <Field key={f.key} label={i === 0 ? `Paste the ${f.label.toLowerCase().replace('api', 'API')} here` : f.label}>
                {f.multiline ? (
                  <Textarea
                    rows={5}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.placeholder}
                    value={values[f.key] ?? ''}
                    onChange={(e) => onChange(f.key, e.target.value)}
                  />
                ) : (
                  <Input
                    type={f.secret ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={f.placeholder}
                    value={values[f.key] ?? ''}
                    onChange={(e) => onChange(f.key, e.target.value)}
                  />
                )}
              </Field>
            ))}
            {provider.allowIps && provider.allowIps.length > 0 && (
              <details className="connect-ips">
                <summary>Limit the key to Ducat's IP addresses (optional)</summary>
                <p className="muted small">
                  If {provider.name} lets you whitelist IPs for the key, add these. Ducat only calls {provider.name} from them.
                </p>
                <ul>
                  {provider.allowIps.map((ip) => (
                    <li key={ip}>
                      <code>{ip}</code>
                      <CopyButton text={ip} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </li>
      )}
    </ol>
  );
}

function ProviderCard({
  provider,
  mark,
  row = false,
  preset,
  canEdit,
  onActive,
  onConnected,
}: {
  provider: ProviderInfo;
  /** A logo other than the provider's own: a named bank that connects through Plaid, or a wallet's chain. */
  mark?: string;
  /** Credentials fixed by the choice itself, such as a wallet's network. */
  preset?: Record<string, string>;
  /** One line to click in a list, in place of a card with a button. */
  row?: boolean;
  canEdit: boolean;
  /** Told when this choice's own steps begin and end, the bank's window included. */
  onActive?: (active: boolean) => void;
  onConnected: (outcome: SyncOutcome) => void;
}) {
  const { api, company, quietInbox } = useCompany();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const action = useAction();
  const disabled = !provider.available || !canEdit;
  // sample data asks one question in a pop-up of its own and has no steps to step aside for
  const active = open || (action.busy && provider.flow !== 'instant');
  const tell = useRef(onActive);
  tell.current = onActive;
  useEffect(() => {
    tell.current?.(active);
  }, [active]);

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
      const outcome = await api.connect(provider.id, { ...credentials, ...preset });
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
        // Plaid's window takes over from here; ours would sit on top of it and hold the keyboard
        setOpen(false);
        handler.open();
      });
    });

  // sample data asks its one question, and "Other banks" goes straight to Plaid's own window, whose first
  // screen already says what happens; everything else opens its steps first
  const start = () => {
    action.setError(null);
    if (provider.flow === 'instant') void connect();
    else if (provider.flow === 'plaid_link' && !mark) void startPlaid();
    else setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setValues({});
    action.setError(null);
  };
  const guide = guideFor(provider, mark ? provider.name : null);

  const complete = provider.fields.every((f) => f.optional || (values[f.key] ?? '').trim());

  return (
    <div className={cx(row ? 'provider-row' : 'provider-card', !provider.available && 'is-unavailable')}>
      {row ? (
        <button type="button" className="provider-row-main" onClick={start} disabled={disabled || action.busy}>
          <ProviderMark provider={mark ?? provider.id} />
          <span className="provider-row-text">
            <span className="provider-name">{provider.name}</span>
            <span className="muted small">{provider.available ? provider.description : (provider.note ?? 'Not available on this server.')}</span>
          </span>
          {action.busy && !open ? <Spinner size={14} /> : <Icon name="chevronRight" size={16} className="provider-row-go" />}
        </button>
      ) : (
        <>
          <div className="provider-head">
            <ProviderMark provider={mark ?? provider.id} />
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
        </>
      )}
      {/* an error from the pop-up shows there; once it is closed (Plaid's own window), it shows here */}
      {!open && <FormError message={action.error} />}
      {!row && (
        <Button size="sm" onClick={start} disabled={disabled} busy={action.busy && !open} className="provider-connect">
          {provider.id === 'demo' ? 'Add sample data' : 'Connect'}
        </Button>
      )}

      {open && (
        <Modal
          title={provider.flow === 'plaid_link' && !mark ? 'Connect a bank' : `Connect ${provider.name}`}
          width={520}
          busy={action.busy}
          onClose={close}
          footer={
            <>
              <Button onClick={close} disabled={action.busy}>
                Cancel
              </Button>
              {provider.flow === 'plaid_link' ? (
                <Button variant="primary" onClick={() => void startPlaid()} busy={action.busy}>
                  Continue
                </Button>
              ) : (
                <Button variant="primary" type="submit" form={`connect-${mark ?? provider.id}`} busy={action.busy} disabled={!complete}>
                  Connect
                </Button>
              )}
            </>
          }
        >
          <form
            id={`connect-${mark ?? provider.id}`}
            onSubmit={(e) => {
              e.preventDefault();
              if (complete) void connect(Object.fromEntries(provider.fields.map((f) => [f.key, (values[f.key] ?? '').trim()])));
            }}
          >
            {(provider.id === 'stripe' || provider.id === 'shopify' || provider.id === 'whop') && !mark && <BookedDeposits provider={provider.id} />}
            <CredentialSteps provider={provider} guide={guide} values={values} onChange={(key, value) => setValues((v) => ({ ...v, [key]: value }))} />
            <FormError message={action.error} />
          </form>
        </Modal>
      )}
    </div>
  );
}

/**
 * Before Stripe is connected: the payouts the bank already booked as revenue, which connecting rebooks as transfers
 * so revenue is not counted twice. Says nothing when there are none.
 */
const PAYOUT_PROVIDER = {
  stripe: { name: 'Stripe', sale: 'charge', payout: 'Stripe payout' },
  shopify: { name: 'Shopify', sale: 'order', payout: 'Shopify Payments payout' },
  whop: { name: 'Whop', sale: 'sale', payout: 'Whop withdrawal' },
} as const;

/** Before connecting a processor: how many of its payouts the bank feed already booked as revenue, which connecting rebooks. */
function BookedDeposits({ provider }: { provider: keyof typeof PAYOUT_PROVIDER }) {
  const { api, money } = useCompany();
  const booked = useQuery(() => api.bookedDeposits(provider), [api, provider]);
  const n = booked.data?.count ?? 0;
  if (n === 0) return null;
  const p = PAYOUT_PROVIDER[provider];
  return (
    <Notice tone="warn" icon="info" title={`${plural(n, `${p.name} deposit`)} in your bank ${n === 1 ? 'is' : 'are'} booked as revenue`}>
      {money(booked.data!.total)} so far. Once {p.name} is connected, revenue comes from each {p.sale}, with {p.name}'s fees as an expense. Each of those
      deposits that matches a {p.payout} is moved off revenue and booked as a transfer from {p.name} to your bank, so nothing is counted twice. Closed months
      are left as they are.
    </Notice>
  );
}

function CsvImport({ canEdit, onImported }: { canEdit: boolean; onImported: (outcome: Outcome, accountName: string) => void }) {
  const { api, quietInbox } = useCompany();
  const [accountName, setAccountName] = useState('');
  const [kind, setKind] = useState<'checking' | 'savings' | 'credit_card'>('checking');
  const [csv, setCsv] = useState('');
  const [binaryFile, setBinaryFile] = useState<{ data: string; mediaType: 'application/pdf'; name: string } | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const action = useAction();

  const rows = useMemo(() => csv.split(/\r?\n/).filter((l) => l.trim()).length, [csv]);
  const ready = !!accountName.trim() && (!!binaryFile || rows >= 2);

  const read = async (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      setFileError('That file is larger than 5 MB. Split it into smaller exports.');
      return;
    }
    try {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.pdf') || f.type === 'application/pdf') {
        const data = await fileToBase64(f);
        setBinaryFile({ data, mediaType: 'application/pdf', name: f.name });
        setCsv('');
      } else if (lower.endsWith('.xlsx')) {
        const extracted = xlsxToCsv(new Uint8Array(await f.arrayBuffer()));
        setBinaryFile(null);
        setCsv(extracted);
      } else {
        setBinaryFile(null);
        setCsv(await f.text());
      }
      setFileName(f.name);
      if (!accountName.trim()) setAccountName(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'That file could not be read.');
    }
  };

  const submit = () =>
    action.run(async () => {
      const name = accountName.trim();
      quietInbox();
      const outcome = binaryFile
        ? await api.importCsv({ accountName: name, kind, fileData: binaryFile.data, mediaType: binaryFile.mediaType, fileName: binaryFile.name })
        : await api.importCsv({ accountName: name, kind, csv, fileName: fileName ?? undefined });
      setCsv('');
      setBinaryFile(null);
      setFileName(null);
      if (file.current) file.current.value = '';
      onImported(outcome, name);
    });

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) void submit();
      }}
    >
      <fieldset disabled={!canEdit || action.busy} className="settings-fieldset">
        <div className="form-row">
          <Field label="Account name" className="grow">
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
          label="Statement file"
          hint={
            binaryFile
              ? `${binaryFile.name} — will be auto-parsed with AI.`
              : rows >= 2
                ? `${plural(rows - 1, 'row')} after the header${fileName ? `, from ${fileName}` : ''}. Non-standard layouts are auto-parsed with AI.`
                : 'Any bank CSV, TSV, Excel (.xlsx), PDF statement, or OFX/QBO export — Ducat auto-parses arbitrary layouts with AI.'
          }
          error={fileError}
        >
          <span className="file-row">
            <input
              ref={file}
              type="file"
              accept=".csv,.tsv,.txt,.xlsx,.pdf,.ofx,.qbo,.json,text/csv,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="file-input"
              onChange={(e) => void read(e.target.files?.[0])}
            />
          </span>
        </Field>
        {!binaryFile && (
          <Textarea
            rows={6}
            className="mono"
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setFileName(null);
            }}
            placeholder={'Date,Description,Amount\n2026-12-01,OFFICE SUPPLY CO,-84.20\n2026-12-03,CLIENT PAYMENT,2500.00'}
            aria-label="Statement contents"
            spellCheck={false}
          />
        )}
        <FormError message={action.error} />
        <Button variant="primary" type="submit" icon="download" className="btn-block" busy={action.busy} disabled={!ready}>
          Import
        </Button>
      </fieldset>
    </form>
  );
}

// ------------------------------------------------------------------ Claude and agents

// ------------------------------------------------------------------ profile

function ProfileSection() {
  const { session, refresh } = useSession();
  const current = session?.user.name ?? '';
  const [name, setName] = useState(current);
  const action = useAction();

  const save = () =>
    action.run(async () => {
      await client.renameMe(name.trim());
      await refresh();
      setSaved(true);
    });
  const [saved, setSaved] = useState(false);
  const differs = !!name.trim() && name.trim() !== current;
  const saveSoon = useAutoSave(action.busy, differs, save);

  return (
    <div className="settings">
      <SettingsBlock title="Your profile" description="How you appear to the other people in your companies.">
        <ProfilePhoto />
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            saveSoon();
          }}
        >
          <Field label="Name" error={name.trim() ? null : 'Enter your name.'}>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveSoon}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveSoon();
              }}
              maxLength={120}
              autoComplete="name"
            />
          </Field>
          <Field label="Email" hint="You sign in with this address. It cannot be changed here.">
            <Input value={session?.user.email ?? ''} readOnly disabled />
          </Field>
          <SaveStatus action={action} saved={saved && !differs} />
        </form>
      </SettingsBlock>
    </div>
  );
}

/** Delete your own account, after saying which books go with it. The last thing in Settings. */
export function DeleteAccountBlock() {
  const { signOut } = useSession();
  const confirm = useConfirm();
  const action = useAction();

  const start = () =>
    action.run(async () => {
      const companies = await client.accountDeletion();
      const erased = companies.filter((c) => c.erased);
      const left = companies.filter((c) => !c.erased);
      const ok = await confirm({
        title: 'Delete your account permanently?',
        body: (
          <>
            <p>
              <strong>This cannot be undone, and your account cannot be recovered.</strong> You will be signed out everywhere, and Ducat will not be
              able to restore anything.
            </p>
            {erased.length > 0 && (
              <p>
                This also deletes {erased.map((c) => c.name).join(', ')}: all of the books, bank connections, receipts and settings, for everyone who has
                access.
              </p>
            )}
            {left.length > 0 && <p>You will be removed from {left.map((c) => c.name).join(', ')}, which other owners keep.</p>}
          </>
        ),
        confirmLabel: 'Delete my account forever',
        danger: true,
      });
      if (!ok) return;
      await client.deleteAccount();
      await signOut();
    });

  return (
    <SettingsBlock title="Delete account" description="Permanently deletes your account and every company only you own. It cannot be recovered. Companies you share with another owner stay with them.">
      <FormError message={action.error} />
      <div>
        <Button variant="danger" busy={action.busy} onClick={() => void start()}>
          Delete account
        </Button>
      </div>
    </SettingsBlock>
  );
}

/** Your picture: shown at the top right and beside your name in People. Kept in the company's file storage. */
function ProfilePhoto() {
  const { session, refresh } = useSession();
  const toast = useToast();
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const name = session?.user.name ?? '';
  const url = session?.user.avatarUrl ?? null;

  const upload = (file: File) =>
    action.run(async () => {
      if (file.size > 5 * 1024 * 1024) throw new Error('That picture is over 5 MB. Choose a smaller one.');
      await client.uploadAvatar(file, file.name);
      await refresh();
      toast({ tone: 'success', title: 'Picture saved' });
    });
  const remove = () =>
    action.run(async () => {
      await client.removeAvatar();
      await refresh();
      toast({ tone: 'success', title: 'Picture removed' });
    });

  return (
    <div className="profile-photo">
      <Avatar className="person-avatar" name={name} url={url} size={64} />
      <div className="stack">
        <div className="profile-photo-actions">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void upload(file);
            }}
          />
          <Button variant="secondary" icon="upload" busy={action.busy} onClick={() => input.current?.click()}>
            {url ? 'Change picture' : 'Upload a picture'}
          </Button>
          {url && (
            <Button variant="ghost" onClick={() => void remove()} disabled={action.busy}>
              Remove
            </Button>
          )}
        </div>
        <p className="muted small">PNG, JPEG, WebP or GIF, up to 5 MB.</p>
        <FormError message={action.error} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Channels: iMessage and Telegram

const hourLabel = (h: number): string => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'AM' : 'PM'}`;

export function MessagingSection() {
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
  usePolling(reload, 4000, waiting);
  const justLinked = !!started && (query.data?.links ?? []).some((l) => l.id === started.id && l.status === 'linked');

  const links = (query.data?.links ?? []).filter((l) => l.status !== 'revoked');

  return (
    <div className="settings">
      <SettingsBlock
        title="Channels"
        description="Message Ducat the way you would message a bookkeeper, over iMessage or Telegram. Ask what cash is or what you spent on software, and reply to approve a proposal. Send STOP at any time."
      >
        <Loadable query={query} rows={2}>
          {(data) => (
            <div className="stack">
              {(data.configured || data.telegram.configured) && !company.features.ask && (
                <Notice tone="warn" title="No AI is connected">
                  Connect one under AI Integrations, or choose a plan that includes AI. Without it Ducat can still send you alerts and link codes, but it answers questions with a short cash and inbox summary
                  only.
                </Notice>
              )}
              <Card title="iMessage">
                <p className="muted small">
                  Follow up on a specific message using Reply, send a voice note or share a receipt photo.
                  Ducat asks before saving a receipt. Media processing depends on your connected AI provider.
                </p>
                {!data.configured && (
                  <Notice tone="warn" title="iMessage is not turned on yet">
                    There is no number to text until whoever runs this server adds its iMessage keys (the SPECTRUM settings in .env.example). You can create a link code now; it
                    will work once the line is on.
                  </Notice>
                )}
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
              <TelegramCard configured={data.telegram.configured} username={data.telegram.username} links={data.links} onChanged={query.reload} />
            </div>
          )}
        </Loadable>
      </SettingsBlock>

      <SettingsBlock title="Linked">
        {query.loading ? (
          <Card flush>
            <SkeletonRows rows={2} />
          </Card>
        ) : query.error !== undefined ? null : links.length === 0 ? (
          <Card>
            <EmptyState icon="message" title="Nothing linked yet">
              Link a phone or Telegram above to start messaging Ducat.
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

/** Telegram's paper plane, in its blue circle. */
function TelegramMark({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <circle cx="12" cy="12" r="12" fill="#229ED9" />
      <path fill="#fff" d="M5.4 11.7 16.9 7.3c.5-.2 1 .1.8.9l-2 9.3c-.1.6-.5.8-1.1.5l-3-2.2-1.5 1.4c-.2.2-.3.3-.6.3l.2-3.1 5.6-5.1c.2-.2 0-.3-.4-.1l-6.9 4.4-3-.9c-.6-.2-.6-.6.4-1z" />
    </svg>
  );
}

/**
 * Connecting Telegram: a code, and a link that opens the bot with the code already in it, so linking is one tap.
 * The page looks for the chat to appear while the code waits.
 */
function TelegramCard({ configured, username, links, onChanged }: { configured: boolean; username: string | null; links: MessagingLink[]; onChanged: () => Promise<unknown> }) {
  const { api } = useCompany();
  const action = useAction();
  const [started, setStarted] = useState<(MessagingLink & { openUrl: string | null }) | null>(null);
  const waiting = !!started && links.some((l) => l.id === started.id && l.status === 'pending');
  usePolling(onChanged, 4000, waiting);
  const justLinked = !!started && links.some((l) => l.id === started.id && l.status === 'linked');

  const start = () =>
    action.run(async () => {
      const link = await api.startTelegramLink();
      setStarted(link);
      void onChanged();
      // open the chat straight away; the button below is there if the browser held the window back
      if (link.openUrl) window.open(link.openUrl, '_blank', 'noopener');
    });

  return (
    <Card title="Telegram">
      {!configured ? (
        <Notice tone="warn" title="Telegram is not turned on yet">
          Whoever runs this server adds a bot token from @BotFather (TELEGRAM_BOT_TOKEN in .env.example) to turn it on.
        </Notice>
      ) : (
        <div className="form">
          <p className="muted">
            Message Ducat from Telegram{username ? (
              <>
                {' '}
                as <strong>@{username}</strong>
              </>
            ) : null}
            . Connecting opens the chat with your link code in it; press Start there.
          </p>
          <FormError message={action.error} />
          <div>
            <Button variant="primary" icon="message" busy={action.busy} onClick={() => void start()}>
              Connect Telegram
            </Button>
          </div>
        </div>
      )}
      {started && !justLinked && (
        <div className="link-code">
          {started.openUrl ? (
            <p className="link-code-line">
              <a className="link" href={started.openUrl} target="_blank" rel="noreferrer noopener">
                Open Telegram <Icon name="external" size={12} />
              </a>{' '}
              and press Start.
            </p>
          ) : null}
          <p className="muted small">
            Or send <code className="link-code-value">/start {started.linkCode}</code>
            {username ? (
              <>
                {' '}
                to <strong>@{username}</strong>
              </>
            ) : null}
            . This page updates when the chat is linked.
          </p>
          <div className="link-code-actions">
            <CopyButton text={`/start ${started.linkCode}`} label="Copy message" />
          </div>
        </div>
      )}
      {justLinked && (
        <Notice tone="pos" icon="check" title="Telegram linked">
          Ducat will answer in that chat from now on.
        </Notice>
      )}
    </Card>
  );
}

function LinkCard({ link, onChanged, onRemoved }: { link: MessagingLink; onChanged: () => void; onRemoved: () => void }) {
  const { api, company } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const s = link.settings;
  const quietOn = s.quietStart !== undefined && s.quietEnd !== undefined && s.quietStart !== s.quietEnd;
  const [quiet, setQuiet] = useState(quietOn);
  const [quietStart, setQuietStart] = useState(quietOn ? s.quietStart! : 22);
  const [quietEnd, setQuietEnd] = useState(quietOn ? s.quietEnd! : 7);
  const [replyLength, setReplyLength] = useState(s.replyLength ?? 'standard');
  const [recap, setRecap] = useState(s.recap ?? 'off');
  const [insights, setInsights] = useState(!!s.insights);
  const [removed, setRemoved] = useState<string[]>([]);
  const action = useAction();
  const [pausing, setPausing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const quietChanged = quiet !== quietOn || (quiet && (quietStart !== s.quietStart || quietEnd !== s.quietEnd || s.timeZone !== zone));
  const patch = {
    ...(replyLength !== (s.replyLength ?? 'standard') ? { replyLength } : {}),
    ...(recap !== (s.recap ?? 'off') ? { recap } : {}),
    ...(insights !== !!s.insights ? { insights } : {}),
    ...(removed.length ? { watches: s.watches?.filter((w) => !removed.includes(w.merchant)) } : {}),
    // Equal start and end means no quiet hours.
    ...(quietChanged ? { quietStart: quiet ? quietStart : 0, quietEnd: quiet ? quietEnd : 0 } : {}),
  };
  const changed = Object.keys(patch).length > 0;
  const [saved, setSaved] = useState(false);

  const save = () =>
    action.run(async () => {
      // A text may have changed a subscription since the page opened.
      await api.updateLink(link.id, { ...patch, timeZone: zone });
      setRemoved([]);
      setSaved(true);
      onChanged();
    });
  const saveSoon = useAutoSave(action.busy, changed, save);

  const togglePause = async (paused: boolean) => {
    setPausing(true);
    try {
      await api.updateLink(link.id, { paused });
      onChanged();
    } catch (err) {
      toast({
        tone: 'error',
        title: 'Could not change that',
        body: errorMessage(err),
      });
    } finally {
      setPausing(false);
    }
  };

  const unlink = async () => {
    const pending = link.status === 'pending';
    const ok = await confirm({
      title: pending ? 'Cancel this link code?' : `Unlink ${link.handle ?? (link.provider === 'telegram' ? 'this chat' : 'this phone')}?`,
      body: pending
        ? 'The code stops working.'
        : link.provider === 'telegram'
          ? 'Ducat stops messaging this Telegram chat and no longer answers messages from it.'
          : 'Ducat stops texting this phone and no longer answers messages from it.',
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
      toast({
        tone: 'error',
        title: 'Could not unlink',
        body: errorMessage(err),
      });
      setRemoving(false);
    }
  };

  const pending = link.status === 'pending';
  const onTelegram = link.provider === 'telegram';

  return (
    <Card className={cx(removing && 'is-busy')}>
      <div className="connection-head link-head">
        <span className="provider-icon">{onTelegram ? <TelegramMark size={18} /> : <Icon name="phone" size={18} />}</span>
        <div className="connection-head-text">
          <p className="connection-name">
            {link.handle ?? (pending ? `Code ${link.linkCode}` : onTelegram ? 'Telegram chat' : 'Linked phone')}
            <Badge tone={pending ? 'warn' : s.paused ? 'neutral' : 'pos'}>{pending ? 'Waiting for a message' : s.paused ? 'Paused' : 'Linked'}</Badge>
          </p>
          <p className="muted small">
            {onTelegram ? 'Telegram · ' : 'iMessage · '}
            {pending
              ? onTelegram
                ? `Send /start ${link.linkCode} to the bot to finish linking.`
                : `Send ${link.linkCode} from the phone to finish linking.`
              : `Linked ${dateTime(link.linkedAt)}`}
          </p>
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
          onSubmit={(e) => e.preventDefault()}
          // every choice here is a select or a switch: each saves as it is made
          onChange={saveSoon}
        >
          {!onTelegram && (
            <>
              <div className="link-setting">
                <label className="quiet-range">
                  Reply length
                  <Select value={replyLength} onChange={(e) => setReplyLength(e.target.value as typeof replyLength)}>
                    <option value="brief">Brief</option>
                    <option value="standard">Normal</option>
                    <option value="detailed">Detailed</option>
                  </Select>
                </label>
                <label className="quiet-range">
                  Recaps
                  <Select value={recap} onChange={(e) => setRecap(e.target.value as typeof recap)}>
                    <option value="off">Off</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Fridays</option>
                  </Select>
                </label>
                {recap !== 'off' && <span className="muted small">After 9 am ({zone.split('/').pop()?.replace(/_/g, ' ')} time)</span>}
              </div>
              <div className="link-setting">
                <label className="toggle-label">
                  <Switch
                    checked={insights}
                    onChange={(on) => {
                      setInsights(on);
                      saveSoon();
                    }}
                    label="Spending insights"
                  />
                  <span>Spending insights</span>
                </label>
                <span className="muted small">Flag possible duplicate charges and unusual increases in spending.</span>
              </div>
              <div>
                <p>Spending alerts</p>
                <p className="muted small">Text Ducat “Ping me if AWS hits $5k this month” to add an alert.</p>
                {s.watches?.map((w) => (
                  <div key={w.merchant} className="link-setting">
                    <span>{w.merchant} · <Money value={w.amount} currency={company.baseCurrency} /> {w.month ?? 'monthly'}</span>
                    <Button type="button" size="sm" variant="ghost" disabled={removed.includes(w.merchant)} onClick={() => {
                      setRemoved((old) => (old.includes(w.merchant) ? old : [...old, w.merchant]));
                      saveSoon();
                    }}>
                      {removed.includes(w.merchant) ? 'Removing…' : 'Remove'}
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="link-setting">
            <label className="toggle-label">
              <Switch
                checked={quiet}
                onChange={(on) => {
                  setQuiet(on);
                  saveSoon();
                }}
                label="Quiet hours"
              />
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
          <div className="link-settings-foot">
            <SaveStatus action={action} saved={saved && !changed} />
          </div>
        </form>
      )}
    </Card>
  );
}
