import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { useWebPlaidFlow } from '../lib/useWebPlaidFlow';
import { PlaidLinkFailure, type BankLinkAlternatives } from './PlaidLinkFailure';
import { Button } from './ui';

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
  const { error, reviewConnections, notice, isBusy, activeHere, phase, start, cancel } = useWebPlaidFlow();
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
        onPress={() => { if (!disabled) start({ itemId, phoneNumber, onLinked }); }}
      />
      {activeHere && (phase === 'preparing' || phase === 'open') ? (
        <Button label="Cancel bank connection attempt" variant="ghost" onPress={cancel} />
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
