import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useNavigation } from 'expo-router';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { createWebPlaidLauncher } from '../lib/webPlaidLink';
import { usePlaidConnect } from '../lib/usePlaidConnect';
import { PlaidLinkFailure, type BankLinkAlternatives } from './PlaidLinkFailure';
import { Button } from './ui';

const plaid = createWebPlaidLauncher();

/**
 * Web implementation. Metro picks this over `PlaidLink.tsx` for the web
 * bundle, which keeps `react-native-plaid-link-sdk` (native-only) out of it.
 */
export function LinkAccountButton({
  label = 'Connect an account',
  itemId,
  phoneNumber,
  variant = 'primary',
  disabled = false,
  onLinked,
  alternatives,
  beforeLink,
  description,
  fitContent = false,
}: {
  label?: string;
  /** Provide to re-authenticate an existing connection (Plaid update mode). */
  itemId?: string;
  /** Provide to verify a different Plaid returning-user profile. */
  phoneNumber?: string;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  onLinked?: () => void;
  alternatives?: BankLinkAlternatives;
  beforeLink?: ReactNode;
  description?: string;
  fitContent?: boolean;
}) {
  const { client, session } = useAuth();
  const { error, reviewConnections, notice, isBusy, begin, complete, reset, failToOpen, readActiveToken } = usePlaidConnect();
  const phase = useSyncExternalStore(plaid.subscribe, plaid.getSnapshot, plaid.getSnapshot);
  const [showRecovery, setShowRecovery] = useState(false);
  const navigation = useNavigation();
  const access = useAccountAccess();
  const monitor = access?.monitor;
  const accessRevision = access?.revision;

  function start() {
    const userId = session?.user.id;
    if (disabled || isBusy || !userId || !monitor) return;
    setShowRecovery(true);
    if (phase !== 'idle') return;
    const options = { itemId, phoneNumber };
    let signedOut = false;
    let ownsLink = false;
    const { data: { subscription } } = client.auth.onAuthStateChange((event, next) => {
      if (event !== 'SIGNED_OUT' && next?.user.id === userId) return;
      signedOut = true;
      if (ownsLink) plaid.cancel();
    });
    async function authorize() {
      if (signedOut) throw new Error('Your sign-in changed. Start a new bank connection.');
      const token = await readActiveToken(true);
      if (signedOut) throw new Error('Your sign-in changed. Start a new bank connection.');
      return token;
    }
    const canPresent = () => {
      const current = monitor.getSnapshot();
      return !signedOut && navigation.isFocused() && current.revision === accessRevision && current.status === 'ready';
    };
    ownsLink = plaid.start({
      requestToken: () => begin(options, authorize),
      presentation: async () => {
        if (!canPresent()) return false;
        await authorize();
        return canPresent();
      },
      complete: async (publicToken) => {
        if (signedOut) return reset();
        const result = await complete(publicToken, options, authorize);
        if (result && !signedOut) onLinked?.();
      },
      reset,
      fail: failToOpen,
      settled: () => { ownsLink = false; subscription.unsubscribe(); setShowRecovery(false); },
    });
    if (!ownsLink) subscription.unsubscribe();
  }

  const failure = !isBusy && phase === 'idle' ? error : null;
  const showSetupActions = Boolean(beforeLink) && !(failure && reviewConnections);
  const link = (
    <View className={beforeLink ? 'gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800' : undefined}>
      <Button
        label={label}
        variant={variant}
        loading={isBusy}
        disabled={disabled}
        className={fitContent ? 'self-start' : undefined}
        onPress={start}
      />
      {showRecovery && (phase === 'preparing' || phase === 'open') ? (
        <Button label="Cancel bank connection attempt" variant="ghost" onPress={() => { setShowRecovery(false); plaid.cancel(); }} />
      ) : null}
      {failure && itemId ? <Text accessibilityLiveRegion="polite" className="mt-2 text-sm text-negative">{failure}</Text> : null}
      {failure && !itemId ? <PlaidLinkFailure message={failure} alternatives={alternatives} reviewConnections={reviewConnections}
        showAlternativeActions={!showSetupActions} /> : null}
      {!failure && description ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{description}</Text> : null}
      {itemId && notice ? (
        <Text accessibilityLiveRegion="polite" className="mt-2 text-sm text-ink-700 dark:text-ink-200">{notice.message}</Text>
      ) : null}
    </View>
  );
  return beforeLink ? <View className="gap-3">{showSetupActions ? beforeLink : null}{link}</View> : link;
}
