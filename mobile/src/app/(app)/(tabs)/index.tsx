import { formatMoney, type CashSummary } from '@florin/shared';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { CashChart, type CashPoint } from '@/components/CashChart';
import { TextDucat } from '@/components/TextDucat';
import { useTabBarSpace } from '@/components/TabBar';
import { Card, CountPill, Hairline, Loading, Money, Note, Row, Screen, ScreenHeader, SectionLabel, SelectedMark } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useApi, useSession } from '@/lib/session';
import { font, hairlineWidth, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingTop: space.lg, gap: space.xl },
  // on a wide screen (the foldable, opened) the page is two columns: the money on the left, what to do on the right
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xl },
  main: { flex: 3, gap: space.xl },
  aside: { flex: 2, gap: space.xl },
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
  flow: { flexDirection: 'row' },
  flowCell: { flex: 1, padding: space.lg },
  flowDivider: { width: hairlineWidth, backgroundColor: t.hairline },
  cellLabel: { ...type.caption, color: t.textSecondary },
  cellFigure: { ...type.title, ...tabular, color: t.text, marginTop: 2 },
  figure: { ...type.bodyStrong },
}));

/** From this width the page has room for two columns. */
const WIDE = 640;

/** 'Good morning' before noon, 'Good afternoon' until six, 'Good evening' after, as on the web. */
function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** 'Friday, December 11'. */
function today(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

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
  const cash = useLoad<CashSummary>(() => api.reports.cash(), live.ledgerVersion);

  const refresh = async () => {
    await Promise.all([cash.refresh(), live.refreshCounts()]);
  };
  const currency = live.currency;
  const data = cash.data;
  const bottom = useTabBarSpace();
  const [width, setWidth] = useState(0);
  const wide = width >= WIDE;
  const firstName = useSession().user?.name?.trim().split(/\s+/)[0] ?? '';

  return (
    <Screen>
      <ScreenHeader eyebrow={today()} title={`${greeting()}${firstName ? `, ${firstName}` : ''}`} right={<TextDucat />} />
      {cash.loading && !data ? (
        <Loading />
      ) : (
        <ScrollView
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          contentContainerStyle={[s.content, { paddingBottom: bottom }]}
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
                <CashHero data={data} currency={currency} wide />
                <Month data={data} currency={currency} />
              </View>
              <View style={s.aside}>
                {/* no heading here: the card's top lines up with the cash card beside it, and its rows say what they are */}
                <NeedsAttention heading={false} />
              </View>
            </View>
          ) : (
            <>
              {data ? <CashHero data={data} currency={currency} /> : null}
              {/* what to do comes before the month's figures: on a phone it should not need a scroll */}
              <NeedsAttention />
              {data ? <Month data={data} currency={currency} /> : null}
            </>
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

/** This month so far: in, out, the net, and what it means for the cards and the runway. */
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
        <Hairline inset={16} />
        <Row
          title="Cards owed"
          subtitle={
            data.creditCardsOwed < 0
              ? 'In credit: payments are ahead of the charges'
              : data.cardsNotYetPosted > 0
                ? `Includes ${formatMoney(data.cardsNotYetPosted, currency)} still in review`
                : null
          }
          right={<Money amount={data.creditCardsOwed} currency={currency} style={s.figure} />}
        />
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

/** What is waiting on the owner, with a way to get there. */
function NeedsAttention({ heading = true }: { heading?: boolean }) {
  const router = useRouter();
  const live = useLive();
  // counts come with the company; until they load, "all caught up" would be a guess
  if (!live.company) return null;
  const { reviewCount, proposalCount } = live;
  return (
    <View>
      {heading ? <SectionLabel>Needs attention</SectionLabel> : null}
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

function CashHero({ data, currency, wide = false }: { data: CashSummary; currency: string; wide?: boolean }) {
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
  const tone = down ? t.negative : t.positive;
  const toneSoft = down ? t.negativeSoft : t.positiveSoft;
  const changeColor = change > 0 ? t.positive : change < 0 ? t.negative : t.textSecondary;

  return (
    <Card style={s.hero}>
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
      <CashChart points={shown} currency={currency} height={wide ? 260 : 200} onPoint={setPointed} />
      {data.trend.length > 31 ? (
        <View style={s.ranges} accessibilityRole="radiogroup" accessibilityLabel="How far back the chart goes">
          {offered.map((r) => {
            const on = r.key === span.key;
            return (
              <Pressable
                key={r.key}
                onPress={() => setRange(r.key)}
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
      ) : null}
      {data.cashTransactionsInReview > 0 ? (
        <Text style={s.heroNote}>
          What your banks hold today. {data.cashTransactionsInReview} bank{' '}
          {data.cashTransactionsInReview === 1 ? 'transaction is' : 'transactions are'} still in review, so not in the ledger yet.
        </Text>
      ) : null}
    </Card>
  );
}
