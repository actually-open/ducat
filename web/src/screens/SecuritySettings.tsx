import { useState } from 'react';
import type { AccountKey, AccountKeyKind } from '@florin/shared';
import { client } from '../lib/api';
import { day, timeAgo } from '../lib/format';
import { useAction, useQuery } from '../lib/hooks';
import { createKey, KeyCancelled, keysSupported } from '../lib/keys';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, Card, CopyButton, EmptyState, ErrorState, Field, FormError, Input, Notice, SkeletonRows } from '../ui/primitives';
import { SettingsBlock } from './Settings';

const WORDS: Record<AccountKeyKind, { one: string; add: string; defaultName: string }> = {
  passkey: { one: 'passkey', add: 'Add a passkey', defaultName: 'Passkey' },
  security_key: { one: 'security key', add: 'Add a security key', defaultName: 'Security key' },
};

/**
 * Settings · Sign-in. Passkeys and security keys belong to the person, not to the company whose settings
 * these are.
 */
export function SecuritySection() {
  const query = useQuery(() => client.accountSecurity(), []);
  const [adding, setAdding] = useState<AccountKeyKind | null>(null);
  const [renaming, setRenaming] = useState<AccountKey | null>(null);
  const [codes, setCodes] = useState<{ codes: string[]; first: boolean } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();

  if (query.loading && !query.data) return <SkeletonRows rows={4} />;
  if (query.error !== undefined || !query.data) return <ErrorState error={query.error} onRetry={() => void query.reload()} />;
  const data = query.data;
  const supported = keysSupported();
  const secondStep = data.securityKeys.length > 0;

  const remove = async (key: AccountKey) => {
    const lastSecurityKey = key.kind === 'security_key' && data.securityKeys.length === 1;
    const ok = await confirm({
      title: `Remove ${key.name}?`,
      body: lastSecurityKey
        ? 'This is your only security key. Without it, signing in will no longer ask for a key, and your recovery codes will stop working.'
        : key.kind === 'passkey'
          ? 'You will no longer be able to sign in with it. Remove it from your password manager or device as well, so it is not offered again.'
          : 'It will no longer be accepted when you sign in. Your other security keys keep working.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setBusyId(key.id);
    try {
      const result = await client.removeKey(key.id);
      toast({ tone: 'success', title: result.secondStepEnded ? 'Security key removed. Signing in no longer asks for a key.' : `${key.name} removed` });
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
      setCodes({ codes: await client.newRecoveryCodes(), first: false });
      await query.reload();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not make new codes', body: err instanceof Error ? err.message : undefined });
    } finally {
      setMaking(false);
    }
  };

  const list = (keys: AccountKey[], kind: AccountKeyKind) =>
    keys.length === 0 ? (
      <EmptyState icon="key" title={kind === 'passkey' ? 'No passkeys yet' : 'No security keys yet'}>
        {kind === 'passkey'
          ? 'Add one to sign in with your fingerprint, face or device PIN.'
          : 'Add one and signing in will ask for it after your password.'}
      </EmptyState>
    ) : (
      <ul className="key-list">
        {keys.map((key) => (
          <li key={key.id} className={busyId === key.id ? 'is-busy' : undefined}>
            <div className="key-list-main">
              <span className="key-list-name">
                {key.name}
                {key.kind === 'passkey' && key.backedUp && (
                  <Badge title="Kept by your password manager or your device's account, so it survives losing one device.">Synced</Badge>
                )}
              </span>
              <span className="muted">
                Added {day(key.createdAt)} · {key.lastUsedAt ? `last used ${timeAgo(key.lastUsedAt)}` : 'not used yet'}
              </span>
            </div>
            <div className="key-list-actions">
              <Button size="sm" variant="ghost" onClick={() => setRenaming(key)} disabled={busyId === key.id}>
                Rename
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void remove(key)} disabled={busyId === key.id}>
                Remove
              </Button>
            </div>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="settings">
      {!supported && (
        <Notice tone="warn" title="This browser cannot use passkeys or security keys">
          They need a current browser, on https or on localhost.
        </Notice>
      )}

      <SettingsBlock
        title="Passkeys"
        description="Sign in with your fingerprint, face or device PIN, with no password to type."
      >
        <Card
          flush
          title="Your passkeys"
          actions={
            <Button size="sm" icon="plus" onClick={() => setAdding('passkey')} disabled={!supported}>
              Add a passkey
            </Button>
          }
        >
          {list(data.passkeys, 'passkey')}
        </Card>
      </SettingsBlock>

      <SettingsBlock
        title="Security keys"
      >
        <Card
          flush
          title="Your security keys"
          actions={
            <Button size="sm" icon="plus" onClick={() => setAdding('security_key')} disabled={!supported}>
              Add a security key
            </Button>
          }
        >
          {list(data.securityKeys, 'security_key')}
        </Card>
        {secondStep && data.securityKeys.length === 1 && (
          <Notice tone="neutral" title="Add a spare key">
            With one key, losing it leaves only your recovery codes. A second key kept somewhere safe is the usual answer.
          </Notice>
        )}
        {secondStep && (
          <Card title="Recovery codes">
            <div className="recovery-row">
              <p className={data.recoveryCodesLeft <= 2 ? 'neg' : undefined}>
                {data.recoveryCodesLeft === 0
                  ? 'You have no recovery codes left. If you lose your keys, you will not be able to sign in.'
                  : `${data.recoveryCodesLeft} of 10 codes left. Each one signs you in once without a key.`}
              </p>
              <Button size="sm" onClick={() => void newCodes()} busy={making}>
                Make new codes
              </Button>
            </div>
          </Card>
        )}
      </SettingsBlock>

      {adding && (
        <AddKey
          kind={adding}
          first={adding === 'security_key' && !secondStep}
          onClose={() => setAdding(null)}
          onAdded={async (name, recoveryCodes) => {
            setAdding(null);
            if (recoveryCodes) setCodes({ codes: recoveryCodes, first: true });
            else toast({ tone: 'success', title: `${name} added` });
            await query.reload();
          }}
        />
      )}
      {renaming && (
        <RenameKey
          target={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={async () => {
            setRenaming(null);
            await query.reload();
          }}
        />
      )}
      {codes && <RecoveryCodes codes={codes.codes} first={codes.first} onClose={() => setCodes(null)} />}
    </div>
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
  const words = WORDS[kind];
  const [name, setName] = useState(words.defaultName);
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
      title={words.add}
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
        {first && (
          <Notice tone="warn" title="This turns on a second step">
            From now on, signing in with your password, Google or Apple will also ask for a security key. You will get recovery codes next, for
            the day you do not have the key with you.
          </Notice>
        )}
        <Field label="Name" hint={kind === 'passkey' ? 'So you can tell your passkeys apart, like "MacBook" or "1Password".' : 'So you can tell your keys apart, like "YubiKey on my keyring".'}>
          <Input autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

function RenameKey({ target, onClose, onRenamed }: { target: AccountKey; onClose: () => void; onRenamed: () => void | Promise<void> }) {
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
            await client.renameKey(target.id, name.trim());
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

/** Shown once. The server keeps only hashes, so there is no way to see these again. */
function RecoveryCodes({ codes, first, onClose }: { codes: string[]; first: boolean; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  /** They tried to close before saving the codes. */
  const [nudge, setNudge] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Ducat recovery codes\nEach code signs you in once, in place of your security key.\n\n${text}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ducat-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };
  return (
    <Modal
      title={first ? 'Security key added. Save your recovery codes' : 'Your new recovery codes'}
      description="Each code signs you in once, in place of your security key. Keep them somewhere other than this computer. They will not be shown again."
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
