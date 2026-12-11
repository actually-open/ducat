import { useState } from 'react';
import { client, errorMessage } from '../lib/api';
import { useSession } from '../state/session';
import { Button, Notice } from '../ui/primitives';

/**
 * A reminder, at the top of every page, while the person's address waits for its confirmation link. Until
 * it is confirmed they cannot accept an invitation, so the reminder says so.
 */
export function ConfirmEmailNotice() {
  const { session } = useSession();
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'busy' } | { kind: 'sent' } | { kind: 'failed'; message: string }>({ kind: 'idle' });
  const email = session?.confirmEmail;
  if (!email) return null;

  const resend = async () => {
    setState({ kind: 'busy' });
    try {
      await client.sendConfirmation();
      setState({ kind: 'sent' });
    } catch (err) {
      setState({ kind: 'failed', message: errorMessage(err) });
    }
  };

  return (
    <Notice
      tone="warn"
      title="Confirm your email"
      action={
        state.kind === 'sent' ? null : (
          <Button size="sm" busy={state.kind === 'busy'} onClick={() => void resend()}>
            Send again
          </Button>
        )
      }
    >
      {state.kind === 'sent'
        ? `A new link is on its way to ${email}.`
        : state.kind === 'failed'
          ? state.message
          : `Open the link we sent to ${email}. You need it to join a company you are invited to.`}
    </Notice>
  );
}
