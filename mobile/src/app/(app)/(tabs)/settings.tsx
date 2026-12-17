import Constants from 'expo-constants';
import * as WebBrowser from 'expo-web-browser';
import { Fragment, useState } from 'react';
import { Alert, Image, Platform, RefreshControl, ScrollView, Switch, Text, View } from 'react-native';
import type { AccountDeletionCompany, AccountSecurity, Session } from '@florin/shared';

import { CompanyList } from '@/components/CompanyList';
import { Field } from '@/components/Field';
import { Placeholder, RowBones } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { TabHeader } from '@/components/TabHeader';
import { TextPreferences, useMessageLinks } from '@/components/TextDucat';
import { Button, Card, Hairline, Note, Row, Screen, SectionLabel } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useLock } from '@/lib/lock';
import { queries } from '@/lib/queries';
import { describeError, useSession, WEB_URL } from '@/lib/session';
import { font, readable, space, themed, type, useTheme } from '@/lib/theme';
import { useContentWidth } from '@/lib/useContentWidth';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xl },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xl },
  column: { flex: 1, gap: space.xl },
  version: { ...type.captionRegular, color: t.textTertiary, textAlign: 'center' },
  hint: { ...type.captionRegular, color: t.textTertiary, marginTop: space.sm, marginHorizontal: 2 },
  // who is signed in: picture or initials, name and address, as a card of its own
  me: { flexDirection: 'row', alignItems: 'center', gap: space.lg, padding: space.lg },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: t.hairline, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  initials: { ...font('semibold', 20, 24), color: t.textSecondary },
  name: { ...type.title, color: t.text },
  email: { ...type.body, color: t.textSecondary, marginTop: 2 },
  badge: { ...type.caption, marginTop: 6 },
  form: { padding: space.lg, gap: space.md },
  value: { ...type.body, color: t.textSecondary },
}));

/** From this width (the foldable, opened) the sections sit in two columns. */
const WIDE = 640;

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

/** Names joined as a sentence: "A", "A and B", "A, B and C". */
function names(list: AccountDeletionCompany[]): string {
  const all = list.map((c) => c.name);
  return all.length <= 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

/** What deleting the account takes with it, in the words of the confirmation. */
function deletionMessage(companies: AccountDeletionCompany[]): string {
  const erased = companies.filter((c) => c.erased);
  const left = companies.filter((c) => !c.erased);
  const parts = ['This cannot be undone, and your account cannot be recovered. Ducat will not be able to restore anything.'];
  if (erased.length) {
    parts.push(`This also deletes ${names(erased)}: all of the books, bank connections, receipts and settings, for everyone who has access.`);
  }
  if (left.length) parts.push(`You will be removed from ${names(left)}, which ${left.length === 1 ? 'stays' : 'stay'} with ${left.length === 1 ? 'its' : 'their'} other owners.`);
  return parts.join('\n\n');
}

/** Ask before something that cannot be taken back, with a button that says what it does. Resolves true to go ahead. */
function ask(title: string, message: string, action: string, destructive = false): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: action, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** The sign-in methods in a line each, from what the server says the account has. */
function signInSummary(sec: AccountSecurity): { title: string; subtitle: string }[] {
  const secondSteps = sec.passkeys.length + sec.securityKeys.length + sec.authenticators.length;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const rows = [
    { title: 'Password', subtitle: sec.hasPassword ? 'Set' : 'Not set: you sign in with Google or Apple' },
    ...(sec.providers.length
      ? [{ title: 'Signs in with', subtitle: sec.providers.map((p) => (p === 'google' ? 'Google' : p === 'apple' ? 'Apple' : p)).join(' and ') }]
      : []),
    {
      title: 'Two-step sign-in',
      subtitle: secondSteps
        ? [
            sec.passkeys.length ? plural(sec.passkeys.length, 'passkey') : null,
            sec.authenticators.length ? plural(sec.authenticators.length, 'authenticator app') : null,
            sec.securityKeys.length ? plural(sec.securityKeys.length, 'security key') : null,
          ]
            .filter(Boolean)
            .join(', ')
        : 'Off',
    },
  ];
  if (secondSteps) rows.push({ title: 'Recovery codes', subtitle: `${sec.recoveryCodesLeft} left` });
  return rows;
}

export default function Settings() {
  const s = useStyles();
  const t = useTheme();
  const session = useSession();
  const live = useLive();
  const messaging = useMessageLinks();
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();
  const me = useLoad<Session>(queries.me(session.client));
  const security = useLoad<AccountSecurity>(queries.security(session.client));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState<'name' | 'confirm' | 'password' | 'lock' | 'signOut' | 'delete' | null>(null);
  const lock = useLock();
  const [width, onLayout] = useContentWidth();
  const wide = width >= WIDE;

  const user = session.user;
  // a fresh sign-in's user has no picture on it; /me does
  const avatarUrl = me.data?.user.avatarUrl ?? user?.avatarUrl ?? null;
  const editing = name !== null;
  const unconfirmed = me.data?.confirmEmail;

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([session.refresh(), live.refreshCounts(), me.refresh(), security.refresh(), messaging.refresh()]);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRefreshing(false);
    }
  };

  const run = async (what: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const saveName = () =>
    run('name', async () => {
      const next = (name ?? '').trim();
      if (next && next !== user?.name) {
        await session.client.renameMe(next);
        await Promise.all([session.refresh(), me.refresh()]);
      }
      setName(null);
    });

  const sendConfirmation = () =>
    run('confirm', async () => {
      const { email } = await session.client.sendConfirmation();
      Alert.alert('Check your email', `A confirmation link is on its way to ${email}.`);
    });

  const resetPassword = () =>
    run('password', async () => {
      const hasPassword = security.data?.hasPassword ?? true;
      const ok = await ask(
        hasPassword ? 'Reset your password?' : 'Set a password?',
        `We will email ${user?.email} a link to choose a ${hasPassword ? 'new ' : ''}password. It works for one hour. Setting it signs you out everywhere, this phone included.`,
        'Send link',
      );
      if (!ok || !user) return;
      await session.client.forgotPassword(user.email);
      Alert.alert('Check your email', `A link is on its way to ${user.email}.`);
    });

  const openWeb = (path: string) => void WebBrowser.openBrowserAsync(`${WEB_URL}${path}`).catch((err) => setError(describeError(err)));

  const signOut = () => run('signOut', () => session.signOut());

  const deleteAccount = () =>
    run('delete', async () => {
      const companies = await session.client.accountDeletion();
      if (await ask('Delete your account permanently?', deletionMessage(companies), 'Delete forever', true)) {
        // signed out on success: the root layout shows the welcome screen
        await session.deleteAccount();
      }
    });

  const version = Constants.expoConfig?.version ?? '';
  const build = Constants.expoConfig?.ios?.buildNumber;

  /** Who is signed in, and the companies and phones that are theirs: the first column on a wide screen. */
  const who = (
    <>
      <Card>
        <View style={s.me}>
          <View style={s.avatar}>
            {avatarUrl ? (
              <Image source={session.imageSource(avatarUrl)} style={{ width: 56, height: 56 }} accessibilityIgnoresInvertColors />
            ) : (
              <Text style={s.initials}>{initialsOf(user?.name ?? '')}</Text>
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.name} numberOfLines={1}>
              {user?.name}
            </Text>
            <Text style={s.email} numberOfLines={1}>
              {user?.email}
            </Text>
            {me.data ? (
              <Text style={[s.badge, { color: unconfirmed ? t.negative : t.positive }]}>{unconfirmed ? 'Email not confirmed' : 'Email confirmed'}</Text>
            ) : null}
          </View>
        </View>
        {unconfirmed ? (
          <>
            <Hairline />
            <Row title="Send the confirmation link again" onPress={busy ? undefined : () => void sendConfirmation()} />
          </>
        ) : null}
      </Card>

      <View>
        <SectionLabel>Profile</SectionLabel>
        <Card>
          {editing ? (
            <View style={s.form}>
              <Field
                label="Name"
                value={name ?? ''}
                onChangeText={setName}
                autoFocus
                autoComplete="name"
                textContentType="name"
                maxLength={120}
                returnKeyType="done"
                onSubmitEditing={() => void saveName()}
              />
              <View style={{ flexDirection: 'row', gap: space.md }}>
                <Button label="Cancel" variant="secondary" style={{ flex: 1 }} onPress={() => setName(null)} />
                <Button label="Save" style={{ flex: 1 }} loading={busy === 'name'} disabled={!(name ?? '').trim()} onPress={() => void saveName()} />
              </View>
            </View>
          ) : (
            <Row title="Name" right={<Text style={s.value}>{user?.name}</Text>} onPress={() => setName(user?.name ?? '')} accessibilityLabel="Change your name" />
          )}
          <Hairline inset={16} />
          <Row title="Email" right={<Text style={s.value}>{user?.email}</Text>} />
          <Hairline inset={16} />
          <Row title="Profile picture" subtitle="Change it in Ducat on the web." onPress={() => openWeb(`/c/${session.company?.id}/settings/profile`)} />
        </Card>
      </View>

      <View>
        <SectionLabel>Company</SectionLabel>
        <CompanyList
          companies={session.companies}
          selectedId={session.company?.id ?? null}
          onSelect={(company) => {
            if (company.id !== session.company?.id) void session.selectCompany(company.id);
          }}
        />
      </View>

      {messaging.phones.map((link) => (
        <TextPreferences
          key={link.id}
          link={link}
          onSaved={(updated) =>
            messaging.setData(
              (data) =>
                data && {
                  ...data,
                  links: data.links.map((item) => (item.id === updated.id ? updated : item)),
                },
            )
          }
        />
      ))}
    </>
  );

  /** How they sign in, about Ducat, and the ways out: the second. */
  const app = (
    <>
      <View>
        <SectionLabel>Account Security</SectionLabel>
        <Card>
          {security.data ? (
            signInSummary(security.data).map((row, i) => (
              <Fragment key={row.title}>
                {i > 0 ? <Hairline inset={16} /> : null}
                <Row title={row.title} subtitle={row.subtitle} />
              </Fragment>
            ))
          ) : security.error ? (
            <Row title="Could not load your sign-in methods" subtitle={security.error} />
          ) : (
            <Placeholder label="Loading your sign-in methods">
              <RowBones count={4} logo={0} figure={false} />
            </Placeholder>
          )}
          {lock.supported ? (
            <>
              <Hairline />
              <Row
                title={`Require ${lock.method}`}
                subtitle={`Ask for ${lock.method} each time Ducat opens on this phone.`}
                right={
                  <Switch
                    value={lock.enabled}
                    disabled={busy === 'lock'}
                    onValueChange={(on) => void run('lock', async () => void (await lock.setEnabled(on)))}
                    accessibilityLabel={`Require ${lock.method}`}
                  />
                }
              />
            </>
          ) : null}
          <Hairline />
          <Row
            title={security.data && !security.data.hasPassword ? 'Set a password' : 'Reset password'}
            subtitle="We email you a link to choose a new one."
            onPress={busy ? undefined : () => void resetPassword()}
          />
          <Hairline inset={16} />
          <Row
            title="Passkeys, authenticator apps and security keys"
            subtitle="Add or remove them in Ducat on the web."
            onPress={() => openWeb(`/c/${session.company?.id}/settings/signin`)}
          />
        </Card>
      </View>

      <View>
        <SectionLabel>About</SectionLabel>
        <Card>
          <Row title="Open Ducat on the web" onPress={() => openWeb('/')} />
          <Hairline inset={16} />
          <Row title="Privacy policy" onPress={() => openWeb('/privacy')} />
          <Hairline inset={16} />
          <Row title="Terms of service" onPress={() => openWeb('/terms')} />
        </Card>
      </View>

      <Button label="Sign out" variant="secondary" loading={busy === 'signOut'} disabled={busy === 'delete'} onPress={() => void signOut()} />

      <View>
        <SectionLabel>Delete account</SectionLabel>
        <Button
          label="Delete account"
          variant="danger"
          loading={busy === 'delete'}
          disabled={busy === 'signOut'}
          onPress={() => void deleteAccount()}
          accessibilityHint="Asks you to confirm, then permanently deletes your Ducat account."
        />
        <Text style={s.hint}>Permanently deletes your account and the books only you own. It cannot be recovered. You will be asked to confirm.</Text>
      </View>
      <Text style={s.version}>
        Ducat {version}
        {build ? ` (${build})` : ''}
      </Text>
    </>
  );

  return (
    <Screen>
      <TabHeader title="Settings" />
      <ScrollView
        onLayout={onLayout}
        contentContainerStyle={[s.content, !wide && readable, { paddingBottom: bottom }]}
        showsVerticalScrollIndicator={scrollbar}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
      >
        {error ? <Note tone="error">{error}</Note> : null}
        {wide ? (
          <View style={s.columns}>
            <View style={s.column}>{who}</View>
            <View style={s.column}>{app}</View>
          </View>
        ) : (
          <>
            {who}
            {app}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
