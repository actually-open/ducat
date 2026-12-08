import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { TabTrigger, type TabTriggerSlotProps } from 'expo-router/ui';
import type { ReactNode } from 'react';
import { Platform, Pressable, Text, View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { useLive } from '@/lib/live';
import { font, hairlineWidth, space, tabular, themed, useTheme } from '@/lib/theme';

/** The tabs, in order. `href` is where each one lives; the layout registers the same list with the router. */
export const tabs = [
  { name: 'index', href: '/', label: 'Home' },
  { name: 'transactions', href: '/transactions', label: 'Transactions' },
  { name: 'review', href: '/review', label: 'Review' },
  { name: 'settings', href: '/settings', label: 'Settings' },
] as const;
type TabName = (typeof tabs)[number]['name'];

/** A side safe area at least this wide is a strip the system keeps for itself: the foldable iPhone's status column. */
const SIDE_STRIP = 72;
const CORNER = 16;
const BOTTOM_BAR = 62;
const SIDE_ITEM = 48;
/** The system's notification red, light and dark. */
const BADGE = { light: '#FF3B30', dark: '#FF453A' };

const glass = Platform.OS === 'ios' && isLiquidGlassAvailable();

const useStyles = themed((t) => ({
  bar: { position: 'absolute', borderRadius: CORNER, borderCurve: 'continuous' },
  // where there is no glass to draw (before iOS 26, Android, the web preview): a card with a soft shadow
  plain: {
    backgroundColor: t.surface,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    shadowColor: '#000',
    shadowOpacity: t.dark ? 0.4 : 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  // along the bottom the bar is centred with a margin either side, and stops growing on a wide screen
  dock: { position: 'absolute', left: 0, right: 0, paddingHorizontal: space.lg, alignItems: 'center' },
  docked: { position: 'relative', width: '100%', maxWidth: 400 },
  row: { flexDirection: 'row', height: BOTTOM_BAR, padding: 5, gap: 2 },
  column: { padding: 5, gap: 4 },
  item: { alignItems: 'center', justifyContent: 'center', borderRadius: CORNER - 5, borderCurve: 'continuous' },
  itemRow: { flex: 1, gap: 2 },
  itemColumn: { width: SIDE_ITEM, height: SIDE_ITEM },
  selected: { backgroundColor: t.dark ? 'rgba(255,255,255,0.14)' : 'rgba(30,30,26,0.08)' },
  pressed: { opacity: 0.6 },
  label: { ...font('medium', 10, 13), color: t.textSecondary },
  labelSelected: { color: t.text },
  badge: {
    position: 'absolute',
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.dark ? BADGE.dark : BADGE.light,
  },
  badgeText: { ...font('semibold', 11, 14), ...tabular, color: '#FFFFFF' },
}));

/** Florin's own icons: square-cut strokes on a 24-unit grid, each with a line that leans up like the mark. */
function TabIcon({ name, color, size = 24 }: { name: TabName; color: ColorValue; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="square" strokeLinejoin="miter">
      {name === 'index' ? (
        <>
          <Path d="M4 20V11.5L20 6V20Z" />
          <Path d="M10 20V15H14V20" />
        </>
      ) : name === 'transactions' ? (
        <>
          <Path d="M4 9.5L19.5 7M15.6 4.5L19.5 7L16.6 10.6" />
          <Path d="M20 14.5L4.5 17M8.4 19.5L4.5 17L7.4 13.4" />
        </>
      ) : name === 'review' ? (
        <>
          <Path d="M4 7H20M4 12H20M4 17H12" />
          <Path d="M15 17L17 19L20.5 15" />
        </>
      ) : (
        <>
          <Path d="M12 3L19.8 7.5V16.5L12 21L4.2 16.5V7.5Z" />
          <Circle cx="12" cy="12" r="3" />
        </>
      )}
    </Svg>
  );
}

/** Where the bar sits: along the bottom, or stood up in the strip the system keeps down one side. */
function usePlacement() {
  const insets = useSafeAreaInsets();
  const side = insets.right >= SIDE_STRIP ? ('right' as const) : insets.left >= SIDE_STRIP ? ('left' as const) : null;
  return { insets, side };
}

/** How much room a tab's scrolling content should leave at its end so the last row clears the bar. */
export function useTabBarSpace(): number {
  const { insets, side } = usePlacement();
  if (side) return insets.bottom + space.xxl;
  return BOTTOM_BAR + Math.max(insets.bottom, space.md) + space.xl;
}

function Surface({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) {
  const s = useStyles();
  if (glass) {
    return (
      <GlassView glassEffectStyle="regular" isInteractive style={[s.bar, style]}>
        {children}
      </GlassView>
    );
  }
  return <View style={[s.bar, s.plain, style]}>{children}</View>;
}

// the trigger hands its child the press handlers and whether it is the current tab
interface TabButtonProps extends Omit<TabTriggerSlotProps, 'ref'> {
  name: TabName;
  label: string;
  count: number;
  vertical: boolean;
}

function TabButton({ name, label, count, vertical, isFocused, href: _href, style: _style, ...press }: TabButtonProps) {
  const s = useStyles();
  const t = useTheme();
  const badge = count > 99 ? '99+' : count > 0 ? String(count) : null;
  return (
    <Pressable
      {...press}
      accessibilityRole="tab"
      accessibilityState={{ selected: !!isFocused }}
      accessibilityLabel={badge ? `${label}, ${count} waiting` : label}
      style={({ pressed }) => [s.item, vertical ? s.itemColumn : s.itemRow, isFocused && s.selected, pressed && !isFocused && s.pressed]}
    >
      <View>
        <TabIcon name={name} color={isFocused ? t.text : t.textSecondary} />
        {badge ? (
          <View style={[s.badge, { top: -7, left: 13 }]}>
            <Text style={s.badgeText}>{badge}</Text>
          </View>
        ) : null}
      </View>
      {vertical ? null : (
        <Text style={[s.label, isFocused && s.labelSelected]} numberOfLines={1}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/**
 * The tab bar: a pane of the system's glass with rounded-rectangle corners rather than the stock capsule.
 * It floats along the bottom on an ordinary phone. On the foldable iPhone, where iOS keeps a column down
 * the trailing edge for the clock and status items, it stands in that column instead, as the system's own bar does.
 */
export function TabBar() {
  const s = useStyles();
  const { insets, side } = usePlacement();
  const { reviewCount, proposalCount } = useLive();
  const counts: Partial<Record<TabName, number>> = { review: reviewCount + proposalCount };

  const buttons = tabs.map((tab) => (
    <TabTrigger key={tab.name} name={tab.name} asChild>
      <TabButton name={tab.name} label={tab.label} count={counts[tab.name] ?? 0} vertical={!!side} />
    </TabTrigger>
  ));

  if (side) {
    const width = SIDE_ITEM + 10;
    const inset = Math.max(space.sm, (insets[side] - width) / 2);
    return (
      <Surface style={[s.column, { [side]: inset, bottom: Math.max(insets.bottom, space.lg) + space.sm }]}>{buttons}</Surface>
    );
  }
  return (
    <View pointerEvents="box-none" style={[s.dock, { bottom: Math.max(insets.bottom, space.md) }]}>
      <Surface style={[s.row, s.docked]}>{buttons}</Surface>
    </View>
  );
}
