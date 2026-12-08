import Svg, { Polygon, Rect } from 'react-native-svg';

import { useTheme } from '@/lib/theme';

/**
 * The Florin mark on its tile, as in brand/florin-icon.svg (brand/build-icon.py prints the points):
 * black on a light screen, inverted on a dark one.
 */
export function Mark({ size = 44 }: { size?: number }) {
  const t = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 240 240" accessibilityLabel="Florin">
      <Rect width="240" height="240" rx="36" fill={t.text} />
      <Polygon points="60,62 180,38 156,66.8 84,81.2 84,197.2 60,202" fill={t.bg} />
      <Polygon points="102,107.6 164,95.2 140,124 126,126.8 126,162.8 102,167.6" fill={t.bg} />
    </Svg>
  );
}
