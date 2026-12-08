import type { SourceTransaction } from '@florin/shared';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, TextInput, View } from 'react-native';

import { CloseIcon, SearchIcon } from '@/components/icons';
import { useTabBarSpace } from '@/components/TabBar';
import { TransactionRow } from '@/components/TransactionRow';
import { Button, Empty, Loading, Note, Screen, ScreenHeader } from '@/components/ui';
import { useLive } from '@/lib/live';
import { describeError, useApi } from '@/lib/session';
import { hairlineWidth, noFocusRing, radius, readable, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';

const PAGE = 30;
/** Upper bound on a silent refresh, so a long scroll does not turn into a huge request. */
const REFRESH_CAP = 200;

const useStyles = themed((t) => ({
  list: { paddingHorizontal: space.lg, ...readable },
  count: { ...type.small, ...tabular, color: t.textSecondary },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: touch,
    paddingHorizontal: space.md,
    marginBottom: space.lg,
    borderRadius: radius.md,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    backgroundColor: t.surface,
  },
  searchInput: { ...type.body, lineHeight: undefined, flex: 1, color: t.text, paddingVertical: space.md, ...noFocusRing },
  footer: { paddingVertical: space.lg, alignItems: 'center' },
}));

/** Every bank and card transaction, newest first, whatever its state. The ones still waiting are in Review. */
export default function Transactions() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const router = useRouter();
  const bottom = useTabBarSpace();

  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  const [items, setItems] = useState<SourceTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  /** Each request gets a number; an answer to anything but the latest is dropped. */
  const latest = useRef(0);
  const busy = useRef(false);

  // search as they type, once they pause
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  /** Re-read from the top. A new search starts at one page; a refresh keeps about what is on screen. */
  const reload = useCallback(
    async (limit: number) => {
      const request = ++latest.current;
      try {
        const page = await api.transactions({ text, limit, offset: 0 });
        if (request !== latest.current) return;
        setItems(page.transactions);
        setTotal(page.total);
        setError(null);
      } catch (err) {
        if (request === latest.current) setError(describeError(err));
      }
    },
    [api, text],
  );

  const searched = useRef(text);
  useEffect(() => {
    const fresh = searched.current !== text;
    searched.current = text;
    const limit = fresh ? PAGE : Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length));
    void reload(limit).finally(() => setLoading(false));
  }, [reload, text, live.transactionsVersion, live.ledgerVersion]);

  const refresh = async () => {
    setRefreshing(true);
    await reload(Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length)));
    setRefreshing(false);
  };

  const count = items.length;
  const hasMore = count < total;

  const loadMore = useCallback(() => {
    if (busy.current || itemsRef.current.length >= total) return;
    busy.current = true;
    setLoadingMore(true);
    const request = latest.current;
    api
      .transactions({ text, limit: PAGE, offset: itemsRef.current.length })
      .then((page) => {
        // a search or refresh since then has replaced the list this page belonged to
        if (request !== latest.current) return;
        setItems((cur) => {
          const seen = new Set(cur.map((txn) => txn.id));
          return [...cur, ...page.transactions.filter((txn) => !seen.has(txn.id))];
        });
        setTotal(page.total);
        setError(null);
      })
      .catch((err) => setError(describeError(err)))
      .finally(() => {
        busy.current = false;
        setLoadingMore(false);
      });
  }, [api, text, total]);

  const renderItem = useCallback(
    ({ item, index }: { item: SourceTransaction; index: number }) => (
      <TransactionRow
        txn={item}
        everyStatus
        first={index === 0}
        last={index === count - 1}
        onPress={() => router.push(`/transaction/${item.id}`)}
      />
    ),
    [count, router],
  );

  return (
    <Screen>
      <ScreenHeader title="Transactions" right={total > 0 ? <Text style={s.count}>{total.toLocaleString('en-US')}</Text> : null} />
      {loading ? (
        <Loading />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(txn) => txn.id}
          renderItem={renderItem}
          contentContainerStyle={[s.list, { paddingBottom: bottom }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
          onEndReached={loadMore}
          onEndReachedThreshold={0.6}
          ListHeaderComponent={
            <View>
              <View style={s.search}>
                <SearchIcon size={18} color={t.textTertiary} />
                <TextInput
                  value={typed}
                  onChangeText={setTyped}
                  placeholder="Search"
                  placeholderTextColor={t.textTertiary}
                  selectionColor={t.text}
                  accessibilityLabel="Search transactions"
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  style={s.searchInput}
                />
                {typed ? (
                  <Pressable onPress={() => setTyped('')} hitSlop={12} accessibilityRole="button" accessibilityLabel="Clear search">
                    <CloseIcon size={18} color={t.textTertiary} />
                  </Pressable>
                ) : null}
              </View>
              {error ? (
                <View style={{ marginBottom: space.lg }}>
                  <Note tone="error" title={count > 0 ? 'Showing what was loaded before' : "Couldn't load transactions"}>
                    {error}
                  </Note>
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            error ? (
              <Empty title="Nothing to show" action={<Button label="Try again" variant="secondary" onPress={() => void refresh()} />} />
            ) : text ? (
              <Empty title={`Nothing matches "${text}"`} />
            ) : (
              <Empty title="No transactions yet" />
            )
          }
          ListFooterComponent={
            loadingMore ? (
              <View style={s.footer}>
                <ActivityIndicator color={t.textTertiary} />
              </View>
            ) : hasMore && count > 0 ? (
              <View style={s.footer}>
                <Button label={`Show more (${(total - count).toLocaleString('en-US')} left)`} variant="quiet" onPress={loadMore} />
              </View>
            ) : undefined
          }
        />
      )}
    </Screen>
  );
}
