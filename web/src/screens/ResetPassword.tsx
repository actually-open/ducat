import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { client } from '../lib/api';
import { useAction, useDocumentTitle } from '../lib/hooks';
import { useSession } from '../state/session';
import { Button, Field, FormError, Input, Notice } from '../ui/primitives';
import { AuthLayout } from './Auth';

/** Ask for a link to set a new password. Says the same whether or not the address has an account. */
export function ForgotPassword() {
  useDocumentTitle('Reset your password');
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const action = useAction();

  if (sentTo) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Check your email</h1>
        <p className="auth-subtitle">
          If <strong>{sentTo}</strong> has a Ducat account, a link to choose a new password is on its way. It works for one hour.
        </p>
        <Link className="btn btn-block" to="/login">
          <span>Back to sign in</span>
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Reset your password</h1>
      <p className="auth-subtitle">Enter the email you sign in with, and we will send you a link to choose a new password.</p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            await client.forgotPassword(email.trim());
            setSentTo(email.trim());
          });
        }}
      >
        <Field label="Email">
          <Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        </Field>
        <FormError message={action.error} />
        <Button variant="primary" type="submit" busy={action.busy} className="btn-block">
          Send reset link
        </Button>
      </form>
      <p className="auth-switch">
        Remembered it? <Link to="/login">Sign in</Link>
      </p>
    </AuthLayout>
  );
}

/**
 * Where the link in a reset email lands. The token rides after #, so it never reaches a server log; the page
 * keeps it and drops it from the address bar.
 */
export function ResetPassword() {
  useDocumentTitle('Choose a new password');
  const { session, signOut } = useSession();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const action = useAction();
  const short = password.length > 0 && password.length < 10;

  useEffect(() => {
    if (token) window.history.replaceState(null, '', window.location.pathname);
  }, [token]);

  if (done) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Password changed</h1>
        <p className="auth-subtitle">
          Sign in to <strong>{done}</strong> with your new password. Every other session was signed out.
        </p>
        <Link className="btn btn-primary btn-block" to={`/login?email=${encodeURIComponent(done)}`}>
          <span>Sign in</span>
        </Link>
      </AuthLayout>
    );
  }

  if (!token) {
    return (
      <AuthLayout art>
        <h1 className="auth-title auth-title-display">Choose a new password</h1>
        <Notice tone="warn" title="That link did not work">
          This link is incomplete. Open the link from the email again, or ask for a new one.
        </Notice>
        <Link className="btn btn-block" to="/forgot-password">
          <span>Send a new link</span>
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout art>
      <h1 className="auth-title auth-title-display">Choose a new password</h1>
      <p className="auth-subtitle">Setting it signs you out everywhere, this browser included.</p>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (password.length < 10) return;
          void action.run(async () => {
            const { email } = await client.resetPassword(token, password);
            // this browser's session was ended with the rest
            if (session) await signOut().catch(() => undefined);
            setDone(email);
          });
        }}
      >
        <Field label="New password" hint="At least 10 characters." error={short ? `${10 - password.length} more characters to go.` : null}>
          <Input
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            maxLength={200}
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError message={action.error} />
        {action.error && (
          <p className="auth-switch">
            <Link to="/forgot-password">Send a new link</Link>
          </p>
        )}
        <Button variant="primary" type="submit" busy={action.busy} className="btn-block">
          Set new password
        </Button>
      </form>
    </AuthLayout>
  );
}
