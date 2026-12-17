import { balances, formatMoney, type Connection } from '@florin/shared';
import { useRouter } from 'expo-router';
import { Fragment, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { ConnectionDetail, KIND, accountTitle } from '@/components/ConnectionDetail';
import { ConnectionMenu } from '@/components/ConnectionMenu';
import { PlusIcon } from '@/components/icons';
import { Logo } from '@/components/Logo';
import { Bone, CardBones, LabelBone, Placeholder, RowBones } from '@/components/Skeleton';
import { useScrollbar, useTabBarSpace } from '@/components/TabBar';
import { TabHeader } from '@/components/TabHeader';
import { Button, Card, Empty, Hairline, Money, Note, Row, Screen } from '@/components/ui';
import { useLive } from '@/lib/live';
import { connectionLogo } from '@/lib/providerLogos';
import { queries } from '@/lib/queries';
import { useApi } from '@/lib/session';
import { font, hairlineWidth, readable, space, tabular, themed, type, useTheme } from '@/lib/theme';
import { useContentWidth } from '@/lib/useContentWidth';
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
  side: { flexGrow: 2, flexShrink: 1, flexBasis: 0 },
  list: { flex: 1 },
  listContent: { paddingLeft: space.lg, paddingRight: space.sm, paddingTop: space.lg, paddingBottom: space.lg, gap: space.xl },
  // under the list, not in it: it stays in reach however long the list is
  foot: { paddingLeft: space.lg, paddingRight: space.sm, paddingTop: space.md, borderTopWidth: hairlineWidth, borderTopColor: t.hairline },
  // spelled out: a scroll view has a flexGrow of its own, which wins over `flex`
  detail: { flexGrow: 3, flexShrink: 1, flexBasis: 0 },
  detailContent: { paddingLeft: space.sm, paddingRight: space.lg, paddingTop: space.lg },
  bankRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  bankRowOn: { backgroundColor: t.surfacePressed },
  bankRowText: { flex: 1, gap: 3 },
  bankRowName: { ...type.bodyStrong, color: t.text },
  totals: { flexDirection: 'row' },
  total: { flex: 1, padding: space.lg },
  held: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: space.lg, paddingVertical: space.md },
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
  bankName: { ...type.bodyStrong, color: t.text, flex: 1 },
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

/** The page's shape while it loads: the totals, then each bank, with one open beside them on a wide screen. */
function AccountsPlaceholder({ wide }: { wide: boolean }) {
  const s = useStyles();
  const totals = (
    <CardBones style={s.totals}>
      {[0, 1].map((i) => (
        <View key={i} style={[s.total, { gap: space.md }]}>
          <Bone width={64} height={10} />
          <Bone width={110} height={20} />
        </View>
      ))}
    </CardBones>
  );
  if (wide) {
    return (
      <Placeholder label="Loading your accounts" style={s.split}>
        <View style={[s.side, s.listContent]}>
          {totals}
          <CardBones>
            <RowBones count={4} />
          </CardBones>
        </View>
        <View style={[s.detail, s.detailContent]}>
          <CardBones>
            <RowBones count={4} logo={40} height={88} />
          </CardBones>
        </View>
      </Placeholder>
    );
  }
  return (
    <Placeholder label="Loading your accounts" style={s.content}>
      {totals}
      {[2, 1].map((count, i) => (
        <View key={i}>
          <LabelBone width={120} />
          <CardBones>
            <RowBones count={count + 1} logo={0} />
          </CardBones>
        </View>
      ))}
    </Placeholder>
  );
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
  const cash = useLoad(queries.cash(api), live.ledgerVersion);
  const conns = useLoad(queries.connections(api), live.booksVersion);
  const currency = live.currency;

  const refresh = async () => {
    await Promise.all([cash.refresh(), conns.refresh()]);
  };

  const [width, onLayout] = useContentWidth();
  const wide = width >= WIDE;
  const [picked, setPicked] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string[]>([]);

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

  const statusOf = (c: Connection) => (syncing.includes(c.id) ? 'Syncing…' : syncStatus(c));
  const menuFor = (c: Connection) => (
    <ConnectionMenu
      key={c.id}
      connection={c}
      name={nameOf(c)}
      provider={conns.data?.providerInfo.find((p) => p.id === c.provider)}
      syncing={syncing.includes(c.id)}
      onSyncing={(on) => setSyncing((cur) => (on ? [...cur, c.id] : cur.filter((id) => id !== c.id)))}
    />
  );
  const add = <Button label="Add new account" variant="secondary" icon={<PlusIcon size={18} color={t.text} />} onPress={() => router.push('/add-account')} />;

  const refreshControl = <RefreshControl refreshing={cash.refreshing || conns.refreshing} onRefresh={refresh} tintColor={t.textTertiary} />;
  const problem = cash.error || conns.error ? <Note tone="error">{cash.error ?? conns.error}</Note> : null;
  const have = summary ? balances(summary) : null;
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
            {formatMoney(have!.cards, currency)}
          </Text>
        </View>
      </View>
      {have!.investments !== null ? (
        <>
          <Hairline />
          <View style={s.held}>
            <Text style={s.totalLabel}>Investments</Text>
            <Text style={[s.figure, tabular, { color: t.text }]}>{formatMoney(have!.investments, currency)}</Text>
          </View>
        </>
      ) : null}
    </Card>
  ) : null;

  return (
    <Screen>
      <TabHeader title="Accounts" />
      <View style={{ flex: 1 }} onLayout={onLayout}>
        {(cash.loading && !cash.data) || (conns.loading && !conns.data) ? (
          <AccountsPlaceholder wide={wide} />
        ) : wide && open ? (
          <View style={s.split}>
            <View style={s.side}>
            <ScrollView style={s.list} contentContainerStyle={s.listContent} showsVerticalScrollIndicator={scrollbar} refreshControl={refreshControl}>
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
                        accessibilityLabel={`${nameOf(c)}. ${statusOf(c)}`}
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
                              {statusOf(c)}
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
            <View style={[s.foot, { paddingBottom: bottom }]}>{add}</View>
            </View>
            <ScrollView key={open.id} style={s.detail} contentContainerStyle={[s.detailContent, { paddingBottom: bottom }]} showsVerticalScrollIndicator={scrollbar}>
              <ConnectionDetail connection={open} name={nameOf(open)} balances={conns.data?.balances ?? []} currency={currency} menu={menuFor(open)} />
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

            {linked.length === 0 && !conns.error ? (
              <Empty
                title="No accounts yet"
                body="Connect a bank, card, payment processor or wallet, and its accounts show here."
                action={<Button label="Add an account" onPress={() => router.push('/add-account')} />}
              />
            ) : null}

            {linked.map((c) => {
              const broken = c.status !== 'active';
              const bankName = nameOf(c);
              return (
                <View key={c.id}>
                  <View style={s.bank} accessibilityRole="header">
                    <Logo name={bankName} logo={c.logo} local={connectionLogo(c)} size={28} />
                    <Text style={s.bankName} numberOfLines={1}>
                      {bankName}
                    </Text>
                    {menuFor(c)}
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
                          {statusOf(c)}
                        </Text>
                      </View>
                    </View>
                  </Card>
                </View>
              );
            })}

            {linked.length > 0 ? <View style={{ alignItems: 'center' }}>{add}</View> : null}
          </ScrollView>
        )}
      </View>
    </Screen>
  );
}
