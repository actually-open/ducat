import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { client, errorMessage } from '../lib/api';
import { useDocumentTitle } from '../lib/hooks';
import { useSession } from '../state/session';
import { Button, Notice } from '../ui/primitives';
import { AuthLayout } from './Auth';

/**
 * Where the link in a confirmation email lands. The token rides after #, so it never reaches a server log;
 * the page sends it to the API once and drops it from the address bar.
 */
export function VerifyEmail() {
  useDocumentTitle('Confirm your email');
  const { session, refresh } = useSession();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [state, setState] = useState<{ kind: 'working' } | { kind: 'done'; email: string } | { kind: 'failed'; message: string }>(() =>
    token ? { kind: 'working' } : { kind: 'failed', message: 'This link is incomplete. Open the link from the email again.' },
  );
  const [resent, setResent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const started = useRef(false);
  useEffect(() => {
    if (!token || started.current) return;
    started.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    client
      .confirmEmail(token)
      .then(({ email }) => {
        setState({ kind: 'done', email });
        void refresh();
      })
      .catch((err) => setState({ kind: 'failed', message: errorMessage(err) }));
  }, [token, refresh]);

  const resend = async () => {
    setBusy(true);
    try {
      const { email } = await client.sendConfirmation();
      setResent(email);
    } catch (err) {
      setState({ kind: 'failed', message: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  if (state.kind === 'working') {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Confirming your email</h1>
        <p className="auth-subtitle">One moment.</p>
      </AuthLayout>
    );
  }

  if (state.kind === 'done') {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Email confirmed</h1>
        <p className="auth-subtitle">
          <strong>{state.email}</strong> is confirmed for your Ducat account.
        </p>
        <Link className="btn btn-primary btn-block" to={session ? '/' : '/login'}>
          <span>{session ? 'Continue to Ducat' : 'Sign in'}</span>
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Confirm your email</h1>
      <Notice tone="warn" title="That link did not work">
        {state.message}
      </Notice>
      {resent ? (
        <p className="auth-subtitle">
          A new link is on its way to <strong>{resent}</strong>.
        </p>
      ) : session?.confirmEmail ? (
        <Button variant="primary" className="btn-block" busy={busy} onClick={() => void resend()}>
          Send a new link
        </Button>
      ) : (
        <Link className="btn btn-primary btn-block" to={session ? '/' : '/login'}>
          <span>{session ? 'Continue to Ducat' : 'Sign in'}</span>
        </Link>
      )}
    </AuthLayout>
  );
}
