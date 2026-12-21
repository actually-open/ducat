import { betweenWallets, cryptoMoves, formatExactWhen, formatMoney, type Account, type SourceTransaction, transactionAccount, transactionTitle } from '@florin/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { CategorySheet } from '@/components/CategorySheet';
import { ChevronRight, CloseIcon } from '@/components/icons';
import { CryptoDetails } from '@/components/CryptoDetails';
import { TransactionLogo } from '@/components/Logo';
import { Bone, CardBones, Placeholder, RowBones } from '@/components/Skeleton';
import { Button, Card, Hairline, Note, Screen, SectionLabel } from '@/components/ui';
import { peek } from '@/lib/cache';
import { useLive } from '@/lib/live';
import { chainLogos } from '@/lib/providerLogos';
import { openedKey } from '@/lib/queries';
import { useReview, type Resolution } from '@/lib/review';
import { describeError, useApi } from '@/lib/session';
import { font, hairlineWidth, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  bar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingRight: space.sm,
  },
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
  hero: { alignItems: 'center', gap: 6 },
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
  logo: { marginBottom: 6 },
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
  // the category in force, or the prompt to choose one; opens the sheet
  picker: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  pickerPressed: { backgroundColor: t.pressed },
  pickerText: { flex: 1, gap: 2 },
  pickerLabel: { ...type.small, color: t.textSecondary },
  pickerValue: { ...type.bodyStrong, color: t.text },
  pickerPlaceholder: { ...type.body, color: t.textTertiary },
  pickerAction: { ...type.smallMedium, color: t.textSecondary },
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

/**
 * Measures its own room: usually a sheet below the clock, but opened from a link with the app closed it can fill the
 * screen, and then its bar must clear the clock. The app's own insets are the whole screen's and cannot tell.
 */
export default function TransactionScreen() {
  return (
    <SafeAreaProvider>
      <Transaction />
    </SafeAreaProvider>
  );
}

function Transaction() {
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
  const [txn, setTxn] = useState<SourceTransaction | null>(() => listed ?? peek<SourceTransaction>(openedKey(api, id)));
  // the row that was tapped is shown at once, and read again behind it
  const fromRow = useRef(!listed && txn !== null);
  const changed = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Account | null>(null);
  const [confirmingExclude, setConfirmingExclude] = useState(false);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (listed) {
      setTxn(listed);
      return;
    }
    if (txn?.id === id && !fromRow.current) return;
    // opened from a banner or a link: not in the loaded page of the inbox
    let cancelled = false;
    setLoadError(null);
    api
      .transaction(id)
      .then((found) => {
        fromRow.current = false;
        if (!cancelled && !changed.current) setTxn(found);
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

  /** A posted transaction booked to one category can be moved to another: the entry is reversed and booked again. */
  const changeCategory = async (account: Account) => {
    if (!txn) return;
    const current = txn.category[0];
    setPicking(false);
    if (current?.accountId === account.id) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await api.recategorize(txn.id, {
        accountId: account.id,
        classId: current?.classId ?? null,
        departmentId: current?.departmentId ?? null,
      });
      changed.current = true;
      setTxn(updated);
    } catch (err) {
      setSaveError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  // a wallet's row is booked from Awaken's ledger: only what was sent or received for something takes a category
  const crypto = txn?.cryptoTransactionId ?? null;
  const explorers = (txn?.crypto?.onchain.length ? txn.crypto.onchain : txn?.onchain ? [txn.onchain] : []).filter((ref) => ref.explorerUrl);
  const crossed = [...new Set((txn?.crypto?.wallets ?? []).map((w) => w.networkName).filter((n): n is string => !!n))];
  const networks = crossed.length ? crossed : txn?.onchain?.networkName ? [txn.onchain.networkName] : [];
  const actionable = txn?.status === 'needs_review' && live.canPost && !crypto;
  const suggestion = txn?.suggestion ?? null;
  // splits are changed on the web, where each line has room for its amount
  const changeable = txn?.status === 'posted' && live.canPost && txn.category.length === 1 && (!crypto || txn.cryptoPayment);
  const pickerOpen = picking && (actionable || changeable);

  return (
    <Screen>
      <View style={{ flex: 1 }}>
        <View style={[s.bar, { marginTop: insets.top }]}>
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
            <Placeholder label="Loading the transaction" style={s.content}>
              <View style={s.hero}>
                <Bone width={60} height={60} round={30} style={{ marginBottom: 6 }} />
                <Bone width={150} height={18} />
                <Bone width={190} height={36} round={8} style={{ marginVertical: 6 }} />
                <Bone width={84} height={24} round={12} />
              </View>
              <CardBones>
                <RowBones count={4} logo={0} note={false} height={44} />
              </CardBones>
            </Placeholder>
          )
        ) : (
          <>
            <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
              <View style={s.hero}>
                {txn.logo || chainLogos(txn).length ? (
                  <View style={s.logo}>
                    <TransactionLogo txn={txn} size={60} />
                  </View>
                ) : (
                  <View style={s.avatar}>
                    <Text style={s.avatarText}>{initials(transactionTitle(txn))}</Text>
                  </View>
                )}
                <Text style={s.merchant} numberOfLines={2} accessibilityRole="header">
                  {transactionTitle(txn)}
                </Text>
                <Text style={[s.amount, { color: txn.amount > 0 && !betweenWallets(txn) ? t.positive : t.text }]} numberOfLines={1} adjustsFontSizeToFit>
                  {betweenWallets(txn) ? formatMoney(Math.abs(txn.amount), txn.currency) : formatMoney(txn.amount, txn.currency, { sign: true })}
                </Text>
                {cryptoMoves(txn) ? <Text style={s.detailLabel}>{cryptoMoves(txn)}</Text> : null}
                {(() => {
                  const tone =
                    txn.status === 'posted'
                      ? t.positive
                      : txn.inTransit
                        ? t.textSecondary
                        : txn.status === 'needs_review'
                        ? t.gold
                        : txn.status === 'excluded'
                          ? t.textTertiary
                          : t.textSecondary;
                  const soft = txn.status === 'posted' ? t.positiveSoft : txn.inTransit ? t.sunken : txn.status === 'needs_review' ? t.goldSoft : t.sunken;
                  return (
                    <View style={[s.chip, { backgroundColor: soft }]}>
                      <View style={[s.chipDot, { backgroundColor: tone }]} />
                      <Text style={[s.chipText, { color: t.text }]}>{txn.inTransit ? 'Transfer in transit' : statusLabel[txn.status]}</Text>
                    </View>
                  );
                })()}
              </View>

              <Card style={s.details}>
                {[
                  ['Date', formatExactWhen(txn.date, txn.occurredAt, live.company?.timeZone)],
                  ['Account', transactionAccount(txn)],
                  ...(networks.length ? [[networks.length > 1 ? 'Networks' : 'Network', networks.join(', ')]] : []),
                  ...(betweenWallets(txn) ? [] : [['Direction', txn.amount > 0 ? 'Money in' : 'Money out']]),
                  ...(txn.merchantName && txn.description && txn.description.toLowerCase() !== txn.merchantName.toLowerCase()
                    ? [['Bank description', txn.description]]
                    : []),
                  ...(txn.category.length > 0 && !changeable ? [['Category', betweenWallets(txn) && txn.category.length === 1 ? 'Between your wallets' : txn.category.map((c) => c.accountName).join(', ')]] : []),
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
                {explorers.map((ref) => (
                  <Fragment key={ref.explorerUrl}>
                    <Hairline />
                    <Pressable
                      onPress={() => void WebBrowser.openBrowserAsync(ref.explorerUrl!).catch(() => undefined)}
                      accessibilityRole="link"
                      style={s.detail}
                    >
                      <Text style={s.detailLabel}>Transaction</Text>
                      <Text style={s.detailValue}>View in {ref.explorerName ?? 'explorer'}</Text>
                    </Pressable>
                  </Fragment>
                ))}
              </Card>

              {txn.inTransit ? (
                <Note>This is money moving between your own accounts, and the other side has not arrived yet. It is recorded as a transfer when it does.</Note>
              ) : txn.status === 'posted' || crypto ? null : txn.status !== 'needs_review' ? (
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

              {actionable || changeable ? (
                <View>
                  <SectionLabel>{actionable ? (suggestion ? 'Or choose a category' : 'Choose a category') : crypto ? (txn.amount < 0 ? 'What was this for?' : 'What was this from?') : 'Category'}</SectionLabel>
                  <Card>
                    <Pressable
                      onPress={() => {
                        setPicking(true);
                        setConfirmingExclude(false);
                      }}
                      disabled={saving}
                      accessibilityRole="button"
                      accessibilityLabel={
                        actionable
                          ? selected
                            ? `Category: ${selected.name}. Change`
                            : 'Choose a category'
                          : `Category: ${txn.category[0]?.accountName}. Change`
                      }
                      accessibilityHint="Opens the list of categories"
                      style={({ pressed }) => [s.picker, pressed && s.pickerPressed]}
                    >
                      <View style={s.pickerText}>
                        {actionable ? (
                          selected ? (
                            <>
                              <Text style={s.pickerLabel}>Category</Text>
                              <Text style={s.pickerValue} numberOfLines={1}>
                                {selected.name}
                              </Text>
                            </>
                          ) : (
                            <Text style={s.pickerPlaceholder}>Choose from the chart of accounts</Text>
                          )
                        ) : (
                          <>
                            <Text style={s.pickerLabel}>{txn.category[0]?.accountCode}</Text>
                            <Text style={s.pickerValue} numberOfLines={1}>
                              {txn.category[0]?.accountName}
                            </Text>
                          </>
                        )}
                      </View>
                      {saving ? (
                        <Text style={s.pickerAction}>Saving…</Text>
                      ) : (
                        <>
                          {selected || changeable ? <Text style={s.pickerAction}>Change</Text> : null}
                          <ChevronRight size={18} color={t.textTertiary} />
                        </>
                      )}
                    </Pressable>
                  </Card>
                  {saveError ? (
                    <View style={{ marginTop: space.md }}>
                      <Note tone="error" title="Couldn't change the category">
                        {saveError}
                      </Note>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {crypto ? <CryptoDetails key={txn.entryId} id={crypto} currency={txn.currency || 'USD'} /> : null}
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
                      label={selected ? `Categorize as ${selected.name}` : 'Choose a category'}
                      onPress={() => (selected ? act({ kind: 'categorize', account: selected }) : setPicking(true))}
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
      </View>
      {txn ? (
        <CategorySheet
          visible={pickerOpen}
          accounts={accounts}
          accountsError={review.accountsError}
          onRetry={loadAccounts}
          moneyIn={txn.amount > 0}
          sourceAccountId={txn.ledgerAccountId}
          selectedId={actionable ? selected?.id : txn.category[0]?.accountId}
          title={changeable ? 'Change category' : 'Choose a category'}
          onSelect={(account) => {
            if (actionable) {
              setSelected(account);
              setPicking(false);
            } else void changeCategory(account);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </Screen>
  );
}
