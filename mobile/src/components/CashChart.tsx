import { formatMoney } from '@florin/shared';
import { useMemo, useState } from 'react';
import { Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';

import { font, tabular, useTheme } from '@/lib/theme';

export interface CashPoint {
  date: string;
  cash: number;
}

/** Round axis bounds outward to a pleasant step so gridlines land on whole figures (as the web's chart does). */
export function niceScale(min: number, max: number, ticks = 3): { lo: number; hi: number; step: number } {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 100;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  return {
    lo: Math.floor(min / step) * step,
    hi: Math.ceil(max / step) * step,
    step,
  };
}

/**
 * '$650K', '$1.2M': short enough for the gutter. Written out here because the phone's JavaScript engine
 * ignores Intl's compact notation and would print the whole figure.
 */
export function shortMoney(minor: number, currency: string): string {
  const major = minor / 100;
  const abs = Math.abs(major);
  const [div, suffix] = abs >= 1e9 ? [1e9, 'B'] : abs >= 1e6 ? [1e6, 'M'] : abs >= 1e3 ? [1e3, 'K'] : [1, ''];
  const n = abs / div;
  const digits = n >= 100 || n === Math.round(n) ? 0 : 1;
  const symbol = formatMoney(0, currency).replace(/[\d.,\s]/g, '') || '$';
  return `${major < 0 ? '-' : ''}${symbol}${n.toFixed(digits)}${suffix}`;
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Dec 11, 2026', for the day under a finger. */
export function fullDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${MONTHS[(m ?? 1) - 1]} ${d}, ${y}`;
}

/**
 * Total cash over time, as on the web: green when the span ends above where it began and red when it ends
 * below, a dotted line at the starting figure to read it against, amounts in a gutter on the left and months
 * along the bottom. Press and drag to read a day: `onPoint` hears which one, and null when the finger lifts.
 */
export function CashChart({
  points,
  currency = 'USD',
  height = 200,
  onPoint,
}: {
  points: CashPoint[];
  currency?: string;
  height?: number;
  onPoint?: (point: CashPoint | null) => void;
}) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));

  const pad = { top: 22, right: 6, bottom: 22, left: 44 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;

  const model = useMemo(() => {
    if (points.length < 2 || innerW <= 0) return null;
    const values = points.map((p) => p.cash);
    const { lo, hi, step } = niceScale(Math.min(...values), Math.max(...values));
    const x = (i: number) => pad.left + (i / (points.length - 1)) * innerW;
    const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
    const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p.cash).toFixed(1)}`).join(' ');
    const area = `${line} L${x(points.length - 1).toFixed(1)} ${pad.top + innerH} L${x(0).toFixed(1)} ${pad.top + innerH} Z`;
    const grid: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) grid.push(v);
    const labels: { i: number; label: string }[] = [];
    const spanDays = (Date.parse(points[points.length - 1]!.date) - Date.parse(points[0]!.date)) / 86400000;
    if (spanDays > 45) {
      // where each month begins, then few enough of them to fit a phone's width
      const starts: number[] = [];
      points.forEach((p, i) => {
        if (i > 2 && i < points.length - 3 && p.date.slice(0, 7) !== points[i - 1]!.date.slice(0, 7)) starts.push(i);
      });
      const fit = Math.max(2, Math.floor(innerW / 52));
      const months = [1, 2, 3, 6, 12].find((m) => Math.ceil(starts.length / m) <= fit) ?? 12;
      const longer = spanDays > 400;
      for (const i of starts) {
        const month = Number(points[i]!.date.slice(5, 7));
        if ((month - 1) % months !== 0) continue;
        const name = MONTHS[month - 1]!;
        labels.push({
          i,
          label: longer && (month === 1 || months === 12) ? `${name} ’${points[i]!.date.slice(2, 4)}` : name,
        });
      }
    } else {
      // a month or less: a date every week (every other day for a week), counted back from today
      for (let i = points.length - 1; i >= 0; i -= points.length <= 10 ? 2 : 7) {
        const [, m, d] = points[i]!.date.split('-').map(Number);
        labels.push({ i, label: `${MONTHS[(m ?? 1) - 1]} ${d}` });
      }
    }
    return { x, y, line, area, grid, labels };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, innerW, innerH]);

  const first = points[0];
  const last = points[points.length - 1];
  const down = first !== undefined && last !== undefined && last.cash < first.cash;
  const tone = down ? t.negative : t.positive;
  const shown = active != null ? points[active] : null;

  const pointAt = (e: GestureResponderEvent) => {
    if (!model) return;
    const ratio = (e.nativeEvent.locationX - pad.left) / (innerW || 1);
    const index = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
    if (index === active) return;
    setActive(index);
    onPoint?.(points[index] ?? null);
  };
  const release = () => {
    setActive(null);
    onPoint?.(null);
  };

  const label = {
    fontFamily: font('medium').fontFamily,
    fontSize: 11,
    fill: t.textTertiary,
  };

  return (
    <View
      style={{ height }}
      onLayout={onLayout}
      accessible
      accessibilityRole="image"
      accessibilityLabel={
        first && last
          ? `Cash from ${fullDay(first.date)} to ${fullDay(last.date)}: ${formatMoney(first.cash, currency)} to ${formatMoney(last.cash, currency)}`
          : 'Cash'
      }
      // a finger on the chart reads a day; once it has the chart, the page does not scroll from under it
      onStartShouldSetResponder={() => !!model}
      onMoveShouldSetResponder={() => !!model}
      onResponderTerminationRequest={() => false}
      onResponderGrant={pointAt}
      onResponderMove={pointAt}
      onResponderRelease={release}
      onResponderTerminate={release}
    >
      {model && first && last ? (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="ducat-cash-fill" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={tone} stopOpacity={t.dark ? 0.2 : 0.13} />
              <Stop offset="1" stopColor={tone} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          {model.grid.map((v) => (
            <Line key={`g${v}`} x1={pad.left} x2={width - pad.right} y1={model.y(v)} y2={model.y(v)} stroke={t.hairline} strokeWidth={1} />
          ))}
          {model.grid.map((v) => (
            <SvgText key={`l${v}`} x={pad.left - 8} y={model.y(v) + 4} textAnchor="end" {...label}>
              {shortMoney(v, currency)}
            </SvgText>
          ))}
          {model.labels.map((m) => (
            <SvgText
              key={`m${m.i}`}
              x={model.x(m.i)}
              y={height - 5}
              textAnchor={m.i === points.length - 1 ? 'end' : m.i === 0 ? 'start' : 'middle'}
              {...label}
            >
              {m.label}
            </SvgText>
          ))}
          <Path d={model.area} fill="url(#ducat-cash-fill)" />
          {/* where the span began: above it is up, below it is down */}
          <Line
            x1={pad.left}
            x2={width - pad.right}
            y1={model.y(first.cash)}
            y2={model.y(first.cash)}
            stroke={t.textTertiary}
            strokeWidth={1.5}
            strokeDasharray="0.1 6"
            strokeLinecap="round"
            opacity={0.8}
          />
          <Path d={model.line} fill="none" stroke={tone} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {shown && active != null ? (
            <>
              <Line x1={model.x(active)} x2={model.x(active)} y1={pad.top} y2={pad.top + innerH} stroke={t.line} strokeWidth={1} />
              <Circle cx={model.x(active)} cy={model.y(shown.cash)} r={5} fill={tone} stroke={t.surface} strokeWidth={2} />
            </>
          ) : (
            // where things stand today
            <>
              <Circle cx={model.x(points.length - 1)} cy={model.y(last.cash)} r={9} fill={tone} opacity={0.18} />
              <Circle cx={model.x(points.length - 1)} cy={model.y(last.cash)} r={4.5} fill={tone} stroke={t.surface} strokeWidth={2} />
            </>
          )}
        </Svg>
      ) : null}
      {model && shown && active != null ? (
        <Text
          style={{
            position: 'absolute',
            top: 0,
            left: Math.max(pad.left, Math.min(width - 100, model.x(active) - 50)),
            width: 100,
            textAlign: 'center',
            ...font('medium', 12, 16),
            ...tabular,
            color: t.textSecondary,
          }}
        >
          {fullDay(shown.date)}
        </Text>
      ) : null}
      {points.length < 2 ? <Text style={{ ...font('body', 14, 19), color: t.textSecondary }}>Not enough history to draw a trend yet.</Text> : null}
    </View>
  );
}
