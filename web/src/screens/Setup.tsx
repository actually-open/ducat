import { type ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import type { Company, MessagingLink } from '@florin/shared';
import painting from '../assets/landing/landscape-5.jpg';
import { client } from '../lib/api';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { formatPhone, toE164 } from '../lib/phone';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Icon, Mark } from '../ui/Icon';
import { Badge, Button, CopyButton, cx, Field, FormError, Input, Notice, Spinner } from '../ui/primitives';
import { ConnectionsSection, POLICIES } from './Settings';

/**
 * Setting up a new company: its name, then (once it exists) its banks, how much Ducat may post by itself, and
 * the phone that texts it. Every step after the name can be skipped and is found again under Settings.
 */

const STEPS = [
  { key: 'company', label: 'Company' },
  { key: 'banks', label: 'Banks' },
  { key: 'review', label: 'Review' },
  { key: 'texts', label: 'Texts' },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

/** companyId: once the company exists every step is a link, so people can go back and change an answer. */
function Steps({ current, companyId }: { current: StepKey; companyId?: string }) {
  const at = STEPS.findIndex((s) => s.key === current);
  return (
    <ol className="setup-steps" aria-label="Setup steps">
      {STEPS.map((step, i) => {
        const body = (
          <>
            <span className="setup-step-dot">{i < at ? <Icon name="check" size={13} /> : i + 1}</span>
            <span className="setup-step-label">{step.label}</span>
          </>
        );
        return (
          <li key={step.key} className={cx('setup-step-item', i < at && 'is-done', i === at && 'is-current')} aria-current={i === at ? 'step' : undefined}>
            {companyId && i !== at ? (
              <Link className="setup-step-link" to={`/setup/${companyId}/${step.key}`}>
                {body}
              </Link>
            ) : (
              <span className="setup-step-link">{body}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function SetupLayout({ step, companyId, children }: { step: StepKey; companyId?: string; children: ReactNode }) {
  const { signOut } = useSession();
  return (
    <div className="setup">
      <header className="setup-top">
        {/* as wide as the step below, so the mark and Sign out sit on its edges */}
        <div className="setup-top-row">
          <Mark size={30} />
          <Steps current={step} companyId={companyId} />
          <button type="button" className="link setup-out" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="setup-main">{children}</main>
    </div>
  );
}

/** Step one: the company's name, beside one of the brand's paintings. */
function NameStep({
  companyId,
  initial = '',
  initialWebsite = '',
  onSubmit,
}: {
  companyId?: string;
  initial?: string;
  initialWebsite?: string;
  onSubmit: (name: string, website: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [website, setWebsite] = useState(initialWebsite.replace(/^https:\/\//, ''));
  const action = useAction();
  return (
    <SetupLayout step="company" companyId={companyId}>
      <div className="setup-hero">
        <form
          className="setup-hero-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim() && !action.busy) void action.run(() => onSubmit(name.trim(), website.trim()));
          }}
        >
          <h1 className="setup-title">Name your company</h1>
          <Field label="Company name">
            <Input autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme, Inc." />
          </Field>
          <Field label="Website" hint="Optional. Ducat uses its icon as your company’s logo.">
            <Input maxLength={300} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="acme.com" inputMode="url" autoCapitalize="none" spellCheck={false} />
          </Field>
          <FormError message={action.error} />
          <Button variant="primary" type="submit" className="btn-block" disabled={!name.trim() || action.busy} busy={action.busy}>
            Continue
          </Button>
        </form>
        <div className="setup-hero-art" aria-hidden="true">
          <img src={painting} alt="" />
        </div>
      </div>
    </SetupLayout>
  );
}

/** Step one for someone signed in who has no company yet: the name creates it. */
export function CreateFirstCompany() {
  useDocumentTitle('Set up a company');
  const { refresh } = useSession();
  const navigate = useNavigate();
  return (
    <NameStep
      onSubmit={async (name, website) => {
        const company = await client.createCompany(name, website || undefined);
        // leave this page first: once the session knows about the company, '/' sends people to its home page
        navigate(`/setup/${company.id}/banks`);
        void refresh();
      }}
    />
  );
}

function StepPage({
  step,
  title,
  lede,
  children,
  skip,
  next,
  nextLabel = 'Continue',
  nextDisabled,
  topActions,
  hideActions,
  busy,
  narrow,
}: {
  step: StepKey;
  title: string;
  lede?: string;
  children: ReactNode;
  /** Go on without doing this step. */
  skip?: () => void;
  next: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  /** Repeat Skip and the way on beside the title, for a page long enough to scroll. */
  topActions?: boolean;
  /** Leave out the row at the foot of the page, when the step shows its own way on. */
  hideActions?: boolean;
  busy?: boolean;
  narrow?: boolean;
}) {
  const companyId = useCompany().company.id;
  return (
    <SetupLayout step={step} companyId={companyId}>
      <div className={cx('setup-step', narrow && 'is-narrow')}>
        <div className="setup-head">
          <h1 className="setup-title">{title}</h1>
          {topActions && (
            <div className="setup-head-actions">
              {skip && (
                <button type="button" className="link setup-skip" onClick={skip} disabled={busy}>
                  Skip
                </button>
              )}
              <Button variant="primary" onClick={next} busy={busy} disabled={nextDisabled}>
                {nextLabel}
              </Button>
            </div>
          )}
        </div>
        {lede && <p className="setup-lede">{lede}</p>}
        <div className="setup-body">{children}</div>
        {!hideActions && (
          <div className="setup-actions">
            {skip && (
              <button type="button" className="link setup-skip" onClick={skip} disabled={busy}>
                Skip
              </button>
            )}
            <Button variant="primary" onClick={next} busy={busy} disabled={nextDisabled}>
              {nextLabel}
            </Button>
          </div>
        )}
      </div>
    </SetupLayout>
  );
}

type DemoMessage = {
  id: string;
  from: 'me' | 'ducat';
  text: string;
  /** a Tapback the other side leaves on this message */
  tapback?: 'heart' | 'like';
};

const DEMO: DemoMessage[] = [
  { id: 'q1', from: 'me', text: 'Hey, how much did we make today?' },
  { id: 'a1', from: 'ducat', text: '$4,280 came in today from 12 payments. That is about 20% above a usual day.', tapback: 'heart' },
  { id: 'q2', from: 'me', text: 'What were some unexpected expenses, any way we can extend runway?' },
  { id: 'a2', from: 'ducat', text: 'Two stood out: AWS ran $1,900 over last month, and a $600 renewal for a tool nobody has opened since March. Trimming both adds about three weeks of runway.' },
  { id: 'ask', from: 'ducat', text: 'One more thing: $1,240 went to Gusto this morning. Book it as Payroll?' },
  { id: 'yes', from: 'me', text: 'Approve', tapback: 'like' },
  { id: 'done', from: 'ducat', text: 'Done. It is in the books under Payroll.' },
];

/**
 * How the conversation plays: how many messages show, how many Tapbacks have landed, whether Ducat is
 * typing, and for how long. It loops. iMessage has no buttons, so approving is a reply, as it is for real.
 */
const DEMO_FRAMES: { shown: number; tapbacks?: number; typing?: boolean; fading?: boolean; wait: number }[] = [
  { shown: 0, wait: 500 },
  { shown: 1, wait: 800 },
  { shown: 1, typing: true, wait: 1400 },
  { shown: 2, wait: 1100 },
  { shown: 2, tapbacks: 1, wait: 1300 },
  { shown: 3, tapbacks: 1, wait: 800 },
  { shown: 3, tapbacks: 1, typing: true, wait: 1900 },
  { shown: 4, tapbacks: 1, wait: 2600 },
  { shown: 4, tapbacks: 1, typing: true, wait: 1200 },
  { shown: 5, tapbacks: 1, wait: 2200 },
  { shown: 6, tapbacks: 1, wait: 800 },
  { shown: 6, tapbacks: 2, wait: 700 },
  { shown: 6, tapbacks: 2, typing: true, wait: 1000 },
  { shown: 7, tapbacks: 2, wait: 6000 },
  { shown: 7, tapbacks: 2, fading: true, wait: 450 },
];

/**
 * A Tapback: the round thought bubble iMessage hangs on the corner of a message, with two smaller bubbles
 * trailing from it. The page-coloured shapes are drawn first, a little larger, so the bubble reads as outlined.
 * The heart is the glossy pink one; the thumbs-up is the emoji, which an Apple device draws in Apple's artwork.
 */
function Tapback({ kind }: { kind: NonNullable<DemoMessage['tapback']> }) {
  return (
    <span className="msg-tapback">
      <svg width="38" height="44" viewBox="0 0 38 44" aria-hidden="true">
        <defs>
          <linearGradient id="tapback-heart" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffc4e6" />
            <stop offset="0.55" stopColor="#ff8cc6" />
            <stop offset="1" stopColor="#ff5fae" />
          </linearGradient>
          <radialGradient id="tapback-shine" cx="0.32" cy="0.25" r="0.5">
            <stop offset="0" stopColor="#fff" stopOpacity="0.75" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g className="msg-tapback-edge">
          <circle cx="17" cy="17" r="17" />
          <circle cx="26.3" cy="32" r="6.3" />
          <circle cx="32.3" cy="39.2" r="3.8" />
        </g>
        <g className="msg-tapback-fill">
          <circle cx="17" cy="17" r="15" />
          <circle cx="26.3" cy="32" r="4.5" />
          <circle cx="32.3" cy="39.2" r="2.1" />
        </g>
        {kind === 'heart' && (
          <g transform="translate(8.1 8.6) scale(0.74)" strokeWidth="1.6" strokeLinejoin="round">
            <path id="tapback-heart-shape" fill="url(#tapback-heart)" stroke="url(#tapback-heart)" d="M12 20.3C5.6 15.9 2.6 12.6 2.6 8.9c0-2.9 2.3-5.1 5.1-5.1 1.7 0 3.3.9 4.3 2.4 1-1.5 2.6-2.4 4.3-2.4 2.8 0 5.1 2.2 5.1 5.1 0 3.7-3 7-9.4 11.4z" />
            <path fill="url(#tapback-shine)" d="M12 20.3C5.6 15.9 2.6 12.6 2.6 8.9c0-2.9 2.3-5.1 5.1-5.1 1.7 0 3.3.9 4.3 2.4 1-1.5 2.6-2.4 4.3-2.4 2.8 0 5.1 2.2 5.1 5.1 0 3.7-3 7-9.4 11.4z" />
          </g>
        )}
      </svg>
      {kind === 'like' && <span className="msg-tapback-glyph">{'\u{1F44D}'}</span>}
    </span>
  );
}

/** A sample conversation with Ducat in the style of iMessage, played out beside the phone number. */
function MessageDemo() {
  // people who ask for less motion get the whole conversation at once
  const still = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)[0];
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (still) return;
    const timer = setTimeout(() => setAt((i) => (i + 1) % DEMO_FRAMES.length), DEMO_FRAMES[at]!.wait);
    return () => clearTimeout(timer);
  }, [at, still]);
  const frame: (typeof DEMO_FRAMES)[number] = still ? { shown: DEMO.length, tapbacks: 2, wait: 0 } : DEMO_FRAMES[at]!;
  const visible = DEMO.slice(0, frame.shown);
  const reacted = DEMO.filter((m) => m.tapback).slice(0, frame.tapbacks ?? 0);

  return (
    <div className="msg-demo" role="img" aria-label={`A sample conversation. You: ${DEMO[0]!.text} Ducat: ${DEMO[1]!.text}`}>
      <div className="msg-phone">
        <div className="msg-screen">
        <span className="msg-island" />
        <div className="msg-status">
          <span>9:41</span>
          <svg width="46" height="11" viewBox="0 0 46 11" fill="currentColor">
            <rect x="0" y="7" width="3" height="4" rx="1" />
            <rect x="4.5" y="5" width="3" height="6" rx="1" />
            <rect x="9" y="2.5" width="3" height="8.5" rx="1" />
            <rect x="13.5" y="0" width="3" height="11" rx="1" />
            <rect x="23.5" y="0.5" width="19" height="10" rx="3" fill="none" stroke="currentColor" opacity="0.45" />
            <rect x="25" y="2" width="16" height="7" rx="1.6" />
            <rect x="43.6" y="3.6" width="1.6" height="3.8" rx="0.8" opacity="0.45" />
          </svg>
        </div>
        <div className="msg-demo-head">
          <svg className="msg-demo-back" width="12" height="20" viewBox="0 0 12 20" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 2L2 10l8 8" />
          </svg>
          <span className="msg-demo-avatar">
            <Mark size={22} />
          </span>
          <span className="msg-demo-name">Ducat</span>
        </div>
        <div className={cx('msg-demo-thread', frame.fading && 'is-fading')}>
          {visible.map((m, i) => {
            // only the last bubble of a run from one side has a tail
            const next = visible[i + 1]?.from ?? (frame.typing ? 'ducat' : null);
            return (
              <div key={m.id} className={cx('msg-row', m.from === 'me' ? 'is-me' : 'is-ducat', m.tapback && 'takes-tapback')}>
                <p className={cx('msg-bubble', next !== m.from && 'has-tail')}>
                  {m.text}
                  {m.tapback && reacted.includes(m) && <Tapback kind={m.tapback} />}
                </p>
              </div>
            );
          })}
          {frame.typing && (
            <div className="msg-row is-ducat">
              <p className="msg-bubble has-tail msg-typing">
                <span />
                <span />
                <span />
              </p>
            </div>
          )}
        </div>
        <div className="msg-demo-compose">
          <span className="msg-demo-plus">+</span>
          <span className="msg-demo-field">iMessage</span>
        </div>
        <span className="msg-home" />
        </div>
      </div>
    </div>
  );
}

/**
 * The last step: get the number to text, send it the code, and Ducat says hello back. The code is what ties
 * the phone to this company, so nobody can link a number that is not theirs.
 */
function TextDucat({ onFinish, onLinked }: { onFinish: () => void; onLinked: (linked: boolean) => void }) {
  const { api } = useCompany();
  const query = useQuery(() => api.messaging(), [api]);
  const [handle, setHandle] = useState('');
  const [started, setStarted] = useState<(MessagingLink & { textTo: string | null }) | null>(null);
  const action = useAction();

  // "Change number" starts over, but the phone that is linked stays linked until another one takes its place
  const [replacing, setReplacing] = useState<string | null>(null);
  const links = query.data?.links ?? [];
  const linked = links.find((l) => l.status === 'linked' && l.id !== replacing);
  const replaced = links.find((l) => l.id === replacing && l.status === 'linked');
  const waiting = !!started && !linked && links.some((l) => l.id === started.id && l.status === 'pending');

  // once the phone is linked the way on is under the check, so the page drops its own
  const isLinked = !!linked;
  useEffect(() => onLinked(isLinked), [isLinked, onLinked]);

  // while the code is waiting to be texted, look for the phone to appear
  const reload = query.reload;

  // the new phone is in: let the old one go
  const newId = linked?.id;
  useEffect(() => {
    if (!replacing || !newId) return;
    const old = replacing;
    setReplacing(null);
    // the same phone linking again has already replaced it on the server, which is fine
    if (replaced) void api.revokeLink(old).then(reload, reload);
  }, [replacing, newId, replaced, api, reload]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  // a line of Ducat's own has one number for everybody; a shared line gives each phone its own, so it asks whose
  const ownLine = !!query.data?.lineNumber;
  const number = toE164(handle);
  const ready = ownLine || !!number;
  const start = () =>
    action.run(async () => {
      setStarted(await api.startLink(ownLine ? undefined : (number ?? undefined)));
      await reload();
    });

  const keep = replaced && (
    <button type="button" className="link" onClick={() => setReplacing(null)}>
      Keep {replaced.handle ? formatPhone(replaced.handle) : 'the linked phone'}
    </button>
  );

  if (linked) {
    return (
      <div className="text-linked">
        <span className="text-linked-check">
          <Icon name="check" size={40} />
        </span>
        <p className="text-linked-title">Ducat said hello</p>
        <p className="muted">{linked.handle ? formatPhone(linked.handle) : 'Your phone'} is linked.</p>
        <Button variant="primary" className="text-linked-finish" onClick={onFinish}>
          Finish
        </Button>
        <button
          type="button"
          className="link text-linked-change"
          onClick={() => {
            setReplacing(linked.id);
            setStarted(null);
            setHandle('');
          }}
        >
          Change number
        </button>
      </div>
    );
  }

  if (started) {
    return (
      <div className="text-ducat-panel">
        {started.textTo ? (
          <div className="text-ducat">
            <p className="link-code-line">
              Text <code className="link-code-value">{started.linkCode}</code> to <strong className="nowrap">{formatPhone(started.textTo)}</strong>
            </p>
            <div className="link-code-actions">
              <a className="btn btn-primary btn-sm" href={`sms:${started.textTo}&body=${encodeURIComponent(started.linkCode)}`}>
                <Icon name="message" size={14} />
                <span>Open Messages</span>
              </a>
              <CopyButton text={started.linkCode} label="Copy code" />
              <CopyButton text={started.textTo} label="Copy number" />
            </div>
            <p className="text-ducat-wait muted small">
              <Spinner size={14} /> Waiting for your text
            </p>
          </div>
        ) : (
          <Notice tone="warn" title="There is no number for that phone yet">
            Check the number and try again.
          </Notice>
        )}
        <p className="text-ducat-again">
          <button type="button" className="link" onClick={() => setStarted(null)}>
            Use a different number
          </button>
          {keep}
        </p>
      </div>
    );
  }

  return (
    <div className="text-ducat-panel">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void start();
        }}
      >
        {!ownLine && (
          <Field label="Your phone number">
            <Input type="tel" inputMode="tel" autoComplete="tel" autoFocus value={handle} onChange={(e) => setHandle(formatPhone(e.target.value))} placeholder="(415) 555-0134" maxLength={24} />
          </Field>
        )}
        <FormError message={action.error} />
        <div>
          <Button variant="primary" type="submit" icon="phone" busy={action.busy} disabled={!ready || query.loading}>
            Get the number to text
          </Button>
        </div>
        {keep && <p className="text-ducat-again">{keep}</p>}
      </form>
    </div>
  );
}

/** Steps two to four, for a company that exists: /setup/:companyId/:step. */
export function Setup() {
  const { step } = useParams();
  const { api, company, setCompany, path, isOwner, versions } = useCompany();
  const { refresh } = useSession();
  const navigate = useNavigate();
  // Continue on the banks step waits for a first connection; Skip goes on without one
  const connections = useQuery(() => api.connections(), [api, versions.connections]);
  const connected = (connections.data?.connections ?? []).some((c) => c.status !== 'disconnected');
  const [policy, setPolicy] = useState<Company['postingPolicy']>(company.postingPolicy);
  const [phoneLinked, setPhoneLinked] = useState(false);
  const action = useAction();
  const go = (to: StepKey) => navigate(`/setup/${company.id}/${to}`);
  const titles: Record<string, string> = {
    banks: 'Connect your banks',
    review: 'Who approves transactions?',
    texts: 'Text Ducat',
  };
  useDocumentTitle(titles[step ?? ''] ?? 'Set up a company');

  // back at the first step the company already exists, so its name is changed, not created
  if (step === 'company') {
    return (
      <NameStep
        companyId={company.id}
        initial={company.name}
        initialWebsite={company.website ?? ''}
        onSubmit={async (name, website) => {
          const was = (company.website ?? '').replace(/^https:\/\//, '');
          if (name !== company.name || website !== was) {
            setCompany(await api.update({ ...(name !== company.name ? { name } : {}), ...(website !== was ? { website: website || null } : {}) }));
            void refresh();
          }
          go('banks');
        }}
      />
    );
  }

  if (step === 'banks') {
    return (
      <StepPage
        step="banks"
        title="Connect your banks"
        topActions
        skip={() => go('review')}
        next={() => go('review')}
        nextDisabled={!connected}
      >
        <ConnectionsSection setup />
      </StepPage>
    );
  }

  if (step === 'review') {
    // saved as soon as it is chosen, so the choice is still there after a refresh or a click on another step
    const choose = (key: Company['postingPolicy']) => {
      setPolicy(key);
      action.setError(null);
      api.update({ postingPolicy: key }).then(setCompany, (err: unknown) => action.setError(err instanceof Error ? err.message : 'That could not be saved. Try again.'));
    };
    const save = () =>
      action.run(async () => {
        if (policy !== company.postingPolicy) setCompany(await api.update({ postingPolicy: policy }));
        go('texts');
      });
    return (
      <StepPage
        step="review"
        narrow
        title="Who approves transactions?"
        lede="Ducat suggests a category for every transaction. Choose what happens next."
        skip={() => go('texts')}
        next={() => void save()}
        busy={action.busy}
      >
        <fieldset className="settings-fieldset" disabled={!isOwner}>
          <div className="choice-list" role="radiogroup" aria-label="Who approves transactions">
            {POLICIES.map((p) => (
              <label key={p.key} className={cx('choice', policy === p.key && 'is-selected')}>
                <input type="radio" name="policy" value={p.key} checked={policy === p.key} onChange={() => choose(p.key)} />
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
        </fieldset>
        <FormError message={action.error} />
      </StepPage>
    );
  }

  if (step === 'texts') {
    return (
      <StepPage
        step="texts"
        title="Text Ducat"
        next={() => navigate(path())}
        nextLabel="Finish"
        hideActions={phoneLinked}
      >
        {/* the phone number on the left, what texting Ducat is like on the right */}
        <div className="setup-hero text-hero">
          <div className="setup-hero-form">
            {company.features.messaging ? <TextDucat onFinish={() => navigate(path())} onLinked={setPhoneLinked} /> : <p className="muted">Texting is not switched on for this workspace yet. When it is, link a phone under Settings, iMessage.</p>}
          </div>
          <MessageDemo />
        </div>
      </StepPage>
    );
  }

  return <Navigate to={`/setup/${company.id}/banks`} replace />;
}
