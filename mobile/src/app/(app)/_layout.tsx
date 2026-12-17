import { Stack } from 'expo-router';

import { Banner } from '@/components/Banner';
import { Preloader } from '@/components/Preloader';
import { LiveProvider } from '@/lib/live';
import { NotifyProvider } from '@/lib/notify';
import { ReviewProvider } from '@/lib/review';
import { useSession } from '@/lib/session';
import { useTheme } from '@/lib/theme';

// a deep link straight to a transaction still has the tabs underneath it
export const unstable_settings = { anchor: '(tabs)' };

/** Everything behind sign-in, for one company at a time. */
export default function AppLayout() {
  const t = useTheme();
  const { company } = useSession();
  // signing out clears the company a moment before the root layout swaps this out
  if (!company) return null;

  return (
    <NotifyProvider>
      {/* keyed by company: switching starts a fresh event stream, inbox and counts */}
      <LiveProvider key={company.id}>
        <ReviewProvider>
          <Preloader />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="transaction/[id]" options={{ presentation: 'modal' }} />
            <Stack.Screen name="add-account" options={{ presentation: 'modal' }} />
          </Stack>
          <Banner />
        </ReviewProvider>
      </LiveProvider>
    </NotifyProvider>
  );
}
