import { betweenWallets, cryptoMoves, formatDate, formatMoney, isoToday, type SourceTransaction, transactionAccount, transactionTitle } from '@florin/shared';
import { Pressable, Text, View } from 'react-native';

import { TransactionLogo } from '@/components/Logo';
import { hairlineWidth, radius, space, tabular, themed, type, useTheme } from '@/lib/theme';

const useStyles = themed((t) => ({
  day: { ...type.overline, color: t.textSecondary, marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  dayFirst: { marginTop: 0 },
  row: {
    paddingHorizontal: space.lg,
    backgroundColor: t.surface,
    borderColor: t.hairline,
    borderLeftWidth: hairlineWidth,
    borderRightWidth: hairlineWidth,
    borderTopWidth: hairlineWidth,
  },
  first: { borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  last: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg, borderBottomWidth: hairlineWidth },
  pressed: { backgroundColor: t.surfacePressed },

  // a phone: the name and the amount, then where it stands and which account
  stacked: { minHeight: 64, paddingVertical: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md },
  stackedText: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  // a wide screen: one line a row, in columns
  columns: { minHeight: 52, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center', gap: space.lg },
  nameCell: { flex: 5 },
  noteCell: { flex: 5 },
  accountCell: { flex: 3 },
  amountCell: { width: 124, textAlign: 'right' },

  name: { ...type.bodyMedium, color: t.text },
  nameStacked: { flex: 1 },
  amount: { ...type.bodyMedium, ...tabular },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: t.gold },
  note: { ...type.small, color: t.textSecondary, flexShrink: 1 },
  noteWaiting: { color: t.text },
  account: { ...type.small, color: t.textSecondary },
  accountEnd: { marginLeft: 'auto', flexShrink: 0, maxWidth: '45%' },
}));

function suggested(txn: SourceTransaction): string | null {
  if (!txn.suggestion) return null;
  return txn.suggestion.method === 'transfer' && !txn.suggestion.accountName
    ? 'Suggested: transfer between accounts'
    : `Suggested: ${txn.suggestion.accountName ?? 'a category'}`;
}

/** What is suggested while it waits, or where it stands once it does not. */
function standing(txn: SourceTransaction, everyStatus: boolean): { text: string; waiting: boolean } | null {
  if (txn.inTransit) return { text: 'Transfer in transit', waiting: false };
  if (txn.status === 'needs_review') {
    const suggestion = suggested(txn);
    if (suggestion) return { text: suggestion, waiting: true };
    return everyStatus ? { text: 'Needs a category', waiting: true } : null;
  }
  if (!everyStatus) return null;
  if (txn.status === 'posted') {
    if (txn.category.length === 1 && betweenWallets(txn)) return { text: 'Between your wallets', waiting: false };
    return txn.category.length > 0 ? { text: txn.category.map((c) => c.accountName).join(', '), waiting: false } : null;
  }
  if (txn.status === 'proposed') return { text: 'Proposed, waiting for approval', waiting: true };
  if (txn.status === 'excluded') return { text: 'Excluded from the books', waiting: false };
  return null;
}

/** What a list of transactions is made of: a label for each day, then that day's rows as one card. */
export type TransactionListItem =
  | { kind: 'day'; key: string; label: string; first: boolean }
  | { kind: 'txn'; key: string; txn: SourceTransaction; first: boolean; last: boolean };

function shiftIsoDay(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** "Today", "Yesterday", or the date, evaluated in the company's time zone when set. */
function dayLabel(date: string, timeZone?: string | null): string {
  const day = date.slice(0, 10);
  const today = isoToday(timeZone);
  return day === today ? 'Today' : day === shiftIsoDay(today, -1) ? 'Yesterday' : formatDate(day);
}

/** Transactions, newest first, cut into days. `first` and `last` say which rows round a card's corners. */
export function byDay(txns: SourceTransaction[], timeZone?: string | null): TransactionListItem[] {
  const items: TransactionListItem[] = [];
  txns.forEach((txn, i) => {
    const day = txn.date.slice(0, 10);
    const before = txns[i - 1]?.date.slice(0, 10);
    const after = txns[i + 1]?.date.slice(0, 10);
    if (day !== before) {
      items.push({ kind: 'day', key: `day:${day}:${i}`, label: dayLabel(day, timeZone), first: i === 0 });
    }
    items.push({ kind: 'txn', key: txn.id, txn, first: day !== before, last: day !== after });
  });
  return items;
}

export function DayLabel({ label, first }: { label: string; first: boolean }) {
  const s = useStyles();
  return (
    <Text style={[s.day, first && s.dayFirst]} accessibilityRole="header">
      {label}
    </Text>
  );
}

interface TransactionRowProps {
  txn: SourceTransaction;
  first: boolean;
  last: boolean;
  onPress: () => void;
  /** One line in columns, for a wide screen. Otherwise two lines. */
  wide?: boolean;
  /** In a list of every transaction, say where each one stands; the review inbox only shows suggestions. */
  everyStatus?: boolean;
  /** In a short list with no day labels, show the day where the account would be. Two-line rows only. */
  dated?: boolean;
}

/**
 * One bank or card transaction in a list. The day is the label above (see `byDay`), so a row does not repeat it.
 * Rows stack into a single card: the first and last round its corners.
 */
export function TransactionRow({ txn, first, last, onPress, wide = false, everyStatus = false, dated = false }: TransactionRowProps) {
  const s = useStyles();
  const t = useTheme();
  const name = transactionTitle(txn);
  const moves = cryptoMoves(txn, 2);
  const across = betweenWallets(txn);
  const amount = across ? formatMoney(Math.abs(txn.amount), txn.currency) : formatMoney(txn.amount, txn.currency, { sign: true });
  const from = transactionAccount(txn);
  const note = standing(txn, everyStatus);
  const account = txn.pending ? `${from} · Pending` : from;
  const day = txn.pending ? `${dayLabel(txn.date)} · Pending` : dayLabel(txn.date);
  const amountColor = { color: txn.amount > 0 && !across ? t.positive : t.text };

  // "Solana wallet → Base wallet" already says it went between wallets, and needs the line to itself
  const route = across && !dated && !note?.waiting;

  const noteLine = note ? (
    <View style={s.noteRow}>
      {note.waiting ? <View style={s.dot} /> : null}
      <Text style={[s.note, note.waiting && s.noteWaiting]} numberOfLines={1}>
        {note.text}
      </Text>
    </View>
  ) : null;

  return (
    <Pressable
      // the two layouts share nothing: a row that changes layout (the foldable opening) is built again, not patched
      key={wide ? 'columns' : 'stacked'}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}${moves ? `, ${moves}` : ''}, ${amount}, ${formatDate(txn.date)}, ${account}${note ? `. ${note.text}` : ''}`}
      accessibilityHint={txn.status === 'needs_review' ? 'Opens it to categorize' : 'Opens it'}
      style={({ pressed }) => [s.row, wide ? s.columns : s.stacked, first && s.first, last && s.last, pressed && s.pressed]}
    >
      {wide ? (
        <>
          <TransactionLogo txn={txn} size={28} />
          <View style={s.nameCell}>
            <Text style={s.name} numberOfLines={1}>
              {name}
            </Text>
            {moves ? (
              <Text style={s.account} numberOfLines={1}>
                {moves}
              </Text>
            ) : null}
          </View>
          <View style={s.noteCell}>{noteLine}</View>
          <Text style={[s.account, s.accountCell]} numberOfLines={across ? 2 : 1}>
            {account}
          </Text>
          <Text style={[s.amount, s.amountCell, amountColor]} numberOfLines={1}>
            {amount}
          </Text>
        </>
      ) : (
        <>
          <TransactionLogo txn={txn} size={36} />
          <View style={s.stackedText}>
            <View style={s.line}>
              <Text style={[s.name, s.nameStacked]} numberOfLines={2}>
                {name}
              </Text>
              <Text style={[s.amount, amountColor]}>{amount}</Text>
            </View>
            {moves ? (
              <Text style={s.account} numberOfLines={1}>
                {moves}
              </Text>
            ) : null}
            <View style={s.line}>
              {route ? null : noteLine}
              <Text style={[s.account, note && !route ? s.accountEnd : null]} numberOfLines={1}>
                {dated ? day : account}
              </Text>
            </View>
          </View>
        </>
      )}
    </Pressable>
  );
}
