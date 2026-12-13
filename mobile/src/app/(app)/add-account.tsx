import type { ProviderInfo } from '@florin/shared';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Fragment, useMemo, useState } from 'react';
import { Alert, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type ImageSourcePropType } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Field } from '@/components/Field';
import { CloseIcon, SearchIcon } from '@/components/icons';
import { Button, Card, Hairline, Loading, Note, Row, Screen, SectionLabel, SelectedMark } from '@/components/ui';
import { useLive } from '@/lib/live';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, noFocusRing, radius, space, themed, touch, type, useTheme } from '@/lib/theme';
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
  search: {
    minHeight: touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    backgroundColor: t.surface,
  },
  searchFocused: { borderColor: t.text },
  searchInput: { flex: 1, ...font('body', 16), color: t.text, paddingVertical: space.md, ...noFocusRing },
  group: { gap: 0 },
  // each provider's own mark, on a white tile so dark marks still show in dark mode
  logo: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderCurve: 'continuous',
    backgroundColor: '#FFFFFF',
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  logoImage: { width: 26, height: 26 },
  logoBlank: { backgroundColor: t.goldSoft, borderColor: t.goldSoft },
  logoLetter: { ...font('semibold', 16, 20), color: t.text },
}));

const LOGOS: Record<string, ImageSourcePropType> = {
  mercury: require('../../../assets/providers/mercury.png'),
  meow: require('../../../assets/providers/meow.png'),
  brex: require('../../../assets/providers/brex.png'),
  ramp: require('../../../assets/providers/ramp.png'),
  stripe: require('../../../assets/providers/stripe.png'),
  stripe_treasury: require('../../../assets/providers/stripe.png'),
  plaid: require('../../../assets/providers/plaid.png'),
  chase: require('../../../assets/providers/chase.png'),
  bankofamerica: require('../../../assets/providers/bankofamerica.png'),
  citi: require('../../../assets/providers/citi.png'),
  wellsfargo: require('../../../assets/providers/wellsfargo.png'),
  amex: require('../../../assets/providers/amex.png'),
  'chain-ethereum': require('../../../assets/providers/ethereum.png'),
  'chain-base': require('../../../assets/providers/base.png'),
  'chain-hyperevm': require('../../../assets/providers/hyperliquid.png'),
  'chain-solana': require('../../../assets/providers/solana.png'),
};

/** The banks people look for by name. Each opens the same Plaid pages as "Other banks", where they pick it. */
const BANKS = [
  { mark: 'chase', name: 'Chase', description: 'Checking, savings and cards.', also: 'jpmorgan jp morgan ink' },
  { mark: 'bankofamerica', name: 'Bank of America', description: 'Checking, savings and cards.', also: 'bofa boa merrill' },
  { mark: 'citi', name: 'Citi', description: 'Checking, savings and cards.', also: 'citibank' },
  { mark: 'wellsfargo', name: 'Wells Fargo', description: 'Checking, savings and cards.', also: 'wf' },
  { mark: 'amex', name: 'American Express', description: 'Business and corporate cards.', also: 'amex' },
];

const GROUPS = [
  { id: 'banks', title: 'Banks' },
  { id: 'cards', title: 'Credit cards' },
  { id: 'processors', title: 'Payment processors' },
  { id: 'chains', title: 'Wallets and blockchains' },
  { id: 'other', title: 'Other' },
] as const;
type GroupId = (typeof GROUPS)[number]['id'];

function groupOf(mark: string): GroupId {
  if (mark.startsWith('chain-')) return 'chains';
  if (mark === 'brex' || mark === 'ramp' || mark === 'amex') return 'cards';
  if (mark === 'stripe') return 'processors';
  if (mark === 'mercury' || mark === 'meow' || mark === 'stripe_treasury' || mark === 'plaid' || BANKS.some((b) => b.mark === mark)) return 'banks';
  return 'other';
}

/** One thing to tap in the list: a provider as the server describes it, a named bank through Plaid, or a wallet's chain. */
interface Choice {
  mark: string;
  provider: ProviderInfo;
  /** What the form starts with, such as the wallet's chain. */
  preset?: Record<string, string>;
  keywords: string;
}

function ProviderLogo({ mark, name }: { mark: string; name: string }) {
  const s = useStyles();
  const logo = LOGOS[mark];
  return (
    <View style={[s.logo, !logo && s.logoBlank]}>
      {logo ? <Image source={logo} style={s.logoImage} resizeMode="contain" /> : <Text style={s.logoLetter}>{name.slice(0, 1).toUpperCase()}</Text>}
    </View>
  );
}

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
  const [query, setQuery] = useState('');
  /** The row tapped, so only it says it is opening when several go through Plaid. */
  const [tapped, setTapped] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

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

  /** Every way to connect: named banks in front of Plaid's "other banks", and a wallet once for each chain. */
  const choices = useMemo<Choice[]>(
    () =>
      providers.flatMap((p): Choice[] => {
        const own: Choice = { mark: p.id, provider: p, keywords: `${p.name} ${p.description}` };
        if (p.id === 'plaid' && p.available) {
          return [
            ...BANKS.map((b) => ({
              mark: b.mark,
              provider: { ...p, name: b.name, description: b.description },
              keywords: `${b.name} ${b.description} ${b.also}`,
            })),
            { ...own, provider: { ...p, name: 'Other banks', description: 'Thousands of US banks and credit unions, through Plaid.' }, keywords: `${own.keywords} other bank credit union plaid` },
          ];
        }
        if (p.id === 'wallet' && p.networks?.length) {
          return p.networks.map((n) => ({
            mark: `chain-${n.id}`,
            provider: {
              ...p,
              name: n.name,
              description: `A wallet on ${n.name}.`,
              available: n.available,
              note: n.note,
              fields: p.fields.filter((f) => f.key !== 'network'),
            },
            preset: { network: n.id },
            keywords: `${n.name} crypto wallet blockchain chain onchain`,
          }));
        }
        return [own];
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conns.data],
  );

  const sections = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const shown = needle ? choices.filter((c) => c.keywords.toLowerCase().includes(needle)) : choices;
    return GROUPS.map((g) => ({ ...g, choices: shown.filter((c) => groupOf(c.mark) === g.id) })).filter((g) => g.choices.length > 0);
  }, [choices, query]);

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

  const pick = ({ mark, provider, preset }: Choice) => {
    if (!provider.available || busy) return;
    setTapped(mark);
    if (provider.flow === 'plaid_link') return void connectPlaid(provider);
    if (provider.flow === 'instant') {
      Alert.alert(`Add ${provider.name}?`, provider.description, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Add', onPress: () => void connectWith(provider, {}) },
      ]);
      return;
    }
    setError(null);
    setValues(preset ?? (provider.networks?.length ? { network: provider.networks.find((n) => n.available)?.id ?? '' } : {}));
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
                <View style={[s.search, searching && s.searchFocused]}>
                  <SearchIcon size={18} color={t.textTertiary} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search banks, cards and more"
                    placeholderTextColor={t.textTertiary}
                    selectionColor={t.text}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    clearButtonMode="while-editing"
                    accessibilityLabel="Search banks, cards and more"
                    onFocus={() => setSearching(true)}
                    onBlur={() => setSearching(false)}
                    style={s.searchInput}
                  />
                </View>
                {sections.length === 0 ? (
                  <Note>{`Nothing matches “${query.trim()}”. Most banks are under Other banks, through Plaid.`}</Note>
                ) : (
                  sections.map((section) => (
                    <View key={section.id} style={s.group}>
                      <SectionLabel>{section.title}</SectionLabel>
                      <Card>
                        {section.choices.map((c, i) => (
                          <Fragment key={c.mark}>
                            {i > 0 ? <Hairline inset={72} /> : null}
                            <View style={!c.provider.available ? s.muted : undefined}>
                              <Row
                                left={<ProviderLogo mark={c.mark} name={c.provider.name} />}
                                title={c.provider.name}
                                subtitle={c.provider.available ? c.provider.description : (c.provider.note ?? 'Not set up on this server.')}
                                onPress={c.provider.available && !busy ? () => pick(c) : undefined}
                                right={busy === c.provider.id && tapped === c.mark ? <Text style={s.detail}>Opening…</Text> : undefined}
                              />
                            </View>
                          </Fragment>
                        ))}
                      </Card>
                    </View>
                  ))
                )}
              </>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}
    </Screen>
  );
}
