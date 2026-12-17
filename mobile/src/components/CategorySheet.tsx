import type { Account, AccountType } from '@florin/shared';
import { useEffect, useMemo, useState } from 'react';
import { Animated, BackHandler, Easing, PanResponder, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { hairlineWidth, font, noFocusRing, radius, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';

import { CloseIcon, SearchIcon } from './icons';
import { CardBones, LabelBone, Placeholder, RowBones } from './Skeleton';
import { Button, Card, Hairline, Note, SelectedMark } from './ui';

const useStyles = themed((t) => ({
  // over the screen it belongs to, not a modal of its own: a modal opened from a screen that is itself a
  // native modal (the transaction) never appeared on iOS
  root: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'flex-end', zIndex: 10, elevation: 10 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.overlay },
  sheet: {
    backgroundColor: t.bg,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderCurve: 'continuous',
    borderWidth: hairlineWidth,
    borderBottomWidth: 0,
    borderColor: t.hairline,
    overflow: 'hidden',
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  // the part a finger can drag down to put the sheet away
  handleArea: { paddingTop: space.sm },
  grabber: { alignSelf: 'center', width: 38, height: 5, borderRadius: 3, backgroundColor: t.line, marginBottom: space.sm },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: space.xl,
    paddingRight: space.sm,
  },
  title: { ...type.bodyStrong, color: t.text },
  close: { width: touch, height: touch, alignItems: 'center', justifyContent: 'center' },
  search: {
    minHeight: touch,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    marginHorizontal: space.lg,
    marginTop: space.xs,
    marginBottom: space.sm,
    borderRadius: radius.md,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    backgroundColor: t.surface,
  },
  searchFocused: { borderColor: t.text },
  searchInput: { flex: 1, ...font('body', 16), color: t.text, paddingVertical: space.md, ...noFocusRing },
  list: { paddingHorizontal: space.lg, paddingTop: space.xs },
  group: { ...type.caption, color: t.textSecondary, marginTop: space.lg, marginBottom: 6, marginLeft: space.xs },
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

interface CategorySheetProps {
  visible: boolean;
  /** The chart of accounts, or null while it loads. */
  accounts: Account[] | null;
  accountsError?: string | null;
  onRetry?: () => void;
  /** Money in puts income first; money out puts spending first. */
  moneyIn: boolean;
  /** The bank or card account the money moved through: never its own category. */
  sourceAccountId?: string | null;
  /** The category in force, marked in the list. */
  selectedId?: string | null;
  title?: string;
  onSelect: (account: Account) => void;
  onClose: () => void;
}

/**
 * The chart of accounts in a sheet that slides up from the bottom: search at the top, then every
 * category grouped by kind, to scroll through and tap one. Drag the top down or tap outside to close.
 */
export function CategorySheet({
  visible,
  accounts,
  accountsError,
  onRetry,
  moneyIn,
  sourceAccountId,
  selectedId,
  title = 'Choose a category',
  onSelect,
  onClose,
}: CategorySheetProps) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const sheetHeight = Math.round(Math.min(height * 0.86, height - insets.top - space.lg));

  const [mounted, setMounted] = useState(visible);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [slide] = useState(() => new Animated.Value(sheetHeight)); // 0 is fully up
  const [fade] = useState(() => new Animated.Value(0));
  // opening mounts the modal and starts with an empty search; closing unmounts it once the slide out ends
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setMounted(true);
      setQuery('');
    }
  }

  // in: rise with a spring; out: drop, then take the modal away
  useEffect(() => {
    if (visible) {
      slide.setValue(sheetHeight);
      fade.setValue(0);
      Animated.parallel([
        Animated.spring(slide, { toValue: 0, damping: 26, stiffness: 260, mass: 0.9, useNativeDriver: true }),
        Animated.timing(fade, { toValue: 1, duration: 220, useNativeDriver: true }),
      ]).start();
    } else if (mounted) {
      Animated.parallel([
        Animated.timing(slide, { toValue: sheetHeight, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
        Animated.timing(fade, { toValue: 0, duration: 220, useNativeDriver: true }),
        // cut short by opening again, it must not take the sheet away
      ]).start(({ finished }) => finished && setMounted(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // dragging the top of the sheet: follows the finger down, and closes past a third or on a flick
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => slide.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_, g) => {
          if (g.dy > sheetHeight / 3 || g.vy > 1.2) onClose();
          else Animated.spring(slide, { toValue: 0, damping: 24, stiffness: 300, useNativeDriver: true }).start();
        },
        onPanResponderTerminate: () => Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start(),
      }),
    [slide, sheetHeight, onClose],
  );

  const groups = useMemo(() => {
    if (!accounts) return [];
    const needle = query.trim().toLowerCase();
    const usable = accounts.filter(
      (a) => a.isActive && a.id !== sourceAccountId && (!needle || a.name.toLowerCase().includes(needle) || a.code.toLowerCase().includes(needle)),
    );
    return (moneyIn ? orderIn : orderOut)
      .map((kind) => ({ kind, label: groupLabels[kind], accounts: usable.filter((a) => a.type === kind) }))
      .filter((g) => g.accounts.length > 0);
  }, [accounts, query, moneyIn, sourceAccountId]);

  // Android's back button closes the sheet before it closes the screen
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  if (!mounted) return null;

  return (
    <View style={s.root}>
      <Animated.View style={[s.backdrop, { opacity: fade }]}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <Animated.View style={[s.sheet, { height: sheetHeight, transform: [{ translateY: slide }] }]} accessibilityViewIsModal>
        <View {...pan.panHandlers} style={s.handleArea}>
          <View style={s.grabber} />
          <View style={s.head}>
            <Text style={s.title} accessibilityRole="header">
              {title}
            </Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} style={s.close}>
              <CloseIcon size={22} color={t.textSecondary} />
            </Pressable>
          </View>
        </View>

        <View style={[s.search, searching && s.searchFocused]}>
          <SearchIcon size={18} color={t.textTertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search categories"
            placeholderTextColor={t.textTertiary}
            selectionColor={t.text}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            accessibilityLabel="Search categories"
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            style={s.searchInput}
          />
        </View>

        {accountsError ? (
          <View style={{ padding: space.lg, gap: space.md }}>
            <Note tone="error" title="Couldn't load the chart of accounts">
              {accountsError}
            </Note>
            {onRetry ? <Button label="Try again" variant="secondary" onPress={onRetry} /> : null}
          </View>
        ) : !accounts ? (
          <Placeholder label="Loading categories" style={[s.list, { gap: space.lg, paddingTop: space.sm }]}>
            {[5, 4].map((count, i) => (
              <View key={i}>
                <LabelBone width={72} />
                <CardBones>
                  <RowBones count={count} logo={0} note={false} height={touch} />
                </CardBones>
              </View>
            ))}
          </Placeholder>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[s.list, { paddingBottom: Math.max(insets.bottom, space.lg) + space.lg }]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            automaticallyAdjustKeyboardInsets
          >
            {groups.length === 0 ? (
              <View style={{ paddingTop: space.md }}>
                <Note>{`No category matches “${query.trim()}”.`}</Note>
              </View>
            ) : (
              groups.map((group, index) => (
                <View key={group.kind}>
                  <Text style={[s.group, index === 0 && { marginTop: space.xs }]}>{group.label}</Text>
                  <Card>
                    {group.accounts.map((account, i) => {
                      const isSelected = selectedId === account.id;
                      return (
                        <View key={account.id}>
                          {i > 0 ? <Hairline inset={16} /> : null}
                          <Pressable
                            onPress={() => onSelect(account)}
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
          </ScrollView>
        )}
      </Animated.View>
    </View>
  );
}
