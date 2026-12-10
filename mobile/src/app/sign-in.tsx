import type { AuthProvider, AuthProviderId } from '@florin/shared';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View, type ColorValue, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { Field } from '@/components/Field';
import { Mark } from '@/components/Mark';
import { Button, Note, Screen } from '@/components/ui';
import { describeError, fetchAuthProviders, useSession } from '@/lib/session';
import { font, space, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xxl, paddingVertical: space.xxl },
  inner: { width: '100%', maxWidth: 420, alignSelf: 'center', gap: space.lg },
  // the headline is centred here; the form below it stays left-aligned
  brand: { alignItems: 'center', gap: space.lg, marginBottom: space.xs },
  name: { ...font('headline', 24, 32), color: t.text, textAlign: 'center', marginBottom: space.md },
  providers: { gap: space.md },
  or: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginVertical: space.xs },
  orLine: { flex: 1, height: 1, backgroundColor: t.hairline },
  orText: { ...type.caption, color: t.textTertiary },
}));

function ProviderMark({ id, color }: { id: AuthProviderId; color: ColorValue }) {
  if (id === 'apple') {
    return (
      <Svg width={18} height={18} viewBox="0 0 24 24">
        <Path
          fill={color}
          d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"
        />
      </Svg>
    );
  }
  return (
    <Svg width={18} height={18} viewBox="0 0 18 18">
      <Path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" />
      <Path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
      <Path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
      <Path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
    </Svg>
  );
}

export default function SignIn() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const session = useSession();

  const [email, setEmail] = useState(session.lastEmail);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<AuthProvider[]>([]);
  const [leaving, setLeaving] = useState<AuthProviderId | null>(null);

  // The browser sheet these open needs the app's own link scheme to come back to, which the web preview lacks.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let alive = true;
    void fetchAuthProviders().then((list) => alive && setProviders(list));
    return () => {
      alive = false;
    };
  }, []);

  const continueWith = async (provider: AuthProvider) => {
    if (busy || leaving) return;
    setError(null);
    if (!provider.enabled) {
      setError(`${provider.name} sign-in is not set up on this server yet. Use your email instead.`);
      return;
    }
    setLeaving(provider.id);
    try {
      await session.signInWithProvider(provider.id);
      // signed in: the root layout swaps this screen out. Closed without finishing: nothing to say.
    } catch (err) {
      setError(describeError(err));
    }
    setLeaving(null);
  };
  const [passkey, setPasskey] = useState(false);
  const withPasskey = async () => {
    if (busy || leaving || passkey) return;
    setError(null);
    setPasskey(true);
    try {
      await session.signInWithPasskey();
    } catch (err) {
      setError(describeError(err));
    }
    setPasskey(false);
  };
  const passwordRef = useRef<TextInputInstance>(null);

  const ready = email.trim().length > 0 && password.length > 0;

  const submit = async () => {
    if (!ready || busy || leaving) return;
    setBusy(true);
    setError(null);
    try {
      // the root layout swaps this screen out once the session is set; false means the key step was closed
      if (!(await session.signIn({ email, password }))) setBusy(false);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={[s.content, { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xxl }]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={s.inner}>
            <View style={s.brand}>
              <Mark size={48} />
              <Text style={s.name} accessibilityRole="header">
                Sign in
              </Text>
            </View>

            {session.notice && !error ? <Note>{session.notice}</Note> : null}
            {error ? <Note tone="error">{error}</Note> : null}

            {providers.length > 0 ? (
              <>
                <View style={s.providers}>
                  {providers.map((p) => (
                    <Button
                      key={p.id}
                      variant="secondary"
                      label={`Continue with ${p.name}`}
                      icon={<ProviderMark id={p.id} color={t.text} />}
                      loading={leaving === p.id}
                      disabled={busy || (leaving !== null && leaving !== p.id)}
                      onPress={() => void continueWith(p)}
                    />
                  ))}
                </View>
                <View style={s.or} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  <View style={s.orLine} />
                  <Text style={s.orText}>or</Text>
                  <View style={s.orLine} />
                </View>
              </>
            ) : null}

            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              keyboardType="email-address"
              textContentType="username"
              returnKeyType="next"
              placeholder="you@company.com"
              onSubmitEditing={() => passwordRef.current?.focus()}
            />
            <Field
              ref={passwordRef}
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="current-password"
              textContentType="password"
              returnKeyType="go"
              onSubmitEditing={submit}
            />

            <Button label="Sign in with email" onPress={submit} loading={busy} disabled={!ready || leaving !== null || passkey} style={{ marginTop: space.sm }} />
            {/* Ducat's passkey page opens in a browser sheet, which needs the app's own link scheme to come back to */}
            {Platform.OS !== 'web' ? (
              <Button
                variant="secondary"
                label="Sign in with a passkey"
                onPress={() => void withPasskey()}
                loading={passkey}
                disabled={busy || leaving !== null}
                accessibilityHint="Opens a browser sheet where you choose your passkey."
              />
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
