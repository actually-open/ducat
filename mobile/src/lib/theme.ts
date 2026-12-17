import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { LibreBaskerville_500Medium } from '@expo-google-fonts/libre-baskerville/500Medium';
import { Platform, StyleSheet, useColorScheme, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';

/**
 * The brand palette ("The Counting House"): black for text and the primary action, gold as the only
 * highlight, and a warm page with lighter cards on it. Every value here is the web app's own (the custom
 * properties in web/src/styles/base.css), so the two read as one product; change them together.
 */
const palette = {
  black: '#1E1E1B',
  /** Cards. The brand's off white is #F7F7F5. */
  offWhite: '#FCFCFB',
  /** The page. The brand's beige is #F0EEE5. */
  beige: '#F5F4F1',
  beige2: '#D5D2CA',
  /** Decoration only: too faint for text on the page. */
  greyish: '#9E9A89',
  gold: '#D5BF90',
} as const;

export interface Theme {
  dark: boolean;
  /** Page background. */
  bg: string;
  /** Cards, sheets and inputs. */
  surface: string;
  /** A well inside a card: code blocks. */
  sunken: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  hairline: string;
  /** A stronger line: outlined buttons, and quiet fills that sit on the page. */
  line: string;
  /** The primary action, and the text that sits on it. */
  primary: string;
  onPrimary: string;
  /** The one highlight: badges, the selected state, the chart fill. Never text on a light surface. */
  gold: string;
  onGold: string;
  /** A selected row. */
  goldSoft: string;
  /** Money in. */
  positive: string;
  positiveSoft: string;
  /** Money out when it is worth flagging, errors and destructive actions. */
  negative: string;
  negativeSoft: string;
  /** Revenue beside expenses in a chart: steps that stay apart for colour-blind readers, which the two above do not. */
  chartRevenue: string;
  chartExpenses: string;
  /** Laid over whatever is underneath while it is pressed. */
  pressed: string;
  /** The same, flattened onto `surface`, for rows that paint their own background. */
  surfacePressed: string;
  /** Status marks on a `primary` background (the banner), where the usual ones would not show. */
  positiveOnPrimary: string;
  negativeOnPrimary: string;
  overlay: string;
}

const light: Theme = {
  dark: false,
  bg: palette.beige,
  surface: palette.offWhite,
  sunken: '#F7F6F3',
  text: palette.black,
  textSecondary: '#5D5C56',
  textTertiary: '#8B8980',
  hairline: '#E6E4DE',
  line: palette.beige2,
  primary: palette.black,
  onPrimary: '#F7F7F5',
  gold: palette.gold,
  onGold: palette.black,
  goldSoft: '#EFE8D8',
  positive: '#0A9C35',
  positiveSoft: '#E2F6E4',
  negative: '#E2410B',
  negativeSoft: '#FFE8DE',
  chartRevenue: '#067328',
  chartExpenses: '#F07A45',
  pressed: 'rgba(30, 30, 27, 0.06)',
  surfacePressed: '#F1F0EE',
  positiveOnPrimary: '#1FD236',
  negativeOnPrimary: '#FF6A33',
  overlay: 'rgba(30, 30, 27, 0.36)',
};

const dark: Theme = {
  dark: true,
  bg: '#121210',
  surface: '#1A1A17',
  sunken: '#20201C',
  text: '#F0EEE5',
  textSecondary: '#B5B1A3',
  textTertiary: '#8F8B7C',
  hairline: '#2C2B27',
  line: '#3B3A34',
  primary: '#F0EEE5',
  onPrimary: palette.black,
  gold: palette.gold,
  onGold: palette.black,
  // the web's translucent tints, flattened onto the card colour
  goldSoft: '#383429',
  positive: '#1FD236',
  positiveSoft: '#163414',
  negative: '#FF6A33',
  negativeSoft: '#3F2313',
  chartRevenue: '#1FB838',
  chartExpenses: '#C4522A',
  pressed: 'rgba(240, 238, 229, 0.07)',
  surfacePressed: '#252521',
  positiveOnPrimary: '#0A9C35',
  negativeOnPrimary: '#E2410B',
  overlay: 'rgba(0, 0, 0, 0.62)',
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

/**
 * Styles that depend on the theme: call once at module scope, use the returned
 * hook in components. Each palette's sheet is built once.
 */
type Styles = Record<string, ViewStyle | TextStyle | ImageStyle>;

export function themed<T extends Styles>(factory: (t: Theme) => T & Styles): () => T {
  const cache = new Map<Theme, T>();
  return function useStyles(): T {
    const t = useTheme();
    const cached = cache.get(t);
    if (cached) return cached;
    const sheet = StyleSheet.create(factory(t)) as T;
    cache.set(t, sheet);
    return sheet;
  };
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;
/** As on the web: sm for small wells, md for inputs and tracks, lg for cards and notices, pill for buttons and badges. */
export const radius = { sm: 8, md: 10, lg: 16, pill: 999 } as const;
export const hairlineWidth = Math.max(StyleSheet.hairlineWidth, 0.5);
/** Minimum comfortable touch target. */
export const touch = 48;
/** Lists and forms stop growing here, so on the foldable's inner screen a row is not a metre wide. */
export const readable = { width: '100%', maxWidth: 720 } as const;

/**
 * Two typefaces carry everything. A custom font has one family name per weight
 * on React Native, so nothing outside this file names a family or sets
 * `fontWeight`: components ask for a role with `font()`.
 *
 * `headline` is the serif, all caps, and only appears before sign-in; inside
 * the app every title and eyebrow is Inter. It stands in for Ashcroft Medium, which is licensed and not bundled;
 * Libre Baskerville Medium is the guideline's stated fallback. To swap it, load
 * the file under a new key in `fontSources` and point `headline` at that key.
 */
const families = {
  body: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  headline: 'LibreBaskerville_500Medium',
} as const;

export type FontRole = keyof typeof families;

/** What the root layout hands to `useFonts`. The keys are the family names used above. */
export const fontSources = {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  LibreBaskerville_500Medium,
};

/** Inter is set 2% of its size tighter than its default. */
const tracking = (size: number) => Math.round(size * -0.02 * 100) / 100;

/**
 * The font for a role. Pass a size to get the brand's letter-spacing for it as
 * well (`headline` is all caps at 0; everything else is Inter at -2%); leave it
 * out to change only the weight of text that inherits its size.
 */
export function font(role: FontRole, size?: number, lineHeight?: number): TextStyle {
  return {
    fontFamily: families[role],
    // the weight is in the file; asking for one as well makes some platforms fake a bolder cut
    fontWeight: 'normal',
    ...(role === 'headline' ? { textTransform: 'uppercase', letterSpacing: 0 } : size !== undefined ? { letterSpacing: tracking(size) } : null),
    ...(size !== undefined ? { fontSize: size } : null),
    ...(lineHeight !== undefined ? { lineHeight } : null),
  };
}

/** The navigator's own text (tab labels, native headers) in the same faces. */
export const navigationFonts = {
  regular: { fontFamily: families.body, fontWeight: 'normal' },
  medium: { fontFamily: families.medium, fontWeight: 'normal' },
  bold: { fontFamily: families.semibold, fontWeight: 'normal' },
  heavy: { fontFamily: families.semibold, fontWeight: 'normal' },
} as const;

/** Figures line up in columns. */
export const tabular: TextStyle = { fontVariant: ['tabular-nums'] };

/**
 * For text inputs that show focus with their border. A zero width alone is not
 * enough on the web: browsers draw their `auto` focus ring at any width.
 */
export const noFocusRing: TextStyle = { outlineStyle: 'solid', outlineWidth: 0 };

export const mono: TextStyle = {
  fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, monospace' }),
};

export const type = {
  /**
   * Screen titles once signed in: a step above a section's title and no more, so the figures on the page
   * stay the largest thing on it. The serif (`font('headline')`) is for the screens before that.
   */
  largeTitle: font('semibold', 24, 30),
  /** Section eyebrows. */
  overline: { ...font('medium', 12, 16), textTransform: 'uppercase' },
  title: font('semibold', 20, 26),
  body: font('body', 16, 22),
  bodyMedium: font('medium', 16, 22),
  bodyStrong: font('semibold', 16, 22),
  small: font('body', 14, 19),
  smallMedium: font('medium', 14, 19),
  smallStrong: font('semibold', 14, 19),
  caption: font('medium', 12, 16),
  captionRegular: font('body', 12, 16),
  captionStrong: font('semibold', 12, 16),
} satisfies Record<string, TextStyle>;
