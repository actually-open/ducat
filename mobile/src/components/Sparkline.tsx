import { useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { useTheme } from '@/lib/theme';

interface SparklineProps {
  values: number[];
  height?: number;
  accessibilityLabel?: string;
}

/** A quiet ink line over a gold wash, with a dot on today. Scales to its container's width. */
export function Sparkline({ values, height = 72, accessibilityLabel }: SparklineProps) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));

  let chart = null;
  if (width > 0 && values.length > 1) {
    const pad = 5; // room for the end dot and the stroke
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min;
    const w = width - pad * 2;
    const h = height - pad * 2;
    const x = (i: number) => pad + (i / (values.length - 1)) * w;
    // a flat series sits in the middle rather than on the floor
    const y = (v: number) => (span === 0 ? pad + h / 2 : pad + (1 - (v - min) / span) * h);
    const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    const area = `${line} L${x(values.length - 1).toFixed(1)} ${height} L${x(0).toFixed(1)} ${height} Z`;
    const lastX = x(values.length - 1);
    const lastY = y(values[values.length - 1]!);
    chart = (
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id="florin-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={t.gold} stopOpacity={t.dark ? 0.4 : 0.6} />
            <Stop offset="1" stopColor={t.gold} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Path d={area} fill="url(#florin-spark-fill)" />
        <Path d={line} fill="none" stroke={t.text} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
        <Circle cx={lastX} cy={lastY} r={3.5} fill={t.gold} stroke={t.text} strokeWidth={1.5} />
      </Svg>
    );
  }

  return (
    <View style={{ height }} onLayout={onLayout} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
      {chart}
    </View>
  );
}
