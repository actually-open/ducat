import {
  formatMoney,
  monotonePath,
  REVENUE_GREENS_DARK,
  REVENUE_GREENS_LIGHT,
  revenueShade,
  revenueTrendPoints,
  type RevenueSeriesAccount,
  type RevenueSeriesDay,
} from '@florin/shared';
import { useMemo, useState } from 'react';
import { Text, View, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';

import { fullDay, MONTHS, niceScale, shortMoney } from '@/components/CashChart';
import { font, tabular, useTheme } from '@/lib/theme';

/** A bar segment from `base` to `end`, rounded at `end` only. */
function segmentPath(x: number, w: number, base: number, end: number): string {
  const h = Math.abs(end - base);
  if (h < 0.5) return '';
  const r = Math.min(4, w / 2, h);
  const d = end < base ? 1 : -1;
  return `M${x} ${base}V${end + d * r}Q${x} ${end} ${x + r} ${end}H${x + w - r}Q${x + w} ${end} ${x + w} ${end + d * r}V${base}Z`;
}

/**
 * Stacked daily revenue bars broken down by revenue sub-account in shades of green, paired with a
 * smooth trend line and soft green area wash as on the web.
 * Press and drag to read a day: `onDay` hears which one, and null when the finger lifts.
 */
export function RevenueChart({
  days,
  accounts,
  currency = 'USD',
  height = 200,
  onDay,
}: {
  days: RevenueSeriesDay[];
  accounts: RevenueSeriesAccount[];
  currency?: string;
  height?: number;
  onDay: (day: RevenueSeriesDay | null) => void;
}) {
  const t = useTheme();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);

  const pad = { top: 22, right: 6, bottom: 22, left: 44 };
  const innerW = Math.max(0, width - pad.left - pad.right);
  const innerH = height - pad.top - pad.bottom;

  const hasActivity = accounts.length > 0 && days.some((d) => d.values.some((v) => v !== 0));
  const palette = t.dark ? REVENUE_GREENS_DARK : REVENUE_GREENS_LIGHT;

  const model = useMemo(() => {
    if (!hasActivity || days.length === 0 || innerW <= 0) return null;
    let maxPos = 0;
    let minNeg = 0;
    const posTotals: number[] = [];
    for (const d of days) {
      let pos = 0;
      let neg = 0;
      for (const v of d.values) {
        if (v >= 0) pos += v;
        else neg += v;
      }
      posTotals.push(pos);
      if (pos > maxPos) maxPos = pos;
      if (neg < minNeg) minNeg = neg;
    }
    const { lo, hi, step } = niceScale(minNeg, maxPos);
    const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo || 1)) * innerH;
    const grid: number[] = [];
    for (let v = lo; v <= hi + step / 2 && grid.length < 16; v += step) grid.push(v);
    const slot = innerW / days.length;
    const barW = Math.min(slot, Math.max(Math.min(slot * 0.78, 24), Math.min(slot, 0.8)));
    const cx = (i: number) => pad.left + slot * (i + 0.5);
    const zeroY = y(Math.max(lo, Math.min(hi, 0)));

    const trendPts: [number, number][] = revenueTrendPoints(posTotals).map((p) => [cx(p.index), y(p.value)]);
    const trendLine = trendPts.length >= 2 ? monotonePath(trendPts) : '';
    const trendArea =
      trendLine && trendPts.length >= 2
        ? `${trendLine}L${trendPts[trendPts.length - 1]![0].toFixed(1)},${zeroY.toFixed(1)}L${trendPts[0]![0].toFixed(1)},${zeroY.toFixed(1)}Z`
        : '';

    const labels: { i: number; label: string }[] = [];
    if (days.length > 45) {
      const starts: number[] = [];
      days.forEach((d, i) => {
        if (i > 1 && i < days.length - 2 && d.date.slice(0, 7) !== days[i - 1]!.date.slice(0, 7)) starts.push(i);
      });
      const fit = Math.max(2, Math.floor(innerW / 52));
      const months = [1, 2, 3, 6].find((m) => Math.ceil(starts.length / m) <= fit) ?? 6;
      for (const i of starts) {
        const month = Number(days[i]!.date.slice(5, 7));
        if ((month - 1) % months !== 0) continue;
        labels.push({ i, label: MONTHS[month - 1]! });
      }
    } else {
      const every = days.length <= 10 ? 2 : 7;
      for (let i = days.length - 1; i >= 0; i -= every) {
        const [, m, d] = days[i]!.date.split('-').map(Number);
        labels.push({ i, label: `${MONTHS[(m ?? 1) - 1]} ${d}` });
      }
    }
    return { lo, y, cx, zeroY, grid, slot, barW, labels, trendLine, trendArea, posTotals };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, hasActivity, innerW, innerH]);

  const pointAt = (e: GestureResponderEvent) => {
    if (!model) return;
    const index = Math.max(0, Math.min(days.length - 1, Math.floor((e.nativeEvent.locationX - pad.left) / model.slot)));
    if (index === active) return;
    setActive(index);
    onDay(days[index] ?? null);
  };
  const release = () => {
    setActive(null);
    onDay(null);
  };

  const label = { fontFamily: font('medium').fontFamily, fontSize: 11 };

  if (!hasActivity) {
    return (
      <View style={{ height, justifyContent: 'center' }}>
        <Text style={{ ...font('body', 14, 19), color: t.textSecondary, textAlign: 'center' }}>
          Nothing posted as revenue in this time.
        </Text>
      </View>
    );
  }

  const shown = active != null ? days[active] : null;
  const accentDark = revenueShade(0, t.dark);
  const accentMid = revenueShade(1, t.dark);

  return (
    <View
      style={{ height }}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`Revenue by day across ${accounts.map((a) => a.name).join(', ')}: total ${formatMoney(
        days.reduce((s, d) => s + d.total, 0),
        currency,
      )}`}
      onStartShouldSetResponder={() => !!model}
      onMoveShouldSetResponder={() => !!model}
      onResponderTerminationRequest={() => false}
      onResponderGrant={pointAt}
      onResponderMove={pointAt}
      onResponderRelease={release}
      onResponderTerminate={release}
    >
      {model && innerW > 0 ? (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="rev-wash" x1="0" x2="0" y1="0" y2="1">
              <Stop offset="0%" stopColor={accentMid} stopOpacity="0.2" />
              <Stop offset="100%" stopColor={accentMid} stopOpacity="0.01" />
            </LinearGradient>
            {palette.map((color, idx) => (
              <LinearGradient key={idx} id={`rev-bar-${idx}`} x1="0" x2="0" y1="0" y2="1">
                <Stop offset="0%" stopColor={color} stopOpacity="0.95" />
                <Stop offset="100%" stopColor={color} stopOpacity="0.72" />
              </LinearGradient>
            ))}
          </Defs>
          {model.grid.map((v) => (
            <G key={v}>
              <Line
                x1={pad.left}
                x2={width - pad.right}
                y1={model.y(v)}
                y2={model.y(v)}
                stroke={v === 0 && model.lo < 0 ? t.line : t.hairline}
                strokeWidth={1}
              />
              <SvgText x={pad.left - 8} y={model.y(v) + 4} textAnchor="end" fill={t.textTertiary} {...label}>
                {shortMoney(v, currency)}
              </SvgText>
            </G>
          ))}
          {model.trendArea ? <Path d={model.trendArea} fill="url(#rev-wash)" /> : null}
          {active != null ? (
            <Rect
              x={pad.left + model.slot * active}
              y={pad.top}
              width={model.slot}
              height={innerH}
              rx={4}
              fill={accentMid}
              fillOpacity={0.08}
            />
          ) : null}
          {days.map((d, i) => {
            const bx = pad.left + model.slot * i + (model.slot - model.barW) / 2;
            let posAcc = 0;
            let negAcc = 0;
            let lastPos = -1;
            let lastNeg = -1;
            for (let si = 0; si < d.values.length; si++) {
              const v = d.values[si]!;
              if (v > 0) lastPos = si;
              else if (v < 0) lastNeg = si;
            }
            return (
              <G key={d.date} opacity={active === null || active === i ? 1 : 0.42}>
                {d.values.map((v, si) => {
                  if (v === 0) return null;
                  const fill = `url(#rev-bar-${si % palette.length})`;
                  if (v > 0) {
                    const yBot = model.y(posAcc);
                    const yTop = model.y(posAcc + v);
                    posAcc += v;
                    if (si === lastPos) {
                      return <Path key={si} d={segmentPath(bx, model.barW, yBot, yTop)} fill={fill} />;
                    }
                    const h = Math.max(0.5, yBot - yTop);
                    return <Rect key={si} x={bx} y={yBot - h} width={model.barW} height={h} fill={fill} />;
                  }
                  const yTop = model.y(negAcc);
                  const yBot = model.y(negAcc + v);
                  negAcc += v;
                  if (si === lastNeg) {
                    return <Path key={si} d={segmentPath(bx, model.barW, yTop, yBot)} fill={fill} />;
                  }
                  const h = Math.max(0.5, yBot - yTop);
                  return <Rect key={si} x={bx} y={yTop} width={model.barW} height={h} fill={fill} />;
                })}
              </G>
            );
          })}
          {model.trendLine ? (
            <Path
              d={model.trendLine}
              fill="none"
              stroke={accentDark}
              strokeWidth={1.75}
              strokeOpacity={0.65}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          {active != null && model.posTotals[active]! > 0 ? (
            <Circle
              cx={model.cx(active)}
              cy={model.y(model.posTotals[active]!)}
              r={4}
              fill={accentDark}
              stroke={t.surface}
              strokeWidth={2}
            />
          ) : null}
          {model.labels.map((m) => (
            <SvgText
              key={m.i}
              x={model.cx(m.i)}
              y={height - 5}
              textAnchor={m.i === days.length - 1 ? 'end' : m.i === 0 ? 'start' : 'middle'}
              fill={active === m.i ? t.text : t.textTertiary}
              {...label}
            >
              {m.label}
            </SvgText>
          ))}
        </Svg>
      ) : null}
      {model && shown && active != null ? (
        <Text
          style={{
            position: 'absolute',
            top: 0,
            left: Math.max(pad.left, Math.min(width - 100, model.cx(active) - 50)),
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
    </View>
  );
}
