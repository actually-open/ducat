import {
  balances,
  formatMoney,
  type MonthRange,
  monthlyProfit,
  monthRanges,
  type RevenueRange,
  revenueRanges,
  revenueShade,
  type RevenueSeriesDay,
  revenueSlice,
  spendingByCategory,
  type CashSummary,
  type MonthProfit,
  type SourceTransaction,
} from '@florin/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { CashChart, fullDay, type CashPoint } from '@/components/CashChart';
import { monthOf, ProfitChart } from '@/components/ProfitChart';
import { RevenueChart } from '@/components/RevenueChart';
import { Bone, CardBones, LabelBone, Placeholder, RowBones } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { TabHeader } from '@/components/TabHeader';
import { TransactionRow } from '@/components/TransactionRow';
import { Card, CountPill, Hairline, Money, Note, Row, Screen, SectionLabel, SelectedMark } from '@/components/ui';
import { put } from '@/lib/cache';
import { useLive } from '@/lib/live';
import { openedKey, queries } from '@/lib/queries';
import { useApi } from '@/lib/session';
import { font, hairlineWidth, radius, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useContentWidth } from '@/lib/useContentWidth';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xl },
  // on a wide screen (the foldable, opened) the page is two columns: the money and what to do on the left, the latest transactions on the right
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xl },
  main: { flex: 3, gap: space.xl },
  aside: { flex: 2, gap: space.xl },
  asideHead: { flexDirection: 'row', justifyContent: 'space-between' },
  seeAll: { ...type.smallStrong, color: t.text, marginRight: space.xs },
  hero: { padding: space.xl, paddingBottom: space.lg },
  heroLabel: { ...type.overline, color: t.textSecondary },
  heroFigure: {
    ...font('semibold', 38, 46),
    ...tabular,
    color: t.text,
    marginTop: 4,
  },
  heroNote: { ...type.caption, color: t.textSecondary, marginTop: space.md },
  heroDelta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
    marginBottom: space.md,
  },
  heroDeltaFigure: { ...type.smallStrong, ...tabular },
  heroDeltaSpan: { ...type.small, color: t.text },
  ranges: { flexDirection: 'row', gap: 4, marginTop: space.sm },
  range: {
    minWidth: 40,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  rangeText: { ...type.smallStrong, color: t.text },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: space.lg },
  pill: { height: 32, paddingHorizontal: 14, borderRadius: radius.pill, borderWidth: 1, borderColor: t.hairline, justifyContent: 'center' },
  pillOn: { backgroundColor: t.primary, borderColor: t.primary },
  pillText: { ...type.smallStrong, color: t.textSecondary },
  pillTextOn: { color: t.onPrimary },
  keys: { flexDirection: 'row', gap: space.lg, marginTop: space.md, marginBottom: space.xs },
  revKeys: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginTop: space.md, marginBottom: space.xs },
  revKey: { minWidth: '42%', flexGrow: 1 },
  revFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, flexWrap: 'wrap' },
  revMode: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 2,
    borderRadius: 8,
    backgroundColor: t.bg,
    borderWidth: 1,
    borderColor: t.hairline,
    marginTop: space.sm,
  },
  revModeBtn: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: 6 },
  revModeBtnOn: { backgroundColor: t.surface },
  revModeText: { ...type.small, color: t.textSecondary },
  revModeTextOn: { ...type.smallStrong, color: t.text },
  key: { flex: 1 },
  keyName: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  keyMark: { width: 9, height: 9, borderRadius: 3 },
  keyText: { ...type.small, color: t.textSecondary },
  keyFigure: { ...type.smallStrong, ...tabular, color: t.text },
  spend: { justifyContent: 'center', gap: space.md },
  spendNone: { ...type.small, color: t.textSecondary, textAlign: 'center' },
  spendLine: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, marginBottom: 5 },
  spendName: { ...type.small, color: t.text, flexShrink: 1 },
  spendAmount: { ...type.smallStrong, ...tabular, color: t.text },
  spendBar: { height: 8, borderTopRightRadius: 4, borderBottomRightRadius: 4, backgroundColor: t.negative },
  flow: { flexDirection: 'row' },
  flowCell: { flex: 1, padding: space.lg },
  flowDivider: { width: hairlineWidth, backgroundColor: t.hairline },
  cellLabel: { ...type.caption, color: t.textSecondary },
  cellFigure: { ...type.title, ...tabular, color: t.text, marginTop: 2 },
  figure: { ...type.bodyStrong },
}));

/** From this width the page has room for two columns. */
const WIDE = 640;
/** How many of the latest transactions the second column lists: about as tall as the first. */
const RECENT = 10;

function monthName(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, 1)).toLocaleDateString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
}

export default function Home() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const cash = useLoad(queries.cash(api), live.ledgerVersion);
  // its charts open from pills; asked for here so they are ready, and so pulling down reads them again
  const profit = useLoad(queries.profit(api), live.ledgerVersion);
  const revenue = useLoad(queries.revenue(api), live.ledgerVersion);
  const recent = useLoad(queries.transactions(api), live.booksVersion);

  const refresh = async () => {
    await Promise.all([cash.refresh(), profit.refresh(), revenue.refresh(), recent.refresh(), live.refreshCounts()]);
  };
  const currency = live.currency;
  const data = cash.data;
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();
  const [width, onLayout] = useContentWidth();
  const wide = width >= WIDE;

  return (
    <Screen>
      <TabHeader title="Home" />
      <View style={{ flex: 1 }} onLayout={onLayout}>
      {cash.loading && !data ? (
        <HomePlaceholder wide={wide} />
      ) : (
        <ScrollView
          contentContainerStyle={[s.content, { paddingBottom: bottom }]}
          showsVerticalScrollIndicator={scrollbar}
          refreshControl={<RefreshControl refreshing={cash.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
        >
          {cash.error ? (
            <Note tone="error" title={data ? 'Showing the last figures loaded' : "Couldn't load your cash position"}>
              {cash.error}
            </Note>
          ) : !live.online ? (
            <Note>Live updates are paused: the server is not answering. Pull down to try again.</Note>
          ) : null}

          {data && wide ? (
            <View style={s.columns}>
              <View style={s.main}>
                <Hero data={data} currency={currency} wide />
                <Balances data={data} currency={currency} />
                <NeedsAttention />
                <Month data={data} currency={currency} />
              </View>
              <View style={s.aside}>
                <RecentTransactions recent={recent} />
              </View>
            </View>
          ) : (
            <>
              {data ? <Hero data={data} currency={currency} /> : null}
              {data ? <Balances data={data} currency={currency} /> : null}
              {/* what to do comes before the month's figures: on a phone it should not need a scroll */}
              <NeedsAttention />
              {data ? <Month data={data} currency={currency} /> : null}
            </>
          )}
        </ScrollView>
      )}
      </View>
    </Screen>
  );
}

type TransactionPage = { transactions: SourceTransaction[]; total: number };

/** The page's shape while its figures load: the chart, the balances, what needs attention. */
function HomePlaceholder({ wide }: { wide: boolean }) {
  const s = useStyles();
  const main = (
    <>
      <CardBones style={s.hero}>
        <View style={s.pills}>
          <Bone width={62} height={32} round={16} />
          <Bone width={58} height={32} round={16} />
          <Bone width={88} height={32} round={16} />
        </View>
        <Bone width={44} height={10} />
        <Bone width={210} height={34} round={8} style={{ marginTop: space.md }} />
        <Bone width={150} style={{ marginTop: space.md, marginBottom: space.lg }} />
        <Bone height={wide ? 260 : 200} round={10} />
      </CardBones>
      <View>
        <LabelBone width={72} />
        <CardBones>
          <RowBones count={4} logo={0} note={false} height={56} />
        </CardBones>
      </View>
      <View>
        <LabelBone width={112} />
        <CardBones>
          <RowBones count={2} logo={0} note={false} height={56} />
        </CardBones>
      </View>
    </>
  );
  return (
    <Placeholder label="Loading your cash position" style={s.content}>
      {wide ? (
        <View style={s.columns}>
          <View style={s.main}>{main}</View>
          <View style={s.aside}>
            <View>
              <LabelBone width={140} />
              <CardBones>
                <RowBones count={RECENT} />
              </CardBones>
            </View>
          </View>
        </View>
      ) : (
        main
      )}
    </Placeholder>
  );
}

/** This month so far: in, out, the net, and what it means for the runway. */
function Month({ data, currency }: { data: CashSummary; currency: string }) {
  const s = useStyles();
  const t = useTheme();
  return (
    <View>
      <SectionLabel>{monthName(data.asOf)}</SectionLabel>
      <Card>
        <View style={s.flow}>
          <View style={s.flowCell}>
            <Text style={s.cellLabel}>Money in</Text>
            <Text style={[s.cellFigure, data.thisMonth.moneyIn > 0 && { color: t.positive }]} numberOfLines={1} adjustsFontSizeToFit>
              {formatMoney(data.thisMonth.moneyIn, currency)}
            </Text>
          </View>
          <View style={s.flowDivider} />
          <View style={s.flowCell}>
            <Text style={s.cellLabel}>Money out</Text>
            <Text style={s.cellFigure} numberOfLines={1} adjustsFontSizeToFit>
              {formatMoney(data.thisMonth.moneyOut, currency)}
            </Text>
          </View>
        </View>
        <Hairline />
        <Row title="Net" right={<Money amount={data.thisMonth.net} currency={currency} signed style={s.figure} />} />
        {data.runwayMonths !== null ? (
          <>
            <Hairline inset={16} />
            <Row
              title="Runway"
              subtitle={`At ${formatMoney(Math.abs(data.averageMonthlyNet), currency)} a month, the three-month average`}
              right={
                <Text style={[s.figure, tabular, { color: t.text }]}>
                  {data.runwayMonths} {data.runwayMonths === 1 ? 'month' : 'months'}
                </Text>
              }
            />
          </>
        ) : null}
      </Card>
    </View>
  );
}

/** The newest bank and card transactions, whatever their state. Tapping one opens its details over this screen. */
function RecentTransactions({ recent }: { recent: ReturnType<typeof useLoad<TransactionPage>> }) {
  const s = useStyles();
  const router = useRouter();
  const api = useApi();
  const txns = recent.data?.transactions.slice(0, RECENT) ?? [];
  return (
    <View>
      <View style={s.asideHead}>
        <SectionLabel>Recent transactions</SectionLabel>
        <Pressable
          onPress={() => router.navigate('/transactions')}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="See all transactions"
        >
          <Text style={s.seeAll}>See all</Text>
        </Pressable>
      </View>
      {txns.length > 0 ? (
        txns.map((txn, i) => (
          <TransactionRow
            key={txn.id}
            txn={txn}
            dated
            first={i === 0}
            last={i === txns.length - 1}
            onPress={() => {
              put(openedKey(api, txn.id), txn);
              router.push(`/transaction/${txn.id}`);
            }}
          />
        ))
      ) : recent.loading ? (
        <Placeholder label="Loading transactions">
          <CardBones>
            <RowBones count={RECENT} />
          </CardBones>
        </Placeholder>
      ) : recent.error ? (
        <Note tone="error" title="Couldn't load transactions">
          {recent.error}
        </Note>
      ) : (
        <Card>
          <Row title="No transactions yet" />
        </Card>
      )}
    </View>
  );
}

/** What is waiting on the owner, with a way to get there. */
function NeedsAttention() {
  const router = useRouter();
  const live = useLive();
  // counts come with the company; until they load, "all caught up" would be a guess
  if (!live.company) return null;
  const { reviewCount, proposalCount } = live;
  return (
    <View>
      <SectionLabel>Needs attention</SectionLabel>
      <Card>
        {reviewCount === 0 && proposalCount === 0 ? <Row title="You're all caught up" left={<SelectedMark />} /> : null}
        {reviewCount > 0 ? (
          <Row
            title={reviewCount === 1 ? 'Transaction to review' : 'Transactions to review'}
            right={<CountPill value={reviewCount} />}
            onPress={() =>
              router.navigate({
                pathname: '/review',
                params: { show: 'transactions' },
              })
            }
            accessibilityLabel={`${reviewCount} ${reviewCount === 1 ? 'transaction' : 'transactions'} to review`}
          />
        ) : null}
        {reviewCount > 0 && proposalCount > 0 ? <Hairline inset={16} /> : null}
        {proposalCount > 0 ? (
          <Row
            title={proposalCount === 1 ? 'Proposal to approve' : 'Proposals to approve'}
            right={<CountPill value={proposalCount} />}
            onPress={() =>
              router.navigate({
                pathname: '/review',
                params: { show: 'proposals' },
              })
            }
            accessibilityLabel={`${proposalCount} ${proposalCount === 1 ? 'proposal' : 'proposals'} to approve`}
          />
        ) : null}
      </Card>
    </View>
  );
}

/** How far back the chart can look, as on the web; the report carries every day back to the first bank movement. */
const RANGES = [
  { key: '1W', days: 7, label: 'Past week', since: 'a week ago' },
  { key: '1M', days: 30, label: 'Past month', since: 'a month ago' },
  { key: '3M', days: 90, label: 'Past 3 months', since: '3 months ago' },
  { key: '6M', days: 182, label: 'Past 6 months', since: '6 months ago' },
  { key: '1Y', days: 365, label: 'Past year', since: 'a year ago' },
  { key: '2Y', days: 730, label: 'Past 2 years', since: '2 years ago' },
  { key: 'All', days: Infinity, label: 'All time', since: 'the start' },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

/** The ranges worth offering for a trend this long: each one that shows more than the one before it. */
const rangesFor = (length: number) =>
  RANGES.filter((r, i) => i === 0 || (r.days === Infinity ? length - 1 > 365 : length - 1 > (RANGES[i - 1]!.days as number)));

/** At most about 200 points, so a long range draws as quickly as a short one; the last day is always kept. */
function thin<T>(points: T[]): T[] {
  const step = Math.ceil(points.length / 200);
  if (step <= 1) return points;
  return points.filter((_, i) => (points.length - 1 - i) % step === 0);
}

/** What the chart can show, as on the web. */
const VIEWS = [
  { key: 'cash', label: 'Cash' },
  { key: 'revenue', label: 'Revenue' },
  { key: 'profit', label: 'P&L' },
  { key: 'spending', label: 'Spending' },
] as const;
type ViewKey = (typeof VIEWS)[number]['key'];

function Ranges<K extends string>({
  offered,
  value,
  onChange,
  tone,
  toneSoft,
}: {
  offered: readonly { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
  tone: string;
  toneSoft: string;
}) {
  const s = useStyles();
  return (
    <View style={s.ranges} accessibilityRole="radiogroup" accessibilityLabel="How far back the chart goes">
      {offered.map((r) => {
        const on = r.key === value;
        return (
          <Pressable
            key={r.key}
            onPress={() => onChange(r.key)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={r.label}
            style={[s.range, on && { backgroundColor: toneSoft }]}
          >
            <Text style={[s.rangeText, on && { color: tone }]}>{r.key}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The chart card: pills to switch between cash, profit and spending. */
function Hero({ data, currency, wide = false }: { data: CashSummary; currency: string; wide?: boolean }) {
  const s = useStyles();
  const [view, setView] = useState<ViewKey>('cash');
  const height = wide ? 260 : 200;
  return (
    <Card style={s.hero}>
      <View style={s.pills} accessibilityRole="radiogroup" accessibilityLabel="What the chart shows">
        {VIEWS.map((v) => {
          const on = v.key === view;
          return (
            <Pressable
              key={v.key}
              onPress={() => setView(v.key)}
              hitSlop={{ top: 8, bottom: 8 }}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              style={[s.pill, on && s.pillOn]}
            >
              <Text style={[s.pillText, on && s.pillTextOn]}>{v.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {view === 'cash' ? (
        <CashView data={data} currency={currency} height={height} />
      ) : view === 'revenue' ? (
        <RevenueView currency={currency} height={height} />
      ) : (
        <MonthsView view={view} currency={currency} height={height} />
      )}
    </Card>
  );
}

function CashView({ data, currency, height }: { data: CashSummary; currency: string; height: number }) {
  const s = useStyles();
  const t = useTheme();
  const [range, setRange] = useState<RangeKey>('6M');
  const [pointed, setPointed] = useState<CashPoint | null>(null);

  const offered = rangesFor(data.trend.length);
  const span = offered.find((r) => r.key === range) ?? offered[offered.length - 1]!;
  const shown = thin(span.days === Infinity ? data.trend : data.trend.slice(-(span.days + 1)));
  const first = shown[0];
  // the day under the finger, when there is one, is what the figures above the chart describe
  const at = pointed && shown.some((p) => p.date === pointed.date) ? pointed : null;
  const value = at ? at.cash : data.totalCash;
  const change = first ? value - first.cash : 0;
  const percent = first && first.cash > 0 ? (change / first.cash) * 100 : null;
  // the colour follows the whole span, as the line does, not the day being pointed at
  const down = first !== undefined && data.totalCash < first.cash;
  const changeColor = change > 0 ? t.positive : change < 0 ? t.negative : t.textSecondary;

  return (
    <>
      <Text style={s.heroLabel}>Cash</Text>
      <Text style={s.heroFigure} numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={`Cash ${formatMoney(value, currency)}`}>
        {formatMoney(value, currency)}
      </Text>
      {first ? (
        <View style={s.heroDelta}>
          {change !== 0 ? (
            <Svg width={9} height={8} viewBox="0 0 9 8" style={change < 0 ? { transform: [{ rotate: '180deg' }] } : undefined}>
              <Path d="M4.5 0 9 8H0Z" fill={changeColor} />
            </Svg>
          ) : null}
          <Text style={[s.heroDeltaFigure, { color: changeColor }]}>
            {formatMoney(Math.abs(change), currency)}
            {percent != null ? ` (${Math.abs(percent).toFixed(2)}%)` : ''}
          </Text>
          <Text style={s.heroDeltaSpan}>{at ? `since ${span.since}` : span.label}</Text>
        </View>
      ) : null}
      <CashChart points={shown} currency={currency} height={height} onPoint={setPointed} />
      {data.trend.length > 31 ? (
        <Ranges
          offered={offered}
          value={span.key}
          onChange={setRange}
          tone={down ? t.negative : t.positive}
          toneSoft={down ? t.negativeSoft : t.positiveSoft}
        />
      ) : null}
      {data.cashTransactionsInReview > 0 ? (
        <Text style={s.heroNote}>
          What your banks hold today. {data.cashTransactionsInReview} bank{' '}
          {data.cashTransactionsInReview === 1 ? 'transaction is' : 'transactions are'} still in review, so not in the ledger yet.
        </Text>
      ) : null}
    </>
  );
}

/** Daily revenue broken down by revenue sub-account in shades of green, switchable between shaded line and stacked bars. */
function RevenueView({ currency, height }: { currency: string; height: number }) {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const report = useLoad(queries.revenue(api), live.ledgerVersion);
  const [range, setRange] = useState<RevenueRange['key']>('1M');
  const [mode, setMode] = useState<'line' | 'bar'>('line');
  const [pointed, setPointed] = useState<RevenueSeriesDay | null>(null);

  if (!report.data) {
    return report.error ? (
      <View style={{ minHeight: height, justifyContent: 'center' }}>
        <Note tone="error" title="Couldn't load your revenue">
          {report.error}
        </Note>
      </View>
    ) : (
      <Placeholder label="Loading your revenue">
        <Bone width={64} height={10} />
        <Bone width={210} height={34} round={8} style={{ marginTop: space.md }} />
        <Bone width={150} style={{ marginTop: space.md, marginBottom: space.lg }} />
        <Bone height={height} round={10} />
      </Placeholder>
    );
  }

  const { offered, span } = revenueRanges(report.data.days, range);
  const { accounts, days, total } = revenueSlice(report.data, span.days);
  const at = pointed && days.some((d) => d.date === pointed.date) ? pointed : null;
  const headline = at ? at.total : total;

  return (
    <>
      <Text style={s.heroLabel}>Revenue</Text>
      <Text style={s.heroFigure} numberOfLines={1} adjustsFontSizeToFit>
        {formatMoney(headline, currency)}
      </Text>
      <Text style={[s.heroDeltaSpan, { marginTop: 2 }]}>{at ? fullDay(at.date) : span.label}</Text>
      {accounts.length > 0 ? (
        <View style={s.revKeys}>
          {accounts.map((acc, i) => {
            const amount = at ? (at.values[i] ?? 0) : acc.total;
            return (
              <View key={acc.accountId ?? 'rest'} style={s.revKey}>
                <View style={s.keyName}>
                  <View style={[s.keyMark, { backgroundColor: revenueShade(i, t.dark) }]} />
                  <Text style={s.keyText} numberOfLines={1}>
                    {acc.name}
                  </Text>
                </View>
                <Text style={s.keyFigure} numberOfLines={1} adjustsFontSizeToFit>
                  {formatMoney(amount, currency)}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      <RevenueChart days={days} accounts={accounts} currency={currency} height={height} mode={mode} onDay={setPointed} />
      <View style={s.revFooter}>
        {offered.length > 1 ? (
          <Ranges offered={offered} value={span.key} onChange={setRange} tone={t.positive} toneSoft={t.positiveSoft} />
        ) : (
          <View />
        )}
        <View style={s.revMode}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'line' }}
            onPress={() => setMode('line')}
            style={[s.revModeBtn, mode === 'line' && s.revModeBtnOn]}
          >
            <Text style={mode === 'line' ? s.revModeTextOn : s.revModeText}>Line</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'bar' }}
            onPress={() => setMode('bar')}
            style={[s.revModeBtn, mode === 'bar' && s.revModeBtnOn]}
          >
            <Text style={mode === 'bar' ? s.revModeTextOn : s.revModeText}>Bars</Text>
          </Pressable>
        </View>
      </View>
      {live.reviewCount > 0 ? (
        <Text style={s.heroNote}>
          From what is posted to your books. {live.reviewCount} {live.reviewCount === 1 ? 'transaction' : 'transactions'} still in review{' '}
          {live.reviewCount === 1 ? 'is' : 'are'} not in it yet.
        </Text>
      ) : null}
    </>
  );
}

/** The two views read from the month-by-month profit and loss: revenue against expenses, and where the money went. */
function MonthsView({ view, currency, height }: { view: 'profit' | 'spending'; currency: string; height: number }) {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const report = useLoad(queries.profit(api), live.ledgerVersion);
  const [range, setRange] = useState<MonthRange['key']>('6M');
  const [pointed, setPointed] = useState<MonthProfit | null>(null);

  if (!report.data) {
    return report.error ? (
      <View style={{ minHeight: height, justifyContent: 'center' }}>
        <Note tone="error" title="Couldn't load your profit and loss">
          {report.error}
        </Note>
      </View>
    ) : (
      <Placeholder label="Loading your profit and loss">
        <Bone width={44} height={10} />
        <Bone width={210} height={34} round={8} style={{ marginTop: space.md }} />
        <Bone width={150} style={{ marginTop: space.md, marginBottom: space.lg }} />
        <Bone height={height} round={10} />
      </Placeholder>
    );
  }

  const all = monthlyProfit(report.data);
  const { offered, span } = monthRanges(view, all.length, range);
  const shown = all.slice(-span.months);
  const foot = (
    <>
      {offered.length > 1 ? (
        <Ranges offered={offered} value={span.key} onChange={setRange} tone={t.positive} toneSoft={t.positiveSoft} />
      ) : null}
      {live.reviewCount > 0 ? (
        <Text style={s.heroNote}>
          From what is posted to your books. {live.reviewCount} {live.reviewCount === 1 ? 'transaction' : 'transactions'} still in review{' '}
          {live.reviewCount === 1 ? 'is' : 'are'} not in it yet.
        </Text>
      ) : null}
    </>
  );

  if (view === 'spending') {
    const { rows, total } = spendingByCategory(report.data, span.months);
    const most = Math.max(1, ...rows.map((r) => r.amount));
    return (
      <>
        <Text style={s.heroLabel}>Spending</Text>
        <Text style={s.heroFigure} numberOfLines={1} adjustsFontSizeToFit>
          {formatMoney(total, currency)}
        </Text>
        <Text style={[s.heroDeltaSpan, { marginTop: 2, marginBottom: space.md }]}>{span.label}</Text>
        <View style={[s.spend, { minHeight: height }]}>
          {rows.length === 0 ? <Text style={s.spendNone}>Nothing posted as an expense in this time.</Text> : null}
          {rows.map((r) => (
            <View key={r.accountId ?? 'rest'} accessible accessibilityLabel={`${r.name}: ${formatMoney(r.amount, currency)}`}>
              <View style={s.spendLine}>
                <Text style={s.spendName} numberOfLines={1}>
                  {r.name}
                </Text>
                <Text style={s.spendAmount}>{formatMoney(r.amount, currency)}</Text>
              </View>
              <View style={[s.spendBar, { width: `${Math.max(0.5, (r.amount / most) * 100)}%` }]} />
            </View>
          ))}
        </View>
        {foot}
      </>
    );
  }

  const at = pointed && shown.some((m) => m.month === pointed.month) ? pointed : null;
  const sum = (key: 'revenue' | 'expenses' | 'profit') => (at ? at[key] : shown.reduce((n, m) => n + m[key], 0));
  const profit = sum('profit');
  return (
    <>
      <Text style={s.heroLabel}>{profit < 0 ? 'Loss' : 'Profit'}</Text>
      <Text style={s.heroFigure} numberOfLines={1} adjustsFontSizeToFit>
        {formatMoney(profit, currency)}
      </Text>
      <Text style={[s.heroDeltaSpan, { marginTop: 2 }]}>{at ? monthOf(at.month) : span.label}</Text>
      <View style={s.keys}>
        {(
          [
            ['Revenue', t.positive, sum('revenue')],
            ['Expenses', t.negative, sum('expenses')],
          ] as const
        ).map(([name, color, amount]) => (
          <View key={name} style={s.key}>
            <View style={s.keyName}>
              <View style={[s.keyMark, { backgroundColor: color }]} />
              <Text style={s.keyText}>{name}</Text>
            </View>
            <Text style={s.keyFigure} numberOfLines={1} adjustsFontSizeToFit>
              {formatMoney(amount, currency)}
            </Text>
          </View>
        ))}
      </View>
      <ProfitChart months={shown} currency={currency} height={height} onMonth={setPointed} />
      {foot}
    </>
  );
}

/** What the company has and what it owes. Cards are negative: they are owed. */
function Balances({ data, currency }: { data: CashSummary; currency: string }) {
  const s = useStyles();
  const router = useRouter();
  const b = balances(data);
  const open = () => router.navigate('/accounts');
  return (
    <View>
      <SectionLabel>Balances</SectionLabel>
      <Card>
        <Row title="Cash balance" right={<Money amount={b.cash} currency={currency} style={s.figure} />} onPress={open} />
        {b.investments !== null ? (
          <>
            <Hairline inset={16} />
            <Row
              title="Investments"
              subtitle="Crypto, at today’s prices"
              right={<Money amount={b.investments} currency={currency} style={s.figure} />}
              onPress={open}
            />
          </>
        ) : null}
        <Hairline inset={16} />
        <Row
          title="Cards owed"
          subtitle={
            b.cards > 0
              ? 'In credit: payments are ahead of the charges'
              : data.cardsNotYetPosted > 0
                ? `Includes ${formatMoney(data.cardsNotYetPosted, currency)} still in review`
                : null
          }
          right={<Money amount={b.cards} currency={currency} style={s.figure} />}
          onPress={open}
        />
        <Hairline />
        <Row title="Total" right={<Money amount={b.net} currency={currency} style={s.figure} />} onPress={open} />
      </Card>
    </View>
  );
}
