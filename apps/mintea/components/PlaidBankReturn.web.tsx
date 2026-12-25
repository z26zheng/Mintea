import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';

import { bankConnectionIntent, bankConnectionsHref } from '../lib/bankConnectionNavigation';
import { clearPlaidWebAttempt } from '../lib/plaidWebReturn';
import { takeInitialPlaidWebReturn } from '../lib/plaidWebStartup';
import { useWebPlaidFlow } from '../lib/useWebPlaidFlow';
import { Button, Card, Screen } from './ui';

export function PlaidBankReturn() {
  const router = useRouter();
  const focused = useIsFocused();
  const { start, phase, error, reviewConnections, exchangePending, connectionSaved, cancel, activeHere, loadingHousehold, householdId } = useWebPlaidFlow();
  const consumed = useRef(false);
  const [checked, setChecked] = useState(false);
  function connections() {
    bankConnectionIntent.clear();
    router.replace(bankConnectionsHref);
  }

  useEffect(() => {
    if (!focused || consumed.current || loadingHousehold) return;
    consumed.current = true;
    const receivedRedirectUri = takeInitialPlaidWebReturn();
    if (receivedRedirectUri && householdId && phase === 'idle') {
      start({ receivedRedirectUri, onLinked: connections });
    } else if (phase === 'idle') {
      void clearPlaidWebAttempt();
    }
    setChecked(true);
  }, [focused, householdId, loadingHousehold, phase, start]);

  // A newly linked account can remount this screen during the final refresh.
  const finishing = phase === 'finishing' || exchangePending;
  const resuming = activeHere && (phase === 'preparing' || phase === 'open');
  const canImport = checked && Boolean(householdId) && !loadingHousehold && phase === 'idle' && !exchangePending && !reviewConnections && !connectionSaved;
  const message = finishing ? 'Checking the result with your bank…'
    : resuming ? 'Continue in Plaid to finish connecting your bank.'
    : !checked ? 'Checking your bank connection…'
    : connectionSaved ? 'Bank connection saved. Review its accounts and sync status.'
    : error ?? 'This bank connection link is no longer active.';
  return (
    <Screen scroll>
      <View className="mx-auto w-full max-w-lg px-4 py-12">
        <Card className="gap-4 p-6">
          <Text accessibilityRole="header" aria-level={1} className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
            Bank connection
          </Text>
          <Text accessibilityLiveRegion="polite" className="text-base leading-6 text-ink-600 dark:text-ink-300">
            {message}
          </Text>
          {resuming ? (
            <Button variant="secondary" label="Cancel bank connection attempt" onPress={cancel} />
          ) : (
            <Button label="Review bank connections" disabled={finishing} onPress={connections} />
          )}
          {reviewConnections && phase === 'idle' ? (
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              Check for a saved connection before adding or importing the same account.
            </Text>
          ) : null}
          {canImport ? (
            <>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Check for a saved connection first. If you import a statement, choose the matching existing account and review the transactions.
              </Text>
              <Button label="Import statements" variant="secondary" onPress={() => router.replace('/import')} />
            </>
          ) : null}
        </Card>
      </View>
    </Screen>
  );
}
