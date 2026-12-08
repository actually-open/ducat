import { formatDate, formatMoney, type CashSummary } from '@florin/shared';
import { useRouter } from 'expo-router';
import { Fragment } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';

import { Sparkline } from '@/components/Sparkline';
import { Card, CountPill, Hairline, Loading, Money, Note, Row, Screen, ScreenHeader, SectionLabel, SelectedMark } from '@/components/ui';
import { useLive } from '@/lib/live';
import { useApi, useSession } from '@/lib/session';
import { font, hairlineWidth, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: { paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.xl },
  hero: { padding: space.xl, paddingBottom: space.lg },
  heroLabel: { ...type.overline, color: t.textSecondary },
  heroFigure: { ...font('semibold', 38, 46), ...tabular, color: t.text, marginTop: 4 },
  heroDelta: { ...type.small, ...tabular, color: t.textSecondary, marginTop: 2, marginBottom: space.md },
  axis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: space.xs },
  axisLabel: { ...type.caption, color: t.textTertiary },
  flow: { flexDirection: 'row' },
  flowCell: { flex: 1, padding: space.lg },
  flowDivider: { width: hairlineWidth, backgroundColor: t.hairline },
  cellLabel: { ...type.caption, color: t.textSecondary },
  cellFigure: { ...type.title, ...tabular, color: t.text, marginTop: 2 },
  figure: { ...type.bodyStrong },
}));

function monthName(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, 1)).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
}

export default function Home() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const { company } = useSession();
  const live = useLive();
  const cash = useLoad<CashSummary>(() => api.reports.cash(), live.ledgerVersion);

  const refresh = async () => {
    await Promise.all([cash.refresh(), live.refreshCounts()]);
  };
  const currency = live.currency;
  const data = cash.data;

  return (
    <Screen>
      <ScreenHeader title="Home" eyebrow={company?.name} />
      {cash.loading && !data ? (
        <Loading />
      ) : (
        <ScrollView
          contentContainerStyle={s.content}
          refreshControl={<RefreshControl refreshing={cash.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
        >
          {cash.error ? (
            <Note tone="error" title={data ? 'Showing the last figures loaded' : "Couldn't load your cash position"}>
              {cash.error}
            </Note>
          ) : !live.online ? (
            <Note>Live updates are paused: the server is not answering. Pull down to try again.</Note>
          ) : null}

          {data ? <CashHero data={data} currency={currency} /> : null}

          {/* what to do comes before the month's figures: on a phone it should not need a scroll */}
          <NeedsAttention />

          {data ? (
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
                        ? `${formatMoney(data.cardsNotYetPosted, currency)} of it is still in review`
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
          ) : null}

          {data && data.accounts.length > 0 ? (
            <View>
              <SectionLabel>Cash accounts</SectionLabel>
              <Card>
                {data.accounts.map((account, i) => (
                  <Fragment key={account.accountId}>
                    {i > 0 ? <Hairline inset={16} /> : null}
                    <Row title={account.name} right={<Money amount={account.balance} currency={currency} style={s.figure} />} />
                  </Fragment>
                ))}
              </Card>
            </View>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

/** What is waiting on the owner, with a way to get there. */
function NeedsAttention() {
  const t = useTheme();
  const router = useRouter();
  const live = useLive();
  // counts come with the company; until they load, "all caught up" would be a guess
  if (!live.company) return null;
  const { reviewCount, proposalCount } = live;
  return (
    <View>
      <SectionLabel>Needs attention</SectionLabel>
      <Card>
        {reviewCount === 0 && proposalCount === 0 ? (
          <Row
            title="You're all caught up"
            left={<SelectedMark />}
          />
        ) : null}
        {reviewCount > 0 ? (
          <Row
            title={reviewCount === 1 ? 'Transaction to review' : 'Transactions to review'}
            right={<CountPill value={reviewCount} />}
            onPress={() => router.navigate('/review')}
            accessibilityLabel={`${reviewCount} ${reviewCount === 1 ? 'transaction' : 'transactions'} to review`}
          />
        ) : null}
        {reviewCount > 0 && proposalCount > 0 ? <Hairline inset={16} /> : null}
        {proposalCount > 0 ? (
          <Row
            title={proposalCount === 1 ? 'Proposal to approve' : 'Proposals to approve'}
            right={<CountPill value={proposalCount} />}
            onPress={() => router.navigate('/proposals')}
            accessibilityLabel={`${proposalCount} ${proposalCount === 1 ? 'proposal' : 'proposals'} to approve`}
          />
        ) : null}
      </Card>
    </View>
  );
}

function CashHero({ data, currency }: { data: CashSummary; currency: string }) {
  const s = useStyles();
  const t = useTheme();
  const first = data.trend[0];
  const change = first ? data.totalCash - first.cash : 0;
  const days = data.trend.length;
  return (
    <Card style={s.hero}>
      <Text style={s.heroLabel}>Total cash</Text>
      <Text style={s.heroFigure} numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={`Total cash ${formatMoney(data.totalCash, currency)}`}>
        {formatMoney(data.totalCash, currency)}
      </Text>
      {first ? (
        <Text style={s.heroDelta}>
          <Text style={[font('semibold'), { color: change > 0 ? t.positive : change < 0 ? t.negative : t.text }]}>
            {change === 0 ? 'No change' : formatMoney(change, currency, { sign: true })}
          </Text>
          {` over ${days} days`}
        </Text>
      ) : null}
      {days > 1 ? (
        <>
          <Sparkline
            values={data.trend.map((p) => p.cash)}
            accessibilityLabel={`Cash over the last ${days} days, from ${formatMoney(first!.cash, currency)} to ${formatMoney(data.totalCash, currency)}`}
          />
          <View style={s.axis}>
            <Text style={s.axisLabel}>{formatDate(first!.date)}</Text>
            <Text style={s.axisLabel}>Today</Text>
          </View>
        </>
      ) : null}
    </Card>
  );
}
