import { formatMoney, type MonthProfit } from '@florin/shared';
import { useState } from 'react';
import { Text, View, type GestureResponderEvent } from 'react-native';
import Svg, { G, Line, Path, Text as SvgText } from 'react-native-svg';

import { MONTHS, niceScale, shortMoney } from '@/components/CashChart';
import { font, useTheme } from '@/lib/theme';

/** A column from the zero line to its value, rounded at the value's end only. */
function columnPath(x: number, w: number, zero: number, end: number): string {
  const h = Math.abs(end - zero);
  if (h < 0.5) return '';
  const r = Math.min(4, w / 2, h);
  const d = end < zero ? 1 : -1;
  return `M${x} ${zero}V${end + d * r}Q${x} ${end} ${x + r} ${end}H${x + w - r}Q${x + w} ${end} ${x + w} ${end + d * r}V${zero}Z`;
}

/** 'Mar 2026' from '2026-03'. */
export const monthOf = (month: string): string => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/**
 * Revenue and expenses side by side for each month, as on the web. Press and drag to read a month: `onMonth`
 * hears which one, and null when the finger lifts.
 */
export function ProfitChart({
  months,
  currency = 'USD',
  height = 200,
  onMonth,
}: {
  months: MonthProfit[];
  currency?: string;
  height?: number;
  onMonth: (month: MonthProfit | null) => void;
}) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  const pad = { top: 22, right: 6, bottom: 22, left: 44 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;
  const values = months.flatMap((m) => [m.revenue, m.expenses]);
  const { lo, hi, step } = niceScale(Math.min(0, ...values), Math.max(0, ...values));
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
  const grid: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) grid.push(v);
  const slot = months.length ? innerW / months.length : 0;
  const bar = Math.max(3, Math.min(20, (slot - 2) * 0.32));

  const pointAt = (e: GestureResponderEvent) => {
    if (!slot) return;
    const index = Math.max(0, Math.min(months.length - 1, Math.floor((e.nativeEvent.locationX - pad.left) / slot)));
    if (index === active) return;
    setActive(index);
    onMonth(months[index] ?? null);
  };
  const release = () => {
    setActive(null);
    onMonth(null);
  };
  const label = { fontFamily: font('medium').fontFamily, fontSize: 11 };

  if (months.length === 0) {
    return (
      <View style={{ height, justifyContent: 'center' }}>
        <Text style={{ ...font('body', 14, 19), color: t.textSecondary, textAlign: 'center' }}>Nothing is posted to your books yet.</Text>
      </View>
    );
  }
  return (
    <View
      style={{ height }}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      accessible
      accessibilityRole="image"
      accessibilityLabel={months
        .map((m) => `${monthOf(m.month)}: revenue ${formatMoney(m.revenue, currency)}, expenses ${formatMoney(m.expenses, currency)}`)
        .join('. ')}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={pointAt}
      onResponderMove={pointAt}
      onResponderRelease={release}
      onResponderTerminate={release}
    >
      {innerW > 0 ? (
        <Svg width={width} height={height}>
          {grid.map((v) => (
            <G key={v}>
              <Line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke={v === 0 && lo < 0 ? t.line : t.hairline} strokeWidth={1} />
              <SvgText x={pad.left - 8} y={y(v) + 4} textAnchor="end" fill={t.textTertiary} {...label}>
                {shortMoney(v, currency)}
              </SvgText>
            </G>
          ))}
          {months.map((m, i) => {
            const mid = pad.left + slot * (i + 0.5);
            return (
              <G key={m.month} opacity={active === null || active === i ? 1 : 0.4}>
                <Path d={columnPath(mid - 1 - bar, bar, y(0), y(m.revenue))} fill={t.chartRevenue} />
                <Path d={columnPath(mid + 1, bar, y(0), y(m.expenses))} fill={t.chartExpenses} />
                <SvgText x={mid} y={height - 5} textAnchor="middle" fill={active === i ? t.text : t.textTertiary} {...label}>
                  {/* twelve names do not fit a phone's width */}
                  {slot < 26 ? MONTHS[Number(m.month.slice(5, 7)) - 1]!.slice(0, 1) : MONTHS[Number(m.month.slice(5, 7)) - 1]!}
                </SvgText>
              </G>
            );
          })}
        </Svg>
      ) : null}
    </View>
  );
}
