import { useCallback, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import { AccessibilityInfo, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PublicResourceHeader, PublicResourceLink, PublicSupportContact, publicAccent, publicMuted } from '../components/PublicResources';
import { connectAppleEula, connectTermsPrices, connectTermsSections, connectTermsTax, publicResources } from '../lib/publicResources';
import { useDismiss } from '../lib/useDismiss';

export default function Terms() {
  const close = useDismiss('/');
  const heading = useRef<Text>(null);
  const entered = useRef(false);
  const { width, fontScale } = useWindowDimensions();
  const layoutWidth = width / Math.max(1, fontScale);
  const wide = layoutWidth >= 920;

  useFocusEffect(useCallback(() => {
    if (entered.current) return;
    const frame = requestAnimationFrame(() => {
      entered.current = true;
      if (!heading.current) return;
      if (Platform.OS === 'web') {
        const active = document.activeElement;
        if (active === document.body || active?.matches('main.mintea-detail-scene')) heading.current.focus();
      } else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, []));

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <PublicResourceHeader label="Close Connect terms" onClose={close} />
      <ScrollView contentContainerClassName="pb-12">
        <View className={`w-full max-w-[1136px] self-center px-4 sm:px-8 ${wide ? 'flex-row items-start gap-14 pt-14' : 'max-w-[740px] gap-7 pt-6'}`}>
          <View className={wide ? 'w-[36%] gap-5' : 'gap-4'}>
            <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1}
              className={`font-display web:font-bold tracking-[-1.2px] text-ink-950 dark:text-ink-50 web:focus:outline-none ${wide ? 'text-[54px] leading-[57px]' : 'text-[34px] leading-[39px]'}`}>
              {publicResources.terms.heading}
            </Text>
            <Text className={`text-base leading-6 ${publicMuted}`}>{publicResources.terms.description}</Text>
            <View className={`gap-2.5 ${layoutWidth >= 340 ? 'flex-row' : ''}`}>
              {connectTermsPrices.map(({ label, price, period }) => (
                <View key={label} className="min-w-0 flex-1 gap-1 rounded-2xl border border-ink-200 bg-white p-4 dark:border-ink-800 dark:bg-ink-900">
                  <Text className={`text-sm font-semibold ${publicAccent}`}>{label}</Text>
                  <Text className="text-[28px] font-semibold tracking-tight tabular-nums text-ink-950 dark:text-ink-50">{price}</Text>
                  <Text className={`text-sm ${publicMuted}`}>{period}</Text>
                </View>
              ))}
            </View>
            <Text className={`text-sm leading-5 ${publicMuted}`}>{connectTermsTax}</Text>
            <View className="flex-row flex-wrap gap-x-2">
              <PublicResourceLink href="/help" label="Mintea support" />
              <PublicResourceLink href="/privacy" label="Privacy policy" />
            </View>
          </View>

          <View className={`gap-6 rounded-[22px] border border-ink-200 bg-white p-5 dark:border-ink-800 dark:bg-ink-900 sm:p-7 ${wide ? 'min-w-0 flex-1' : ''}`}>
            {connectTermsSections.map(({ title, paragraphs }) => (
              <View key={title} className="gap-2">
                <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">{title}</Text>
                {paragraphs.map((paragraph) => (
                  <Text key={paragraph} selectable className={`text-base leading-6 ${publicMuted}`}>{paragraph}</Text>
                ))}
              </View>
            ))}
            <PublicSupportContact kind="terms" />
            <PublicResourceLink href={connectAppleEula} label="Apple Standard End User License Agreement" />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
