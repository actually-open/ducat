import { useEffect, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { hairlineWidth, radius, space, themed, useTheme } from '@/lib/theme';

/** How wide the light is, and how far it travels: past the widest block, so every block is crossed at one pace. */
const LIGHT = 140;
const TRAVEL = 560;

const useStyles = themed((t) => ({
  bone: { backgroundColor: t.hairline, overflow: 'hidden' },
  card: {
    backgroundColor: t.surface,
    borderRadius: radius.lg,
    borderWidth: hairlineWidth,
    borderColor: t.hairline,
    overflow: 'hidden',
  },
  row: { minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md },
  rule: { height: hairlineWidth, backgroundColor: t.hairline },
}));

// one clock for every block on screen, so the light crosses them together; it runs only while something is loading
const sweep = new Animated.Value(0);
let showing = 0;
let loop: Animated.CompositeAnimation | null = null;

function useSweep() {
  useEffect(() => {
    showing += 1;
    if (showing === 1) {
      void AccessibilityInfo.isReduceMotionEnabled()
        .catch(() => false)
        .then((still) => {
          // with motion reduced the blocks stay still
          if (still || showing === 0 || loop) return;
          sweep.setValue(0);
          loop = Animated.loop(
            Animated.timing(sweep, { toValue: 1, duration: 1300, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== 'web' }),
          );
          loop.start();
        });
    }
    return () => {
      showing -= 1;
      if (showing === 0) {
        loop?.stop();
        loop = null;
      }
    };
  }, []);
  return sweep.interpolate({ inputRange: [0, 1], outputRange: [-LIGHT, TRAVEL] });
}

/** A band of light passing over whatever it is laid on: a block that is loading, or a button that is working. */
export function Sheen({ color, opacity = 1, round = 0 }: { color: string; opacity?: number; round?: number }) {
  const translateX = useSweep();
  const id = `ducat-sheen-${color.replace(/[^a-z0-9]/gi, '')}`;
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', borderRadius: round }}
    >
      <Animated.View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: LIGHT, opacity, transform: [{ translateX }] }}>
        <Svg width={LIGHT} height="100%">
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor={color} stopOpacity={0} />
              <Stop offset="0.5" stopColor={color} stopOpacity={1} />
              <Stop offset="1" stopColor={color} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width={LIGHT} height="100%" fill={`url(#${id})`} />
        </Svg>
      </Animated.View>
    </View>
  );
}

/** A block where a line of text, a figure or a logo is about to be. */
export function Bone({ width = '100%', height = 12, round = 6, style }: { width?: DimensionValue; height?: number; round?: number; style?: StyleProp<ViewStyle> }) {
  const s = useStyles();
  const t = useTheme();
  return (
    <View style={[s.bone, { width, height, borderRadius: round }, style]}>
      <Sheen color={t.dark ? t.line : t.sunken} />
    </View>
  );
}

/** What is loading, said once to a screen reader; the blocks themselves say nothing. */
export function Placeholder({ label = 'Loading', children, style }: { label?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{ busy: true }} style={style}>
      {children}
    </View>
  );
}

// uneven widths, so the rows read as text rather than as a grid
const NAMES = [128, 92, 150, 110, 136, 84];
const NOTES = [170, 124, 96, 148, 112, 136];
const FIGURES = [64, 76, 58, 70, 52, 66];

/** Rows like a list's: a logo, a name over a note, and a figure. */
export function RowBones({ count, logo = 36, note = true, figure = true, height }: { count: number; logo?: number; note?: boolean; figure?: boolean; height?: number }) {
  const s = useStyles();
  return Array.from({ length: count }, (_, i) => (
    <View key={i}>
      {i > 0 ? <View style={s.rule} /> : null}
      <View style={[s.row, height ? { minHeight: height, paddingVertical: space.sm } : null]}>
        {logo ? <Bone width={logo} height={logo} round={logo / 2} /> : null}
        <View style={{ flex: 1, gap: 8 }}>
          <Bone width={NAMES[i % 6]} style={{ maxWidth: '90%' }} />
          {note ? <Bone width={NOTES[i % 6]} height={10} style={{ maxWidth: '100%' }} /> : null}
        </View>
        {figure ? <Bone width={FIGURES[i % 6]} /> : null}
      </View>
    </View>
  ));
}

/** A card while it loads. */
export function CardBones({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useStyles();
  return <View style={[s.card, style]}>{children}</View>;
}

/** A section's label while it loads. */
export function LabelBone({ width = 96 }: { width?: number }) {
  return <Bone width={width} height={10} style={{ marginLeft: space.xs, marginBottom: space.md }} />;
}

/** Days of transactions, as the Transactions and Review lists lay them out. */
export function TransactionsPlaceholder({ wide = false }: { wide?: boolean }) {
  return (
    <Placeholder label="Loading transactions" style={{ gap: space.xl }}>
      {[4, 3, 4].map((count, i) => (
        <View key={i}>
          <LabelBone width={[72, 88, 64][i]} />
          <CardBones>
            <RowBones count={count} logo={wide ? 28 : 36} note={!wide} height={wide ? 52 : undefined} />
          </CardBones>
        </View>
      ))}
    </Placeholder>
  );
}

/** More of a list on its way, under what is there. */
export function MorePlaceholder({ wide = false }: { wide?: boolean }) {
  return (
    <Placeholder label="Loading more" style={{ paddingTop: space.lg }}>
      <CardBones>
        <RowBones count={2} logo={wide ? 28 : 36} note={!wide} height={wide ? 52 : undefined} />
      </CardBones>
    </Placeholder>
  );
}
