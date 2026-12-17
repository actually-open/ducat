import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import * as Haptics from 'expo-haptics';
import { useTabTrigger } from 'expo-router/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  PanResponder,
  Platform,
  Text,
  View,
  type ColorValue,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';

import { useLive } from '@/lib/live';
import { font, hairlineWidth, space, tabular, themed, useTheme } from '@/lib/theme';

/** The tabs, in order. `href` is where each one lives; the layout registers the same list with the router. */
export const tabs = [
  { name: 'index', href: '/', label: 'Home' },
  { name: 'accounts', href: '/accounts', label: 'Accounts' },
  { name: 'transactions', href: '/transactions', label: 'Transactions' },
  { name: 'review', href: '/review', label: 'Review' },
  { name: 'settings', href: '/settings', label: 'Settings' },
] as const;
type TabName = (typeof tabs)[number]['name'];

/** A side safe area at least this wide is a strip the system keeps for itself: the foldable iPhone's status column. */
const SIDE_STRIP = 72;
/** Round all the way: the bar is a capsule and the selection a circle (a pill where a tab is wider than tall). */
const ROUND = 999;
const BOTTOM_BAR = 58;
const SIDE_ITEM = 48;
const PAD = 5;
const GAP = { row: 2, column: 4 };
/** How the selection moves: quick, and it settles without a bounce. */
const SPRING = {
  stiffness: 420,
  damping: 34,
  mass: 1,
  useNativeDriver: Platform.OS !== 'web',
};
/** The system's notification red, light and dark. */
const BADGE = { light: '#FF3B30', dark: '#FF453A' };

const native = Platform.OS !== 'web';
const glass = Platform.OS === 'ios' && isLiquidGlassAvailable();
const fill = {
  position: 'absolute',
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
} as const;

const useStyles = themed((t) => ({
  bar: { position: 'absolute', borderRadius: ROUND },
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
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: space.lg,
    alignItems: 'center',
  },
  docked: { position: 'relative', width: '100%', maxWidth: 360 },
  surface: { padding: PAD },
  row: { flexDirection: 'row', height: BOTTOM_BAR - PAD * 2, gap: GAP.row },
  column: { gap: GAP.column },
  item: { alignItems: 'center', justifyContent: 'center' },
  itemRow: { flex: 1 },
  itemColumn: { width: SIDE_ITEM, height: SIDE_ITEM },
  // the selection: a pane that sits under the current tab and follows a finger dragged along the bar
  lens: { position: 'absolute', left: 0, top: 0, borderRadius: ROUND },
  lensFill: {
    ...fill,
    borderRadius: ROUND,
    backgroundColor: t.dark ? 'rgba(255,255,255,0.14)' : 'rgba(30,30,26,0.08)',
  },
  // what the selection turns into while it is held: lighter, with an edge, as if lifted off the bar
  drop: { ...fill, borderRadius: ROUND },
  lensHeld: {
    ...fill,
    borderRadius: ROUND,
    backgroundColor: t.dark ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.7)',
    borderWidth: hairlineWidth,
    borderColor: t.dark ? 'rgba(255,255,255,0.3)' : 'rgba(30,30,26,0.14)',
    shadowColor: '#000',
    shadowOpacity: t.dark ? 0.4 : 0.14,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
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

/** Ducat's own icons: square-cut strokes on a 24-unit grid, each with a line that leans up like the mark. */
function TabIcon({ name, color, size = 24 }: { name: TabName; color: ColorValue; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="square" strokeLinejoin="miter">
      {name === 'index' ? (
        <>
          <Path d="M4 20V11.5L20 6V20Z" />
          <Path d="M10 20V15H14V20" />
        </>
      ) : name === 'accounts' ? (
        <>
          <Path d="M3.5 9.5L20.5 6" />
          <Path d="M6 12.5V17M12 11.5V17M18 10.5V17" />
          <Path d="M3.5 20H20.5" />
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

/**
 * Whether a tab's page shows its scrollbar. Not on the foldable iPhone: the page stops at the status column, so the
 * scrollbar would run down the middle of the screen's right side instead of along its edge.
 */
export function useScrollbar(): boolean {
  return !usePlacement().side;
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

interface TabProps {
  name: TabName;
  label: string;
  count: number;
  vertical: boolean;
  active: boolean;
  onActivate: () => void;
}

// Touches are handled by the bar as a whole (see TabBar), so a tab only draws itself and answers VoiceOver.
function Tab({ name, label, count, vertical, active, onActivate }: TabProps) {
  const s = useStyles();
  const t = useTheme();
  const badge = count > 99 ? '99+' : count > 0 ? String(count) : null;
  return (
    <View
      accessible
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={badge ? `${label}, ${count} waiting` : label}
      onAccessibilityTap={onActivate}
      pointerEvents="none"
      style={[s.item, vertical ? s.itemColumn : s.itemRow]}
    >
      <View>
        <TabIcon name={name} color={active ? t.text : t.textSecondary} />
        {badge ? (
          <View style={[s.badge, { top: -7, left: 13 }]}>
            <Text style={s.badgeText}>{badge}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The tab bar: a capsule of the system's glass holding the tabs' icons alone, with a round selection under the current one.
 * It floats along the bottom on an ordinary phone. On the foldable iPhone, where iOS keeps a column down
 * the trailing edge for the clock and status items, it stands in that column instead, as the system's own bar does.
 *
 * It is worked the way the system's bar is: touch a tab and the selection comes to the finger, drag and it
 * follows along the bar, let go and it settles on the nearest tab and opens it.
 */
export function TabBar() {
  const s = useStyles();
  const { insets, side } = usePlacement();
  const { reviewCount, proposalCount } = useLive();
  const counts: Partial<Record<TabName, number>> = {
    review: reviewCount + proposalCount,
  };
  const { switchTab, getTrigger } = useTabTrigger({ name: tabs[0].name });
  const vertical = !!side;

  const focused = Math.max(
    0,
    tabs.findIndex((tab) => getTrigger(tab.name)?.isFocused),
  );

  // a tab's size along the bar: fixed when the bar stands up, a share of the bar's width when it lies down
  const [length, setLength] = useState(0);
  const gap = vertical ? GAP.column : GAP.row;
  const slot = vertical ? SIDE_ITEM : Math.max(0, (length - gap * (tabs.length - 1)) / tabs.length);
  const step = slot + gap;

  const [pos] = useState(() => new Animated.Value(0)); // where the selection is, along the bar
  const [lift] = useState(() => new Animated.Value(0)); // 0 at rest, 1 while a finger is on the bar
  const touch = useRef({ held: false, at: 0, placed: false, index: 0 });
  // the tab under a held selection, and which tab was current when the hold began (a hold is over once that changes)
  const [over, setOver] = useState<{ index: number; from: number } | null>(null);
  const [held, setHeld] = useState(false);
  const active = over && over.from === focused ? over.index : focused;

  const now = useRef({ step, slot, vertical, focused, switchTab });
  useEffect(() => {
    now.current = { step, slot, vertical, focused, switchTab };
  });

  // follow the current tab whenever it changes, or the bar changes size, and no finger is on the bar
  useEffect(() => {
    if (touch.current.held || slot <= 0) return;
    if (touch.current.placed) Animated.spring(pos, { toValue: focused * step, ...SPRING }).start();
    else pos.setValue(focused * step);
    touch.current.placed = true;
  }, [focused, step, slot, pos]);

  // eslint-disable-next-line react-hooks/refs -- the handlers read the refs when a touch arrives, never during render
  const [pan] = useState(() => {
    // Where the selection would sit with its middle under the finger, kept inside the bar. The tabs
    // themselves take no touches, so the bar is always the touch's target and the position is its own.
    const under = (e: GestureResponderEvent) => {
      const { step, slot, vertical } = now.current;
      const finger = vertical ? e.nativeEvent.locationY : e.nativeEvent.locationX;
      return Math.min(step * (tabs.length - 1), Math.max(0, finger - slot / 2));
    };
    const nearest = () => Math.round(touch.current.at / Math.max(1, now.current.step));
    const hover = () => {
      const index = nearest();
      touch.current.index = index;
      setOver((was) => (was && was.index === index ? was : { index, from: now.current.focused }));
    };
    const settle = (index: number) => {
      touch.current.held = false;
      setHeld(false);
      Animated.spring(pos, {
        toValue: index * now.current.step,
        ...SPRING,
      }).start();
      Animated.spring(lift, { toValue: 0, ...SPRING }).start();
    };
    return {
      responder: PanResponder.create({
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderGrant: (e) => {
          touch.current.held = true;
          setHeld(true);
          touch.current.at = under(e);
          Animated.spring(pos, {
            toValue: touch.current.at,
            ...SPRING,
          }).start();
          Animated.spring(lift, { toValue: 1, ...SPRING }).start();
          hover();
        },
        onPanResponderMove: (e, g) => {
          if (Math.abs(g.dx) + Math.abs(g.dy) < 2) return; // still settling under the finger
          touch.current.at = under(e);
          pos.setValue(touch.current.at);
          const before = touch.current.index;
          hover();
          // a tick under the finger for each tab it slides onto, as a system picker gives
          if (native && touch.current.index !== before) void Haptics.selectionAsync().catch(() => {});
        },
        onPanResponderRelease: () => {
          const index = Math.min(tabs.length - 1, Math.max(0, nearest()));
          settle(index);
          now.current.switchTab(tabs[index].name, {});
        },
        onPanResponderTerminate: () => {
          settle(now.current.focused);
          setOver(null);
        },
        onPanResponderTerminationRequest: () => false,
      }),
    };
  });

  const lensBox = [
    s.lens,
    vertical ? { width: SIDE_ITEM, height: slot } : { width: slot, height: BOTTOM_BAR - PAD * 2 },
    {
      transform: [
        vertical ? { translateY: pos } : { translateX: pos },
        { scale: lift.interpolate({ inputRange: [0, 1], outputRange: [1, vertical ? 1.15 : 1.2] }) },
      ],
    },
  ];

  // at rest: a tint under the current tab's icon
  const lens = slot > 0 && (
    <Animated.View pointerEvents="none" style={lensBox}>
      <Animated.View style={[s.lensFill, glass && { opacity: lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]} />
      {glass ? null : <Animated.View style={[s.lensHeld, { opacity: lift }]} />}
    </Animated.View>
  );

  // held: a drop of the system's clear glass laid over the icons, bending them as it is dragged along, as the
  // system's own bar does. Glass is never faded with opacity (it renders wrongly): its style animates in and out.
  const drop = glass && slot > 0 && (
    <Animated.View pointerEvents="none" style={lensBox}>
      <GlassView
        glassEffectStyle={{ style: held ? 'clear' : 'none', animate: true, animationDuration: 0.2 }}
        style={s.drop}
      />
    </Animated.View>
  );

  const body = (
    <View style={vertical ? s.column : s.row} onLayout={(e) => setLength(e.nativeEvent.layout.width)} {...pan.responder.panHandlers}>
      {lens}
      {tabs.map((tab, i) => (
        <Tab
          key={tab.name}
          name={tab.name}
          label={tab.label}
          count={counts[tab.name] ?? 0}
          vertical={vertical}
          active={i === active}
          onActivate={() => switchTab(tab.name, {})}
        />
      ))}
      {drop}
    </View>
  );

  if (side) {
    const width = SIDE_ITEM + PAD * 2;
    const inset = Math.max(space.sm, (insets[side] - width) / 2);
    return (
      <Surface
        style={[
          s.surface,
          {
            [side]: inset,
            bottom: Math.max(insets.bottom, space.lg) + space.sm,
          },
        ]}
      >
        {body}
      </Surface>
    );
  }
  return (
    <View pointerEvents="box-none" style={[s.dock, { bottom: Math.max(insets.bottom, space.md) }]}>
      <Surface style={[s.surface, s.docked]}>{body}</Surface>
    </View>
  );
}
