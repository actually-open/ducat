import { formatMoney, type BalanceCheck, type CashSummary, type Connection, type ProviderInfo, type SourceKind } from '@florin/shared';
import { useRouter } from 'expo-router';
import { Fragment } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { Logo } from '@/components/Logo';
import { useTabBarSpace } from '@/components/TabBar';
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

const KIND: Record<SourceKind, string> = {
  checking: 'Checking',
  savings: 'Savings',
  credit_card: 'Credit card',
  processor: 'Payments',
  wallet: 'Wallet',
  other: 'Account',
};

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
  const router = useRouter();
  const cash = useLoad<CashSummary>(() => api.reports.cash(), live.ledgerVersion);
  const conns = useLoad<ConnectionsData>(() => api.connections(), live.ledgerVersion);
  const currency = live.currency;

  const refresh = async () => {
    await Promise.all([cash.refresh(), conns.refresh()]);
  };

  const summary = cash.data;
  const connections = conns.data?.connections ?? [];
  // what the books say each ledger account holds, with what is still in review, as on the home screen
  const held = new Map(summary?.accounts.map((a) => [a.accountId, a.balance]) ?? []);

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
      {(cash.loading && !cash.data) || (conns.loading && !conns.data) ? (
        <Loading />
      ) : (
        <ScrollView
          contentContainerStyle={[s.content, { paddingBottom: bottom }]}
          refreshControl={<RefreshControl refreshing={cash.refreshing || conns.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />}
        >
          {cash.error || conns.error ? <Note tone="error">{cash.error ?? conns.error}</Note> : null}

          {summary ? (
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
          ) : null}

          {connections.length === 0 && !conns.error ? (
            <Empty
              title="No accounts yet"
              body="Connect a bank, card, payment processor or wallet, and its accounts show here."
              action={<Button label="Add an account" onPress={() => router.push('/add-account')} />}
            />
          ) : null}

          {connections.map((c) => {
            const info = conns.data?.providerInfo.find((p) => p.id === c.provider);
            const broken = c.status !== 'active';
            const bankName = c.displayName || info?.name || c.provider;
            return (
              <View key={c.id}>
                <View style={s.bank} accessibilityRole="header">
                  <Logo name={bankName} logo={c.logo} local={connectionLogo(c)} size={28} fill />
                  <Text style={s.bankName} numberOfLines={1}>
                    {bankName}
                  </Text>
                </View>
                <Card>
                  {c.accounts.map((a, i) => {
                    const balance = held.get(a.ledgerAccountId) ?? a.reportedBalance ?? 0;
                    const card = a.kind === 'credit_card';
                    const share = !card && summary && summary.totalCash > 0 ? Math.max(0, Math.min(1, balance / summary.totalCash)) : null;
                    return (
                      <Fragment key={a.id}>
                        {i > 0 ? <Hairline inset={16} /> : null}
                        <Row
                          title={`${a.name}${a.mask ? ` ••${a.mask}` : ''}`}
                          subtitle={KIND[a.kind] ?? 'Account'}
                          right={
                            <View style={{ alignItems: 'flex-end', minWidth: 96 }}>
                              <Money amount={card ? -Math.abs(balance) : balance} currency={currency} style={s.figure} />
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
                        {broken
                          ? `Stopped syncing${c.lastError ? `: ${c.lastError}` : ''}. Reconnect it on the web.`
                          : c.lastSyncedAt
                            ? `Synced ${new Date(c.lastSyncedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                            : 'Connected'}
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
    </Screen>
  );
}
