import { formatDate, formatMoney, type SourceTransaction } from '@florin/shared';
import { Pressable, Text, View } from 'react-native';

import { hairlineWidth, radius, space, tabular, themed, type, useTheme } from '@/lib/theme';

import { ChevronRight } from './icons';

const useStyles = themed((t) => ({
  row: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: t.surface,
    borderColor: t.hairline,
    borderLeftWidth: hairlineWidth,
    borderRightWidth: hairlineWidth,
    borderTopWidth: hairlineWidth,
  },
  first: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  last: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg, borderBottomWidth: hairlineWidth },
  pressed: { backgroundColor: t.surfacePressed },
  merchant: { ...type.bodyStrong, color: t.text },
  meta: { ...type.small, color: t.textSecondary, marginTop: 1 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.gold },
  note: { ...type.smallMedium, color: t.text, flexShrink: 1 },
  noteQuiet: { color: t.textSecondary },
  amount: { ...type.bodyStrong, ...tabular },
}));

function suggested(txn: SourceTransaction): string | null {
  if (!txn.suggestion) return null;
  return txn.suggestion.method === 'transfer' && !txn.suggestion.accountName
    ? 'Suggested: transfer between accounts'
    : `Suggested: ${txn.suggestion.accountName ?? 'a category'}`;
}

/** The third line: what is suggested while it waits, or where it stands once it does not. */
function standing(txn: SourceTransaction, everyStatus: boolean): { text: string; waiting: boolean } | null {
  if (txn.status === 'needs_review') {
    const suggestion = suggested(txn);
    if (suggestion) return { text: suggestion, waiting: true };
    return everyStatus ? { text: 'Needs a category', waiting: true } : null;
  }
  if (!everyStatus) return null;
  if (txn.status === 'posted') {
    return txn.category.length > 0 ? { text: txn.category.map((c) => c.accountName).join(', '), waiting: false } : null;
  }
  if (txn.status === 'proposed') return { text: 'Proposed, waiting for approval', waiting: true };
  if (txn.status === 'excluded') return { text: 'Excluded from the books', waiting: false };
  return null;
}

interface TransactionRowProps {
  txn: SourceTransaction;
  first: boolean;
  last: boolean;
  onPress: () => void;
  /** In a list of every transaction, say where each one stands; the review inbox only shows suggestions. */
  everyStatus?: boolean;
}

/** One bank or card transaction in a list. Rows stack into a single card: the first and last round its corners. */
export function TransactionRow({ txn, first, last, onPress, everyStatus = false }: TransactionRowProps) {
  const s = useStyles();
  const t = useTheme();
  const name = txn.merchantName ?? txn.description;
  const amount = formatMoney(txn.amount, txn.currency, { sign: true });
  const note = standing(txn, everyStatus);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${amount}, ${formatDate(txn.date)}, ${txn.sourceAccountName}${note ? `. ${note.text}` : ''}`}
      accessibilityHint={txn.status === 'needs_review' ? 'Opens it to categorize' : 'Opens it'}
      style={({ pressed }) => [s.row, first && s.first, last && s.last, pressed && s.pressed]}
    >
      <View style={{ flex: 1 }}>
        <Text style={s.merchant} numberOfLines={1}>
          {name}
        </Text>
        <Text style={s.meta} numberOfLines={1}>
          {formatDate(txn.date)} · {txn.sourceAccountName}
          {txn.pending ? ' · Pending' : ''}
        </Text>
        {note ? (
          <View style={s.noteRow}>
            {note.waiting ? <View style={s.dot} /> : null}
            <Text style={[s.note, !note.waiting && s.noteQuiet]} numberOfLines={1}>
              {note.text}
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={[s.amount, { color: txn.amount > 0 ? t.positive : t.text }]}>{amount}</Text>
      <ChevronRight size={18} color={t.textTertiary} />
    </Pressable>
  );
}
