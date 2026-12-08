import { ScrollView, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CompanyList } from '@/components/CompanyList';
import { Button, Empty, Screen, ScreenHeader } from '@/components/ui';
import { useSession } from '@/lib/session';
import { space, type, useTheme } from '@/lib/theme';

/** Shown after sign-in when the user belongs to several companies, or to none. */
export default function SelectCompany() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { companies, user, selectCompany, signOut } = useSession();

  return (
    <Screen>
      <ScreenHeader title="Choose a company" eyebrow={user?.email} />
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xxl, gap: space.lg }}>
        {companies.length === 0 ? (
          <Empty
            title="No companies yet"
            body="This account is not a member of any company. Create one in the Florin web app, then sign in again."
          />
        ) : (
          <>
            <Text style={[type.body, { color: t.textSecondary, marginHorizontal: space.xs }]}>
              You can switch later in Settings.
            </Text>
            <CompanyList companies={companies} onSelect={(c) => void selectCompany(c.id)} />
          </>
        )}
        <Button label="Sign out" variant="quiet" onPress={() => void signOut()} />
      </ScrollView>
    </Screen>
  );
}
