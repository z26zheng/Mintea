import { useRef, type ReactNode, type RefObject } from 'react';
import { useRouter } from 'expo-router';
import { Platform, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useRouteModal } from '../../lib/routeModal';
import { Button, Card, IconBadge, Screen } from '../ui';
import { PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { FirstBankAction } from './FirstBankAction';

export function Welcome({ householdId, page, nextFocus, children }: {
  householdId: string;
  page: 'Overview' | 'Accounts';
  nextFocus?: RefObject<unknown>;
  children?: ReactNode;
}) {
  const router = useRouter();
  const open = useRouteModal();
  const manual = useRef<View>(null);
  const property = useRef<View>(null);
  const fallback = (opener: RefObject<View | null>) => opener.current ?? nextFocus?.current ??
    (Platform.OS === 'web' ? document.getElementById('mintea-content') : null);

  return (
    <SafeAreaView edges={['left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <Screen scroll maxWidth="5xl">
        <View className="w-full max-w-2xl gap-4 self-center px-4 pt-5 sm:gap-5 sm:px-8 sm:pt-10">
          <Text accessibilityRole="header" aria-level={1}
            className="text-lg font-semibold text-ink-900 dark:text-ink-50">
            {page}
          </Text>
          <PlaidConnectionFeedback />
          {children}
          <View className="items-start gap-2">
            <IconBadge name="wallet-outline" size={42} />
            <Text accessibilityRole="header" aria-level={2}
              className="text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50 sm:text-4xl">
              Add your first account
            </Text>
            <Text className="max-w-xl text-base leading-6 text-ink-600 dark:text-ink-300">
              Start with a current balance for cash, a bank account, or a credit card. You can record or import transactions later.
            </Text>
          </View>
          <Card className="gap-4 p-4 sm:p-5">
            <Button ref={manual} label="Add manual account"
              onPress={() => open('/account/new', manual.current, () => fallback(manual))} />
            <FirstBankAction householdId={householdId} />
          </Card>
          <View className="gap-1">
            <View className="flex-row flex-wrap gap-x-2 gap-y-0.5">
              <Button ref={property} label="Add real estate" variant="ghost"
                onPress={() => open('/account/new-property', property.current, () => fallback(property))} />
              <Button label="Open Budget" variant="ghost"
                onPress={() => router.navigate({ pathname: '/(tabs)/budget', params: { fromOverview: '1' } })} />
            </View>
            <Text className="px-2 text-sm leading-5 text-ink-600 dark:text-ink-300">
              You can set spending limits before adding an account.
            </Text>
          </View>
        </View>
      </Screen>
    </SafeAreaView>
  );
}
