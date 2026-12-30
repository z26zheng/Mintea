import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Pressable, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatMoney, formatShortDate, resolveRange, type RangePreset } from '@mintea/core';
import { sampleAccounts, sampleDate, sampleHistory, sampleStart } from '../../lib/sample';
import { palette } from '../../lib/theme';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { sampleGraph, samplePlotWidth } from '../landing/sampleGraph';

export const defaultSamplePeriod = '6M';

/** Both the small card and the expanded balance chart use the same dated observations. */
export function useSamplePeriod(preset: RangePreset = defaultSamplePeriod) {
  const history = useMemo(sampleHistory, []);
  return useMemo(() => {
    const { start } = resolveRange(preset, { todayIso: sampleDate, earliest: sampleStart });
    return history.filter(({ date }) => date >= start);
  }, [history, preset]);
}

const dated = (date: string) => `${formatShortDate(date)}, ${date.slice(0, 4)}`;

export function SampleBalanceCard({ data, compact, onPress, maxWidth }: {
  data: ReturnType<typeof useSamplePeriod>;
  compact: boolean;
  onPress: () => void;
  maxWidth?: number;
}) {
  const graph = useMemo(() => sampleGraph(data, data[0]!.date), [data]);
  const amount = formatMoney(graph.last);
  const gain = formatMoney(graph.delta, { signDisplay: 'exceptZero' });
  const count = `${sampleAccounts.length} accounts`;
  const motion = useMotionAllowed();
  const [scale] = useState(() => new Animated.Value(1));
  const feedback = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    if (!motion) scale.setValue(1);
    return () => {
      feedback.current?.stop();
      feedback.current = null;
    };
  }, [motion, scale]);

  // Let the card settle back on a cancelled touch or scroll. Opening the
  // account chart never waits for the animation to finish.
  function press(down: boolean) {
    if (!motion) return;
    feedback.current?.stop();
    feedback.current = Animated.timing(scale, {
      toValue: down ? 0.98 : 1, duration: down ? 85 : 165,
      easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false,
    });
    feedback.current.start();
  }

  return (
    <Animated.View style={{ width: '100%', maxWidth, transform: [{ scale: motion ? scale : 1 }] }}>
      <Pressable onPress={onPress} accessibilityRole="button"
        onPressIn={() => press(true)} onPressOut={() => press(false)}
        accessibilityLabel={`Sample net worth, ${amount} on ${formatFullDate(graph.lastDate)}, ${gain} since ${formatFullDate(graph.firstDate)}, ${count}`}
        accessibilityHint="Opens the balance chart and sample accounts."
        className={`w-full gap-1 rounded-[22px] border border-white/30 bg-mint-800 py-4 active:bg-mint-700 focus-visible:ring-2 focus-visible:ring-mint-400 ${compact ? 'px-3.5' : 'px-5'}`}>
        <View className="flex-row items-center justify-between gap-1">
          <Text className="min-w-0 shrink text-sm font-display web:font-bold text-mint-100">Sample net worth</Text>
          <Ionicons name="chevron-forward" color={palette.mint[200]} size={16} accessible={false} aria-hidden />
        </View>
        <Text className={`font-semibold tracking-[-.9px] tabular-nums text-white ${compact ? 'text-[24px] leading-8' : 'text-[33px] leading-10'}`}>
          {amount}
        </Text>
        <Text className="text-xs leading-4 text-mint-200">{gain} since {dated(graph.firstDate)}</Text>
        <View className="mt-1" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Svg viewBox={`-12 0 ${samplePlotWidth + 24} 140`} width="100%" height={compact ? 42 : 62} preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="sample-balance-fill" x1="0%" y1="0%" x2="0%" y2="100%">
                <Stop offset="0%" stopColor={palette.mint[400]} stopOpacity={0.26} />
                <Stop offset="100%" stopColor={palette.mint[400]} stopOpacity={0.03} />
              </LinearGradient>
            </Defs>
            <Path d={`${graph.path} L${samplePlotWidth} 140H0Z`} fill="url(#sample-balance-fill)" />
            <Path d={graph.path} fill="none" stroke={palette.mint[300]} strokeWidth={5} strokeLinecap="round" />
            <Circle cx={samplePlotWidth} cy={graph.y} r={8} fill={palette.mint[200]} stroke={palette.mint[800]} strokeWidth={3} />
          </Svg>
        </View>
        <Text className="text-xs text-mint-100">{count} · {dated(graph.lastDate)}</Text>
      </Pressable>
    </Animated.View>
  );
}
