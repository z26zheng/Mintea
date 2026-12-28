import { useId, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import { useWebPlaidFlow } from '../lib/useWebPlaidFlow';
import { PlaidConnectionSaving, PlaidLinkFailure, PlaidStatementHelp, type BankLinkAlternatives } from './PlaidLinkFailure';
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
  const descriptionId = useId();
  const { error, localError, reviewConnections, exchangePending, enrollmentPaused, statementRecovery, differentBank, notice, isBusy, activeHere, phase, start, cancel } = useWebPlaidFlow();
  const paused = !itemId && enrollmentPaused;
  const failure = !isBusy && phase === 'idle' ? (itemId ? localError : error) : null;
  const needsConnectionReview = !itemId && Boolean(failure && reviewConnections);
  const savingConnection = !itemId && exchangePending;
  const reconnectImport = itemId && failure && statementRecovery && !disabled && !exchangePending && !reviewConnections
    ? onImportStatement : undefined;
  const preferImport = Boolean(failure && (paused || statementRecovery === 'import-first') && !savingConnection &&
    !needsConnectionReview && (!itemId || reconnectImport));
  const showSetupActions = Boolean(beforeLink) && !savingConnection &&
    (bankStatus !== undefined || (!needsConnectionReview && !preferImport));
  const showStatementHelp = statementHelp && !itemId && !reviewConnections && !preferImport && !isBusy && !exchangePending && phase === 'idle';
  const connectionDescription = !failure && !savingConnection ? description : undefined;
  const failurePanel = failure && (!itemId || reconnectImport) ? <PlaidLinkFailure message={failure} alternatives={savingConnection ? undefined : alternatives}
    reviewConnections={reviewConnections} differentBank={differentBank} showAlternativeActions={!showSetupActions}
    preferImport={preferImport} enrollmentPaused={paused} hasStatementImport={hasStatementImport} onImportStatement={reconnectImport} /> : null;
  const bankSection = beforeLink ? 'min-w-0 gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800' : undefined;
  const cancelAction = activeHere && (phase === 'preparing' || phase === 'open') ? (
    <Button label="Cancel bank connection attempt" variant="ghost" onPress={cancel} />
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
      {connectionDescription ? <Text nativeID={descriptionId} aria-hidden className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        {connectionDescription}
      </Text> : null}
      {!paused && (!needsConnectionReview || differentBank) ? <Button
        label={!itemId && differentBank ? 'Connect a different bank' : label}
        describedBy={connectionDescription ? descriptionId : undefined}
        variant={preferImport ? 'secondary' : reconnectImport ? 'primary' : variant}
        loading={isBusy}
        disabled={disabled || (!itemId && !canStartSetup) || savingConnection}
        className={fitContent ? 'self-start' : undefined}
        onPress={() => { if (!disabled && (itemId || canStartSetup?.())) start({ itemId, phoneNumber, onLinked }); }}
      /> : null}
      {cancelAction}
      {failure && itemId && !failurePanel ? <Text accessibilityLiveRegion="polite" className="mt-2 text-sm text-negative">{failure}</Text> : null}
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
