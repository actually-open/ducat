import { formatDate, formatMoney, type Account, type AccountType, type SourceTransaction } from '@florin/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CloseIcon, SearchIcon } from '@/components/icons';
import { Button, Card, Hairline, Loading, Note, Screen, SectionLabel, SelectedMark } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useReview, type Resolution } from '@/lib/review';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, noFocusRing, radius, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';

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
  close: {
    width: touch,
    height: touch,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: space.lg,
    paddingBottom: space.xxl,
    gap: space.xl,
  },
  // the transaction itself: who, how much, and where it stands, centred like a receipt's head
  hero: { alignItems: 'center', paddingTop: space.md, gap: 6 },
  avatar: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.goldSoft,
    marginBottom: 6,
  },
  avatarText: { ...font('semibold', 20, 24), color: t.text },
  merchant: { ...type.title, color: t.text, textAlign: 'center' },
  amount: { ...font('semibold', 40, 48), ...tabular },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginTop: 2,
  },
  chipDot: { width: 7, height: 7, borderRadius: 4 },
  chipText: { ...type.captionStrong },
  details: { paddingHorizontal: space.lg },
  detail: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: space.lg,
    paddingVertical: 12,
  },
  detailLabel: { ...type.small, color: t.textSecondary },
  detailValue: {
    ...type.smallMedium,
    color: t.text,
    flexShrink: 1,
    textAlign: 'right',
  },
  suggestion: { padding: space.lg, gap: space.md },
  suggestionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  suggestionLabel: { ...type.overline, color: t.textSecondary },
  confidence: {
    ...type.captionStrong,
    ...tabular,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  suggestionName: { ...type.title, color: t.text },
  suggestionWhy: { ...type.small, color: t.textSecondary, marginTop: 4 },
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
    marginBottom: space.md,
  },
  searchFocused: { borderColor: t.text },
  searchInput: {
    flex: 1,
    ...font('body', 16),
    color: t.text,
    paddingVertical: space.md,
    ...noFocusRing,
  },
  group: {
    ...type.caption,
    color: t.textSecondary,
    marginTop: space.md,
    marginBottom: 6,
    marginLeft: space.xs,
  },
  account: {
    minHeight: touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
  },
  accountSelected: { backgroundColor: t.goldSoft },
  accountPressed: { backgroundColor: t.pressed },
  accountCode: { ...type.small, ...tabular, color: t.textTertiary, width: 40 },
  accountName: { ...type.body, color: t.text, flex: 1 },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.xs,
    backgroundColor: t.bg,
    borderTopWidth: hairlineWidth,
    borderTopColor: t.hairline,
  },
  confirmText: {
    ...type.small,
    color: t.textSecondary,
    textAlign: 'center',
    marginBottom: space.sm,
  },
  confirmRow: { flexDirection: 'row', gap: space.md },
}));

const groupLabels: Record<AccountType, string> = {
  expense: 'Expenses',
  cogs: 'Cost of goods sold',
  other_expense: 'Other expenses',
  income: 'Income',
  other_income: 'Other income',
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
};
/** The likely categories come first: spending for money out, income for money in. */
const orderOut: AccountType[] = ['expense', 'cogs', 'other_expense', 'asset', 'liability', 'equity', 'income', 'other_income'];
const orderIn: AccountType[] = ['income', 'other_income', 'asset', 'liability', 'equity', 'expense', 'cogs', 'other_expense'];

/** Up to two letters for the merchant's badge: 'Pacific Design' is PD, 'Loop' is L. */
function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

const statusLabel: Record<SourceTransaction['status'], string> = {
  needs_review: 'Needs review',
  pending: 'Pending at the bank',
  proposed: 'Proposal open',
  posted: 'Posted',
  excluded: 'Excluded',
};

const statusText: Record<SourceTransaction['status'], string> = {
  needs_review: '',
  pending: 'This card authorization has not settled yet, so it cannot be categorized.',
  proposed: 'An agent has proposed a category for this. Approve or reject it under Proposals.',
  posted: 'This transaction is already on the books.',
  excluded: 'This transaction is excluded from the books.',
};

export default function TransactionScreen() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApi();
  const live = useLive();
  const review = useReview();

  const listed = review.items.find((item) => item.id === id);
  // a snapshot, so the screen keeps its content while it closes after the row is removed
  const [txn, setTxn] = useState<SourceTransaction | null>(listed ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Account | null>(null);
  const [confirmingExclude, setConfirmingExclude] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (listed) {
      setTxn(listed);
      return;
    }
    if (txn?.id === id) return;
    // opened from a banner or a link: not in the loaded page of the inbox
    let cancelled = false;
    setLoadError(null);
    api
      .transaction(id)
      .then((found) => {
        if (!cancelled) setTxn(found);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(describeError(err));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, listed, api]);

  const { accounts, loadAccounts } = review;
  useEffect(() => {
    if (!accounts) loadAccounts();
  }, [accounts, loadAccounts]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/review');
  };

  const act = (resolution: Resolution) => {
    if (!txn) return;
    close();
    review.resolve(txn, resolution);
  };

  const groups = useMemo(() => {
    if (!accounts || !txn) return [];
    const needle = query.trim().toLowerCase();
    const usable = accounts.filter(
      (a) =>
        a.isActive && a.id !== txn.ledgerAccountId && (!needle || a.name.toLowerCase().includes(needle) || a.code.toLowerCase().includes(needle)),
    );
    return (txn.amount > 0 ? orderIn : orderOut)
      .map((kind) => ({
        kind,
        label: groupLabels[kind],
        accounts: usable.filter((a) => a.type === kind),
      }))
      .filter((g) => g.accounts.length > 0);
  }, [accounts, txn, query]);

  const actionable = txn?.status === 'needs_review' && live.canPost;
  const suggestion = txn?.suggestion ?? null;

  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[s.bar, { marginTop: Platform.OS === 'ios' ? 0 : insets.top }]}>
          <Text style={s.barTitle} accessibilityRole="header">
            Transaction
          </Text>
          <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} style={s.close}>
            <CloseIcon size={22} color={t.textSecondary} />
          </Pressable>
        </View>

        {!txn ? (
          loadError ? (
            <View style={{ padding: space.lg }}>
              <Note tone="error" title="Couldn't open this transaction">
                {loadError}
              </Note>
            </View>
          ) : (
            <Loading />
          )
        ) : (
          <>
            <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
              <View style={s.hero}>
                <View style={s.avatar}>
                  <Text style={s.avatarText}>{initials(txn.merchantName ?? txn.description)}</Text>
                </View>
                <Text style={s.merchant} numberOfLines={2}>
                  {txn.merchantName ?? txn.description}
                </Text>
                <Text style={[s.amount, { color: txn.amount > 0 ? t.positive : t.text }]} numberOfLines={1} adjustsFontSizeToFit>
                  {formatMoney(txn.amount, txn.currency, { sign: true })}
                </Text>
                {(() => {
                  const tone =
                    txn.status === 'posted'
                      ? t.positive
                      : txn.status === 'needs_review'
                        ? t.gold
                        : txn.status === 'excluded'
                          ? t.textTertiary
                          : t.textSecondary;
                  const soft = txn.status === 'posted' ? t.positiveSoft : txn.status === 'needs_review' ? t.goldSoft : t.sunken;
                  return (
                    <View style={[s.chip, { backgroundColor: soft }]}>
                      <View style={[s.chipDot, { backgroundColor: tone }]} />
                      <Text style={[s.chipText, { color: t.text }]}>{statusLabel[txn.status]}</Text>
                    </View>
                  );
                })()}
              </View>

              <Card style={s.details}>
                {[
                  ['Date', formatDate(txn.date)],
                  ['Account', txn.sourceAccountName],
                  ['Direction', txn.amount > 0 ? 'Money in' : 'Money out'],
                  ...(txn.merchantName && txn.description && txn.description.toLowerCase() !== txn.merchantName.toLowerCase()
                    ? [['Bank description', txn.description]]
                    : []),
                  ...(txn.category.length > 0 ? [['Category', txn.category.map((c) => c.accountName).join(', ')]] : []),
                ].map(([label, value], i) => (
                  <View key={label}>
                    {i > 0 ? <Hairline /> : null}
                    <View style={s.detail}>
                      <Text style={s.detailLabel}>{label}</Text>
                      <Text style={s.detailValue} numberOfLines={3}>
                        {value}
                      </Text>
                    </View>
                  </View>
                ))}
              </Card>

              {txn.status === 'posted' ? null : txn.status !== 'needs_review' ? (
                <Note>{statusText[txn.status]}</Note>
              ) : !live.canPost ? (
                <Note>You have view-only access to this company, so you can look but not categorize.</Note>
              ) : null}

              {actionable && suggestion ? (
                <Card style={s.suggestion}>
                  <View style={{ gap: 4 }}>
                    <View style={s.suggestionHead}>
                      <Text style={s.suggestionLabel}>Suggested category</Text>
                      <Text
                        style={[
                          s.confidence,
                          suggestion.confidence >= 0.8
                            ? {
                                backgroundColor: t.positiveSoft,
                                color: t.positive,
                              }
                            : { backgroundColor: t.goldSoft, color: t.text },
                        ]}
                      >
                        {Math.round(suggestion.confidence * 100)}%
                      </Text>
                    </View>
                    <Text style={s.suggestionName}>
                      {suggestion.accountName ?? (suggestion.method === 'transfer' ? 'Transfer between accounts' : 'A category')}
                    </Text>
                    {suggestion.reason ? <Text style={s.suggestionWhy}>{suggestion.reason}</Text> : null}
                  </View>
                  <Button label="Accept suggestion" onPress={() => act({ kind: 'accept' })} />
                </Card>
              ) : null}

              {actionable ? (
                <View>
                  <SectionLabel>{suggestion ? 'Or choose a category' : 'Choose a category'}</SectionLabel>
                  <View style={[s.search, searching && s.searchFocused]}>
                    <SearchIcon size={18} color={t.textTertiary} />
                    <TextInput
                      value={query}
                      onChangeText={setQuery}
                      placeholder="Search accounts"
                      placeholderTextColor={t.textTertiary}
                      selectionColor={t.text}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="search"
                      clearButtonMode="while-editing"
                      accessibilityLabel="Search accounts"
                      onFocus={() => setSearching(true)}
                      onBlur={() => setSearching(false)}
                      style={s.searchInput}
                    />
                  </View>

                  {review.accountsError ? (
                    <View style={{ gap: space.md }}>
                      <Note tone="error" title="Couldn't load the chart of accounts">
                        {review.accountsError}
                      </Note>
                      <Button label="Try again" variant="secondary" onPress={loadAccounts} />
                    </View>
                  ) : !accounts ? (
                    <View style={{ height: 120 }}>
                      <Loading />
                    </View>
                  ) : groups.length === 0 ? (
                    <Note>No account matches "{query.trim()}".</Note>
                  ) : (
                    groups.map((group, index) => (
                      <View key={group.kind}>
                        <Text style={[s.group, index === 0 && { marginTop: 0 }]}>{group.label}</Text>
                        <Card>
                          {group.accounts.map((account, i) => {
                            const isSelected = selected?.id === account.id;
                            return (
                              <View key={account.id}>
                                {i > 0 ? <Hairline inset={16} /> : null}
                                <Pressable
                                  onPress={() => {
                                    setSelected(isSelected ? null : account);
                                    setConfirmingExclude(false);
                                  }}
                                  accessibilityRole="radio"
                                  accessibilityState={{ selected: isSelected }}
                                  accessibilityLabel={`${account.name}, account ${account.code}`}
                                  style={({ pressed }) => [s.account, isSelected ? s.accountSelected : pressed && s.accountPressed]}
                                >
                                  <Text style={s.accountCode}>{account.code}</Text>
                                  <Text style={s.accountName} numberOfLines={1}>
                                    {account.name}
                                  </Text>
                                  {isSelected ? <SelectedMark size={20} /> : null}
                                </Pressable>
                              </View>
                            );
                          })}
                        </Card>
                      </View>
                    ))
                  )}
                </View>
              ) : null}
            </ScrollView>

            {actionable ? (
              <View style={[s.footer, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
                {confirmingExclude ? (
                  <>
                    <Text style={s.confirmText}>Exclude this transaction? It leaves the inbox and is not posted to the books.</Text>
                    <View style={s.confirmRow}>
                      <Button label="Keep" variant="secondary" style={{ flex: 1 }} onPress={() => setConfirmingExclude(false)} />
                      <Button label="Exclude" variant="danger" style={{ flex: 1 }} onPress={() => act({ kind: 'exclude' })} />
                    </View>
                  </>
                ) : (
                  <>
                    <Button
                      label={selected ? `Categorize as ${selected.name}` : 'Choose a category above'}
                      disabled={!selected}
                      onPress={() => selected && act({ kind: 'categorize', account: selected })}
                    />
                    <Button
                      label="Exclude from the books"
                      variant="quiet"
                      onPress={() => setConfirmingExclude(true)}
                      accessibilityHint="Asks you to confirm"
                    />
                  </>
                )}
              </View>
            ) : null}
          </>
        )}
      </KeyboardAvoidingView>
    </Screen>
  );
}
