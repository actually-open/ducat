import { useEffect, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { client, errorMessage } from '../lib/api';
import { useDocumentTitle } from '../lib/hooks';
import { takeLinked } from '../lib/linked';
import { useSession } from '../state/session';
import { Button, FormError, Notice } from '../ui/primitives';
import { AuthLayout } from './Auth';

/**
 * Remembers, for this tab only, that the person arrived here signed out and went to sign in for the phone
 * app. Coming back signed in with the same challenge, the session goes straight to the app; anyone who
 * reaches this page already signed in is asked first, so a link alone cannot send their session anywhere.
 */
const PENDING = 'ducat.appSignIn';

function remember(challenge: string) {
  try {
    sessionStorage.setItem(PENDING, challenge);
  } catch {
    // no storage: they are asked to confirm instead
  }
}

function isPending(challenge: string): boolean {
  try {
    return sessionStorage.getItem(PENDING) === challenge;
  } catch {
    return false;
  }
}

function forget() {
  try {
    sessionStorage.removeItem(PENDING);
  } catch {
    // nothing to forget
  }
}

/**
 * Where the phone app's "Continue" lands, in the system browser: the web app's own sign-in (email, Google,
 * Apple, a passkey or a security key), then back into the app with a single-use code it swaps for a session.
 */
export function AppSignIn() {
  useDocumentTitle('Sign in to the Ducat app');
  const { session, signOut } = useSession();
  const [params] = useSearchParams();
  const redirect = params.get('redirect') ?? '';
  const challenge = params.get('challenge') ?? '';
  const complete = redirect.length > 0 && challenge.length >= 20;

  // read once, on the first render that has a session
  const [fresh] = useState(() => complete && session !== null && isPending(challenge));
  const [leaving, setLeaving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a Google or Apple sign-in that was just joined to an existing account: the app tells the person
  const [linked] = useState(takeLinked);

  const handOff = async () => {
    setBusy(true);
    setError(null);
    try {
      const { redirect: back } = await client.appHandoff(redirect, challenge, linked ?? undefined);
      setLeaving(back);
      window.location.assign(back);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // just signed in for the app: go straight back to it
  const started = useRef(false);
  useEffect(() => {
    if (!fresh || started.current) return;
    started.current = true;
    forget();
    void handOff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  if (!complete) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Open the app</h1>
        <Notice tone="warn" title="This link is incomplete">
          Start signing in from the Ducat app on your phone.
        </Notice>
      </AuthLayout>
    );
  }

  if (!session) {
    remember(challenge);
    const here = `/app/sign-in?${new URLSearchParams({ redirect, challenge })}`;
    return <Navigate to={`/login?next=${encodeURIComponent(here)}`} replace />;
  }

  if (leaving) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Signed in</h1>
        <p className="auth-subtitle">Going back to the Ducat app. You can close this page.</p>
        {/* a browser that will not leave for an app without a tap leaves this to tap */}
        <a className="btn btn-primary btn-block" href={leaving}>
          <span>Open the Ducat app</span>
        </a>
      </AuthLayout>
    );
  }

  if (fresh && !error) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Signed in</h1>
        <p className="auth-subtitle">Going back to the Ducat app.</p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Open the app</h1>
      <p className="auth-subtitle">
        You are signed in as <strong>{session.user.email}</strong>. Continue to sign in to the Ducat app on your phone with this account.
      </p>
      <FormError message={error} />
      <Button variant="primary" className="btn-block" busy={busy} onClick={() => void handOff()}>
        Continue as {session.user.name || session.user.email}
      </Button>
      <p className="auth-switch">
        Not you?{' '}
        <button
          type="button"
          className="link"
          disabled={busy}
          onClick={() => {
            remember(challenge);
            void signOut();
          }}
        >
          Use another account
        </button>
      </p>
    </AuthLayout>
  );
}
