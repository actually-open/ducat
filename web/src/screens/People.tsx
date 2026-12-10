import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import type { Invite, Member, Role } from '@florin/shared';
import { client } from '../lib/api';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { Icon } from '../ui/Icon';
import { useConfirm, useToast } from '../ui/overlay';
import { Badge, Button, CopyButton, ErrorState, Field, FormError, Input, Notice, Select, SkeletonRows, Spinner } from '../ui/primitives';
import { AuthLayout } from './Auth';
import { SettingsBlock } from './Settings';

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', accountant: 'Accountant', viewer: 'Viewer' };
const ROLE_DETAIL: Record<Role, string> = {
  owner: 'Everything, including settings, banks and who has access.',
  accountant: 'Categorize, post and close the books. No settings or people.',
  viewer: 'Read the books and reports. Changes nothing.',
};
const ROLES: Role[] = ['accountant', 'viewer', 'owner'];

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

const daysLeft = (iso: string): string => {
  const days = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));
  return days <= 1 ? 'expires within a day' : `expires in ${days} days`;
};

/** Settings · People: who keeps these books, and inviting more of them. */
export function PeopleSection() {
  const { api, company, isOwner, setCompany } = useCompany();
  const { session, refresh } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const list = useQuery(() => api.members(), [api]);
  const me = session?.user.id;

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('accountant');
  const [made, setMade] = useState<{ email: string; url: string } | null>(null);
  const inviting = useAction();
  const changing = useAction();
  const [busyId, setBusyId] = useState<string | null>(null);

  const invite = () =>
    inviting.run(async () => {
      const { invite: sent, url } = await api.invite({ email: email.trim(), role });
      setMade({ email: sent.email, url });
      setEmail('');
      void list.reload();
    });

  const change = (id: string, fn: () => Promise<unknown>, done?: string) => {
    setBusyId(id);
    return changing
      .run(async () => {
        await fn();
        await list.reload();
        if (done) toast({ tone: 'success', title: done });
      })
      .finally(() => setBusyId(null));
  };

  const remove = async (m: Member) => {
    const self = m.userId === me;
    const ok = await confirm({
      title: self ? `Leave ${company.name}?` : `Remove ${m.name}?`,
      body: self
        ? 'You will lose access to these books. An owner can invite you back.'
        : `${m.name} loses access to these books, and any agent keys they made for them stop working. Everything they did stays in the history.`,
      confirmLabel: self ? 'Leave' : 'Remove',
      danger: true,
    });
    if (!ok) return;
    if (self) {
      const left = await changing.run(async () => {
        await api.removeMember(m.userId);
        return true;
      });
      if (left) {
        await refresh();
        navigate('/', { replace: true });
      }
      return;
    }
    await change(m.userId, () => api.removeMember(m.userId), `${m.name} no longer has access`);
  };

  const revoke = (i: Invite) => change(i.id, () => api.revokeInvite(i.id), `Invitation to ${i.email} revoked`);

  const setRoleOf = (m: Member, next: Role) =>
    change(
      m.userId,
      async () => {
        await api.setMemberRole(m.userId, next);
        // stepping down yourself changes what this page may show
        if (m.userId === me) setCompany(await api.get());
      },
      `${m.name} is now ${next === 'owner' ? 'an owner' : `a ${ROLE_LABEL[next].toLowerCase()}`}`,
    );

  return (
    <div className="settings">
      {isOwner && (
        <SettingsBlock title="Invite someone" description="They get a link that works once, for their address, for 14 days. Ducat does not send it: you do.">
          <form
            className="invite-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) void invite();
            }}
          >
            <Field label="Email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ada@example.com" autoComplete="off" required />
            </Field>
            <Field label="Access">
              <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" variant="primary" icon="send" busy={inviting.busy} disabled={!email.trim()}>
              Create invite link
            </Button>
          </form>
          <p className="muted small invite-role-detail">
            <strong>{ROLE_LABEL[role]}:</strong> {ROLE_DETAIL[role]}
          </p>
          <FormError message={inviting.error} />
          {made && (
            <Notice tone="accent" icon="check" title={`Send this link to ${made.email}`}>
              <span className="invite-link">
                <code>{made.url}</code>
                <CopyButton text={made.url} label="Copy link" />
              </span>
              It is shown once. If it is lost, invite the same address again for a new one.
            </Notice>
          )}
        </SettingsBlock>
      )}

      <SettingsBlock title="People" description={`Everyone who can open ${company.name}’s books.`}>
        {list.loading ? (
          <SkeletonRows rows={3} height={52} />
        ) : list.error !== undefined ? (
          <ErrorState error={list.error} onRetry={() => void list.reload()} title="The people could not be loaded" />
        ) : (
          <>
            <ul className="people-list">
              {list.data!.members.map((m) => {
                const self = m.userId === me;
                return (
                  <li key={m.userId} className="person">
                    <span className="person-avatar" aria-hidden="true">
                      {initials(m.name)}
                    </span>
                    <span className="person-text">
                      <span className="person-name">
                        {m.name}
                        {self && <Badge>You</Badge>}
                      </span>
                      <span className="person-email">{m.email}</span>
                    </span>
                    {isOwner ? (
                      <Select
                        className="person-role"
                        value={m.role}
                        disabled={busyId === m.userId}
                        aria-label={`Access for ${m.name}`}
                        onChange={(e) => void setRoleOf(m, e.target.value as Role)}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <span className="person-role-label">{ROLE_LABEL[m.role]}</span>
                    )}
                    {(isOwner || self) && (
                      <Button size="sm" variant="ghost" disabled={busyId === m.userId} onClick={() => void remove(m)}>
                        {self ? 'Leave' : 'Remove'}
                      </Button>
                    )}
                  </li>
                );
              })}
              {list.data!.invites.map((i) => (
                <li key={i.id} className="person is-invited">
                  <span className="person-avatar is-invited" aria-hidden="true">
                    <Icon name="send" size={14} />
                  </span>
                  <span className="person-text">
                    <span className="person-name">
                      {i.email}
                      <Badge tone="warn">Invited</Badge>
                    </span>
                    <span className="person-email">
                      By {i.invitedBy}, {daysLeft(i.expiresAt)}
                    </span>
                  </span>
                  <span className="person-role-label">{ROLE_LABEL[i.role]}</span>
                  <Button size="sm" variant="ghost" disabled={busyId === i.id} onClick={() => void revoke(i)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
            <FormError message={changing.error} />
          </>
        )}
      </SettingsBlock>

      <SettingsBlock title="What each can do">
        <dl className="role-list">
          {(['owner', 'accountant', 'viewer'] as Role[]).map((r) => (
            <div key={r} className="role-item">
              <dt>{ROLE_LABEL[r]}</dt>
              <dd className="muted">{ROLE_DETAIL[r]}</dd>
            </div>
          ))}
        </dl>
      </SettingsBlock>
    </div>
  );
}

/** Where an invitation link lands: see what it offers, sign in as the right person, and join. */
export function AcceptInvite() {
  useDocumentTitle('Join the books');
  const { token = '' } = useParams();
  const { session, refresh, signOut } = useSession();
  const preview = useQuery(() => client.invites.preview(token), [token]);
  const action = useAction();
  const [joined, setJoined] = useState<string | null>(null);
  const here = `/invite/${token}`;

  if (joined) return <Navigate to={`/c/${joined}`} replace />;

  const offer = preview.data;
  const roleText = offer ? (offer.role === 'owner' ? 'an owner' : `an ${ROLE_LABEL[offer.role].toLowerCase()}`.replace('an viewer', 'a viewer')) : '';
  const wrongPerson = !!offer && !!session && session.user.email.trim().toLowerCase() !== offer.email;

  return (
    <AuthLayout wide>
      {preview.loading && (
        <div className="center-pad">
          <Spinner size={20} />
        </div>
      )}
      {preview.error !== undefined && (
        <>
          <h1 className="auth-title">This invitation cannot be used</h1>
          <p className="auth-subtitle">It has expired, been used already or been revoked. Ask whoever sent it for a new link.</p>
          <Link to="/" className="btn btn-secondary btn-block">
            <span>Go to Ducat</span>
          </Link>
        </>
      )}
      {offer && (
        <>
          <h1 className="auth-title">Join {offer.companyName}</h1>
          <p className="auth-subtitle">
            {offer.invitedBy} invited <strong>{offer.email}</strong> to keep the books as {roleText}. {ROLE_DETAIL[offer.role]}
          </p>
          {!session ? (
            <div className="invite-actions">
              <Link to={`/signup?next=${encodeURIComponent(here)}`} className="btn btn-primary btn-block">
                <span>Create an account</span>
              </Link>
              <Link to={`/login?next=${encodeURIComponent(here)}`} className="btn btn-secondary btn-block">
                <span>I already have one: sign in</span>
              </Link>
              <p className="muted small center">Use {offer.email}: the invitation only works for that address.</p>
            </div>
          ) : wrongPerson ? (
            <div className="invite-actions">
              <Notice tone="warn">
                You are signed in as {session.user.email}. This invitation is for {offer.email}.
              </Notice>
              <Button
                variant="primary"
                className="btn-block"
                onClick={() =>
                  void signOut().then(() => {
                    window.location.assign(`/login?next=${encodeURIComponent(here)}`);
                  })
                }
              >
                Sign in as {offer.email}
              </Button>
            </div>
          ) : (
            <div className="invite-actions">
              <Button
                variant="primary"
                className="btn-block"
                busy={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const company = await client.invites.accept(token);
                    await refresh();
                    setJoined(company.id);
                  })
                }
              >
                Join {offer.companyName}
              </Button>
              <FormError message={action.error} />
            </div>
          )}
        </>
      )}
    </AuthLayout>
  );
}
