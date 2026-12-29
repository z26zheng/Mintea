import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useRouter, type Href } from 'expo-router';

import { bankConnectionIntent, bankConnectionsHref, simplefinImportHref } from '../lib/bankConnectionNavigation';
import { clearPlaidWebAttempt } from '../lib/plaidWebReturn';
import { takeInitialPlaidWebReturn } from '../lib/plaidWebStartup';
import { usePlaidExchangeReview } from '../lib/usePlaidConnect';
import { useWebPlaidFlow } from '../lib/useWebPlaidFlow';
import { BankCoverageRequest, SimplefinBankOption } from './PlaidLinkFailure';
import { Button, Card, Screen } from './ui';

const noSubscription = () => () => {};
const noRevision = () => 0;
type ReturnCheck = {
  store: NonNullable<ReturnType<typeof usePlaidExchangeReview>['store']>;
  attemptRevision: number;
  reviewRevision: number;
  status: 'clear' | 'unavailable';
};

export function PlaidBankReturn() {
  const router = useRouter();
  const focused = useIsFocused();
  const { start, phase, error, localError, reviewConnections, exchangePending, connectionSaved, recommendStatementImport, cancel, activeHere,
    loadingHousehold, householdId, attemptRevision, getStartRevision } = useWebPlaidFlow();
  const { store, checkStatus, isCurrentSession } = usePlaidExchangeReview();
  const reviewRevision = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getRevision ?? noRevision, noRevision);
  const consumed = useRef(false);
  const [checked, setChecked] = useState(false);
  const [returnCheck, setReturnCheck] = useState<ReturnCheck | null>(null);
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
  const needsCheck = focused && checked && Boolean(householdId) && !loadingHousehold && phase === 'idle' &&
    !exchangePending && !reviewConnections && !connectionSaved;
  const status = returnCheck && returnCheck.store === store && returnCheck.attemptRevision === attemptRevision &&
    returnCheck.reviewRevision === reviewRevision ? returnCheck.status : undefined;
  useEffect(() => {
    if (!needsCheck || status || !store || store.read() || !isCurrentSession()) return;
    let active = true;
    const current = () => active && isCurrentSession() && getStartRevision() === attemptRevision && store.getRevision() === reviewRevision;
    const unavailable = () => {
      if (current()) setReturnCheck({ store, attemptRevision, reviewRevision, status: 'unavailable' });
    };
    void checkStatus().then((outcome) => {
      if (!current()) return;
      if (outcome === 'none') setReturnCheck({ store, attemptRevision, reviewRevision, status: 'clear' });
      else if (outcome === 'legacy') unavailable();
      else store.observe(null, outcome);
    }, unavailable);
    return () => { active = false; };
  }, [needsCheck, status, store, checkStatus, isCurrentSession, getStartRevision, attemptRevision, reviewRevision]);

  const checkingReturn = !checked || (needsCheck && Boolean(store) && !status);
  const requiresReview = reviewConnections || (needsCheck && (!store || status === 'unavailable'));
  const canImport = needsCheck && status === 'clear' && Boolean(store);
  const preferImport = canImport && recommendStatementImport;
  const reviewAction = <Button label="Review bank connections" variant={preferImport ? 'secondary' : 'primary'}
    disabled={finishing || checkingReturn} onPress={connections} />;
  function openRecovery(href: Href) {
    if (canImport && isCurrentSession() && getStartRevision() === attemptRevision && store?.getRevision() === reviewRevision) {
      router.replace(href);
    }
  }
  const message = finishing ? 'Checking the result with your bank…'
    : resuming ? 'Continue in Plaid to finish connecting your bank.'
    : checkingReturn ? 'Checking your bank connection…'
    : connectionSaved ? 'Bank connection saved. Review its accounts and sync status.'
    : (reviewConnections ? null : localError) ?? error ?? (requiresReview ? 'Could not confirm whether this bank connection was saved.'
      : 'This bank connection link is no longer active.');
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
          ) : preferImport ? null : reviewAction}
          {requiresReview && phase === 'idle' ? (
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              Check for a saved connection before adding or importing the same account.
            </Text>
          ) : null}
          {canImport ? (
            <>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                {preferImport ? 'File imports are free. Choose the matching existing account and review the transactions before importing.'
                  : 'Check for a saved connection first. If you import a statement, choose the matching existing account and review the transactions.'}
              </Text>
              <Button label="Import statements" variant={preferImport ? 'primary' : 'secondary'} onPress={() => openRecovery('/import')} />
              <Button label="Record activity" variant={preferImport ? 'secondary' : 'ghost'} onPress={() => openRecovery('/transaction/new')} />
              {preferImport ? <>
                <SimplefinBankOption onPress={() => openRecovery(simplefinImportHref)} />
                {reviewAction}
                <BankCoverageRequest />
              </> : null}
            </>
          ) : null}
        </Card>
      </View>
    </Screen>
  );
}
