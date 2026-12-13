import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { AccountKeyKind, AccountSecurity } from '@florin/shared';
import { client } from '../lib/api';
import { day, timeAgo } from '../lib/format';
import { useAction, useQuery } from '../lib/hooks';
import { createKey, KeyCancelled, keysSupported } from '../lib/keys';
import { Icon, type IconName } from '../ui/Icon';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, CopyButton, cx, EmptyState, ErrorState, Field, FormError, Input, Notice, SkeletonRows } from '../ui/primitives';
import { useSession } from '../state/session';
import { DeleteAccountBlock, SettingsBlock } from './Settings';

/** The three kinds of sign-in method, in the order they are offered. */
type MethodKind = 'passkey' | 'authenticator' | 'security_key';

const KINDS: Record<MethodKind, { label: string; icon: IconName; detail: string; defaultName: string; secondStep: boolean }> = {
  passkey: {
    label: 'Passkey',
    icon: 'fingerprint',
    detail: 'Your fingerprint, face or device PIN, or your password manager, asked for after your password.',
    defaultName: 'Passkey',
    secondStep: true,
  },
  authenticator: {
    label: 'Authenticator app',
    icon: 'qr',
    detail: 'A 6-digit code from an app like 1Password, Google Authenticator or Authy, asked for after your password.',
    defaultName: 'Authenticator app',
    secondStep: true,
  },
  security_key: {
    label: 'Security key',
    icon: 'usbKey',
    detail: 'A hardware key like a YubiKey that you plug in or tap, asked for after your password.',
    defaultName: 'Security key',
    secondStep: true,
  },
};

/** One row of the list, whichever kind it is. */
interface Method {
  kind: MethodKind;
  id: string;
  name: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

function methodsOf(data: AccountSecurity): Method[] {
  return [
    ...data.passkeys.map((k) => ({ ...k, kind: 'passkey' as const })),
    ...data.authenticators.map((a) => ({ ...a, kind: 'authenticator' as const, backedUp: false })),
    ...data.securityKeys.map((k) => ({ ...k, kind: 'security_key' as const })),
  ];
}

/**
 * Settings · Sign-in. Every second step in one list, with one button to add another: a passkey, an authenticator
 * app or a security key, each asked for after the password, Google or Apple. These belong to the person, not to the company whose
 * settings these are.
 */
export function SecuritySection() {
  const query = useQuery(() => client.accountSecurity(), []);
  const [choosing, setChoosing] = useState(false);
  const [adding, setAdding] = useState<MethodKind | null>(null);
  const [renaming, setRenaming] = useState<Method | null>(null);
  const [codes, setCodes] = useState<{ codes: string[]; first: MethodKind | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [confirming, setConfirming] = useState<(() => void) | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  if (query.loading && !query.data) return <SkeletonRows rows={4} />;
  if (query.error !== undefined || !query.data) return <ErrorState error={query.error} onRetry={() => void query.reload()} />;
  const data = query.data;
  const supported = keysSupported();
  const methods = methodsOf(data);
  const secondSteps = methods.filter((m) => KINDS[m.kind].secondStep);
  const secondStep = secondSteps.length > 0;
  /** Changing how the account signs in needs a recent sign-in; past that, the password again first. */
  const confirmed = (then: () => void) => {
    if (Date.now() < Date.parse(data.confirmedUntil) - 60_000) then();
    else setConfirming(() => then);
  };

  const remove = async (method: Method) => {
    const lastSecondStep = KINDS[method.kind].secondStep && secondSteps.length === 1;
    const ok = await confirm({
      title: `Remove ${method.name}?`,
      body: lastSecondStep
        ? 'This is your only second step. Without it, signing in will only ask for your password, and your recovery codes will stop working.'
        : method.kind === 'passkey'
          ? 'It will no longer be accepted when you sign in. Remove it from your password manager or device as well, so it is not offered again.'
          : method.kind === 'authenticator'
            ? 'Its codes will no longer be accepted. Delete the Ducat entry in the app as well.'
            : 'It will no longer be accepted when you sign in.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setBusyId(method.id);
    try {
      const result = method.kind === 'authenticator' ? await client.removeAuthenticator(method.id) : await client.removeKey(method.id);
      toast({ tone: 'success', title: result.secondStepEnded ? 'Removed. Signing in no longer asks for a second step.' : `${method.name} removed` });
      await query.reload();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not remove it', body: err instanceof Error ? err.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const newCodes = async () => {
    const ok = await confirm({
      title: 'Make new recovery codes?',
      body: 'The codes you have now will stop working. Save the new ones before you close them.',
      confirmLabel: 'Make new codes',
    });
    if (!ok) return;
    setMaking(true);
    try {
      setCodes({ codes: await client.newRecoveryCodes(), first: null });
      await query.reload();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not make new codes', body: err instanceof Error ? err.message : undefined });
    } finally {
      setMaking(false);
    }
  };

  const added = async (kind: MethodKind, name: string, recoveryCodes?: string[]) => {
    setAdding(null);
    if (recoveryCodes) setCodes({ codes: recoveryCodes, first: kind });
    else toast({ tone: 'success', title: `${name} added` });
    await query.reload();
  };

  return (
    <div className="settings">
      <SettingsBlock
        title="Ways to sign in"
        description="After your password, Google or Apple, Ducat asks for one of these as a second step: a passkey, a code from an authenticator app, or a security key."
      >
        <Card
          flush
          title={
            <span className="signin-card-title">
              Your sign-in methods
              <Badge tone={secondStep ? 'pos' : 'neutral'} title="Whether signing in with a password, Google or Apple also asks for a code or key.">
                {secondStep ? 'Two-step on' : 'Two-step off'}
              </Badge>
            </span>
          }
          actions={
            <Button size="sm" icon="plus" onClick={() => confirmed(() => setChoosing(true))}>
              Add
            </Button>
          }
        >
          {methods.length === 0 ? (
            <EmptyState icon="key" title="Only your password so far">
              Add a passkey, an authenticator app or a security key, so a password alone is not enough to get in.
            </EmptyState>
          ) : (
            <ul className="key-list">
              {methods.map((method) => (
                <li key={method.id} className={busyId === method.id ? 'is-busy' : undefined}>
                  <span className="signin-method-icon" aria-hidden="true">
                    <Icon name={KINDS[method.kind].icon} size={16} />
                  </span>
                  <div className="key-list-main">
                    <span className="key-list-name">
                      {method.name}
                      {method.kind === 'passkey' && method.backedUp && (
                        <Badge title="Kept by your password manager or your device's account, so it survives losing one device.">Synced</Badge>
                      )}
                    </span>
                    <span className="muted">
                      {KINDS[method.kind].label}
                      {KINDS[method.kind].secondStep ? ' · second step' : ''} · added {day(method.createdAt)} ·{' '}
                      {method.lastUsedAt ? `last used ${timeAgo(method.lastUsedAt)}` : 'not used yet'}
                    </span>
                  </div>
                  <div className="key-list-actions">
                    <Button size="sm" variant="ghost" onClick={() => setRenaming(method)} disabled={busyId === method.id}>
                      Rename
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => confirmed(() => void remove(method))} disabled={busyId === method.id}>
                      Remove
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {secondSteps.length === 1 && (
          <Notice tone="neutral" title="Add a spare">
            With one second step, losing it leaves only your recovery codes. A second authenticator app or a spare key kept somewhere safe is the
            usual answer.
          </Notice>
        )}
        {secondStep && (
          <Card title="Recovery codes">
            <div className="recovery-row">
              <p className={data.recoveryCodesLeft <= 2 ? 'neg' : undefined}>
                {data.recoveryCodesLeft === 0
                  ? 'You have no recovery codes left. If you lose your phone and keys, you will not be able to sign in.'
                  : `${data.recoveryCodesLeft} of 10 codes left. Each one signs you in once in place of the second step.`}
              </p>
              <Button size="sm" onClick={() => confirmed(() => void newCodes())} busy={making}>
                Make new codes
              </Button>
            </div>
          </Card>
        )}
      </SettingsBlock>

      <PasswordBlock hasPassword={data.hasPassword} />
      <DeleteAccountBlock />

      {choosing && (
        <ChooseMethod
          keysSupported={supported}
          onClose={() => setChoosing(false)}
          onChosen={(kind) => {
            setChoosing(false);
            setAdding(kind);
          }}
        />
      )}
      {adding === 'authenticator' && (
        <AddAuthenticator first={!secondStep} onClose={() => setAdding(null)} onAdded={(name, recoveryCodes) => added('authenticator', name, recoveryCodes)} />
      )}
      {(adding === 'passkey' || adding === 'security_key') && (
        <AddKey
          kind={adding}
          first={!secondStep}
          onClose={() => setAdding(null)}
          onAdded={(name, recoveryCodes) => added(adding, name, recoveryCodes)}
        />
      )}
      {renaming && (
        <RenameMethod
          target={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={async () => {
            setRenaming(null);
            await query.reload();
          }}
        />
      )}
      {confirming && (
        <ConfirmPassword
          hasPassword={data.hasPassword}
          onClose={() => setConfirming(null)}
          onConfirmed={async () => {
            const then = confirming;
            setConfirming(null);
            await query.reload();
            then();
          }}
        />
      )}
      {codes && <RecoveryCodes codes={codes.codes} first={codes.first} onClose={() => setCodes(null)} />}
    </div>
  );
}

/** The Add button's question: which kind of method. */
function ChooseMethod({ keysSupported, onClose, onChosen }: { keysSupported: boolean; onClose: () => void; onChosen: (kind: MethodKind) => void }) {
  const [chosen, setChosen] = useState<MethodKind>(keysSupported ? 'passkey' : 'authenticator');
  const order: MethodKind[] = ['passkey', 'authenticator', 'security_key'];
  return (
    <Modal
      title="Add a way to sign in"
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="choose-method">
            Continue
          </Button>
        </>
      }
    >
      <form
        id="choose-method"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          onChosen(chosen);
        }}
      >
        <div className="choice-list" role="radiogroup" aria-label="Kind of sign-in method">
          {order.map((kind) => {
            const disabled = kind !== 'authenticator' && !keysSupported;
            return (
              <label key={kind} className={cx('choice', 'choice-method', chosen === kind && 'is-selected', disabled && 'is-disabled')}>
                <span className="choice-method-icon" aria-hidden="true">
                  <Icon name={KINDS[kind].icon} size={20} />
                </span>
                <span>
                  <span className="choice-title">
                    {KINDS[kind].label}
                    {KINDS[kind].secondStep && <Badge>Second step</Badge>}
                  </span>
                  <span className="choice-detail">{disabled ? 'This browser cannot use them. They need a current browser, on https.' : KINDS[kind].detail}</span>
                </span>
                <input type="radio" name="method" value={kind} checked={chosen === kind} disabled={disabled} onChange={() => setChosen(kind)} />
              </label>
            );
          })}
        </div>
      </form>
    </Modal>
  );
}

/** Notice for the first second step: what changes from now on. */
function TurnsOnSecondStep({ what }: { what: string }) {
  return (
    <Notice tone="warn" title="This turns on a second step">
      From now on, signing in with your password, Google or Apple will also ask for {what}. You will get recovery codes next, for the day you do
      not have it with you.
    </Notice>
  );
}

/** Set up an authenticator app: scan the code, then type the first code it makes, which proves it was saved. */
function AddAuthenticator({
  first,
  onClose,
  onAdded,
}: {
  first: boolean;
  onClose: () => void;
  onAdded: (name: string, recoveryCodes?: string[]) => void | Promise<void>;
}) {
  const [setup, setSetup] = useState<{ ticket: string; secret: string; qr: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState(KINDS.authenticator.defaultName);
  const [code, setCode] = useState('');
  const action = useAction();

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const made = await client.authenticatorOptions();
        const qr = await QRCode.toDataURL(made.uri, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
        if (live) setSetup({ ticket: made.ticket, secret: made.secret, qr });
      } catch (err) {
        if (live) setLoadError(err instanceof Error ? err.message : 'Could not start. Try again.');
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const digits = code.replace(/\D/g, '');
  const submit = () =>
    action.run(async () => {
      if (!setup) return;
      const done = await client.addAuthenticator(setup.ticket, name.trim(), digits);
      await onAdded(done.authenticator.name, done.recoveryCodes);
    });

  return (
    <Modal
      title="Add an authenticator app"
      description="Scan the code with your authenticator app, then type the 6-digit code it shows."
      onClose={onClose}
      width={520}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-authenticator" busy={action.busy} disabled={!setup || !name.trim() || digits.length !== 6}>
            Turn on
          </Button>
        </>
      }
    >
      <form
        id="add-authenticator"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {first && <TurnsOnSecondStep what="a code from this app" />}
        {loadError ? (
          <FormError message={loadError} />
        ) : (
          <div className="totp-setup">
            <div className="totp-qr">{setup ? <img src={setup.qr} alt="QR code to scan with your authenticator app" /> : <span className="totp-qr-wait" />}</div>
            <div className="totp-manual">
              <span className="muted">Cannot scan it? Type this key into the app instead.</span>
              <code className="totp-secret">{setup ? setup.secret.match(/.{1,4}/g)!.join(' ') : '…'}</code>
              {setup && <CopyButton text={setup.secret} label="Copy key" />}
            </div>
          </div>
        )}
        <Field label="Code from the app">
          <Input
            autoComplete="one-time-code"
            inputMode="numeric"
            maxLength={7}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ''))}
            placeholder="123456"
            className="input-code"
            disabled={!setup}
          />
        </Field>
        <Field label="Name" hint='So you can tell your apps apart, like "1Password" or "Phone".'>
          <Input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

function AddKey({
  kind,
  first,
  onClose,
  onAdded,
}: {
  kind: AccountKeyKind;
  first: boolean;
  onClose: () => void;
  onAdded: (name: string, recoveryCodes?: string[]) => void | Promise<void>;
}) {
  const [name, setName] = useState(KINDS[kind].defaultName);
  const [waiting, setWaiting] = useState(false);
  const action = useAction();

  const submit = () =>
    action.run(async () => {
      setWaiting(true);
      try {
        // the options are asked for now, not when the dialog opened: they are good for five minutes
        const begun = await client.keyOptions(kind);
        const added = await client.addKey(begun.ticket, name.trim(), await createKey(begun.options));
        await onAdded(added.credential.name, added.recoveryCodes);
      } catch (err) {
        if (err instanceof KeyCancelled) return;
        throw err;
      } finally {
        setWaiting(false);
      }
    });

  return (
    <Modal
      title={kind === 'passkey' ? 'Add a passkey' : 'Add a security key'}
      description={
        kind === 'passkey'
          ? 'Your browser will ask where to keep it: this device, your password manager, or a phone.'
          : 'Your browser will ask you to plug in or tap the key, then to touch it.'
      }
      onClose={onClose}
      width={440}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-key" icon="key" busy={action.busy} disabled={!name.trim()}>
            {waiting ? 'Waiting for your browser' : 'Continue'}
          </Button>
        </>
      }
    >
      <form
        id="add-key"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {first && <TurnsOnSecondStep what={kind === 'passkey' ? 'a passkey' : 'a security key'} />}
        <Field label="Name" hint={kind === 'passkey' ? 'So you can tell your passkeys apart, like "MacBook" or "1Password".' : 'So you can tell your keys apart, like "YubiKey on my keyring".'}>
          <Input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

function RenameMethod({ target, onClose, onRenamed }: { target: Method; onClose: () => void; onRenamed: () => void | Promise<void> }) {
  const [name, setName] = useState(target.name);
  const action = useAction();
  return (
    <Modal
      title={`Rename ${target.name}`}
      onClose={onClose}
      width={420}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="rename-key" busy={action.busy} disabled={!name.trim() || name.trim() === target.name}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="rename-key"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            if (target.kind === 'authenticator') await client.renameAuthenticator(target.id, name.trim());
            else await client.renameKey(target.id, name.trim());
            await onRenamed();
          });
        }}
      >
        <Field label="Name">
          <Input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

/**
 * The password again, before changing how the account signs in, when it is more than half an hour since this
 * session signed in. An account that signs in only with Google or Apple has no password to type, so it signs in again.
 */
function ConfirmPassword({ hasPassword, onClose, onConfirmed }: { hasPassword: boolean; onClose: () => void; onConfirmed: () => void | Promise<void> }) {
  const [password, setPassword] = useState('');
  const action = useAction();
  const again = () =>
    void action.run(async () => {
      await client.logOut().catch(() => undefined);
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    });
  return (
    <Modal
      title="Confirm it's you"
      description={
        hasPassword
          ? 'Type your password to change how you sign in. This keeps someone using your session from doing it.'
          : 'You sign in with Google or Apple, so sign in again to change how you sign in. You will come back here.'
      }
      onClose={onClose}
      width={420}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          {hasPassword ? (
            <Button variant="primary" type="submit" form="confirm-password" busy={action.busy} disabled={!password}>
              Continue
            </Button>
          ) : (
            <Button variant="primary" busy={action.busy} onClick={again}>
              Sign in again
            </Button>
          )}
        </>
      }
    >
      {hasPassword ? (
        <form
          id="confirm-password"
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await client.confirmPassword(password);
              await onConfirmed();
            });
          }}
        >
          <Field label="Password">
            <Input type="password" autoComplete="current-password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <FormError message={action.error} />
        </form>
      ) : (
        <FormError message={action.error} />
      )}
    </Modal>
  );
}

/** Shown once. The server keeps only hashes, so there is no way to see these again. */
function RecoveryCodes({ codes, first, onClose }: { codes: string[]; first: MethodKind | null; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  /** They tried to close before saving the codes. */
  const [nudge, setNudge] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Ducat recovery codes\nEach code signs you in once, in place of your authenticator app or security key.\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ducat-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };
  return (
    <Modal
      title={first ? `${KINDS[first].label} added. Save your recovery codes` : 'Your new recovery codes'}
      description="Each code signs you in once, in place of your authenticator app or security key. Keep them somewhere other than this computer. They will not be shown again."
      // closing by accident would lose them for good, so it closes only once they are copied or downloaded
      onClose={() => (saved ? onClose() : setNudge(true))}
      width={460}
      footer={
        <>
          <span onClick={() => setSaved(true)}>
            <CopyButton text={text} label="Copy all" size="md" />
          </span>
          <Button icon="download" onClick={download}>
            Download
          </Button>
          <span className="spacer" />
          <Button variant="primary" onClick={() => (saved ? onClose() : setNudge(true))}>
            I have saved them
          </Button>
        </>
      }
    >
      <ol className="recovery-codes">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ol>
      <FormError message={nudge && !saved ? 'Copy or download the codes first. There is no way to see them again.' : null} />
    </Modal>
  );
}

/** Change the password by email: a link to the account's address, the same one "Forgot your password?" sends. */
function PasswordBlock({ hasPassword }: { hasPassword: boolean }) {
  const { session } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const action = useAction();
  const email = session?.user.email ?? '';

  const send = () =>
    action.run(async () => {
      const ok = await confirm({
        title: hasPassword ? 'Reset your password?' : 'Set a password?',
        body: `We will email ${email} a link to choose a ${hasPassword ? 'new ' : ''}password. It works for one hour. Setting it signs you out everywhere, this browser included.`,
        confirmLabel: 'Send link',
      });
      if (!ok) return;
      await client.forgotPassword(email);
      toast({ tone: 'success', title: `Check ${email}`, body: 'The link works for one hour.' });
    });

  return (
    <SettingsBlock
      title="Password"
      description={
        hasPassword
          ? 'To change your password, we email you a link to choose a new one.'
          : 'You sign in with Google or Apple. To also sign in with your email, we email you a link to set a password.'
      }
    >
      <FormError message={action.error} />
      <div>
        <Button busy={action.busy} onClick={() => void send()} disabled={!email}>
          {hasPassword ? 'Reset password' : 'Set a password'}
        </Button>
      </div>
    </SettingsBlock>
  );
}
