import { useRouter } from 'expo-router';
import { Image, Platform, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { AuthTextButton } from '../auth/AuthFrame';
import { MinteaLockup } from '../BrandMark';
import { Button } from '../ui';
import { SampleBalanceCard, useSamplePeriod } from '../sample/SampleBalanceCard';

const mintArtwork = require('../../public/static/landing/ritual-mint-tea-v1.webp');

function SampleBalance({ size, width, scale }: { size: number; width: number; scale: number }) {
  const router = useRouter();
  const data = useSamplePeriod();
  // Pin the original photo to the upper right. A centered crop of this
  // landscape still life would cut off the cup on most phones.
  const photoWidth = Math.max(size * 1672 / 941, width * 1.42);
  const compact = width / scale < 370;
  const inset = compact ? 14 : 22;
  return (
    <View className="relative justify-end overflow-hidden rounded-[30px] bg-mint-100 dark:bg-mint-950"
      style={{ minHeight: size }}>
      <Image source={mintArtwork} resizeMode="cover" accessible={false} importantForAccessibility="no"
        accessibilityIgnoresInvertColors className="absolute right-0 top-0 dark:opacity-60"
        style={{ width: photoWidth, height: photoWidth * 941 / 1672 }} />
      <View className="w-full" style={{ padding: inset, paddingTop: photoWidth * .2 }}>
        <SampleBalanceCard data={data} compact={compact} maxWidth={Math.min(260 * scale, width - 2 * inset)}
          onPress={() => router.push({ pathname: '/preview', params: { section: 'accounts' } })} />
      </View>
    </View>
  );
}

export function LandingPage({ configured = true }: {
  configured?: boolean; isAuthenticated?: boolean; interruptedSignOut?: boolean; authPending?: boolean;
  failedHomeLink?: 'sign-in' | 'recovery' | 'account-invite' | 'expired-email-link' | null;
}) {
  const router = useRouter();
  const { width, height, fontScale } = useWindowDimensions();
  const { top, bottom, left, right } = useSafeAreaInsets();
  const scale = Math.max(1, fontScale);
  const safeWidth = width - left - right;
  const availableHeight = height - top - bottom;
  const readableWidth = safeWidth / scale;
  const sideBySide = readableWidth >= 660;
  // Android 14+ scales large type less than body text. Applying the body
  // multiplier here made the heading smaller at 200% and closed up spaces.
  const nonlinear = Platform.OS === 'android' && Number(Platform.Version) >= 34;
  const headingWidth = nonlinear ? safeWidth : readableWidth;
  const [headingSize, emphasisSize]: [number, number] = sideBySide ? [58, 67]
    : headingWidth < 240 ? [30, 35]
      : headingWidth < 345 ? [38, 44] : [47, 54];
  const trackingScale = nonlinear ? scale : 1;
  // Put the actions above the chart on short screens or at large text sizes.
  const chartFirst = !sideBySide && readableWidth >= 330 && availableHeight / scale >= 705;
  const contentWidth = Math.min(sideBySide ? 1030 : 560, safeWidth) - (sideBySide ? 64 : 40);
  const previewWidth = sideBySide ? (contentWidth - 28) / 2 : contentWidth;
  const size = chartFirst
    ? Math.min(previewWidth, Math.max(235, availableHeight - 464 * scale))
    : Math.min(previewWidth, sideBySide ? 460 : 336);
  const preview = <SampleBalance size={size} width={previewWidth} scale={scale} />;
  const introduction = (
    <View className={sideBySide ? 'gap-3' : 'gap-2 items-center'}>
      <Text accessibilityRole="header" aria-level={1} accessibilityLabel="Your money, in a minute."
        className={`font-display text-ink-950 dark:text-ink-50 ${sideBySide ? '' : 'text-center'}`}
        style={{ fontSize: headingSize, lineHeight: headingSize + 5, letterSpacing: -1.7 / trackingScale }}>
        Your money,{'\n'}in a <Text className="font-editorial text-mint-700 dark:text-mint-300"
          style={{ fontSize: emphasisSize, letterSpacing: -0.9 / trackingScale }}>minute.</Text>
      </Text>
      <Text className={`max-w-sm text-base leading-6 text-ink-700 dark:text-ink-200 ${sideBySide ? '' : 'text-center'}`}>
        Check your spending, see upcoming bills and plan the day before your tea cools.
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
        <View className="flex-row flex-wrap items-center justify-center gap-x-2">
          <Text className="text-center text-sm leading-5 text-ink-600 dark:text-ink-300">New accounts are paused.</Text>
          <AuthTextButton label="Check signup status"
            onPress={() => router.push({ pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } })} />
        </View>
      ) : null}
      <View className="flex-row flex-wrap justify-center gap-x-3">
        <AuthTextButton label="Help" onPress={() => router.push('/help')} />
        <AuthTextButton label="Privacy policy" onPress={() => router.push('/privacy')} />
        <AuthTextButton label="Connect terms" onPress={() => router.push('/terms')} />
        <AuthTextButton label="Delete account" onPress={() => router.push('/delete-account')} />
      </View>
    </View>
  );

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950" edges={['top', 'bottom', 'left', 'right']}>
      <ScrollView contentContainerClassName="grow" contentInsetAdjustmentBehavior="never">
        {/* iOS can reuse the old text frames when Dynamic Type changes live.
            Remeasure the welcome content without replacing its scroll view. */}
        <View key={fontScale} className={`w-full self-center pb-6 pt-3 ${sideBySide ? 'max-w-[1030px] gap-7 px-8'
          : 'max-w-[560px] gap-5 px-5'}`}
          style={chartFirst ? { minHeight: Math.min(availableHeight, 930), justifyContent: 'space-between' } : undefined}>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <MinteaLockup compact />
            {configured ? (
              <AuthTextButton label="Sign in" onPress={() => router.push('/(auth)/sign-in')}
                className="!rounded-full border border-ink-300 bg-white px-5 dark:border-ink-700 dark:bg-ink-900" />
            ) : (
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
