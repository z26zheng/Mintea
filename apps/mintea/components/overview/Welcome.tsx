import { useId, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { useNavigation, useRouter } from 'expo-router';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { FamilyInvitationFirst } from '../family/FamilyInvitationFirst';
import { Button, Card, DecorativeIcon, Screen } from '../ui';
import { PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { FirstBankAction } from './FirstBankAction';
import { WelcomeIllustration } from './WelcomeIllustration';

export function Welcome({ householdId, page, nextFocus, recovery, headerAction, firstAccount = true, showSetup = true, children }: {
  householdId: string;
  page: 'Overview' | 'Accounts';
  nextFocus?: RefObject<Text | null>;
  recovery?: ReactNode;
  headerAction?: ReactNode;
  firstAccount?: boolean;
  showSetup?: boolean;
  children?: ReactNode;
}) {
  const router = useRouter();
  const navigation = useNavigation<{ navigate(options: { name: 'budget'; params: { fromOverview: undefined }; merge: true }): void }>();
  function openBudget() {
    if (page === 'Overview') {
      router.navigate({ pathname: '/(tabs)/budget', params: { fromOverview: '1' } });
    } else {
      // Keep the Budget tab's selected month when arriving from Accounts.
      navigation.navigate({ name: 'budget', params: { fromOverview: undefined }, merge: true });
    }
  }
  return (
    <SafeAreaView edges={Platform.OS === 'web' ? ['left', 'right'] : ['left']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <Screen scroll maxWidth="6xl">
        <View className="w-full max-w-5xl self-center px-4 pb-6 pt-4 sm:px-8 sm:pt-8">
          <View className="mb-3 flex-row flex-wrap items-center justify-between gap-2 sm:mb-4">
            <Text ref={nextFocus} tabIndex={nextFocus && Platform.OS === 'web' ? -1 : undefined}
              accessibilityRole="header" aria-level={1}
              className="max-w-full text-base font-display web:font-bold text-ink-700 dark:text-ink-200">
              {page}
            </Text>
            {headerAction}
          </View>
          <PlaidConnectionFeedback />
          {recovery}
          {showSetup ? <>
            <AccountSetupCard householdId={householdId} nextFocus={nextFocus} firstAccount={firstAccount}
              secondaryAction={<Button label="Open Budget" variant="ghost" className="px-2.5"
                onPress={openBudget} />} />
            <Text className="max-w-md px-2.5 text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
              You can set spending limits before adding an account.
            </Text>
          </> : null}
          {children}
        </View>
      </Screen>
    </SafeAreaView>
  );
}

export function AccountSetupCard({ householdId, nextFocus, headingRef, recoveryAction, secondaryAction, onSkip, firstAccount = true }: {
  householdId: string;
  nextFocus?: RefObject<unknown>;
  headingRef?: Ref<Text>;
  recoveryAction?: ReactNode;
  secondaryAction?: ReactNode;
  onSkip?: () => void;
  firstAccount?: boolean;
}) {
  const open = useRouteModal();
  const { width: windowWidth, height, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const textScale = Math.max(1, fontScale, webTextScale);
  const readableWidth = width / textScale;
  const setupWidth = (width || windowWidth) / textScale;
  const shortLandscape = windowWidth >= 540 && height < 440;
  const phoneOverview = !!onSkip && (setupWidth < 460 || shortLandscape);
  const inlineSkip = phoneOverview && setupWidth >= 260;
  const compact = setupWidth < 320;
  const illustrated = firstAccount && !shortLandscape && !phoneOverview && readableWidth >= 456;
  const sideBySide = readableWidth >= 520;
  // Reserve the whole row for text when the icons would split words.
  const showIcons = setupWidth >= 260;
  const choiceLayout = !sideBySide ? 'stack' : shortLandscape ? 'row' : 'tile';
  const manual = useRef<View>(null);
  const property = useRef<View>(null);
  const csv = useRef<View>(null);
  const fallback = (opener: RefObject<View | null>) => opener.current ?? nextFocus?.current ??
    (Platform.OS === 'web' ? document.getElementById('mintea-content') : null);
  const skip = onSkip ? <Button label="Skip for now" variant="ghost" className={inlineSkip ? '!px-[6px]' : 'px-2.5'} onPress={onSkip} /> : null;

  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} className="gap-2">
      {Platform.OS === 'web' ? (
        <View aria-hidden pointerEvents="none" className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      <Card className="overflow-hidden">
        <View className={`flex-row items-center justify-between gap-3 border-b border-mint-100 bg-mint-50
          dark:border-mint-900 dark:bg-mint-950 ${phoneOverview ? 'px-[12px] py-[8px]' : compact ? 'p-[14px]' : 'px-5 py-4'}`}>
          <View className="min-w-0 flex-1 gap-1.5">
            <Text ref={headingRef} tabIndex={headingRef && Platform.OS === 'web' ? -1 : undefined}
              accessibilityRole="header" aria-level={2}
              className={`font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]
                ${phoneOverview ? 'text-lg leading-6' : compact ? 'text-2xl' : 'text-3xl'}`}>
              {phoneOverview ? 'Account setup' : firstAccount ? 'Add your first account' : 'Add an account'}
            </Text>
            {!phoneOverview ? (
              <Text className="max-w-md text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                {compact ? 'Start with a balance or import your transactions.' : 'Enter a balance or bring your transaction history from a bank or another app.'}
              </Text>
            ) : null}
          </View>
          {illustrated ? <WelcomeIllustration /> : null}
          {inlineSkip ? skip : null}
        </View>
        <View className={`min-w-0 gap-3 ${phoneOverview ? 'p-[12px]' : compact ? 'p-[14px]' : 'p-5'}`}>
          {recoveryAction}
          <FirstBankAction householdId={householdId} fitContent={readableWidth >= 404} setupActions={
            <>
              {firstAccount ? <FamilyInvitationFirst householdId={householdId} fallback={() => fallback(manual)} /> : null}
              <View className={sideBySide ? 'flex-row items-stretch gap-2.5' : 'gap-2'}>
                <SetupChoice ref={manual} kind="manual" label="Add manual account" description="Start with a balance."
                  layout={choiceLayout} showIcons={showIcons}
                  onPress={() => open({ pathname: '/account/new', params: { recordActivity: '1' } }, manual.current, () => fallback(manual))} />
                <SetupChoice ref={csv} kind="statement" label="Import statements" description="Bring in transactions from a file."
                  layout={choiceLayout} showIcons={showIcons}
                  onPress={() => open('/import', csv.current, () => fallback(csv))} />
              </View>
            </>
          } />
        </View>
      </Card>
      <View className="flex-row flex-wrap gap-x-1 gap-y-0.5">
        {phoneOverview && !inlineSkip ? skip : null}
        <Button ref={property} label="Add real estate" variant="ghost" className="px-2.5"
          onPress={() => open('/account/new-property', property.current, () => fallback(property))} />
        {secondaryAction}
        {phoneOverview ? null : skip}
      </View>
    </View>
  );
}

function SetupChoice({ kind, label, description, layout, showIcons, onPress, ref }: {
  kind: 'manual' | 'statement';
  label: string;
  description: string;
  layout: 'stack' | 'row' | 'tile';
  showIcons: boolean;
  onPress: () => void;
  ref: Ref<View>;
}) {
  const { colors } = useTheme();
  const descriptionId = useId();
  const manual = kind === 'manual';
  const tile = layout === 'tile';
  const surface = manual
    ? 'border-mint-200 bg-mint-50 hover:border-mint-400 hover:bg-mint-100 active:bg-mint-200 dark:border-mint-800 dark:bg-mint-950 dark:hover:border-mint-500 dark:hover:bg-mint-900 dark:active:bg-mint-800'
    : 'border-ink-200 bg-white hover:border-ink-300 hover:bg-ink-50 active:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:hover:border-ink-500 dark:hover:bg-ink-800 dark:active:bg-ink-700';

  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label}
      {...(Platform.OS === 'web' ? { 'aria-describedby': descriptionId } : { accessibilityHint: description })}
      onPress={onPress}
      className={`relative min-h-[44px] min-w-0 max-w-full rounded-2xl border p-[12px] android:min-h-[48px]
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300
        ${tile ? 'flex-1 items-start gap-2.5' : 'flex-row items-center gap-[10px]'} ${layout === 'row' ? 'flex-1' : ''} ${surface}`}>
      {showIcons ? <View className={`h-[36px] w-[36px] shrink-0 items-center justify-center rounded-xl
        ${manual ? 'bg-mint-100 dark:bg-mint-900' : 'bg-ink-100 dark:bg-ink-800'}`}>
        <DecorativeIcon name={manual ? 'wallet-outline' : 'document-text-outline'} size={18}
          color={manual ? colors.accent : colors.textMuted} />
      </View> : null}
      <View className={`min-w-0 gap-0.5 ${tile ? 'self-stretch' : 'flex-1'}`}>
        <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{label}</Text>
        <Text nativeID={descriptionId} className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{description}</Text>
      </View>
      {showIcons ? <View className={tile ? 'absolute right-3.5 top-4' : 'shrink-0'}>
        <DecorativeIcon name="chevron-forward" size={16} color={manual ? colors.accent : colors.textMuted} />
      </View> : null}
    </Pressable>
  );
}
