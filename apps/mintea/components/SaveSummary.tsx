import { useLayoutEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Platform, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useMotionAllowed } from '../lib/useMotionAllowed';
import { LeafContours } from './overview/MonthlyCards';

function SavedMark() {
  const animate = useMotionAllowed(true, true);
  const [scale] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    if (!animate) return;
    scale.setValue(0.8);
    const animation = Animated.timing(scale, {
      toValue: 1, duration: 190, easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    animation.start();
    return () => {
      animation.stop();
      scale.setValue(1);
    };
  }, [animate, scale]);

  return (
    <Animated.View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ transform: [{ scale }] }}
      className="h-8 w-8 shrink-0 items-center justify-center rounded-full bg-mint-200">
      <Ionicons name="checkmark" size={22} color="#0A4937" />
    </Animated.View>
  );
}

/** The caller supplies only details verified for the current reader. */
export function SaveSummary({ label, amount, title, details, note, children }: {
  label: string;
  amount?: string;
  title: string;
  details: readonly [string, string?][];
  note?: string;
  children?: ReactNode;
}) {
  const checking = amount === undefined;
  return (
    <View className="mb-2 min-w-0 gap-3">
      <View className="min-w-0 overflow-hidden rounded-[24px] border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
        <View className="min-w-0 gap-1 overflow-hidden bg-[#0A4937] p-5 dark:bg-[#104734] sm:p-6">
          <LeafContours />
          <View className="mb-2 flex-row items-center gap-2.5">
            <SavedMark />
            <Text className="min-w-0 flex-1 text-sm font-semibold text-mint-100">{label}</Text>
          </View>
          <View className="justify-center">
            <Text selectable={!checking} aria-hidden={checking} accessibilityElementsHidden={checking}
              importantForAccessibility={checking ? 'no-hide-descendants' : undefined}
              className={`min-w-0 font-semibold leading-10 tracking-tight text-white tabular-nums web:[overflow-wrap:anywhere] sm:leading-[50px] ${
                amount && amount.length > 13 ? 'text-2xl sm:text-[32px]' : 'text-[34px] sm:text-[42px]'
              }`}>{amount ?? '\u00a0'}</Text>
            {checking ? <View aria-hidden className="absolute left-0 h-5 w-32 rounded-full bg-mint-100/25" /> : null}
          </View>
          <Text selectable={!checking} accessibilityLiveRegion={checking ? 'polite' : undefined}
            aria-live={checking ? 'polite' : undefined}
            className="min-w-0 text-lg font-medium leading-6 text-mint-100 web:[overflow-wrap:anywhere]">{title}</Text>
        </View>
        <View className="px-5 py-1 sm:px-6 sm:py-2">
          {details.map(([name, value], index) => (
            <View key={name} className={`flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-3 ${
              index ? 'border-t border-ink-100 dark:border-ink-800' : ''
            }`}>
              <Text className="text-sm text-ink-600 dark:text-ink-300">{name}</Text>
              {value === undefined ? (
                <View aria-hidden className="h-2 w-20 self-center rounded-full bg-ink-200 dark:bg-ink-700" />
              ) : (
                <Text selectable className="min-w-0 max-w-full shrink text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{value}</Text>
              )}
            </View>
          ))}
        </View>
      </View>
      {note ? <Text className="px-1 text-sm leading-5 text-ink-600 dark:text-ink-300">{note}</Text> : null}
      {children}
    </View>
  );
}
