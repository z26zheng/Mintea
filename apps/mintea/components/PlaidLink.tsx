import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigation } from 'expo-router';
import { AppState, Text, View } from 'react-native';
import PlaidSdk from 'react-native-plaid-link-sdk';

import { usePlaidConnect } from '../lib/usePlaidConnect';
import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import { createNativePlaidLauncher, PLAID_RESTART_REQUIRED } from '../lib/nativePlaidLink';
import { PlaidConnectionSaving, PlaidLinkFailure, PlaidStatementHelp, type BankLinkAlternatives } from './PlaidLinkFailure';
import { Button } from './ui';

const plaid = createNativePlaidLauncher(PlaidSdk, AppState);

/**
 * Native implementation — iOS and Android. Metro loads `PlaidLink.web.tsx`
 * instead when bundling for web, so the native SDK never reaches that bundle.
 *
 * Note: the Plaid SDK ships native code, so this needs a development build
 * (`npx expo run:ios`). It won't work in Expo Go.
 */
export function LinkAccountButton({
  label = 'Connect an account',
  itemId,
  phoneNumber,
  variant = 'primary',
  disabled = false,
  canStartSetup,
  onLinked,
  onImportStatement,
  alternatives,
  beforeLink,
  bankStatus,
  description,
  fitContent = false,
  statementHelp = false,
  hasStatementImport = false,
}: {
  label?: string;
  /** Provide to re-authenticate an existing connection (Plaid update mode). */
  itemId?: string;
  /** Provide to verify a different Plaid returning-user profile. */
  phoneNumber?: string;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  /** Recheck the current eligibility proof right before a new Link launch. */
  canStartSetup?: () => boolean;
  onLinked?: () => void;
  onImportStatement?: (opener: unknown) => void;
  alternatives?: BankLinkAlternatives;
  beforeLink?: ReactNode;
  /** Replaces the bank controls while first-account availability is checked. Null suppresses the bank controls without an extra notice. */
  bankStatus?: ReactNode;
  description?: string;
  fitContent?: boolean;
  statementHelp?: boolean;
  hasStatementImport?: boolean;
}) {
  const { client, session, isCurrentSession } = useAuth();
  const navigation = useNavigation();
  const lock = useDeviceLock();
  const access = useAccountAccess();
  const monitor = access?.monitor;
  const accessRevision = access?.revision;
  useEffect(() => plaid.resume(), [access, lock]);
  const { error, localError, reviewConnections, exchangePending, enrollmentPaused, statementRecovery, differentBank, canLinkNewBank, notice, isBusy, begin, complete, reset, failToOpen, readActiveToken } = usePlaidConnect(access);
  const paused = !itemId && enrollmentPaused;
  const phase = useSyncExternalStore(plaid.subscribe, plaid.getSnapshot, plaid.getSnapshot);
  const [showRecovery, setShowRecovery] = useState(false);

  function start() {
    const userId = session?.user.id;
    if (disabled || isBusy || !userId || !monitor || !lock ||
        (!itemId && (!canStartSetup?.() || !canLinkNewBank()))) return;
    setShowRecovery(true);
    if (phase !== 'idle') return;
    const options = { itemId, phoneNumber };
    const { getSnapshot: getLock } = lock;
    let signedOut = false;
    const { data: { subscription } } = client.auth.onAuthStateChange((event, next) => {
      if (event === 'SIGNED_OUT' || next?.user.id !== userId) signedOut = true;
    });
    async function authorize(signal?: AbortSignal) {
      if (signedOut) throw new Error('Your sign-in changed. Start a new bank connection.');
      const token = await readActiveToken(true, undefined, signal);
      if (signedOut) throw new Error('Your sign-in changed. Start a new bank connection.');
      return token;
    }
    const presentation = () => {
      const current = monitor.getSnapshot();
      if (signedOut || !navigation.isFocused() || current.revision !== accessRevision) return 'cancel';
      if (current.status !== 'ready' || deviceLockCoversSession(getLock(), userId)) return 'wait';
      return 'ready';
    };
    const started = plaid.start({
      requestToken: () => begin(options, authorize),
      presentation: async () => {
        const state = presentation();
        if (state !== 'ready') return state;
        await readActiveToken(false);
        return presentation();
      },
      complete: async (publicToken) => {
        if (signedOut) {
          reset();
          return;
        }
        const result = await complete(publicToken, options, authorize);
        if (result && !signedOut) onLinked?.();
      },
      reset,
      fail: (message, recovery) => {
        if (!isCurrentSession() || presentation() === 'cancel') reset();
        else failToOpen(message, recovery);
      },
      settled: () => { subscription.unsubscribe(); setShowRecovery(false); },
    });
    if (!started) subscription.unsubscribe();
  }

  const failure = !isBusy && phase === 'idle' ? (itemId ? localError : error) : null;
  const message = phase === 'restart' ? PLAID_RESTART_REQUIRED : failure;
  const needsConnectionReview = !itemId && Boolean(message && reviewConnections);
  const savingConnection = !itemId && exchangePending;
  const reconnectImport = itemId && failure && statementRecovery && !disabled && !exchangePending && !reviewConnections
    ? onImportStatement : undefined;
  const preferImport = Boolean(failure && (paused || statementRecovery === 'import-first') && !savingConnection &&
    !needsConnectionReview && (!itemId || reconnectImport));
  const showSetupActions = Boolean(beforeLink) && !savingConnection &&
    (bankStatus !== undefined || (!needsConnectionReview && !preferImport));
  const showStatementHelp = statementHelp && !itemId && !reviewConnections && !preferImport && !isBusy && !exchangePending && phase === 'idle';
  const connectionDescription = !message && !savingConnection ? description : undefined;
  const buttonLabel = !itemId && differentBank ? 'Connect a different bank' : label;
  const failurePanel = message && (!itemId || reconnectImport) ? <PlaidLinkFailure message={message} alternatives={savingConnection ? undefined : alternatives}
    reviewConnections={reviewConnections} differentBank={differentBank} showAlternativeActions={!showSetupActions}
    preferImport={preferImport} enrollmentPaused={paused} hasStatementImport={hasStatementImport} onImportStatement={reconnectImport} /> : null;
  const bankSection = beforeLink ? 'min-w-0 gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800' : undefined;
  const cancelAction = showRecovery && (phase === 'preparing' || phase === 'open') ? (
    <Button label="Cancel bank connection attempt" variant="ghost" onPress={() => { setShowRecovery(false); plaid.cancel(); }} />
  ) : null;
  const link = bankStatus === null && !savingConnection && !cancelAction ? null : bankStatus !== undefined ? (
    <View className={bankSection}>
      {savingConnection ? <PlaidConnectionSaving /> : null}
      {bankStatus}
      {cancelAction}
    </View>
  ) : (
    <View className={bankSection}>
      {preferImport ? failurePanel : null}
      {connectionDescription ? <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        {connectionDescription}
      </Text> : null}
      {!paused && (!needsConnectionReview || differentBank) ? <Button
        label={buttonLabel}
        accessibilityLabel={connectionDescription ? `${buttonLabel}. ${connectionDescription}` : undefined}
        variant={preferImport ? 'secondary' : reconnectImport ? 'primary' : variant}
        loading={isBusy}
        disabled={disabled || (!itemId && !canStartSetup) || phase === 'restart' || savingConnection}
        className={fitContent ? 'self-start' : undefined}
        onPress={start}
      /> : null}
      {cancelAction}
      {message && itemId && !failurePanel ? <Text accessibilityLiveRegion="polite" className="mt-2 text-sm text-negative">{message}</Text> : null}
      {!preferImport ? failurePanel : null}
      {savingConnection ? <PlaidConnectionSaving /> : null}
      {showStatementHelp ? <PlaidStatementHelp afterFailure={Boolean(failure)}
        hasStatementImport={hasStatementImport || showSetupActions || Boolean(failure && alternatives?.importCsv)} /> : null}
      {itemId && notice ? (
        <Text accessibilityLiveRegion="polite" className="mt-2 text-sm text-ink-700 dark:text-ink-200">{notice.message}</Text>
      ) : null}
    </View>
  );
  return beforeLink ? <View className="gap-3">{showSetupActions ? beforeLink : null}{link}</View> : link;
}
