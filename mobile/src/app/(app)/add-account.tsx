import type { ProviderInfo } from '@florin/shared';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Fragment, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Field } from '@/components/Field';
import { CloseIcon } from '@/components/icons';
import { Button, Card, Hairline, Loading, Note, Row, Screen, SectionLabel, SelectedMark } from '@/components/ui';
import { useLive } from '@/lib/live';
import { describeError, useApi } from '@/lib/session';
import { space, themed, touch, type, useTheme } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  bar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: space.xl,
    paddingRight: space.sm,
  },
  barTitle: { ...type.bodyStrong, color: t.text },
  close: { width: touch, height: touch, alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.xl },
  lead: { ...type.body, color: t.textSecondary },
  form: { gap: space.lg },
  title: { ...type.title, color: t.text },
  detail: { ...type.captionRegular, color: t.textSecondary },
  choice: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.lg, minHeight: touch, gap: space.md },
  choiceLabel: { ...type.body, color: t.text, flex: 1 },
  choiceNote: { ...type.captionRegular, color: t.textTertiary },
  muted: { opacity: 0.45 },
}));

/** Plaid first, as most people's bank is there; sample data last, since it is not for real books. */
const ORDER: Record<string, number> = { plaid: 0, demo: 99 };

/**
 * Connect a bank, card, payment processor or wallet from the phone: the same choices as the web. A provider that
 * takes a key or an address gets a form here; a bank through Plaid opens Plaid's own pages in a browser sheet.
 */
export default function AddAccount() {
  const s = useStyles();
  const t = useTheme();
  const router = useRouter();
  const api = useApi();
  const live = useLive();
  const insets = useSafeAreaInsets();
  const conns = useLoad(() => api.connections(), 0);
  const [chosen, setChosen] = useState<ProviderInfo | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/accounts');
  };

  const done = (name: string) => {
    void live.refreshCounts().catch(() => undefined);
    Alert.alert('Connected', `${name} is connected. Its transactions are coming in now.`);
    close();
  };

  const providers = [...(conns.data?.providerInfo ?? [])].sort((a, b) => (ORDER[a.id] ?? 50) - (ORDER[b.id] ?? 50));

  /** A bank through Plaid: Plaid hosts Link; it comes back into the app, and the server says what was added. */
  const connectPlaid = async (provider: ProviderInfo) => {
    setBusy(provider.id);
    setError(null);
    try {
      const redirect = Linking.createURL('plaid');
      const link = await api.plaidHostedLink(redirect);
      await WebBrowser.openAuthSessionAsync(link.url, redirect);
      // asked whatever the sheet says: someone may finish in Plaid and then close the sheet by hand
      const result = await api.plaidHostedResult(link.linkToken);
      if (!result.publicToken) {
        if (result.finished) setError('Plaid did not add a bank. Try again, or pick your bank again in Plaid.');
        return;
      }
      await api.connect('plaid', { publicToken: result.publicToken });
      done('Your bank');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const connectWith = async (provider: ProviderInfo, credentials: Record<string, string>) => {
    setBusy(provider.id);
    setError(null);
    try {
      await api.connect(provider.id, credentials);
      done(provider.name);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const pick = (provider: ProviderInfo) => {
    if (!provider.available || busy) return;
    if (provider.flow === 'plaid_link') return void connectPlaid(provider);
    if (provider.flow === 'instant') {
      Alert.alert(`Add ${provider.name}?`, provider.description, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Add', onPress: () => void connectWith(provider, {}) },
      ]);
      return;
    }
    setError(null);
    setValues(provider.networks?.length ? { network: provider.networks.find((n) => n.available)?.id ?? '' } : {});
    setChosen(provider);
  };

  const missing = chosen ? chosen.fields.filter((f) => !f.optional && !(values[f.key] ?? '').trim()) : [];

  return (
    <Screen>
      <View style={[s.bar, { marginTop: Platform.OS === 'ios' ? 0 : insets.top }]}>
        <Text style={s.barTitle}>{chosen ? chosen.name : 'Add an account'}</Text>
        <Pressable
          onPress={chosen ? () => setChosen(null) : close}
          accessibilityRole="button"
          accessibilityLabel={chosen ? 'Back to the list' : 'Close'}
          hitSlop={8}
          style={s.close}
        >
          <CloseIcon size={22} color={t.textSecondary} />
        </Pressable>
      </View>
      {conns.loading && !conns.data ? (
        <Loading />
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView
            contentContainerStyle={[s.content, { paddingBottom: Math.max(insets.bottom, space.lg) + space.xl }]}
            keyboardShouldPersistTaps="handled"
          >
            {conns.error ? <Note tone="error">{conns.error}</Note> : null}
            {error ? <Note tone="error">{error}</Note> : null}

            {chosen ? (
              <View style={s.form}>
                <Text style={s.lead}>{chosen.description}</Text>
                {chosen.fields.map((f) =>
                  f.key === 'network' && chosen.networks?.length ? (
                    <View key={f.key}>
                      <SectionLabel>{f.label}</SectionLabel>
                      <Card>
                        {chosen.networks.map((n, i) => (
                          <Fragment key={n.id}>
                            {i > 0 ? <Hairline inset={16} /> : null}
                            <Pressable
                              accessibilityRole="radio"
                              accessibilityState={{ selected: values.network === n.id, disabled: !n.available }}
                              disabled={!n.available}
                              onPress={() => setValues((v) => ({ ...v, network: n.id }))}
                              style={[s.choice, !n.available && s.muted]}
                            >
                              <View style={{ flex: 1 }}>
                                <Text style={s.choiceLabel}>{n.name}</Text>
                                {!n.available && n.note ? <Text style={s.choiceNote}>{n.note}</Text> : null}
                              </View>
                              {values.network === n.id ? <SelectedMark /> : null}
                            </Pressable>
                          </Fragment>
                        ))}
                      </Card>
                    </View>
                  ) : (
                    <Field
                      key={f.key}
                      label={f.optional ? `${f.label} (optional)` : f.label}
                      help={f.help}
                      placeholder={f.placeholder}
                      value={values[f.key] ?? ''}
                      onChangeText={(text) => setValues((v) => ({ ...v, [f.key]: text }))}
                      secureTextEntry={f.secret && !f.multiline}
                      multiline={f.multiline}
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      textContentType="none"
                      style={f.multiline ? { minHeight: 96, textAlignVertical: 'top' } : undefined}
                    />
                  ),
                )}
                {chosen.permissions?.length ? (
                  <Note title="The key needs to be allowed to">{chosen.permissions.map((p) => `• ${p.label}`).join('\n')}</Note>
                ) : null}
                {chosen.allowIps?.length ? (
                  <Note title="If the key is limited to some addresses, allow">{chosen.allowIps.join('\n')}</Note>
                ) : null}
                <Button
                  label={`Connect ${chosen.name}`}
                  loading={busy === chosen.id}
                  disabled={missing.length > 0}
                  onPress={() => {
                    const credentials = Object.fromEntries(
                      Object.entries(values)
                        .map(([k, v]) => [k, v.trim()] as const)
                        .filter(([, v]) => v),
                    );
                    void connectWith(chosen, credentials);
                  }}
                />
              </View>
            ) : (
              <>
                <Text style={s.lead}>Connect a bank, card, payment processor or wallet. Ducat only reads from it, and never moves money.</Text>
                <Card>
                  {providers.map((p, i) => (
                    <Fragment key={p.id}>
                      {i > 0 ? <Hairline inset={16} /> : null}
                      <View style={!p.available ? s.muted : undefined}>
                        <Row
                          title={p.name}
                          subtitle={p.available ? p.description : (p.note ?? 'Not set up on this server.')}
                          onPress={p.available && !busy ? () => pick(p) : undefined}
                          right={busy === p.id ? <Text style={s.detail}>Opening…</Text> : undefined}
                        />
                      </View>
                    </Fragment>
                  ))}
                </Card>
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </Screen>
  );
}
