import { useMemo } from 'react';
import { useRouter } from 'expo-router';
import { Image, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { formatMoney, formatShortDate } from '@mintea/core';
import { AuthTextButton } from '../auth/AuthFrame';
import { MinteaLockup } from '../BrandMark';
import { Button } from '../ui';
import { sampleAccounts, sampleHistory } from '../../lib/sample';
import { sampleGraph } from './sampleGraph';

const mintArtwork = require('../../assets/welcome-mint.jpg');

function SampleBalance({ size, scale }: { size: number; scale: number }) {
  const graph = useMemo(() => sampleGraph(sampleHistory(), '2026-01-20'), []);
  const compact = size / scale < 290;
  return (
    <View className="relative items-center justify-center overflow-hidden rounded-[30px] bg-mint-100"
      style={{ minHeight: size }}>
      <Image source={mintArtwork} resizeMode="cover" accessible={false} importantForAccessibility="no"
        accessibilityIgnoresInvertColors className="absolute inset-0 h-full w-full" />
      <View className={`w-full items-center ${compact ? 'p-3' : 'p-6'}`}>
        <View className={`w-full gap-1 rounded-[22px] border border-white/30 bg-[#0B3D30] py-4 ${compact ? 'px-3.5' : 'px-5'}`}
          style={{ maxWidth: 260 * scale }}>
          <Text className="text-sm font-semibold text-mint-100">Sample net worth</Text>
          <Text className={`font-semibold tracking-[-.9px] tabular-nums text-white ${compact ? 'text-[24px] leading-8' : 'text-[33px] leading-10'}`}>
            {formatMoney(graph.last)}
          </Text>
          <Text className="text-xs leading-4 text-mint-200">
            {formatMoney(graph.delta, { signDisplay: 'exceptZero' })} since {formatShortDate(graph.firstDate)}
          </Text>
          <View className="mt-1" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Svg viewBox="-12 0 384 140" width="100%" height={compact ? 42 : 62} preserveAspectRatio="none">
              <Defs>
                <LinearGradient id="welcome-balance-fill" x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0%" stopColor="#80EDBD" stopOpacity={0.26} />
                  <Stop offset="100%" stopColor="#80EDBD" stopOpacity={0.03} />
                </LinearGradient>
              </Defs>
              <Path d={`${graph.path} L360 140H0Z`} fill="url(#welcome-balance-fill)" />
              <Path d={graph.path} fill="none" stroke="#95F0BE" strokeWidth={5} strokeLinecap="round" />
              <Circle cx={360} cy={graph.y} r={8} fill="#BFF6D8" stroke="#0B3D30" strokeWidth={3} />
            </Svg>
          </View>
          <Text className="text-xs text-mint-100">{sampleAccounts.length} accounts · {formatShortDate(graph.lastDate)}, {graph.lastDate.slice(0, 4)}</Text>
        </View>
      </View>
    </View>
  );
}

export function LandingPage({ configured = true }: { configured?: boolean; isAuthenticated?: boolean }) {
  const router = useRouter();
  const { width, height, fontScale } = useWindowDimensions();
  const { top, bottom, left, right } = useSafeAreaInsets();
  const scale = Math.max(1, fontScale);
  const safeWidth = width - left - right;
  const availableHeight = height - top - bottom;
  const readableWidth = safeWidth / scale;
  const sideBySide = readableWidth >= 660;
  const headlineSize = sideBySide ? 'text-[58px] leading-[63px]'
    : readableWidth < 240 ? 'text-[30px] leading-[35px]'
      : readableWidth < 345 ? 'text-[38px] leading-[43px]' : 'text-[47px] leading-[52px]';
  // Put the actions above the chart on short screens or at large text sizes.
  const chartFirst = !sideBySide && readableWidth >= 330 && availableHeight / scale >= 705;
  const contentWidth = Math.min(sideBySide ? 1030 : 560, safeWidth) - (sideBySide ? 64 : 40);
  const previewWidth = sideBySide ? (contentWidth - 28) / 2 : contentWidth;
  const size = chartFirst
    ? Math.min(previewWidth, Math.max(235, availableHeight - 464 * scale))
    : Math.min(previewWidth, sideBySide ? 460 : 336);
  const preview = <SampleBalance size={size} scale={scale} />;
  const introduction = (
    <View className="gap-2">
      <Text accessibilityRole="header" aria-level={1} accessibilityLabel="Your money, in focus."
        className={`font-semibold tracking-[-1.5px] text-ink-950 dark:text-ink-50 ${headlineSize}`}>
        Your money,{'\n'}<Text className="text-mint-800 dark:text-mint-300">in focus.</Text>
      </Text>
      <Text className="text-base leading-6 text-ink-700 dark:text-ink-200">
        See what you own, owe and have left to spend.
      </Text>
    </View>
  );
  const actions = (
    <View className="gap-2.5">
      <Button label="Explore a sample household" onPress={() => router.push('/preview')} />
      <Text className="text-center text-sm leading-5 text-ink-600 dark:text-ink-300">
        {configured ? 'Try Mintea with fictional data. No sign-in needed.'
          : 'This demo uses fictional data. Changes reset when you exit. Personal accounts are unavailable here.'}
      </Text>
      {configured ? (
        <Button label="Create a free account" variant="secondary"
          onPress={() => router.push({ pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } })} />
      ) : null}
      <View className="flex-row flex-wrap justify-center gap-x-3">
        <AuthTextButton label="Help" onPress={() => router.push('/help')} />
        <AuthTextButton label="Privacy and data" onPress={() => router.push('/privacy')} />
      </View>
    </View>
  );

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950" edges={['top', 'bottom', 'left', 'right']}>
      <ScrollView contentContainerClassName="grow" contentInsetAdjustmentBehavior="never">
        <View className={`w-full self-center pb-6 pt-3 ${sideBySide ? 'max-w-[1030px] gap-7 px-8'
          : 'max-w-[560px] gap-5 px-5'}`}
          style={chartFirst ? { minHeight: Math.min(availableHeight, 930), justifyContent: 'space-between' } : undefined}>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <MinteaLockup compact />
            {configured ? <AuthTextButton label="Sign in" onPress={() => router.push('/(auth)/sign-in')} /> : (
              <Text className="text-sm font-medium text-mint-800 dark:text-mint-300">Interactive demo</Text>
            )}
          </View>
          {sideBySide ? (
            <View className="flex-row items-center gap-7">
              <View className="min-w-0 flex-1 gap-6">{introduction}{actions}</View>
              <View className="min-w-0 flex-1">{preview}</View>
            </View>
          ) : (
            <>
              {introduction}
              {chartFirst ? preview : actions}
              {chartFirst ? actions : preview}
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
