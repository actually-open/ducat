import { useRef, useState } from 'react';
import {
  Image,
  Pressable,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  View,
  type TextInputInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Field } from '@/components/Field';
import { Mark } from '@/components/Mark';
import { Button, Note } from '@/components/ui';
import { describeError, LOCAL_SERVER, LOCAL_TEST_ACCOUNT, useSession } from '@/lib/session';
import { font, readable, space, themed } from '@/lib/theme';

const painting = require('../../assets/welcome.jpg');

/** The brand's off white: the wordmark and the words on the painting, whatever the phone's theme. */
const LIGHT = '#F7F7F5';
const INK = '#1E1E1B';

const useStyles = themed((t) => ({
  root: { flex: 1, backgroundColor: INK },
  // sized outright: on the web an image takes its own size unless told otherwise
  painting: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  top: { position: 'absolute', top: 0, left: 0, right: 0, height: 240 },
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0, height: '62%' },
  brand: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: space.xxl },
  // the landing page's lockup: the tile, then the name in the serif, as written rather than in capitals
  name: { ...font('headline', 30, 36), textTransform: 'none', color: LIGHT },
  foot: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: space.xxl },
  inner: { ...readable, maxWidth: 420, alignSelf: 'center', gap: space.lg },
  local: { ...font('medium', 15, 20), color: LIGHT, textAlign: 'center', textDecorationLine: 'underline', paddingVertical: space.sm },
  // the web preview's form, on a card like the web app's sign-in
  card: { backgroundColor: t.surface, borderRadius: 28, padding: space.xl, gap: space.md },
}));

/**
 * The first screen: one of the brand's paintings of Italy across the whole screen, the logo and name at the top, and
 * one button. Continue opens Ducat's own sign-in page in a browser sheet, which offers every way in (email,
 * Google, Apple, a passkey, a security key) and hands the session back to the app when it is done.
 */
export default function SignIn() {
  const s = useStyles();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the browser sheet needs the app's own link scheme to come back to, which the web preview lacks
  const [form, setForm] = useState(false);

  // a local build only: straight in as the account a fresh local database starts with
  const signInAsTest = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await session.signIn(LOCAL_TEST_ACCOUNT);
    } catch (err) {
      setError(describeError(err));
    }
    setBusy(false);
  };

  const start = async () => {
    if (busy) return;
    if (Platform.OS === 'web') {
      setForm(true);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      // signed in: the root layout swaps this screen out. Closed without finishing: nothing to say.
      await session.signInWithBrowser();
    } catch (err) {
      setError(describeError(err));
    }
    setBusy(false);
  };

  return (
    <View style={s.root}>
      <Image source={painting} style={s.painting} resizeMode="cover" accessibilityIgnoresInvertColors />
      <Shade id="top" style={s.top} stops={[0.55, 0.2, 0]} />
      <Shade id="bottom" style={s.bottom} stops={[0, 0.45, 0.85]} />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl }}
          keyboardShouldPersistTaps="handled"
          bounces={false}
        >
          <View style={s.brand} accessible accessibilityRole="header" accessibilityLabel="Ducat">
            <Mark size={44} tile={LIGHT} symbol={INK} />
            <Text style={s.name}>Ducat</Text>
          </View>

          <View style={s.foot}>
            <View style={s.inner}>
              {form ? (
                <EmailForm />
              ) : (
                <>
                  {session.notice && !error ? <Note>{session.notice}</Note> : null}
                  {error ? <Note tone="error">{error}</Note> : null}
                  <Button
                    variant="inverse"
                    label="Continue"
                    onPress={() => void start()}
                    loading={busy}
                    accessibilityHint="Opens Ducat's sign-in page in a browser sheet."
                    style={{ marginTop: space.sm }}
                  />
                  {LOCAL_SERVER ? (
                    <Pressable onPress={() => void signInAsTest()} disabled={busy} accessibilityRole="button">
                      <Text style={s.local}>Use the local test account</Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/** A vertical fade to the painting's dark, so the words on it can be read: `stops` are opacities, top to bottom. */
function Shade({ id: name, style, stops }: { id: string; style: object; stops: number[] }) {
  const id = `ducat-shade-${name}`;
  return (
    <View style={style} pointerEvents="none">
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            {stops.map((opacity, i) => (
              <Stop key={i} offset={i / (stops.length - 1)} stopColor={INK} stopOpacity={opacity} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

/** Email and password, for the web preview only, where there is no browser sheet to open. */
function EmailForm() {
  const s = useStyles();
  const session = useSession();
  const [email, setEmail] = useState(session.lastEmail);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  const ready = email.trim().length > 0 && password.length > 0;

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      // the root layout swaps this screen out once the session is set
      if (!(await session.signIn({ email, password }))) setBusy(false);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  };

  return (
    <View style={s.card}>
      {error ? <Note tone="error">{error}</Note> : null}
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
      <Button label="Sign in with email" onPress={submit} loading={busy} disabled={!ready} style={{ marginTop: space.xs }} />
    </View>
  );
}
