import type { SourceTransaction } from '@florin/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';

import { ProposalsList } from '@/components/ProposalsList';
import { useTabBarSpace } from '@/components/TabBar';
import { TransactionRow } from '@/components/TransactionRow';
import { Button, Empty, Loading, Note, Screen, ScreenHeader, Segmented } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useReview } from '@/lib/review';
import { readable, space, themed, useTheme } from '@/lib/theme';

const useStyles = themed(() => ({
  switch: { paddingHorizontal: space.lg, paddingBottom: space.lg, ...readable },
  list: { paddingHorizontal: space.lg, ...readable },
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
      <ScreenHeader title="Review" />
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
  const count = review.items.length;

  const renderItem = useCallback(
    ({ item, index }: { item: SourceTransaction; index: number }) => (
      <TransactionRow txn={item} first={index === 0} last={index === count - 1} onPress={() => router.push(`/transaction/${item.id}`)} />
    ),
    [count, router],
  );

  if (review.loading) return <Loading />;
  return (
    <FlatList
      data={review.items}
      keyExtractor={(txn) => txn.id}
      renderItem={renderItem}
      contentContainerStyle={[s.list, { paddingBottom: bottom }]}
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
  );
}
