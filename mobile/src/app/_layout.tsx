import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { Text, View } from 'react-native';

import { Button, Loading, Screen } from '@/components/ui';
import { SessionProvider, useSession } from '@/lib/session';
import { fontSources, navigationFonts, space, type, useTheme } from '@/lib/theme';

// the splash screen stays up until the brand's fonts are in, so no text is drawn in a system face first
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const t = useTheme();
  const [fontsLoaded, fontsError] = useFonts(fontSources);
  // a font that fails to load must not lock the app out: carry on in the system face
  const fontsReady = fontsLoaded || fontsError !== null;

  useEffect(() => {
    if (fontsReady) void SplashScreen.hideAsync();
  }, [fontsReady]);

  // on the web there is no splash screen: hold a blank page in the background colour instead
  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: t.bg }} />;

  return (
    <SessionProvider>
      <Root />
    </SessionProvider>
  );
}

function Root() {
  const t = useTheme();
  const session = useSession();

  // the navigator paints with the same palette, so there is no flash between screens
  const navigationTheme = useMemo(() => {
    const base = t.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: { ...base.colors, primary: t.text, background: t.bg, card: t.surface, text: t.text, border: t.hairline, notification: t.gold },
      fonts: navigationFonts,
    };
  }, [t]);

  let content;
  if (session.status === 'loading') {
    content = (
      <Screen>
        <Loading />
      </Screen>
    );
  } else if (session.status === 'unreachable') {
    content = <Unreachable />;
  } else {
    const signedIn = session.status === 'signedIn';
    const ready = signedIn && session.company !== null;
    content = (
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
        <Stack.Protected guard={ready}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && !ready}>
          <Stack.Screen name="select-company" />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="sign-in" options={{ animation: 'fade', contentStyle: { backgroundColor: '#1E1E1B' } }} />
        </Stack.Protected>
      </Stack>
    );
  }

  return (
    <ThemeProvider value={navigationTheme}>
      {content}
      {/* the first screen is a painting with a dark fade at the top, whatever the theme */}
      <StatusBar style={session.status === 'signedOut' ? 'light' : 'auto'} />
    </ThemeProvider>
  );
}

/** Shown at launch when there is a saved session but the server did not answer. */
function Unreachable() {
  const t = useTheme();
  const { retry, signOut } = useSession();
  return (
    <Screen style={{ justifyContent: 'center', padding: space.xxl, gap: space.md }}>
      <Text style={[type.title, { color: t.text }]}>Can't reach Ducat</Text>
      <Text style={[type.body, { color: t.textSecondary, marginBottom: space.md }]}>
        The server is not answering. Check your connection and try again.
      </Text>
      <Button label="Try again" onPress={retry} />
      <Button label="Sign out" variant="quiet" onPress={() => void signOut()} />
    </Screen>
  );
}
