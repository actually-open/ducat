import { formatMoney, type BalanceCheck, type Connection, type SourceAccount, type SourceKind } from '@florin/shared';
import { useRouter } from 'expo-router';
import { Fragment, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ChevronRight } from '@/components/icons';
import { Logo } from '@/components/Logo';
import { Card, Hairline, Note } from '@/components/ui';
import { connectionLogo } from '@/lib/providerLogos';
import { space, tabular, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  name: { ...type.title, color: t.text },
  sub: { ...type.small, color: t.textSecondary, marginTop: 2 },
  error: { paddingHorizontal: space.lg, paddingBottom: space.lg },
  account: { padding: space.lg, gap: space.md },
  pressed: { backgroundColor: t.surfacePressed },
  accountHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  accountName: { ...type.bodyStrong, color: t.text },
  figures: { flexDirection: 'row', gap: space.md },
  cell: { flex: 1 },
  label: { ...type.caption, color: t.textSecondary },
  figure: { ...type.smallStrong, ...tabular, color: t.text, marginTop: 2 },
  holding: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  symbol: { ...type.smallMedium, color: t.text, flex: 1 },
  amount: { ...type.small, ...tabular, color: t.textSecondary },
}));

export const KIND: Record<SourceKind, string> = {
  checking: 'Checking',
  savings: 'Savings',
  credit_card: 'Credit card',
  processor: 'Payments',
  wallet: 'Wallet',
  other: 'Account',
};

/** An account's name with the end of its number, unless the name already carries it. */
export const accountTitle = (a: SourceAccount) => `${a.name}${a.mask && !a.name.includes(a.mask) ? ` ••${a.mask}` : ''}`;

const tokens = (n: number) => n.toLocaleString('en-US', n >= 1 ? { maximumFractionDigits: 4 } : { maximumSignificantDigits: 4 });

interface ConnectionDetailProps {
  connection: Connection;
  /** The bank's or provider's name, as the list beside this shows it. */
  name: string;
  balances: BalanceCheck[];
  currency: string;
  /** Its menu, at the end of its name. */
  menu?: ReactNode;
}

/**
 * What is in one bank, card or wallet, beside the list of them on a wide screen. As on the web's Accounts page, each
 * account sets what the bank says against what the books say, and opens its own transactions.
 */
export function ConnectionDetail({ connection, name, balances, currency, menu }: ConnectionDetailProps) {
  const s = useStyles();
  const t = useTheme();
  const router = useRouter();
  const count = connection.accounts.length;
  return (
    <Card>
      <View style={s.head}>
        <Logo name={name} logo={connection.logo} local={connectionLogo(connection)} size={40} />
        <View style={{ flex: 1 }}>
          <Text style={s.name} numberOfLines={1} accessibilityRole="header">
            {name}
          </Text>
          <Text style={s.sub}>
            {count} {count === 1 ? 'account' : 'accounts'}
          </Text>
        </View>
        {menu}
      </View>
      {connection.status === 'error' && !connection.paused ? (
        <View style={s.error}>
          <Note tone="error" title="The last sync failed">
            {`${connection.lastError ? `${connection.lastError} ` : ''}Reconnect it on the web.`}
          </Note>
        </View>
      ) : null}
      {connection.accounts.map((a) => (
        <Fragment key={a.id}>
          <Hairline />
          <Pressable
            onPress={() => router.navigate({ pathname: '/transactions', params: { account: a.id } })}
            accessibilityRole="button"
            accessibilityHint="Opens its transactions"
            style={({ pressed }) => [s.account, pressed && s.pressed]}
          >
            <View style={s.accountHead}>
              <View style={{ flex: 1 }}>
                <Text style={s.accountName} numberOfLines={1}>
                  {accountTitle(a)}
                </Text>
                <Text style={s.sub} numberOfLines={1}>
                  {KIND[a.kind] ?? 'Account'} · posts to {a.ledgerAccountName}
                </Text>
              </View>
              <ChevronRight size={18} color={t.textTertiary} />
            </View>
            {a.kind === 'wallet' ? (
              <Holdings account={a} currency={currency} />
            ) : (
              <Figures check={balances.find((b) => b.sourceAccountId === a.id)} currency={currency} />
            )}
          </Pressable>
        </Fragment>
      ))}
    </Card>
  );
}

/** The bank's balance, the books', what is between them, and whether that explains it. */
function Figures({ check, currency }: { check: BalanceCheck | undefined; currency: string }) {
  const s = useStyles();
  const t = useTheme();
  const money = (n: number | null | undefined) => (n == null ? '—' : formatMoney(n, currency));
  const difference = check?.difference;
  const cells = [
    { label: 'Bank says', value: money(check?.reported) },
    { label: 'In the ledger', value: money(check?.ledger) },
    { label: 'Still in review', value: money(check?.unposted) },
    {
      label: 'Difference',
      value: difference == null ? '—' : difference === 0 ? 'Agrees' : formatMoney(difference, currency, { sign: true }),
      color: difference == null ? undefined : difference === 0 ? t.positive : t.negative,
    },
  ];
  return (
    <View style={s.figures}>
      {cells.map((cell) => (
        <View key={cell.label} style={s.cell}>
          <Text style={s.label} numberOfLines={1}>
            {cell.label}
          </Text>
          <Text style={[s.figure, cell.color ? { color: cell.color } : null]} numberOfLines={1} adjustsFontSizeToFit>
            {cell.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** A wallet has no bank to agree with: what it held at the last sync, the most valuable first. */
function Holdings({ account, currency }: { account: SourceAccount; currency: string }) {
  const s = useStyles();
  if (!account.holdings?.length) return <Text style={s.sub}>{account.holdings ? 'Nothing in it at the last sync' : 'Not read yet'}</Text>;
  return (
    <View style={{ gap: space.sm }}>
      {account.holdings.map((h) => (
        <View key={h.token} style={s.holding}>
          <Logo name={h.symbol} logo={h.logo ? { url: h.logo, domain: null } : null} size={24} />
          <Text style={s.symbol} numberOfLines={1}>
            {h.symbol}
          </Text>
          <Text style={s.amount}>{tokens(h.amount)}</Text>
          <Text style={[s.figure, { minWidth: 96, textAlign: 'right' }]}>{formatMoney(h.value, currency)}</Text>
        </View>
      ))}
    </View>
  );
}
