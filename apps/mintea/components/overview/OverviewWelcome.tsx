import { useRef, type RefObject } from 'react';
import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { useRouteModal } from '../../lib/routeModal';
import { Button, Card, Screen } from '../ui';
import { PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { MinteaMark } from '../BrandMark';
import { FirstBankAction } from './FirstBankAction';

export function OverviewWelcome({ householdId, overviewAction }: { householdId: string; overviewAction: RefObject<View | null> }) {
  const router = useRouter();
  const open = useRouteModal();
  const manual = useRef<View>(null);
  return (
    <Screen scroll>
      <View className="gap-4 px-4 pt-5 sm:gap-5 sm:px-8 sm:pt-10">
        <PlaidConnectionFeedback />
        <View className="gap-3">
          <View accessible={false} aria-hidden importantForAccessibility="no-hide-descendants"><MinteaMark size={38} /></View>
          <Text accessibilityRole="header" className="text-3xl font-semibold tracking-[-1.2px] text-ink-900 dark:text-ink-50 sm:text-[40px] sm:leading-[46px]">
            Start with one account
          </Text>
          <Text className="max-w-lg text-base leading-6 text-ink-600 dark:text-ink-300">
            Enter a balance to see it in Overview. You can record or import transactions after adding the account.
          </Text>
        </View>
        <Card className="gap-4 p-4 sm:p-5">
          <Button ref={manual} label="Add manual account"
            onPress={() => open('/account/new', manual.current, () => manual.current ?? overviewAction.current)} />
          <FirstBankAction householdId={householdId} />
        </Card>
        <View className="gap-2 self-start">
          <Button label="Open Budget" variant="ghost" className="self-start"
            onPress={() => router.navigate({ pathname: '/(tabs)/budget', params: { fromOverview: '1' } })} />
          <Text className="max-w-md px-2 text-sm leading-5 text-ink-600 dark:text-ink-300">
            You can set spending limits before adding an account.
          </Text>
        </View>
      </View>
    </Screen>
  );
}
