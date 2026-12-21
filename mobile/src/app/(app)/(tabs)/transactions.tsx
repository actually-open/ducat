import type { SourceTransaction } from '@florin/shared';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';

import { FilterChip, OptionSheet } from '@/components/Filter';
import { CloseIcon, SearchIcon } from '@/components/icons';
import { MorePlaceholder, TransactionsPlaceholder } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { TabHeader } from '@/components/TabHeader';
import { DayLabel, TransactionRow, byDay, type TransactionListItem } from '@/components/TransactionRow';
import { Button, Empty, Note, Screen } from '@/components/ui';
import { fetchQuery, peek, put } from '@/lib/cache';
import { useLive } from '@/lib/live';
import { openedKey, queries, TRANSACTIONS_PAGE as PAGE } from '@/lib/queries';
import { describeError, useApi } from '@/lib/session';
import { hairlineWidth, noFocusRing, radius, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useContentWidth } from '@/lib/useContentWidth';
import { useLoad } from '@/lib/useLoad';

/** Upper bound on a silent refresh, so a long scroll does not turn into a huge request. */
const REFRESH_CAP = 200;
/** From this width a row has room for columns, and the search and the filters share a line. */
const WIDE = 640;

const STATUSES = [
  { value: 'any', label: 'Any status' },
  { value: 'needs_review', label: 'Needs a category' },
  { value: 'posted', label: 'Categorized' },
  { value: 'proposed', label: 'Proposed' },
  { value: 'excluded', label: 'Excluded' },
] as const;
type Status = (typeof STATUSES)[number]['value'];

const PERIODS = [
  { value: 'all', label: 'All time' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_30', label: 'Last 30 days' },
  { value: 'last_90', label: 'Last 90 days' },
  { value: 'this_year', label: 'This year' },
] as const;
type Period = (typeof PERIODS)[number]['value'];

const ANY_ACCOUNT = 'any';

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The dates a period covers today, in this phone's time zone. */
function range(period: Period): { from?: string; to?: string } {
  const now = new Date();
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  switch (period) {
    case 'this_month':
      return { from: isoDay(new Date(y, m, 1)) };
    case 'last_month':
      return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
    case 'last_30':
      return { from: isoDay(new Date(y, m, d - 29)) };
    case 'last_90':
      return { from: isoDay(new Date(y, m, d - 89)) };
    case 'this_year':
      return { from: isoDay(new Date(y, 0, 1)) };
    default:
      return {};
  }
}

const useStyles = themed((t) => ({
  body: { flex: 1 },
  // wider than a form: on the foldable's inner screen the rows are a table and use the room
  list: { paddingHorizontal: space.lg, paddingTop: space.sm, width: '100%', maxWidth: 1040 },
  count: { ...type.small, ...tabular, color: t.textSecondary },
  bar: { paddingHorizontal: space.lg, paddingTop: space.lg, paddingBottom: space.md, width: '100%', maxWidth: 1040 },
  toolbar: { gap: space.md },
  toolbarWide: { flexDirection: 'row', alignItems: 'center' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    height: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    backgroundColor: t.surface,
  },
  searchWide: { flexGrow: 1, flexShrink: 1, flexBasis: 240, maxWidth: 320 },
  searchInput: { ...type.body, lineHeight: undefined, flex: 1, color: t.text, paddingVertical: 0, ...noFocusRing },
  // the chips scroll sideways rather than wrap; on a phone they run to the screen's edges
  chips: { flexGrow: 0, flexShrink: 1 },
  chipsNarrow: { marginHorizontal: -space.lg },
  chipsContent: { gap: space.sm, alignItems: 'center' },
  chipsContentNarrow: { paddingHorizontal: space.lg },
  countAbove: { marginLeft: space.xs, marginBottom: space.md },
  countWide: { marginLeft: 'auto', paddingLeft: space.sm },
  footer: { paddingVertical: space.lg, alignItems: 'center' },
}));

type Menu = 'status' | 'account' | 'period';

/** Every bank and card transaction, newest first, whatever its state. The ones still waiting are in Review. */
export default function Transactions() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const router = useRouter();
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();

  const [width, onLayout] = useContentWidth();
  const wide = width >= WIDE;

  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  const [status, setStatus] = useState<Status>('any');
  // in the route (`?account=`), so an account on the Accounts screen can open its own transactions
  const account = useLocalSearchParams<{ account?: string }>().account || ANY_ACCOUNT;
  const setAccount = (next: string) => router.setParams({ account: next });
  const [period, setPeriod] = useState<Period>('all');
  const [menu, setMenu] = useState<Menu | null>(null);

  // opens on the first page the app already has, unless it was opened on one account
  const [ahead] = useState(() =>
    account === ANY_ACCOUNT ? peek<{ transactions: SourceTransaction[]; total: number }>(queries.transactions(api).key) : null,
  );
  const [items, setItems] = useState<SourceTransaction[]>(ahead?.transactions ?? []);
  const [total, setTotal] = useState(ahead?.total ?? 0);
  const [loading, setLoading] = useState(!ahead);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // what is on screen, for the callbacks that page and refresh without being rebuilt on every row
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  /** Each request gets a number; an answer to anything but the latest is dropped. */
  const latest = useRef(0);
  const busy = useRef(false);

  // the accounts to filter by; without them the list still works, it just cannot be narrowed to one
  const connections = useLoad(queries.connections(api), live.booksVersion);
  const accounts = useMemo(
    () => [
      { value: ANY_ACCOUNT, label: 'Any account' },
      ...(connections.data?.connections ?? []).flatMap((connection) =>
        connection.accounts.map((a) => ({ value: a.id, label: a.mask ? `${a.name} ••${a.mask}` : a.name })),
      ),
    ],
    [connections.data],
  );

  // search as they type, once they pause
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  /** What is being asked for. A change to any of it starts the list again from the top. */
  const view = `${text}|${status}|${account}|${period}`;
  const query = useCallback(
    () => ({
      text: text || undefined,
      status: status === 'any' ? undefined : status,
      sourceAccountId: account === ANY_ACCOUNT ? undefined : account,
      ...range(period),
    }),
    [text, status, account, period],
  );

  /** Re-read from the top. A new search or filter starts at one page; a refresh keeps about what is on screen. */
  const reload = useCallback(
    async (limit: number, version?: number) => {
      const request = ++latest.current;
      const everything = !text && status === 'any' && account === ANY_ACCOUNT && period === 'all';
      try {
        // the unfiltered first page is kept current in the background: no need to ask twice
        const page =
          everything && limit === PAGE
            ? await fetchQuery(queries.transactions(api), version ?? 0, version === undefined)
            : await api.transactions({ ...query(), limit, offset: 0 });
        if (request !== latest.current) return;
        setItems(page.transactions);
        setTotal(page.total);
        setError(null);
      } catch (err) {
        if (request === latest.current) setError(describeError(err));
      }
    },
    [api, query, text, status, account, period],
  );

  const shown = useRef(view);
  useEffect(() => {
    const fresh = shown.current !== view;
    shown.current = view;
    const limit = fresh ? PAGE : Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length));
    void reload(limit, live.booksVersion).finally(() => setLoading(false));
  }, [reload, view, live.booksVersion]);

  const refresh = async () => {
    setRefreshing(true);
    await reload(Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length)));
    setRefreshing(false);
  };

  const count = items.length;
  const hasMore = count < total;
  const filtered = !!text || status !== 'any' || account !== ANY_ACCOUNT || period !== 'all';
  const clear = () => {
    Keyboard.dismiss();
    setTyped('');
    setText('');
    setStatus('any');
    setAccount(ANY_ACCOUNT);
    setPeriod('all');
  };

  const loadMore = useCallback(() => {
    if (busy.current || itemsRef.current.length >= total) return;
    busy.current = true;
    setLoadingMore(true);
    const request = latest.current;
    api
      .transactions({ ...query(), limit: PAGE, offset: itemsRef.current.length })
      .then((page) => {
        // a search, filter or refresh since then has replaced the list this page belonged to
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
  }, [api, query, total]);

  const rows = useMemo(() => byDay(items, live.company?.timeZone), [items, live.company?.timeZone]);
  const renderItem = useCallback(
    ({ item }: { item: TransactionListItem }) =>
      item.kind === 'day' ? (
        <DayLabel label={item.label} first={item.first} />
      ) : (
        <TransactionRow
          txn={item.txn}
          everyStatus
          wide={wide}
          first={item.first}
          last={item.last}
          onPress={() => {
            put(openedKey(api, item.txn.id), item.txn);
            router.push(`/transaction/${item.txn.id}`);
          }}
        />
      ),
    [api, router, wide],
  );

  const tally = loading ? null : `${total.toLocaleString('en-US')} ${total === 1 ? 'transaction' : 'transactions'}`;
  const label = <T extends string>(options: readonly { value: T; label: string }[], value: T) =>
    options.find((option) => option.value === value)?.label ?? null;

  const chips = (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={[s.chips, wide ? null : s.chipsNarrow]}
      contentContainerStyle={[s.chipsContent, wide ? null : s.chipsContentNarrow]}
    >
      <FilterChip
        label="Status"
        value={status === 'any' ? null : label(STATUSES, status)}
        onPress={() => setMenu('status')}
        onClear={() => setStatus('any')}
      />
      {accounts.length > 2 || account !== ANY_ACCOUNT ? (
        <FilterChip
          label="Account"
          value={account === ANY_ACCOUNT ? null : (label(accounts, account) ?? 'One account')}
          onPress={() => setMenu('account')}
          onClear={() => setAccount(ANY_ACCOUNT)}
        />
      ) : null}
      <FilterChip
        label="Date"
        value={period === 'all' ? null : label(PERIODS, period)}
        onPress={() => setMenu('period')}
        onClear={() => setPeriod('all')}
      />
    </ScrollView>
  );

  return (
    <Screen>
      <TabHeader title="Transactions" />
      <View style={s.body} onLayout={onLayout}>
        {width === 0 ? null : (
          // above the list, not in it: the search and the filters stay put while the rows scroll
          <View style={s.bar}>
            <View style={[s.toolbar, wide ? s.toolbarWide : null]}>
              <View style={[s.search, wide ? s.searchWide : null]}>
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
              {chips}
              {wide && tally ? <Text style={[s.count, s.countWide]}>{tally}</Text> : null}
            </View>
          </View>
        )}
        {loading || width === 0 ? (
          <View style={s.list}>
            <TransactionsPlaceholder wide={wide} />
          </View>
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(item) => item.key}
            renderItem={renderItem}
            contentContainerStyle={[s.list, { paddingBottom: bottom }]}
            showsVerticalScrollIndicator={scrollbar}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
            onEndReached={loadMore}
            onEndReachedThreshold={0.6}
            ListHeaderComponent={
              error ? (
                <View style={{ marginBottom: space.lg }}>
                  <Note tone="error" title={count > 0 ? 'Showing what was loaded before' : "Couldn't load transactions"}>
                    {error}
                  </Note>
                </View>
              ) : !wide && tally && count > 0 ? (
                <Text style={[s.count, s.countAbove]}>{tally}</Text>
              ) : undefined
            }
            ListEmptyComponent={
              error ? (
                <Empty title="Nothing to show" action={<Button label="Try again" variant="secondary" onPress={() => void refresh()} />} />
              ) : filtered ? (
                <Empty title="Nothing matches" action={<Button label="Clear filters" variant="secondary" onPress={clear} />} />
              ) : (
                <Empty title="No transactions yet" />
              )
            }
            ListFooterComponent={
              loadingMore ? (
                <MorePlaceholder wide={wide} />
              ) : hasMore && count > 0 ? (
                <View style={s.footer}>
                  <Button label={`Show more (${(total - count).toLocaleString('en-US')} left)`} variant="quiet" onPress={loadMore} />
                </View>
              ) : undefined
            }
          />
        )}
      </View>

      <OptionSheet
        visible={menu === 'status'}
        title="Status"
        options={STATUSES}
        value={status}
        onSelect={(next) => {
          setStatus(next);
          setMenu(null);
        }}
        onClose={() => setMenu(null)}
      />
      <OptionSheet
        visible={menu === 'account'}
        title="Account"
        options={accounts}
        value={account}
        onSelect={(next) => {
          setAccount(next);
          setMenu(null);
        }}
        onClose={() => setMenu(null)}
      />
      <OptionSheet
        visible={menu === 'period'}
        title="Date"
        options={PERIODS}
        value={period}
        onSelect={(next) => {
          setPeriod(next);
          setMenu(null);
        }}
        onClose={() => setMenu(null)}
      />
    </Screen>
  );
}
