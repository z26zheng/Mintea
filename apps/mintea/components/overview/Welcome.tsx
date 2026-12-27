import { useId, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { useNavigation, useRouter } from 'expo-router';
import { Platform, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useRouteModal } from '../../lib/routeModal';
import { Button, Card, Screen } from '../ui';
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
              className="max-w-full text-base font-semibold text-ink-700 dark:text-ink-200">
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
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const textScale = Math.max(1, fontScale, webTextScale);
  const readableWidth = width / textScale;
  const illustrated = readableWidth >= 720;
  const compact = readableWidth < 320;
  const setupWidth = (width || windowWidth) / textScale;
  const phoneOverview = !!onSkip && setupWidth < 460;
  const inlineSkip = phoneOverview && setupWidth >= 260;
  const setupId = useId();
  const manualDescription = 'Start with a balance.';
  const importDescription = 'Bring in transactions from a file.';
  const choiceButton = phoneOverview ? '!px-[12px]' : undefined;
  const choiceDescription = 'px-1 text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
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
      <Card className={`overflow-hidden ${illustrated ? 'flex-row items-stretch' : ''}`}>
        <View className={`min-w-0 ${phoneOverview ? '' : illustrated ? 'flex-[1.2] justify-center gap-5 p-8' : compact ? 'gap-3 p-4' : 'gap-4 p-4 sm:p-6'}`}>
          <View className={phoneOverview
            ? `border-b border-mint-100 bg-mint-50 px-[12px] py-[6px] dark:border-mint-900 dark:bg-mint-950 ${inlineSkip ? 'flex-row items-center gap-[8px]' : ''}`
            : 'gap-2'}>
            <Text ref={headingRef} tabIndex={headingRef && Platform.OS === 'web' ? -1 : undefined}
              accessibilityRole="header" aria-level={2}
              className={`font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${phoneOverview
                ? `${inlineSkip ? 'min-w-0 flex-1 ' : ''}text-lg leading-6 tracking-tight`
                : illustrated ? 'text-[43px] leading-[47px] tracking-[-1.4px]'
                : compact ? 'text-2xl tracking-tight' : 'text-3xl tracking-tight'}`}>
              {phoneOverview ? 'Account setup' : firstAccount ? 'Add your first account' : 'Add an account'}
            </Text>
            {phoneOverview ? (inlineSkip ? skip : null) : (
              <Text className="max-w-md text-base text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                {compact ? 'Start with a balance or import your transactions.' : 'Enter a balance or bring your transaction history from a bank or another app.'}
              </Text>
            )}
          </View>
          <View className={phoneOverview ? 'gap-2 px-[12px] pb-[12px] pt-[8px]' : illustrated ? 'gap-5' : compact ? 'gap-3' : 'gap-4'}>
            {recoveryAction}
            <FirstBankAction householdId={householdId} fitContent={illustrated} setupActions={
              <View className={illustrated ? 'flex-row flex-wrap gap-2' : 'gap-2'}>
                <View className={phoneOverview ? 'min-w-0 gap-1' : undefined}>
                  <Button ref={manual} label="Add manual account" className={illustrated ? 'self-start' : choiceButton}
                    describedBy={phoneOverview ? `${setupId}-balance` : undefined}
                    accessibilityHint={phoneOverview && Platform.OS !== 'web' ? manualDescription : undefined}
                    onPress={() => open({ pathname: '/account/new', params: { recordActivity: '1' } }, manual.current, () => fallback(manual))} />
                  {phoneOverview ? <Text nativeID={`${setupId}-balance`} className={choiceDescription}>{manualDescription}</Text> : null}
                </View>
                <View className={phoneOverview ? 'min-w-0 gap-1' : undefined}>
                  <Button ref={csv} label="Import statements" variant="secondary" className={choiceButton}
                    describedBy={phoneOverview ? `${setupId}-transactions` : undefined}
                    accessibilityHint={phoneOverview && Platform.OS !== 'web' ? importDescription : undefined}
                    onPress={() => open('/import', csv.current, () => fallback(csv))} />
                  {phoneOverview ? <Text nativeID={`${setupId}-transactions`} className={choiceDescription}>{importDescription}</Text> : null}
                </View>
              </View>
            } />
          </View>
        </View>
        {illustrated ? <WelcomeIllustration /> : null}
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
