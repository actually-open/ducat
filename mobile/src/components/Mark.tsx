import Svg, { Path, Rect } from 'react-native-svg';

import { useTheme } from '@/lib/theme';

/** The symbol's outline and the hole in its bowl, on a 240 grid (brand/build-icon.py prints it). */
const SYMBOL =
  'M159.79 190.64L150.40 164.07C143.37 178.01 131.01 187.57 115.79 189.97C93.69 193.45 71.88 180.86 64.02 160.05C56.17 139.25 64.81 115.26 84.34 103.90C98.19 95.99 114.37 95.31 129.03 102.34L111.03 49.36L178.84 49.36L178.86 64.35L137.30 64.39C136.42 64.39 134.87 65.12 134.38 65.67C133.79 66.30 133.63 67.92 133.74 69.24L175.68 190.40L159.80 190.63L159.79 190.64ZM141.33 144.00C141.33 126.28 126.91 111.91 109.13 111.91C91.34 111.91 76.93 126.27 76.93 144.00C76.93 161.73 91.34 176.09 109.13 176.09C126.91 176.09 141.33 161.73 141.33 144.00Z';

/**
 * The Ducat symbol on its tile, as in brand/ducat-icon.svg: dark on a light screen, inverted on a dark one.
 * `tile` and `symbol` fix its colours where the ground is not the theme's, as on a painting.
 */
export function Mark({ size = 44, tile, symbol }: { size?: number; tile?: string; symbol?: string }) {
  const t = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 240 240" accessibilityLabel="Ducat">
      <Rect width="240" height="240" rx="36" fill={tile ?? t.text} />
      <Path d={SYMBOL} fill={symbol ?? t.bg} fillRule="evenodd" />
    </Svg>
  );
}
