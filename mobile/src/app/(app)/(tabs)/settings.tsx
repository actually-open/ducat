import Constants from 'expo-constants';
import { useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, Text, View } from 'react-native';
import type { AccountDeletionCompany } from '@florin/shared';

import { CompanyList } from '@/components/CompanyList';
import { useTabBarSpace } from '@/components/TabBar';
import { Button, Card, Note, Row, Screen, ScreenHeader, SectionLabel } from '@/components/ui';
import { useLive } from '@/lib/live';
import { describeError, useSession } from '@/lib/session';
import { readable, space, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xl, ...readable },
  version: { ...type.captionRegular, color: t.textTertiary, textAlign: 'center' },
  hint: { ...type.captionRegular, color: t.textTertiary, marginTop: space.sm },
}));

/** Names joined as a sentence: "A", "A and B", "A, B and C". */
function names(list: AccountDeletionCompany[]): string {
  const all = list.map((c) => c.name);
  return all.length <= 1 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}

/** What deleting the account takes with it, in the words of the confirmation. */
function deletionMessage(companies: AccountDeletionCompany[]): string {
  const erased = companies.filter((c) => c.erased);
  const left = companies.filter((c) => !c.erased);
  const parts: string[] = [];
  if (erased.length) {
    parts.push(`This also deletes ${names(erased)}: all of the books, bank connections, receipts and settings, for everyone who has access.`);
  }
  if (left.length) parts.push(`You will be removed from ${names(left)}, which ${left.length === 1 ? 'stays' : 'stay'} with ${left.length === 1 ? 'its' : 'their'} other owners.`);
  parts.push('This cannot be undone.');
  return parts.join('\n\n');
}

/** Ask before deleting, with a button that says what it does. Resolves true to go ahead. */
function confirmDeletion(message: string): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(window.confirm(`Delete your Ducat account?\n\n${message}`));
  return new Promise((resolve) => {
    Alert.alert('Delete your Ducat account?', message, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Delete account', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

export default function Settings() {
  const s = useStyles();
  const t = useTheme();
  const session = useSession();
  const live = useLive();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const bottom = useTabBarSpace();

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([session.refresh(), live.refreshCounts()]);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRefreshing(false);
    }
  };

  const signOut = async () => {
    setSigningOut(true);
    await session.signOut();
  };

  const deleteAccount = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const companies = await session.client.accountDeletion();
      if (await confirmDeletion(deletionMessage(companies))) {
        // signed out on success: the root layout shows the welcome screen
        await session.deleteAccount();
        return;
      }
    } catch (err) {
      setError(describeError(err));
    }
    setDeleting(false);
  };

  return (
    <Screen>
      <ScreenHeader title="Settings" />
      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: bottom }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
      >
        {error ? <Note tone="error">{error}</Note> : null}

        <View>
          <SectionLabel>Signed in as</SectionLabel>
          <Card>
            <Row title={session.user?.name ?? ''} subtitle={session.user?.email} />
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

        <Button label="Sign out" variant="secondary" loading={signingOut} disabled={deleting} onPress={() => void signOut()} />

        <View>
          <SectionLabel>Account</SectionLabel>
          <Button
            label="Delete account"
            variant="danger"
            loading={deleting}
            disabled={signingOut}
            onPress={() => void deleteAccount()}
            accessibilityHint="Asks you to confirm, then deletes your Ducat account."
          />
          <Text style={s.hint}>Deletes your account and the books only you own. You will be asked to confirm.</Text>
        </View>
        <Text style={s.version}>Ducat {Constants.expoConfig?.version ?? ''}</Text>
      </ScrollView>
    </Screen>
  );
}
