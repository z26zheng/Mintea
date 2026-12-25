import { useRef } from 'react';
import { useRouter, type Href } from 'expo-router';
import { Text, View } from 'react-native';

import { bankConnectionIntent, bankConnectionsHref } from '../lib/bankConnectionNavigation';
import { useRouteModal } from '../lib/routeModal';
import { Button } from './ui';

export type BankLinkAlternatives = { manualHref: Href; importCsv?: boolean };

export function PlaidLinkFailure({ message, alternatives, reviewConnections, showAlternativeActions = true }: {
  message: string; alternatives?: BankLinkAlternatives; reviewConnections?: boolean; showAlternativeActions?: boolean;
}) {
  const open = useRouteModal();
  const router = useRouter();
  const heading = useRef<Text>(null);
  return (
    <View className="mt-2 min-w-0 gap-3 rounded-2xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950/60 sm:p-4">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={3} className="font-semibold text-ink-950 dark:text-ink-50">
          Bank connection needs attention
        </Text>
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">{message}</Text>
      </View>
      {reviewConnections ? (
        <Button label="Review bank connections" variant="secondary" onPress={() => {
          bankConnectionIntent.clear();
          router.navigate(bankConnectionsHref);
        }} />
      ) : null}
      {reviewConnections || alternatives ? (
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          {reviewConnections ? 'Check for a saved connection before adding or importing the same account.'
            : 'You can continue without a bank connection.'}
        </Text>
      ) : null}
      {alternatives && showAlternativeActions ? (
        <View className="flex-row flex-wrap gap-2">
          <Button label="Add manual account" variant={reviewConnections ? 'ghost' : 'secondary'}
            onPress={(event) => open(alternatives.manualHref, event.currentTarget, () => heading.current)} />
          {alternatives.importCsv ? (
            <Button label="Import statements" variant="ghost" onPress={(event) => open('/import', event.currentTarget, () => heading.current)} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
