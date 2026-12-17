import { formatMoney, type CryptoTransactionView } from '@florin/shared';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { LogoCircle } from '@/components/Logo';
import { Card, Note, SectionLabel } from '@/components/ui';
import { describeError, useApi } from '@/lib/session';
import { hairlineWidth, space, tabular, themed, type, useTheme } from '@/lib/theme';

/**
 * A wallet transaction booked from Awaken's ledger: what moved (with cost basis and gain), and the lines Awaken
 * booked, each with the account it goes to in the chart. Mapping is done on the web, in More → Crypto.
 */

const useStyles = themed((t) => ({
  row: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, gap: space.md, paddingVertical: space.sm },
  divider: { borderTopWidth: hairlineWidth, borderTopColor: t.hairline },
  main: { ...type.smallMedium, color: t.text, flexShrink: 1 },
  sub: { ...type.small, color: t.textSecondary },
  num: { ...type.smallMedium, ...tabular, color: t.text, textAlign: 'right' as const },
  gain: { ...type.small, ...tabular, textAlign: 'right' as const },
  warn: { ...type.small, color: t.negative },
}));

const tokens = (amount: string | null, symbol: string | null) =>
  amount == null ? (symbol ?? '') : `${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 6 })} ${symbol ?? ''}`.trim();

/** A coin's picture; nothing where it will not load. */
function TokenLogo({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : <LogoCircle source={{ uri: url }} size={32} onError={() => setFailed(true)} />;
}

export function CryptoDetails({ id, currency }: { id: string; currency: string }) {
  const api = useApi();
  const s = useStyles();
  const th = useTheme();
  const [t, setT] = useState<CryptoTransactionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .cryptoTransaction(id)
      .then((found) => !cancelled && setT(found))
      .catch((err) => !cancelled && setError(describeError(err)));
    return () => {
      cancelled = true;
    };
  }, [api, id]);

  if (error) return <Note tone="error">{error}</Note>;
  if (!t) return null;
  const money = (cents: number) => formatMoney(cents, currency);
  return (
    <View style={{ gap: space.sm }}>
      {t.status === 'needs_mapping' && (
        <Note title="Waiting on account mapping">A crypto account here has no account in your chart yet. Map it on the web, in More → Crypto.</Note>
      )}
      <SectionLabel>Transfers</SectionLabel>
      <Card style={{ paddingHorizontal: space.lg }}>
        {t.transfers.map((x, i) => (
          <View key={i} style={[s.row, i > 0 && s.divider]}>
            {x.assetLogo ? <TokenLogo url={x.assetLogo} /> : null}
            <View style={{ flex: 1 }}>
              <Text style={s.main}>
                {x.kind === 'fee' ? 'Fee: ' : ''}
                {tokens(x.amount, x.assetSymbol)}
              </Text>
              <Text style={s.sub}>
                {x.from?.name ?? (x.kind === 'fee' ? 'Wallet' : 'Outside')} → {x.to?.name ?? (x.kind === 'fee' ? 'Network' : 'Outside')}
              </Text>
            </View>
            <View>
              <Text style={s.num}>{x.value == null ? '—' : money(x.value)}</Text>
              {x.basis != null && <Text style={s.sub}>Cost {money(x.basis)}</Text>}
              {x.gain != null && x.gain !== 0 && <Text style={[s.gain, { color: x.gain > 0 ? th.positive : th.negative }]}>{x.gain > 0 ? '+' : '−'}{money(Math.abs(x.gain))}</Text>}
            </View>
          </View>
        ))}
      </Card>
      <SectionLabel>Ledger impact</SectionLabel>
      <Card style={{ paddingHorizontal: space.lg }}>
        {t.lines.map((l, i) => (
          <View key={i} style={[s.row, i > 0 && s.divider]}>
            <View style={{ flexShrink: 1 }}>
              <Text style={s.main}>{l.account ? `${l.account.code} ${l.account.name}` : 'Not mapped'}</Text>
              <Text style={l.account ? s.sub : s.warn}>{[l.awakenAccount.name, l.amount && l.assetSymbol ? tokens(l.amount, l.assetSymbol) : null].filter(Boolean).join(' · ')}</Text>
            </View>
            <Text style={s.num}>{l.debit ? `Dr ${money(l.debit)}` : `Cr ${money(l.credit)}`}</Text>
          </View>
        ))}
      </Card>
    </View>
  );
}
