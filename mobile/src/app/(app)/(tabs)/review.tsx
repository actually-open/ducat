import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';

import { ProposalsList } from '@/components/ProposalsList';
import { MorePlaceholder, TransactionsPlaceholder } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { TabHeader } from '@/components/TabHeader';
import { DayLabel, TransactionRow, byDay, type TransactionListItem } from '@/components/TransactionRow';
import { Button, Empty, Note, Screen, Segmented } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useReview } from '@/lib/review';
import { space, themed, useTheme } from '@/lib/theme';
import { useContentWidth } from '@/lib/useContentWidth';

const useStyles = themed(() => ({
  switch: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.lg },
  fill: { flex: 1 },
  list: { paddingHorizontal: space.lg },
  footer: { paddingVertical: space.lg, alignItems: 'center' },
}));

type Showing = 'transactions' | 'proposals';

/**
 * Everything waiting on a person: transactions that need a category, and changes agents have proposed.
 * Which of the two is showing lives in the route (`?show=`), so a notification or the Home screen can open either.
 */
export default function Review() {
  const s = useStyles();
  const router = useRouter();
  const live = useLive();
  const params = useLocalSearchParams<{ show?: string }>();
  // with nothing asked for, open on whichever has something in it
  const showing: Showing =
    params.show === 'proposals' || params.show === 'transactions'
      ? params.show
      : live.reviewCount === 0 && live.proposalCount > 0
        ? 'proposals'
        : 'transactions';

  return (
    <Screen>
      <TabHeader title="Review" />
      <View style={s.switch}>
        <Segmented<Showing>
          value={showing}
          onChange={(show) => router.setParams({ show })}
          options={[
            { value: 'transactions', label: 'Transactions', count: live.reviewCount },
            { value: 'proposals', label: 'Proposals', count: live.proposalCount },
          ]}
        />
      </View>
      {showing === 'proposals' ? <ProposalsList /> : <Inbox />}
    </Screen>
  );
}

/** Transactions that need a category, newest first. */
function Inbox() {
  const s = useStyles();
  const t = useTheme();
  const router = useRouter();
  const review = useReview();
  const live = useLive();
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();
  const count = review.items.length;
  // with room for it, a row is one line in columns
  const [width, onLayout] = useContentWidth();
  const wide = width >= 640;

  const rows = useMemo(() => byDay(review.items, live.company?.timeZone), [review.items, live.company?.timeZone]);
  const renderItem = useCallback(
    ({ item }: { item: TransactionListItem }) =>
      item.kind === 'day' ? (
        <DayLabel label={item.label} first={item.first} />
      ) : (
        <TransactionRow txn={item.txn} wide={wide} first={item.first} last={item.last} onPress={() => router.push(`/transaction/${item.txn.id}`)} />
      ),
    [router, wide],
  );

  if (review.loading) {
    return (
      <View style={[s.fill, s.list]} onLayout={onLayout}>
        <TransactionsPlaceholder wide={wide} />
      </View>
    );
  }
  return (
    <View style={s.fill} onLayout={onLayout}>
      <FlatList
        data={rows}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        contentContainerStyle={[s.list, { paddingBottom: bottom }]}
        showsVerticalScrollIndicator={scrollbar}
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
            <MorePlaceholder wide={wide} />
          ) : review.hasMore && count > 0 ? (
            <View style={s.footer}>
              <Button label={`Show more (${review.total - count} left)`} variant="quiet" onPress={review.loadMore} />
            </View>
          ) : undefined
        }
      />
    </View>
  );
}
