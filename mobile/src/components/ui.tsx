import { formatMoney } from '@florin/shared';
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { hairlineWidth, radius, readable, space, tabular, themed, touch, type, useTheme } from '@/lib/theme';

import { CheckIcon, ChevronRight } from './icons';

/** How far the fade under a screen's title reaches. A list leaves a little more than this above its first row. */
const HEADER_FADE = space.md;

const useStyles = themed((t) => ({
  screen: { flex: 1, backgroundColor: t.bg },
  // drawn over the list that follows, so rows scrolling up pass under the title and its fade
  header: { zIndex: 1, paddingBottom: space.sm, backgroundColor: t.bg },
  // as wide as the lists below it, so what sits on its right lines up with their edge
  headerInner: { paddingHorizontal: space.xl, ...readable },
  headerRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: space.md },
  headerFade: { position: 'absolute', left: 0, right: 0, bottom: -HEADER_FADE, height: HEADER_FADE },
  headerTitle: { ...type.largeTitle, color: t.text, flexShrink: 1 },
  headerEyebrow: { ...type.caption, color: t.textSecondary, marginBottom: 4 },
  card: {
    backgroundColor: t.surface,
    borderRadius: radius.lg,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    overflow: 'hidden',
  },
  hairline: { height: hairlineWidth, backgroundColor: t.hairline },
  sectionLabel: { ...type.overline, color: t.textSecondary, marginBottom: space.sm, marginLeft: space.xs },
  button: {
    minHeight: touch,
    borderRadius: radius.pill,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: space.sm,
    // outlined and filled buttons are the same size
    borderWidth: 1,
    borderColor: 'transparent',
  },
  buttonPrimary: { backgroundColor: t.primary, borderColor: t.primary },
  buttonOutline: { backgroundColor: 'transparent', borderColor: t.line },
  buttonQuiet: { backgroundColor: 'transparent' },
  // on a painting or a photo, where the brand black would sink into the dark of it
  buttonInverse: { backgroundColor: '#F7F7F5', borderColor: '#F7F7F5' },
  buttonLabel: { ...type.bodyMedium, textAlign: 'center', flexShrink: 1 },
  pressedPrimary: { opacity: 0.85 },
  pressed: { backgroundColor: t.pressed },
  disabled: { opacity: 0.4 },
  row: {
    minHeight: 56,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  rowPressed: { backgroundColor: t.pressed },
  rowTitle: { ...type.body, color: t.text },
  rowSubtitle: { ...type.small, color: t.textSecondary, marginTop: 1 },
  note: {
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderWidth: hairlineWidth,
  },
  noteError: { backgroundColor: t.negativeSoft, borderColor: 'transparent' },
  noteInfo: { backgroundColor: t.surface, borderColor: t.hairline },
  noteTitle: { ...type.smallStrong },
  noteBody: { ...type.small },
  empty: { alignItems: 'center', paddingVertical: 56, paddingHorizontal: space.xxl, gap: space.sm },
  emptyTitle: { ...type.title, color: t.text, textAlign: 'center' },
  emptyBody: { ...type.body, color: t.textSecondary, textAlign: 'center' },
  pill: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.gold,
  },
  pillText: { ...type.captionStrong, ...tabular, color: t.onGold },
  selected: { alignItems: 'center', justifyContent: 'center', backgroundColor: t.gold },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xxl },
  segments: { flexDirection: 'row', padding: 3, gap: 3, borderRadius: radius.md, backgroundColor: t.hairline },
  segment: {
    flex: 1,
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    borderRadius: radius.md - 3,
  },
  segmentSelected: { backgroundColor: t.surface },
  segmentLabel: { ...type.smallMedium, color: t.textSecondary, flexShrink: 1 },
  segmentLabelSelected: { color: t.text },
  segmentCount: { ...type.caption, ...tabular, color: t.textSecondary },
}));

/**
 * A full-height page on the app background. It keeps clear of whatever the system puts down a side of the
 * screen: on the foldable iPhone's outer screen iOS stands the tab bar and the status items on the trailing
 * edge, and that arrives as a safe area on one side only. Top and bottom are left to each screen.
 */
export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useStyles();
  return (
    <SafeAreaView edges={['left', 'right']} style={[s.screen, style]}>
      {children}
    </SafeAreaView>
  );
}

/**
 * The title at the top of a screen. It stays put while the list under it scrolls, and rows fade out as they
 * pass beneath it rather than being cut off, so the list that follows starts with `space.lg` of top padding.
 * Where the system keeps its status items down a side instead of along the top (the foldable iPhone) there is
 * no top inset, and the title takes the height of that column's clock.
 */
export function ScreenHeader({ title, eyebrow, right }: { title: string; eyebrow?: string; right?: ReactNode }) {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.header, { paddingTop: Math.max(insets.top, space.md) + space.md }]}>
      <View style={s.headerInner}>
        {eyebrow ? (
          <Text style={s.headerEyebrow} numberOfLines={1}>
            {eyebrow}
          </Text>
        ) : null}
        <View style={s.headerRow}>
          <Text style={s.headerTitle} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
          {right}
        </View>
      </View>
      <View style={s.headerFade} pointerEvents="none">
        <Svg width="100%" height={HEADER_FADE}>
          <Defs>
            <LinearGradient id="ducat-header-fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={t.bg} stopOpacity={1} />
              <Stop offset="1" stopColor={t.bg} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={HEADER_FADE} fill="url(#ducat-header-fade)" />
        </Svg>
      </View>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useStyles();
  return <View style={[s.card, style]}>{children}</View>;
}

export function Hairline({ inset = 0 }: { inset?: number }) {
  const s = useStyles();
  return <View style={[s.hairline, { marginLeft: inset }]} />;
}

export function SectionLabel({ children, style }: { children: string; style?: StyleProp<TextStyle> }) {
  const s = useStyles();
  return <Text style={[s.sectionLabel, style]}>{children}</Text>;
}

interface ButtonProps {
  label: string;
  onPress: () => void;
  /** `inverse` is the light pill for a dark picture behind it, whatever the theme. */
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet' | 'inverse';
  loading?: boolean;
  disabled?: boolean;
  /** Drawn before the label: a provider's mark on a sign-in button. */
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
}

export function Button({ label, onPress, variant = 'primary', loading, disabled, icon, style, accessibilityHint }: ButtonProps) {
  const s = useStyles();
  const t = useTheme();
  const color = variant === 'primary' ? t.onPrimary : variant === 'inverse' ? '#1E1E1B' : variant === 'danger' ? t.negative : t.text;
  const blocked = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!blocked, busy: !!loading }}
      disabled={blocked}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        variant === 'primary' && s.buttonPrimary,
        (variant === 'secondary' || variant === 'danger') && s.buttonOutline,
        variant === 'quiet' && s.buttonQuiet,
        variant === 'inverse' && s.buttonInverse,
        pressed && (variant === 'primary' || variant === 'inverse' ? s.pressedPrimary : s.pressed),
        disabled && s.disabled,
        style,
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={color} /> : (icon ?? null)}
      <Text style={[s.buttonLabel, { color }]} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

interface RowProps {
  title: string;
  subtitle?: string | null;
  left?: ReactNode;
  right?: ReactNode;
  /** Shows a chevron and makes the row tappable. */
  onPress?: () => void;
  chevron?: boolean;
  accessibilityLabel?: string;
}

export function Row({ title, subtitle, left, right, onPress, chevron, accessibilityLabel }: RowProps) {
  const s = useStyles();
  const t = useTheme();
  const body = (
    <>
      {left}
      <View style={{ flex: 1 }}>
        <Text style={s.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={s.rowSubtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      {chevron ?? !!onPress ? <ChevronRight size={18} color={t.textTertiary} /> : null}
    </>
  );
  if (!onPress) return <View style={s.row}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && s.rowPressed]}
    >
      {body}
    </Pressable>
  );
}

interface MoneyProps {
  amount: number;
  currency?: string;
  /** Show the sign, and tint the figure: green for money in, orange-red for money out, as on the web. */
  signed?: boolean;
  style?: StyleProp<TextStyle>;
}

/** A figure in minor units, in tabular numerals. */
export function Money({ amount, currency = 'USD', signed, style }: MoneyProps) {
  const t = useTheme();
  return (
    <Text
      style={[type.body, tabular, { color: signed && amount > 0 ? t.positive : signed && amount < 0 ? t.negative : t.text }, style]}
      numberOfLines={1}
    >
      {formatMoney(amount, currency, { sign: signed })}
    </Text>
  );
}

export function Note({ tone = 'info', title, children }: { tone?: 'info' | 'error'; title?: string; children?: ReactNode }) {
  const s = useStyles();
  const t = useTheme();
  const color = tone === 'error' ? t.negative : t.textSecondary;
  return (
    <View style={[s.note, tone === 'error' ? s.noteError : s.noteInfo]} accessibilityRole={tone === 'error' ? 'alert' : undefined}>
      {title ? <Text style={[s.noteTitle, { color: tone === 'error' ? t.negative : t.text }]}>{title}</Text> : null}
      {children ? <Text style={[s.noteBody, { color }, title ? { marginTop: 2 } : null]}>{children}</Text> : null}
    </View>
  );
}

export function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  const s = useStyles();
  return (
    <View style={s.empty}>
      <Text style={s.emptyTitle}>{title}</Text>
      {body ? <Text style={s.emptyBody}>{body}</Text> : null}
      {action ? <View style={{ marginTop: space.md }}>{action}</View> : null}
    </View>
  );
}

interface SegmentedProps<T extends string> {
  options: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (value: T) => void;
}

/** Two or three views of one screen, as a track with the chosen one raised. */
export function Segmented<T extends string>({ options, value, onChange }: SegmentedProps<T>) {
  const s = useStyles();
  return (
    <View style={s.segments} accessibilityRole="tablist">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={option.count ? `${option.label}, ${option.count}` : option.label}
            style={[s.segment, selected && s.segmentSelected]}
          >
            <Text style={[s.segmentLabel, selected && s.segmentLabelSelected]} numberOfLines={1}>
              {option.label}
            </Text>
            {option.count ? <Text style={s.segmentCount}>{option.count > 999 ? '999+' : option.count}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function CountPill({ value }: { value: number }) {
  const s = useStyles();
  return (
    <View style={s.pill}>
      <Text style={s.pillText}>{value > 999 ? '999+' : value}</Text>
    </View>
  );
}

/** The selected state: a check on a gold disc. Gold alone is too faint to be the check itself. */
export function SelectedMark({ size = 22 }: { size?: number }) {
  const s = useStyles();
  const t = useTheme();
  return (
    <View style={[s.selected, { width: size, height: size, borderRadius: size / 2 }]}>
      <CheckIcon size={Math.round(size * 0.64)} color={t.onGold} strong />
    </View>
  );
}

export function Loading() {
  const s = useStyles();
  const t = useTheme();
  return (
    <View style={s.center}>
      <ActivityIndicator color={t.textTertiary} />
    </View>
  );
}
