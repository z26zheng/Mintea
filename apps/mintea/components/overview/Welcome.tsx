import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { Button, Card, Screen } from '../ui';
import { PlaidConnectionFeedback } from '../PlaidConnectOptions';
import { MinteaMark } from '../BrandMark';
import { FirstBankAction } from './FirstBankAction';

export function Welcome({ householdId }: { householdId: string }) {
  const router = useRouter();
  return (
    <Screen scroll maxWidth="5xl">
      <View className="px-4 pb-8 pt-8 sm:px-8 sm:pt-16">
        <PlaidConnectionFeedback />
        <MinteaMark size={50} />
        <Text accessibilityRole="header" className="mt-6 max-w-2xl text-[34px] font-semibold leading-[39px] tracking-[-1.2px] text-ink-900 dark:text-ink-50 sm:text-[46px] sm:leading-[52px]">
          Add your first account
        </Text>
        <Text className="mt-3 max-w-xl text-base leading-6 text-ink-600 dark:text-ink-400">
          Enter a balance for cash, checking or a card. You can record transactions or import a CSV after adding the account.
        </Text>
        <Card className="mt-6 max-w-xl gap-3 p-4 sm:p-5">
          <Button label="Add manual account" onPress={() => router.push('/account/new')} />
          <Button label="Add real estate" variant="ghost" onPress={() => router.push('/account/new-property')} />
          <FirstBankAction householdId={householdId} />
        </Card>
        <View className="mt-4 gap-2 self-start">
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
