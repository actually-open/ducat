import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import type { StepResult } from '@florin/shared';
import { client, errorMessage } from '../lib/api';
import { useDocumentTitle } from '../lib/hooks';
import { answerWithKey, KeyCancelled, keysSupported } from '../lib/keys';
import { safeNext, useSession } from '../state/session';
import { Icon } from '../ui/Icon';
import { Button, Field, FormError, Input, Notice } from '../ui/primitives';
import { AuthLayout } from './Auth';

/**
 * The ticket for a sign-in that is under way arrives in the address's fragment, which browsers neither send to
 * servers nor write to their logs. It is read once and taken out of the address, so it is not left in history.
 */
function takeTicket(): string | null {
  const ticket = new URLSearchParams(window.location.hash.slice(1)).get('ticket');
  if (ticket) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return ticket;
}

/** Finish a step: into the app here, or back to the phone app that sent the browser. */
function useFinish(fallbackNext: string) {
  const { setSession } = useSession();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const finish = (result: StepResult) => {
    if ('redirect' in result) {
      setLeaving(true);
      window.location.assign(result.redirect);
      return;
    }
    const next = safeNext(result.next ?? fallbackNext);
    setSession(result);
    navigate(result.linked ? `${next}${next.includes('?') ? '&' : '?'}linked=${result.linked}` : next, { replace: true });
  };
  return { finish, leaving };
}

function BackToApp() {
  return (
    <>
      <h1 className="auth-title auth-title-display">Signed in</h1>
      <p className="auth-subtitle">Going back to the Ducat app. You can close this page.</p>
    </>
  );
}

/** What the account can answer the second step with, as the server says once the step begins. */
interface Methods {
  securityKey: boolean;
  authenticator: boolean;
  recoveryCodes: boolean;
}

type Mode = 'starting' | 'key' | 'totp' | 'code';

/**
 * The second step of a sign-in: a code from an authenticator app, a security key (or a passkey), or a recovery
 * code. Shown after a password on the sign-in page, and on its own page after Google or Apple and for the phone app.
 * An account with an authenticator app is asked for its code first; one with only keys is asked for a key at once.
 */
export function SecondStep({ ticket, next = '/', onCancel }: { ticket: string; next?: string; onCancel?: () => void }) {
  const { finish, leaving } = useFinish(next);
  const [mode, setMode] = useState<Mode>('starting');
  const [methods, setMethods] = useState<Methods>({ securityKey: true, authenticator: false, recoveryCodes: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The sign-in is over (too slow, or too many tries); only starting again helps. */
  const [dead, setDead] = useState(false);
  const [toApp, setToApp] = useState(false);
  const [code, setCode] = useState('');
  const [totp, setTotp] = useState('');

  const fail = (err: unknown) => {
    const message = errorMessage(err);
    if (/Start again|Start signing in again/.test(message)) setDead(true);
    setError(err instanceof KeyCancelled ? null : message);
  };

  const ask = async () => {
    const asked = await client.secondStepOptions(ticket);
    setMethods({ securityKey: asked.securityKey, authenticator: asked.authenticator, recoveryCodes: asked.recoveryCodes });
    setToApp(asked.toApp);
    return asked;
  };

  const useKey = async (options?: Awaited<ReturnType<typeof ask>>['options']) => {
    setMode('key');
    setBusy(true);
    setError(null);
    try {
      const asked = options ?? (await ask()).options;
      finish(await client.secondStepVerify(ticket, await answerWithKey(asked)));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  // learn what the account has, then ask for the app's code, or for the key straight away; a browser that
  // insists on a click before a key leaves the button to press
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const asked = await ask();
        if (asked.authenticator) setMode('totp');
        else if (asked.securityKey && keysSupported()) void useKey(asked.options);
        else setMode('code');
      } catch (err) {
        setMode('totp');
        fail(err);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (send: () => Promise<StepResult>) => {
    setBusy(true);
    setError(null);
    try {
      finish(await send());
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const switchTo = (to: Mode) => {
    setError(null);
    if (to === 'key') void useKey();
    else setMode(to);
  };

  if (leaving) return <BackToApp />;

  if (dead) {
    return (
      <>
        <h1 className="auth-title auth-title-display">Start again</h1>
        <Notice tone="warn" title="This sign-in has ended">
          {error ?? 'It took too long.'}
        </Notice>
        {onCancel ? (
          <Button variant="primary" className="btn-block" onClick={onCancel}>
            Back to sign in
          </Button>
        ) : (
          <Link className="btn btn-primary btn-block" to="/login">
            Back to sign in
          </Link>
        )}
      </>
    );
  }

  if (mode === 'starting') {
    return (
      <>
        <h1 className="auth-title auth-title-display">Two-step verification</h1>
        <p className="auth-subtitle">One moment.</p>
      </>
    );
  }

  // the other ways this account can answer, offered under whichever is showing
  const others: { mode: Mode; label: string }[] = [];
  if (mode !== 'totp' && methods.authenticator) others.push({ mode: 'totp', label: 'Use your authenticator app' });
  if (mode !== 'key' && methods.securityKey && keysSupported()) others.push({ mode: 'key', label: 'Use a security key' });
  if (mode !== 'code' && methods.recoveryCodes) others.push({ mode: 'code', label: 'Use a recovery code' });

  const title = mode === 'key' ? 'Use your security key' : mode === 'totp' ? 'Enter your code' : 'Recovery code';

  return (
    <>
      <h1 className="auth-title auth-title-display">{title}</h1>
      {mode === 'key' && (
        <>
          <p className="auth-subtitle">
            Your account asks for a second step after you sign in. Plug in or tap your security key when your browser asks
            {toApp ? ', and you will go back to the Ducat app' : ''}.
          </p>
          <div className="key-prompt" aria-hidden="true">
            <Icon name="key" size={26} />
          </div>
          <FormError message={error} />
          <Button variant="primary" className="btn-block" icon="key" busy={busy} onClick={() => void useKey()}>
            {busy ? 'Waiting for your key' : 'Use security key'}
          </Button>
        </>
      )}
      {mode === 'totp' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(() => client.secondStepTotp(ticket, totp));
          }}
        >
          <p className="auth-subtitle">
            Open your authenticator app and type the 6-digit code it shows for Ducat{toApp ? '. You will go back to the Ducat app' : ''}.
          </p>
          <Field label="Code">
            <Input
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9 ]*"
              maxLength={7}
              spellCheck={false}
              required
              value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/[^0-9 ]/g, ''))}
              placeholder="123456"
              className="input-code"
            />
          </Field>
          <FormError message={error} />
          <Button variant="primary" type="submit" className="btn-block" busy={busy} disabled={totp.replace(/\D/g, '').length !== 6}>
            Sign in
          </Button>
        </form>
      )}
      {mode === 'code' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(() => client.secondStepRecovery(ticket, code));
          }}
        >
          <p className="auth-subtitle">Enter one of the recovery codes you saved when you turned on the second step. Each code works once.</p>
          <Field label="Recovery code">
            <Input
              autoFocus
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="XXXX-XXXX-XXXX"
              className="input-code"
            />
          </Field>
          <FormError message={error} />
          <Button variant="primary" type="submit" className="btn-block" busy={busy} disabled={code.replace(/[^a-z0-9]/gi, '').length < 12}>
            Sign in
          </Button>
        </form>
      )}
      {others.map((other) => (
        <p key={other.mode} className="auth-switch">
          <button type="button" className="link" onClick={() => switchTo(other.mode)}>
            {other.label}
          </button>
        </p>
      ))}
      {onCancel && (
        <p className="auth-switch">
          <button type="button" className="link" onClick={onCancel}>
            Sign in a different way
          </button>
        </p>
      )}
    </>
  );
}

/** /login/verify: where sign-in with Google or Apple, and the phone app, send someone whose account has a second step. */
export function VerifyPage() {
  useDocumentTitle('Two-step verification');
  const { session } = useSession();
  const [ticket] = useState(takeTicket);
  if (!ticket) return <Navigate to={session ? '/' : '/login'} replace />;
  return (
    <AuthLayout art>
      <SecondStep ticket={ticket} />
    </AuthLayout>
  );
}

/** /login/passkey: the phone app opens this in the system browser to sign in with a passkey. */
export function AppPasskeyPage() {
  useDocumentTitle('Sign in with a passkey');
  const [ticket] = useState(takeTicket);
  const { finish, leaving } = useFinish('/');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    if (!ticket) return;
    setBusy(true);
    setError(null);
    try {
      const begun = await client.passkeyOptions(ticket);
      finish(await client.passkeyVerify(begun.ticket, await answerWithKey(begun.options)));
    } catch (err) {
      setError(err instanceof KeyCancelled ? null : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!ticket) return <Navigate to="/login" replace />;
  return (
    <AuthLayout art>
      {leaving ? (
        <BackToApp />
      ) : (
        <>
          <h1 className="auth-title auth-title-display">Sign in with a passkey</h1>
          <p className="auth-subtitle">Choose your passkey when your browser asks, and you will go back to the Ducat app.</p>
          <FormError message={error} />
          <Button variant="primary" className="btn-block" icon="key" busy={busy} onClick={() => void go()}>
            {busy ? 'Waiting for your passkey' : 'Use a passkey'}
          </Button>
        </>
      )}
    </AuthLayout>
  );
}
