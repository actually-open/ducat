import { type ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import type { AuthProviderId, CompanySummary, Scope } from '@florin/shared';
import florence from '../assets/florence.jpg';
import { client } from '../lib/api';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { safeNext, useSession } from '../state/session';
import { Icon, Mark, Wordmark } from '../ui/Icon';
import { Button, ErrorState, Field, FormError, Input, Notice, Select, Spinner } from '../ui/primitives';

/**
 * The pages before and around sign-in. With `art` (signing in and creating an account) the page follows the
 * brand guidelines' "Applications 01": what Ducat is on the left, and the form as a card over one of the
 * brand's paintings of Italy, which the guidelines keep for backdrops behind product UI. On a narrow screen
 * the painting fills the page and only the card remains.
 */
function AuthLayout({ children, wide = false, art = false }: { children: ReactNode; wide?: boolean; art?: boolean }) {
  if (art) {
    return (
      <div className="auth auth-art">
        <div className="auth-pitch">
          <Wordmark size={30} />
          <div className="auth-pitch-body">
            <p className="auth-overline">Modern accounting</p>
            <p className="auth-headline">Accounts in order.</p>
            <p className="auth-lede">
              A real double-entry ledger with your banks connected and Claude doing the first pass on every transaction. You decide what goes
              in the books.
            </p>
          </div>
          <p className="auth-pitch-foot">On the web, on your phone, in Claude and over iMessage.</p>
        </div>
        <div className="auth-backdrop">
          <img src={florence} alt="" />
          <div className="auth-card">
            <div className="auth-card-mark">
              <Mark size={34} />
            </div>
            {children}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="auth">
      <div className="auth-brand">
        <Mark size={34} />
      </div>
      <div className="auth-card" style={wide ? { maxWidth: 460 } : undefined}>
        {children}
      </div>
    </div>
  );
}

export function FullscreenSpinner() {
  return (
    <div className="fullscreen-state">
      <Spinner size={22} />
    </div>
  );
}

/** Sends a signed-in person on to `next`, or to their first company. */
function useAfterAuth() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  return { next, query: params.get('next') ? `?next=${encodeURIComponent(next)}` : '' };
}

const PROVIDER_NAMES: Record<AuthProviderId, string> = { google: 'Google', apple: 'Apple' };
const PROVIDER_KEYS: Record<AuthProviderId, string> = {
  google: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET',
  apple: 'APPLE_CLIENT_ID, APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY',
};

function ProviderMark({ id }: { id: AuthProviderId }) {
  if (id === 'apple') {
    return (
      <svg className="provider-mark" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
      </svg>
    );
  }
  return (
    <svg className="provider-mark" width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </svg>
  );
}

/** Why a sign-in with Google or Apple came back without signing anyone in. */
function socialProblem(code: string, provider: string | null): { tone: 'neutral' | 'neg' | 'warn'; title: string; body: string } {
  const name = provider === 'google' || provider === 'apple' ? PROVIDER_NAMES[provider] : 'That provider';
  switch (code) {
    case 'cancelled':
      return { tone: 'neutral', title: `Sign-in with ${name} was cancelled`, body: 'Nothing changed. Try again, or use your email.' };
    case 'email_exists':
      return {
        tone: 'warn',
        title: 'There is already an account for that email',
        body: `${name} has not confirmed that the address is yours, so it was not joined to the account. Sign in with your email and password.`,
      };
    case 'no_email':
      return {
        tone: 'warn',
        title: `${name} did not share an email address`,
        body: 'Ducat needs one to create your account. Try again and share your email, or sign up with your email below.',
      };
    case 'expired':
      return { tone: 'warn', title: 'That sign-in ran out of time', body: 'It has to finish within ten minutes, in the browser it began in. Try again.' };
    case 'not_configured':
      return { tone: 'warn', title: `${name} sign-in is not set up`, body: 'This server has not been given the keys for it. Use your email instead.' };
    default:
      return { tone: 'neg', title: `${name} could not sign you in`, body: 'Try again in a moment, or use your email.' };
  }
}

/**
 * "Continue with Google / Apple", then a rule with "or" under it. Renders nothing when the server offers no
 * provider. A provider the server lists but has no keys for (it only does that outside production) explains
 * how to set it up instead of leaving the page.
 */
function SocialSignIn({ next }: { next: string }) {
  const providers = useQuery(() => client.authProviders(), []);
  const [leaving, setLeaving] = useState<AuthProviderId | null>(null);
  const [setup, setSetup] = useState<AuthProviderId | null>(null);

  // while the list loads, hold the space of the two buttons so the form below does not jump
  const list = providers.data ?? (providers.loading ? null : []);
  if (list && list.length === 0) return null;

  return (
    <div className="social">
      {list
        ? list.map((p) =>
            p.enabled ? (
              <a
                key={p.id}
                className={`btn btn-secondary btn-block btn-provider${leaving === p.id ? ' is-busy' : ''}`}
                href={client.authStartUrl(p.id, { next: next === '/' ? undefined : next })}
                onClick={() => setLeaving(p.id)}
                aria-disabled={leaving !== null}
              >
                {leaving === p.id ? <Spinner size={16} /> : <ProviderMark id={p.id} />}
                <span>Continue with {p.name}</span>
              </a>
            ) : (
              <button key={p.id} type="button" className="btn btn-secondary btn-block btn-provider" onClick={() => setSetup(p.id)}>
                <ProviderMark id={p.id} />
                <span>Continue with {p.name}</span>
              </button>
            ),
          )
        : [0, 1].map((i) => <div key={i} className="btn btn-block btn-provider-placeholder" aria-hidden="true" />)}
      {setup && (
        <Notice tone="warn" title={`${PROVIDER_NAMES[setup]} sign-in is not set up yet`}>
          Add {PROVIDER_KEYS[setup]} to <code>.env</code> and restart the server. The README says where to get them.
        </Notice>
      )}
      <div className="or-rule" role="separator">
        <span>or</span>
      </div>
    </div>
  );
}

export function Login() {
  useDocumentTitle('Sign in');
  const { session, setSession } = useSession();
  const { next, query } = useAfterAuth();
  const [params, setParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();

  // a sign-in with Google or Apple that did not finish comes back here saying why; read it once, then tidy the address
  const [problem] = useState(() => {
    const code = params.get('error');
    return code ? socialProblem(code, params.get('provider')) : null;
  });
  useEffect(() => {
    if (!params.has('error') && !params.has('provider')) return;
    const rest = new URLSearchParams(params);
    rest.delete('error');
    rest.delete('provider');
    setParams(rest, { replace: true });
  }, [params, setParams]);

  if (session) return <Navigate to={next} replace />;

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Sign in</h1>
      {problem && !action.error && (
        <Notice tone={problem.tone} title={problem.title}>
          {problem.body}
        </Notice>
      )}
      <SocialSignIn next={next} />
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => setSession(await client.logIn(email.trim(), password)));
        }}
      >
        <Field label="Email">
          <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        </Field>
        <Field label="Password">
          <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <FormError message={action.error} />
        <Button variant="primary" type="submit" busy={action.busy} className="btn-block">
          Sign in with email
        </Button>
      </form>
      <p className="auth-switch">
        New to Ducat? <Link to={`/signup${query}`}>Create an account</Link>
      </p>
    </AuthLayout>
  );
}

export function Signup() {
  useDocumentTitle('Create an account');
  const { session, setSession } = useSession();
  const { next, query } = useAfterAuth();
  // first the choice (Google, Apple, or an email address); the rest is asked only of people who chose email
  const [step, setStep] = useState<'choose' | 'details'>('choose');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const action = useAction();

  if (session) return <Navigate to={next} replace />;

  const short = password.length > 0 && password.length < 10;

  if (step === 'choose') {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Create your account</h1>
        <SocialSignIn next={next} />
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim()) setStep('details');
          }}
        >
          <Field label="Work email">
            <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
          </Field>
          <Button variant="primary" type="submit" className="btn-block">
            Continue with email
          </Button>
        </form>
        <p className="auth-switch">
          Already have an account? <Link to={`/login${query}`}>Sign in</Link>
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Create your account</h1>
      <p className="auth-subtitle">
        Signing up as {email.trim()}.{' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            action.setError(null);
            setStep('choose');
          }}
        >
          Change
        </button>
      </p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (password.length < 10) return;
          void action.run(async () =>
            setSession(await client.signUp({ name: name.trim(), email: email.trim(), password, companyName: companyName.trim() || undefined })),
          );
        }}
      >
        {/* kept in the form, out of sight, so a password manager saves the email with the new password */}
        <input type="email" autoComplete="username" value={email.trim()} readOnly hidden />
        <Field label="Your name">
          <Input autoComplete="name" required autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Password" hint="At least 10 characters." error={short ? `${10 - password.length} more characters to go.` : null}>
          <Input type="password" autoComplete="new-password" required minLength={10} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Company name" hint="The business these books are for. You can add more later.">
          <Input autoComplete="organization" required maxLength={120} value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme, Inc." />
        </Field>
        <FormError message={action.error} />
        <Button variant="primary" type="submit" busy={action.busy} className="btn-block" disabled={short}>
          Create account
        </Button>
      </form>
      <p className="auth-switch">
        Already have an account? <Link to={`/login${query}`}>Sign in</Link>
      </p>
    </AuthLayout>
  );
}

/** '/' : on to the first company, or to creating one. */
export function Landing() {
  const { session } = useSession();
  const first = session?.companies[0];
  if (first) return <Navigate to={`/c/${first.id}`} replace />;
  return <CreateFirstCompany />;
}

function CreateFirstCompany() {
  useDocumentTitle('Create a company');
  const { refresh, signOut, session } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const action = useAction();
  const [mode, setMode] = useState<'demo' | 'empty' | null>(null);

  const create = (demo: boolean) => {
    setMode(demo ? 'demo' : 'empty');
    void action.run(async () => {
      const company = await client.createCompany(name.trim() || (demo ? 'Sample company' : ''), demo);
      await refresh();
      navigate(demo ? `/c/${company.id}` : `/c/${company.id}/settings/connections`);
    });
  };

  return (
    <AuthLayout wide>
      <h1 className="auth-title">Set up a company</h1>
      <p className="auth-subtitle">Signed in as {session?.user.email}.</p>
      <div className="form">
        <Field label="Company name">
          <Input autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme, Inc." />
        </Field>
        <FormError message={action.error} />
        <Button variant="primary" className="btn-block" disabled={!name.trim() || action.busy} busy={action.busy && mode === 'empty'} onClick={() => create(false)}>
          Create and connect a bank
        </Button>
        <Button className="btn-block" disabled={action.busy} busy={action.busy && mode === 'demo'} onClick={() => create(true)}>
          Load demo data instead
        </Button>
        <p className="muted small center">Demo data is three months of made-up activity in a company of its own.</p>
      </div>
      <p className="auth-switch">
        <button type="button" className="link" onClick={() => void signOut()}>
          Sign out
        </button>
      </p>
    </AuthLayout>
  );
}

const SCOPE_COPY: Record<Scope, { title: string; detail: string }> = {
  'ledger:read': {
    title: 'Read the books',
    detail: 'See accounts, transactions, journal entries and reports.',
  },
  'ledger:propose': {
    title: 'Propose changes',
    detail: 'Suggest categories, entries and rules. Nothing is posted until a person approves it.',
  },
  'ledger:post': {
    title: 'Post without review',
    detail: 'Write to the ledger directly, with no approval step. Only turn this on for a client you fully trust.',
  },
};

/** The consent screen an MCP client such as Claude lands on when it asks for access. */
export function OAuthConsent() {
  useDocumentTitle('Connect an app');
  const { session } = useSession();
  const [params] = useSearchParams();
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const codeChallenge = params.get('code_challenge') ?? '';
  const state = params.get('state') ?? undefined;
  const scope = params.get('scope') ?? undefined;
  const resource = params.get('resource') ?? undefined;
  const complete = !!clientId && !!redirectUri && !!codeChallenge;

  const request = useQuery(
    () => client.oauth.request({ client_id: clientId, redirect_uri: redirectUri, scope }),
    [clientId, redirectUri, scope],
    complete && !!session,
  );

  const [companyId, setCompanyId] = useState('');
  const [propose, setPropose] = useState(true);
  const [post, setPost] = useState(false);
  const [leaving, setLeaving] = useState<'allow' | 'deny' | null>(null);
  const action = useAction();

  const companies: CompanySummary[] = request.data?.companies ?? [];
  const company = companies.find((c) => c.id === companyId) ?? null;
  useEffect(() => {
    if (!companyId && companies[0]) setCompanyId(companies[0].id);
  }, [companies, companyId]);

  const isOwner = company?.role === 'owner';
  const isViewer = company?.role === 'viewer';
  useEffect(() => {
    if (!isOwner) setPost(false);
  }, [isOwner]);

  if (!session) {
    const here = `/oauth/consent?${params.toString()}`;
    return <Navigate to={`/login?next=${encodeURIComponent(here)}`} replace />;
  }

  if (!complete) {
    return (
      <AuthLayout wide>
        <h1 className="auth-title">This link is incomplete</h1>
        <p className="auth-subtitle">
          A connection request needs to come from the app that wants access. Start again from that app, for example by adding Ducat as a connector in
          Claude.
        </p>
        <Link to="/" className="btn btn-secondary btn-block">
          <span>Go to Ducat</span>
        </Link>
      </AuthLayout>
    );
  }

  const decide = (approve: boolean) => {
    setLeaving(approve ? 'allow' : 'deny');
    void action
      .run(async () => {
        const scopes: Scope[] = ['ledger:read'];
        if (propose && !isViewer) scopes.push('ledger:propose');
        if (post && isOwner) scopes.push('ledger:post');
        const { redirectTo } = await client.oauth.decide({
          clientId,
          redirectUri,
          codeChallenge,
          state,
          resource,
          approve,
          companyId: approve ? companyId : undefined,
          scopes: approve ? scopes : undefined,
        });
        window.location.assign(redirectTo);
        return true;
      })
      .then((ok) => {
        if (!ok) setLeaving(null);
      });
  };

  return (
    <AuthLayout wide>
      {request.loading && (
        <div className="center-pad">
          <Spinner size={20} />
        </div>
      )}
      {request.error !== undefined && (
        <ErrorState title="This connection request cannot be completed" error={request.error} onRetry={() => void request.reload()} />
      )}
      {request.data && (
        <>
          <div className="consent-pair" aria-hidden="true">
            <span className="consent-app">{request.data.clientName.slice(0, 1).toUpperCase()}</span>
            <Icon name="swap" size={18} />
            <span className="consent-app consent-app-florin">
              <Wordmark size={20} />
            </span>
          </div>
          <h1 className="auth-title center">{request.data.clientName} wants to connect to Ducat</h1>
          <p className="auth-subtitle center">
            Signed in as {session.user.email}. If you allow this, you will be sent back to <strong>{request.data.redirectHost}</strong>.
          </p>

          {companies.length === 0 ? (
            <Notice tone="warn" title="You have no company to connect">
              Create a company in Ducat first, then start the connection again.
            </Notice>
          ) : (
            <div className="form">
              <Field label="Company" hint="Access is limited to this one company.">
                <Select value={companyId} onChange={(e) => setCompanyId(e.target.value)} disabled={action.busy || !!leaving}>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>

              <fieldset className="scopes">
                <legend className="field-label">What it will be able to do</legend>
                <label className="check-row is-locked">
                  <input type="checkbox" className="checkbox" checked disabled readOnly />
                  <span>
                    <span className="check-row-title">{SCOPE_COPY['ledger:read'].title}</span>
                    <span className="check-row-detail">{SCOPE_COPY['ledger:read'].detail} Always included.</span>
                  </span>
                </label>
                <label className={`check-row${isViewer ? ' is-locked' : ''}`}>
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={propose && !isViewer}
                    disabled={isViewer || !!leaving}
                    onChange={(e) => setPropose(e.target.checked)}
                  />
                  <span>
                    <span className="check-row-title">{SCOPE_COPY['ledger:propose'].title}</span>
                    <span className="check-row-detail">
                      {isViewer ? 'You are a viewer of this company, so you cannot grant this.' : SCOPE_COPY['ledger:propose'].detail}
                    </span>
                  </span>
                </label>
                <label className={`check-row check-row-danger${isOwner ? '' : ' is-locked'}`}>
                  <input type="checkbox" className="checkbox" checked={post && isOwner} disabled={!isOwner || !!leaving} onChange={(e) => setPost(e.target.checked)} />
                  <span>
                    <span className="check-row-title">{SCOPE_COPY['ledger:post'].title}</span>
                    <span className="check-row-detail">
                      {isOwner ? SCOPE_COPY['ledger:post'].detail : 'Only an owner of the company can grant this.'}
                    </span>
                  </span>
                </label>
              </fieldset>

              {post && isOwner && (
                <Notice tone="warn">
                  With this on, {request.data.clientName} can post journal entries to {company?.name} without anyone approving them.
                </Notice>
              )}
              <FormError message={action.error} />
              <div className="consent-actions">
                <Button onClick={() => decide(false)} disabled={!!leaving} busy={leaving === 'deny'}>
                  Deny
                </Button>
                <Button variant="primary" onClick={() => decide(true)} disabled={!!leaving || !companyId} busy={leaving === 'allow'}>
                  Allow
                </Button>
              </div>
              <p className="muted small center">You can remove this access at any time in Settings, under Claude and agents.</p>
            </div>
          )}
          {companies.length === 0 && (
            <div className="consent-actions">
              <Button onClick={() => decide(false)} disabled={!!leaving} busy={leaving === 'deny'}>
                Cancel and go back
              </Button>
            </div>
          )}
        </>
      )}
      {request.error !== undefined && (
        <p className="muted small center">Nothing was shared with the app.</p>
      )}
    </AuthLayout>
  );
}
