import { formatMoney, type BalanceCheck, type CashSummary, type Connection, type ProviderInfo } from '@florin/shared';
import { useRouter } from 'expo-router';
import { Fragment, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { ConnectionDetail, KIND, accountTitle } from '@/components/ConnectionDetail';
import { Logo } from '@/components/Logo';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { Button, Card, Empty, Hairline, Loading, Money, Note, Row, Screen, ScreenHeader } from '@/components/ui';
import { useLive } from '@/lib/live';
import { connectionLogo } from '@/lib/providerLogos';
import { useApi } from '@/lib/session';
import { font, hairlineWidth, readable, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useLoad } from '@/lib/useLoad';

const useStyles = themed((t) => ({
  content: {
    paddingHorizontal: space.lg,
    paddingTop: space.lg,
    gap: space.xl,
    ...readable,
  },
  // a wide screen: the list and the breakdown scroll on their own
  split: { flex: 1, flexDirection: 'row' },
  list: { flex: 2 },
  listContent: { paddingLeft: space.lg, paddingRight: space.sm, paddingTop: space.lg, gap: space.xl },
  detail: { flex: 3 },
  detailContent: { paddingLeft: space.sm, paddingRight: space.lg, paddingTop: space.lg },
  bankRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  bankRowOn: { backgroundColor: t.surfacePressed },
  bankRowText: { flex: 1, gap: 3 },
  bankRowName: { ...type.bodyStrong, color: t.text },
  totals: { flexDirection: 'row' },
  total: { flex: 1, padding: space.lg },
  divider: { width: hairlineWidth, backgroundColor: t.hairline },
  totalLabel: { ...type.caption, color: t.textSecondary },
  totalFigure: {
    ...font('semibold', 22, 28),
    ...tabular,
    color: t.text,
    marginTop: 2,
  },
  share: {
    height: 3,
    borderRadius: 2,
    backgroundColor: t.hairline,
    marginTop: 6,
    overflow: 'hidden',
  },
  shareFill: { height: 3, borderRadius: 2, backgroundColor: t.positive },
  figure: { ...type.bodyStrong },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { ...type.caption, color: t.textSecondary },
  // the bank or provider an account is at: its logo and its name, above its accounts
  bank: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm, marginLeft: space.xs },
  bankName: { ...type.bodyStrong, color: t.text, flexShrink: 1 },
  add: { ...type.bodyStrong, color: t.text, paddingVertical: space.sm, paddingLeft: space.md },
}));

/** From this width (the foldable, opened) the banks are a list, with what is in the open one beside it. */
const WIDE = 640;

/** Whether a connection is still bringing transactions in, in a line. */
function syncStatus(c: Connection): string {
  if (c.status !== 'active') return `Stopped syncing${c.lastError ? `: ${c.lastError}` : ''}. Reconnect it on the web.`;
  return c.lastSyncedAt
    ? `Synced ${new Date(c.lastSyncedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
    : 'Connected';
}

interface ConnectionsData {
  providerInfo: ProviderInfo[];
  connections: Connection[];
  balances: BalanceCheck[];
}

/** Every connected account and what it holds, grouped by the bank or card it comes from. */
export default function Accounts() {
  const s = useStyles();
  const t = useTheme();
  const api = useApi();
  const live = useLive();
  const bottom = useTabBarSpace();
  const scrollbar = useScrollbar();
  const router = useRouter();
  const cash = useLoad<CashSummary>(() => api.reports.cash(), live.ledgerVersion);
  const conns = useLoad<ConnectionsData>(() => api.connections(), live.ledgerVersion);
  const currency = live.currency;

  const refresh = async () => {
    await Promise.all([cash.refresh(), conns.refresh()]);
  };

  const [width, setWidth] = useState(0);
  const wide = width >= WIDE;
  const [picked, setPicked] = useState<string | null>(null);

  const summary = cash.data;
  const connections = conns.data?.connections ?? [];
  // what the books say each ledger account holds, with what is still in review, as on the home screen
  const held = new Map(summary?.accounts.map((a) => [a.accountId, a.balance]) ?? []);

  const balanceOf = (a: Connection['accounts'][number]) => {
    const balance = held.get(a.ledgerAccountId) ?? a.reportedBalance ?? 0;
    return a.kind === 'credit_card' ? -Math.abs(balance) : balance;
  };
  const nameOf = (c: Connection) => c.displayName || conns.data?.providerInfo.find((p) => p.id === c.provider)?.name || c.provider;
  // beside the list: the bank that was tapped, else the first, as on the web
  const linked = connections.filter((c) => c.status !== 'disconnected');
  const open = linked.find((c) => c.id === picked) ?? linked[0];

  const refreshControl = <RefreshControl refreshing={cash.refreshing || conns.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />;
  const problem = cash.error || conns.error ? <Note tone="error">{cash.error ?? conns.error}</Note> : null;
  const totals = summary ? (
    <Card>
      <View style={s.totals}>
        <View style={s.total}>
          <Text style={s.totalLabel}>Cash</Text>
          <Text style={s.totalFigure} numberOfLines={1} adjustsFontSizeToFit>
            {formatMoney(summary.totalCash, currency)}
          </Text>
        </View>
        <View style={s.divider} />
        <View style={s.total}>
          <Text style={s.totalLabel}>Cards owed</Text>
          <Text style={s.totalFigure} numberOfLines={1} adjustsFontSizeToFit>
            {formatMoney(Math.max(0, summary.creditCardsOwed), currency)}
          </Text>
        </View>
      </View>
    </Card>
  ) : null;

  return (
    <Screen>
      <ScreenHeader
        title="Accounts"
        right={
          <Pressable accessibilityRole="button" accessibilityLabel="Add an account" hitSlop={8} onPress={() => router.push('/add-account')}>
            <Text style={s.add}>Add</Text>
          </Pressable>
        }
      />
      <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {(cash.loading && !cash.data) || (conns.loading && !conns.data) ? (
          <Loading />
        ) : wide && open ? (
          <View style={s.split}>
            <ScrollView style={s.list} contentContainerStyle={[s.listContent, { paddingBottom: bottom }]} showsVerticalScrollIndicator={scrollbar} refreshControl={refreshControl}>
              {problem}
              {totals}
              <Card>
                {linked.map((c, i) => {
                  const on = c.id === open.id;
                  return (
                    <Fragment key={c.id}>
                      {i > 0 ? <Hairline /> : null}
                      <Pressable
                        onPress={() => setPicked(c.id)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        accessibilityLabel={`${nameOf(c)}. ${syncStatus(c)}`}
                        style={({ pressed }) => [s.bankRow, (on || pressed) && s.bankRowOn]}
                      >
                        <Logo name={nameOf(c)} logo={c.logo} local={connectionLogo(c)} size={36} />
                        <View style={s.bankRowText}>
                          <Text style={s.bankRowName} numberOfLines={1}>
                            {nameOf(c)}
                          </Text>
                          <View style={s.status}>
                            <View style={[s.dot, { backgroundColor: c.status === 'active' ? t.positive : t.negative }]} />
                            <Text style={[s.statusText, { flexShrink: 1 }]} numberOfLines={1}>
                              {syncStatus(c)}
                            </Text>
                          </View>
                        </View>
                        <Money amount={c.accounts.reduce((sum, a) => sum + balanceOf(a), 0)} currency={currency} style={s.figure} />
                      </Pressable>
                    </Fragment>
                  );
                })}
              </Card>
            </ScrollView>
            <ScrollView key={open.id} style={s.detail} contentContainerStyle={[s.detailContent, { paddingBottom: bottom }]} showsVerticalScrollIndicator={scrollbar}>
              <ConnectionDetail connection={open} name={nameOf(open)} balances={conns.data?.balances ?? []} currency={currency} />
            </ScrollView>
          </View>
        ) : (
          <ScrollView
            contentContainerStyle={[s.content, { paddingBottom: bottom }]}
            showsVerticalScrollIndicator={scrollbar}
            refreshControl={refreshControl}
          >
            {problem}

            {totals}

            {connections.length === 0 && !conns.error ? (
              <Empty
                title="No accounts yet"
                body="Connect a bank, card, payment processor or wallet, and its accounts show here."
                action={<Button label="Add an account" onPress={() => router.push('/add-account')} />}
              />
            ) : null}

            {connections.map((c) => {
              const broken = c.status !== 'active';
              const bankName = nameOf(c);
              return (
                <View key={c.id}>
                  <View style={s.bank} accessibilityRole="header">
                    <Logo name={bankName} logo={c.logo} local={connectionLogo(c)} size={28} />
                    <Text style={s.bankName} numberOfLines={1}>
                      {bankName}
                    </Text>
                  </View>
                  <Card>
                    {c.accounts.map((a, i) => {
                      const balance = balanceOf(a);
                      const share = a.kind !== 'credit_card' && summary && summary.totalCash > 0 ? Math.max(0, Math.min(1, balance / summary.totalCash)) : null;
                      return (
                        <Fragment key={a.id}>
                          {i > 0 ? <Hairline inset={16} /> : null}
                          <Row
                            title={accountTitle(a)}
                            subtitle={KIND[a.kind] ?? 'Account'}
                            right={
                              <View style={{ alignItems: 'flex-end', minWidth: 96 }}>
                                <Money amount={balance} currency={currency} style={s.figure} />
                                {share !== null ? (
                                  <View style={[s.share, { width: 72 }]}>
                                    <View style={[s.shareFill, { width: `${Math.round(share * 100)}%` }]} />
                                  </View>
                                ) : null}
                              </View>
                            }
                          />
                        </Fragment>
                      );
                    })}
                    <Hairline />
                    <View
                      style={{
                        paddingHorizontal: space.lg,
                        paddingVertical: space.md,
                      }}
                    >
                      <View style={s.status}>
                        <View style={[s.dot, { backgroundColor: broken ? t.negative : t.positive }]} />
                        <Text style={s.statusText} numberOfLines={2}>
                          {syncStatus(c)}
                        </Text>
                      </View>
                    </View>
                  </Card>
                </View>
              );
            })}

            {connections.length > 0 ? <Button label="Add another account" variant="secondary" onPress={() => router.push('/add-account')} /> : null}
          </ScrollView>
        )}
      </View>
    </Screen>
  );
}
