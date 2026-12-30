import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Animated, Easing, Platform, Pressable, Text, View } from 'react-native';
import { Link } from 'expo-router';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Polyline, Rect, Stop } from 'react-native-svg';
import { scorePlot, type ScoreEntry } from '@mintea/core';
import { palette } from '../../lib/theme';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { Button, primaryInsetFocus, primarySurface, primaryText } from '../ui';

export const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
export const emphasis = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
export const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

export function Section({ children, ref }: { children: ReactNode; ref?: Ref<Text> }) {
  return <Text ref={ref} tabIndex={ref ? -1 : undefined} accessibilityRole="header" aria-level={2} className="text-lg font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50">{children}</Text>;
}

export type CreditRefresh = { pending: boolean; retry: () => void };

export function CreditRefreshNotice({ pending, retry }: CreditRefresh) {
  return (
    <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
      <Text accessibilityLiveRegion="polite" className={detail}>Check your latest credit history before continuing.</Text>
      <Button label="Check latest" variant="secondary" loading={pending} disabled={pending} onPress={retry} />
    </View>
  );
}

export function OfficialLink({ url, label, primary = false, name }: {
  url: `https://${string}`; label: string; name?: string; primary?: boolean;
}) {
  return (
    <Link href={url} target="_blank" rel="noopener noreferrer" accessibilityLabel={(name ?? label) + ' · opens an external site'}
      className={`min-h-11 max-w-full py-3 text-sm leading-5 ${primary ? primaryInsetFocus : ring} ${primary
        ? `rounded-full px-4 text-center font-display web:font-bold ${primarySurface} ${primaryText}`
        : 'rounded-xl px-1.5 font-semibold text-mint-800 underline hover:bg-mint-50 dark:text-mint-300 dark:hover:bg-ink-800'}`}>
      {label + '\u00a0↗'}
    </Link>
  );
}

export function CreditOptions<T extends string>({ label, options, current, change, disabled, instructions }: {
  label: string; options: readonly { id: T; name: string; description?: string }[]; current: T | null;
  change: (key: T) => void; disabled?: boolean; instructions?: string;
}) {
  const instructionsId = useId();
  return (
    <View className="gap-2">
      <Text className={emphasis}>{label}</Text>
      {instructions ? <Text nativeID={instructionsId} className={detail}>{instructions}</Text> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={label} accessibilityHint={Platform.OS !== 'web' ? instructions : undefined}
        className="flex-row flex-wrap gap-2"
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio, 'aria-describedby': instructions ? instructionsId : undefined } : {})}>
        {options.map(({ id, name, description }, index) => {
          const checked = current === id;
          return (
            <Pressable key={id} onPress={() => change(id)} accessibilityRole="radio" aria-checked={checked}
              accessibilityLabel={description ? `${name}. ${description}` : name}
              accessibilityState={{ checked, disabled: !!disabled }} disabled={disabled}
              tabIndex={Platform.OS === 'web' ? (!disabled && (checked || (!current && index === 0)) ? 0 : -1) : undefined}
              className={`min-h-11 max-w-full justify-center rounded-xl border px-3 py-2 ${ring} ${checked
                ? 'border-mint-600 bg-mint-50 dark:border-mint-400 dark:bg-mint-950'
                : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}>
              <Text className={checked ? 'text-sm font-semibold text-mint-800 dark:text-mint-300' : detail}>{name}</Text>
              {description ? <Text className={detail}>{description}</Text> : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function FadeIn({ children }: { children: ReactNode }) {
  const motion = useMotionAllowed(true, true);
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!motion) { opacity.setValue(1); return; }
    opacity.setValue(0.65);
    const animation = Animated.timing(opacity, {
      toValue: 1, duration: 230, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [motion, opacity]);
  return <Animated.View accessible={false} aria-hidden importantForAccessibility="no-hide-descendants"
    style={{ opacity }} pointerEvents="none">{children}</Animated.View>;
}

export function ReportIllustration() {
  return (
    <FadeIn>
      <Svg viewBox="0 0 200 120" width={164} height={98}>
        <G transform="rotate(-16 90 59)">
          <Rect x={22} y={18} width={121} height={79} rx={12} fill={palette.mint[800]} stroke={palette.mint[600]} />
          <Rect x={32} y={30} width={34} height={7} rx={3.5} fill={palette.mint[300]} />
        </G>
        <G transform="rotate(10 110 57)">
          <Rect x={49} y={22} width={124} height={79} rx={13} fill={palette.mint[200]} />
          <Rect x={63} y={36} width={22} height={16} rx={4} fill={palette.mint[600]} />
          <Rect x={63} y={72} width={44} height={5} rx={2.5} fill={palette.mint[800]} />
          <Rect x={63} y={82} width={65} height={4} rx={2} fill={palette.mint[500]} />
        </G>
        <Circle cx={161} cy={83} r={28} fill={palette.mint[900]} stroke={palette.mint[300]} strokeWidth={2}/>
        <Path d="M149 83 l8 8 16-18" strokeWidth={5} fill="none" stroke={palette.mint[300]} strokeLinecap="round" strokeLinejoin="round"/>
      </Svg>
    </FadeIn>
  );
}

export function ScoreLine({ rows }: { rows: ScoreEntry[] }) {
  // Use the actual plot width to keep the markers circular at all breakpoints.
  const [width, setWidth] = useState(320);
  const positions = scorePlot(rows);
  const points = positions.map(({ x, y }) => ({ x: 6 + x * (width - 12), y: 6 + y * 94 }));
  const curve = points.map(p => p.x + ',' + p.y).join(' ');
  if (points.length < 2) return null;
  return (
    <FadeIn>
      <View className="flex-row items-stretch gap-3">
        <View className="justify-between">
          <Text className="text-xs tabular-nums text-mint-100">850</Text>
          <Text className="text-xs tabular-nums text-mint-100">300</Text>
        </View>
        <View className="min-w-0 flex-1" onLayout={({nativeEvent}) => setWidth(Math.max(16, nativeEvent.layout.width))}>
          <Svg width="100%" height={106} viewBox={`0 0 ${width} 106`} preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="creditTrend" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={palette.mint[400]} stopOpacity={0.26}/>
                <Stop offset="1" stopColor={palette.mint[400]} stopOpacity={0.015}/>
              </LinearGradient>
            </Defs>
            {[6,53,100].map(y => <Line key={y} x1={0} x2={width} y1={y} y2={y} stroke={palette.mint[700]} strokeWidth={1}/>)}
            <Path d={`M ${curve} L ${width - 6} 100 L 6 100 Z`} fill="url(#creditTrend)"/>
            <Polyline points={curve} fill="none"
              stroke={palette.mint[300]} strokeWidth={2.5} strokeLinejoin="round" />
            {points.map(({ x, y }, i) => (points.length <= 24 || i === points.length - 1 || !i) ?
              <Circle key={i} r={i === points.length - 1 ? 4.2 : 3.2} cx={x} cy={y} fill={palette.mint[100]} stroke={palette.mint[900]} strokeWidth={1.2} /> : null)}
          </Svg>
        </View>
      </View>
    </FadeIn>
  );
}
