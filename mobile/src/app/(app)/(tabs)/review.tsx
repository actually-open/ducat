import { formatDate, formatMoney, type SourceTransaction } from '@florin/shared';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';

import { ChevronRight } from '@/components/icons';
import { Button, Empty, Loading, Note, Screen, ScreenHeader } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useReview } from '@/lib/review';
import { hairlineWidth, radius, space, tabular, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  list: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  count: { ...type.small, ...tabular, color: t.textSecondary },
  row: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: t.surface,
    borderColor: t.hairline,
    borderLeftWidth: hairlineWidth,
    borderRightWidth: hairlineWidth,
    borderTopWidth: hairlineWidth,
  },
  first: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  last: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg, borderBottomWidth: hairlineWidth },
  pressed: { backgroundColor: t.surfacePressed },
  merchant: { ...type.bodyStrong, color: t.text },
  meta: { ...type.small, color: t.textSecondary, marginTop: 1 },
  suggestionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  suggestionDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.gold },
  suggestion: { ...type.smallMedium, color: t.text, flexShrink: 1 },
  amount: { ...type.bodyStrong, ...tabular },
  footer: { paddingVertical: space.lg, alignItems: 'center' },
}));

export default function Review() {
  const s = useStyles();
  const t = useTheme();
  const router = useRouter();
  const review = useReview();
  const live = useLive();
  const count = review.items.length;

  const renderItem = useCallback(
    ({ item, index }: { item: SourceTransaction; index: number }) => (
      <TransactionRow
        txn={item}
        first={index === 0}
        last={index === count - 1}
        onPress={() => router.push(`/transaction/${item.id}`)}
      />
    ),
    [count, router],
  );

  return (
    <Screen>
      <ScreenHeader
        title="Review"
        right={review.total > 0 ? <Text style={s.count}>{review.total} waiting</Text> : null}
      />
      {review.loading ? (
        <Loading />
      ) : (
        <FlatList
          data={review.items}
          keyExtractor={(txn) => txn.id}
          renderItem={renderItem}
          contentContainerStyle={s.list}
          refreshControl={<RefreshControl refreshing={review.refreshing} onRefresh={review.refresh} tintColor={t.textTertiary} />}
          onEndReached={review.loadMore}
          onEndReachedThreshold={0.6}
          ListHeaderComponent={
            review.error ? (
              <View style={{ marginBottom: space.lg }}>
                <Note tone="error" title={count > 0 ? 'Showing what was loaded before' : "Couldn't load the inbox"}>
                  {review.error}
                </Note>
              </View>
            ) : !live.canPost ? (
              <View style={{ marginBottom: space.lg }}>
                <Note>You have view-only access to this company, so you can look but not categorize.</Note>
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            review.error ? (
              <Empty title="Nothing to show" action={<Button label="Try again" variant="secondary" onPress={() => void review.refresh()} />} />
            ) : (
              <Empty title="Inbox clear" />
            )
          }
          ListFooterComponent={
            review.loadingMore ? (
              <View style={s.footer}>
                <ActivityIndicator color={t.textTertiary} />
              </View>
            ) : review.hasMore && count > 0 ? (
              <View style={s.footer}>
                <Button label={`Show more (${review.total - count} left)`} variant="quiet" onPress={review.loadMore} />
              </View>
            ) : undefined
          }
        />
      )}
    </Screen>
  );
}

function TransactionRow({ txn, first, last, onPress }: { txn: SourceTransaction; first: boolean; last: boolean; onPress: () => void }) {
  const s = useStyles();
  const t = useTheme();
  const name = txn.merchantName ?? txn.description;
  const amount = formatMoney(txn.amount, txn.currency, { sign: true });
  const suggestion = txn.suggestion
    ? txn.suggestion.method === 'transfer' && !txn.suggestion.accountName
      ? 'Suggested: transfer between accounts'
      : `Suggested: ${txn.suggestion.accountName ?? 'a category'}`
    : null;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${amount}, ${formatDate(txn.date)}, ${txn.sourceAccountName}${suggestion ? `. ${suggestion}` : ''}`}
      accessibilityHint="Opens it to categorize"
      style={({ pressed }) => [s.row, first && s.first, last && s.last, pressed && s.pressed]}
    >
      <View style={{ flex: 1 }}>
        <Text style={s.merchant} numberOfLines={1}>
          {name}
        </Text>
        <Text style={s.meta} numberOfLines={1}>
          {formatDate(txn.date)} · {txn.sourceAccountName}
          {txn.pending ? ' · Pending' : ''}
        </Text>
        {suggestion ? (
          <View style={s.suggestionRow}>
            <View style={s.suggestionDot} />
            <Text style={s.suggestion} numberOfLines={1}>
              {suggestion}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={[s.amount, { color: txn.amount > 0 ? t.positive : t.text }]}>{amount}</Text>
      <ChevronRight size={18} color={t.textTertiary} />
    </Pressable>
  );
}
