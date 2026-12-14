import Constants from 'expo-constants';
import { useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';

import { CompanyList } from '@/components/CompanyList';
import { useTabBarSpace } from '@/components/TabBar';
import { TextPreferences, useMessageLinks } from '@/components/TextDucat';
import { Button, Card, Note, Row, Screen, ScreenHeader, SectionLabel } from '@/components/ui';
import { useLive } from '@/lib/live';
import { describeError, useSession } from '@/lib/session';
import { readable, space, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xl, ...readable },
  version: { ...type.captionRegular, color: t.textTertiary, textAlign: 'center' },
}));

export default function Settings() {
  const s = useStyles();
  const t = useTheme();
  const session = useSession();
  const live = useLive();
  const messaging = useMessageLinks();
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const bottom = useTabBarSpace();

  const refresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([session.refresh(), live.refreshCounts(), messaging.refresh()]);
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

        <Button label="Sign out" variant="danger" loading={signingOut} onPress={() => void signOut()} />
        <Text style={s.version}>Ducat {Constants.expoConfig?.version ?? ''}</Text>
      </ScrollView>
    </Screen>
  );
}
