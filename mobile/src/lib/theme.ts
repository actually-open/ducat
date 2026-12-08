import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { LibreBaskerville_500Medium } from '@expo-google-fonts/libre-baskerville/500Medium';
import { Platform, StyleSheet, useColorScheme, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';

/**
 * The brand palette ("The Counting House"): black for text and the primary action, gold as the only
 * highlight, and a warm page with lighter cards on it. The page and cards are the brand's beige and
 * off white pulled about halfway toward neutral: at full strength the beige read as cream across a
 * whole phone screen.
 */
const palette = {
  black: '#1E1E1B',
  /** Cards. The brand's off white is #F7F7F5. */
  offWhite: '#FDFDFC',
  /** The page. The brand's beige is #F0EEE5. */
  beige: '#F4F3EF',
  beige2: '#D3D0C6',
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
  sunken: '#F1F0EC',
  text: palette.black,
  textSecondary: '#5D5C55',
  textTertiary: '#88867C',
  hairline: '#E6E4DE',
  line: palette.beige2,
  primary: palette.black,
  onPrimary: palette.offWhite,
  gold: palette.gold,
  onGold: palette.black,
  goldSoft: '#F2ECDE',
  positive: '#5F6628',
  positiveSoft: '#E9E9D8',
  negative: '#6B2A2E',
  negativeSoft: '#F0DEDB',
  pressed: 'rgba(30, 30, 27, 0.06)',
  surfacePressed: '#F0F0EE',
  positiveOnPrimary: palette.gold,
  negativeOnPrimary: '#D9958C',
  overlay: 'rgba(30, 30, 27, 0.35)',
};

const dark: Theme = {
  dark: true,
  bg: palette.black,
  surface: '#272723',
  sunken: palette.black,
  text: palette.beige,
  textSecondary: '#B5B1A3',
  textTertiary: '#8F8B7C',
  hairline: '#3A3933',
  line: '#4A4940',
  primary: palette.beige,
  onPrimary: palette.black,
  gold: palette.gold,
  onGold: palette.black,
  goldSoft: '#45402F',
  positive: '#B9BF7A',
  positiveSoft: '#2F3122',
  negative: '#D9958C',
  negativeSoft: '#3D2625',
  pressed: 'rgba(240, 238, 229, 0.07)',
  surfacePressed: '#353531',
  positiveOnPrimary: '#5F6628',
  negativeOnPrimary: '#6B2A2E',
  overlay: 'rgba(0, 0, 0, 0.55)',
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
/** sm: small wells. md: inputs. lg: cards. pill: buttons and badges. */
export const radius = { sm: 8, md: 14, lg: 20, pill: 999 } as const;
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
