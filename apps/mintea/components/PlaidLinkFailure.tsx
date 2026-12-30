import { useRef, useState, type Ref } from 'react';
import Constants from 'expo-constants';
import { useRouter, type Href } from 'expo-router';
import { Linking, Platform, Text, View, type GestureResponderEvent } from 'react-native';

import { bankConnectionIntent, bankConnectionsHref, simplefinAccessLabel, simplefinImportHref } from '../lib/bankConnectionNavigation';
import { getPublicSupportContact, publicProviderNotice } from '../lib/publicResources';
import { useRouteModal } from '../lib/routeModal';
import { allowsSimplefinActivity } from '../lib/simplefin';
import { Button } from './ui';

export type BankLinkAlternatives = {
  manualHref: Href;
  importCsv?: boolean;
  firstAccount?: boolean;
  canContinuePausedReview?: () => boolean;
};

const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
export const statementAccountGuidance = 'Choose the existing account that matches the statement and review the transactions. Add a manual account only if it’s missing.';

const bankCoverageSubject = encodeURIComponent('Mintea bank coverage request');
const bankCoverageTemplate = encodeURIComponent(['Public institution name: ', 'Country or market: ', 'Account type: '].join('\r\n'));

export function BankCoverageRequest() {
  const [mailUnavailable, setMailUnavailable] = useState(false);
  const contact = getPublicSupportContact();
  if (!contact) return null;
  const { email, href } = contact;

  async function openDraft() {
    setMailUnavailable(false);
    try {
      await Linking.openURL(`${href}?subject=${bankCoverageSubject}&body=${bankCoverageTemplate}`);
    } catch {
      setMailUnavailable(true);
    }
  }

  return (
    <View className="gap-1">
      <Text className={detail}>To suggest a bank, include only its public name, country or market, and account type. Leave out account numbers, statements, passwords and verification codes.</Text>
      <Text className={detail}>{publicProviderNotice}</Text>
      <Button label="Prepare bank coverage email" variant="ghost" className="self-start"
        accessibilityHint="Opens a draft in your email app for you to review and send." onPress={() => { void openDraft(); }} />
      {mailUnavailable ? <Text className={detail} accessibilityRole="alert">Couldn’t open your email app. Copy the address below to start a draft yourself.</Text> : null}
      <Text selectable className={`${detail} web:[overflow-wrap:anywhere]`}>{email}</Text>
    </View>
  );
}

export function SimplefinBankOption({ onPress, allowManagement = false, disabled, ref }: {
  onPress: (event: GestureResponderEvent) => void;
  allowManagement?: boolean;
  disabled?: boolean;
  ref?: Ref<View>;
}) {
  const allowsActivity = allowsSimplefinActivity(Platform.OS, Constants.expoConfig?.extra?.nativeSimplefin);
  if (!allowsActivity && !allowManagement) return null;
  const guidance = 'New SimpleFIN setup is paused. You can review or forget saved access.';
  return (
    <View className="gap-1">
      <Text className={detail}>{guidance}</Text>
      <Button ref={ref} label={simplefinAccessLabel} accessibilityHint={guidance}
        variant="ghost" disabled={disabled} onPress={onPress} />
    </View>
  );
}

export function PlaidConnectionSaving() {
  return <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Saving your bank connection…</Text>;
}

export function PlaidStatementHelp({ hasStatementImport = false, afterFailure = false }: {
  hasStatementImport?: boolean; afterFailure?: boolean;
} = {}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<View>(null);
  const open = useRouteModal();
  return (
    <View className="min-w-0 gap-2">
      <Button ref={trigger} label={afterFailure ? 'Other ways to add activity' : 'Can’t find your bank?'} variant="ghost" className="self-start px-2"
        expanded={expanded} onPress={() => setExpanded(!expanded)} />
      {expanded ? (
        <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
          <Text className={detail}>{hasStatementImport
            ? 'Use Import statements to review a CSV, OFX, QFX, QBO or CAMT.053 file from your bank for free.'
            : 'Download a CSV, OFX, QFX, QBO or CAMT.053 statement from your bank and import it for free.'}</Text>
          <Text className={detail}>{statementAccountGuidance}</Text>
          {hasStatementImport ? null : <Button label="Import a statement" variant="secondary"
            onPress={(event) => open('/import', event.currentTarget, () => trigger.current)} />}
          <SimplefinBankOption allowManagement
            onPress={(event) => open(simplefinImportHref, event.currentTarget, () => trigger.current)} />
          <BankCoverageRequest />
        </View>
      ) : null}
    </View>
  );
}

export function PlaidLinkFailure({ message, alternatives, reviewConnections, differentBank, showAlternativeActions = true, preferImport, enrollmentPaused, hasStatementImport,
  onImportStatement }: {
  message: string; alternatives?: BankLinkAlternatives; reviewConnections?: boolean; differentBank?: boolean;
  showAlternativeActions?: boolean; preferImport?: boolean; enrollmentPaused?: boolean; hasStatementImport?: boolean;
  onImportStatement?: (opener: unknown) => void;
}) {
  const open = useRouteModal();
  const router = useRouter();
  const heading = useRef<Text>(null);
  const canContinuePausedReview = enrollmentPaused && reviewConnections ? alternatives?.canContinuePausedReview : undefined;
  const canContinue = () => !reviewConnections || canContinuePausedReview?.() === true;
  const importAction = preferImport || alternatives?.importCsv || onImportStatement ? (
    <View className="gap-2">
      <Text className={detail}>File imports are free. {alternatives?.firstAccount
        ? 'Choose a statement first, then add an account and review the transactions. Or start with just a balance.'
        : statementAccountGuidance}</Text>
      {hasStatementImport ? null : <Button label="Import statements" variant={preferImport ? 'primary' : onImportStatement ? 'secondary' : 'ghost'}
        onPress={(event) => {
          if (!canContinue()) return;
          if (onImportStatement) onImportStatement(event.currentTarget);
          else open('/import', event.currentTarget, () => heading.current);
        }} />}
    </View>
  ) : null;
  return (
    <View className="mt-2 min-w-0 gap-3 rounded-2xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950/60 sm:p-4">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={3} className="font-semibold text-ink-950 dark:text-ink-50">
          {enrollmentPaused && !reviewConnections ? 'Continue without a bank connection' : 'Bank connection needs attention'}
        </Text>
        <Text className={detail}>{message}</Text>
      </View>
      {reviewConnections ? (
        <Button label="Review bank connections" variant="secondary" onPress={() => {
          bankConnectionIntent.clear();
          router.navigate(bankConnectionsHref);
        }} />
      ) : null}
      {reviewConnections || (alternatives && !enrollmentPaused) ? (
        <Text className={detail}>
          {differentBank ? 'The earlier bank may still finish connecting. Use this attempt only for a different institution.'
            : reviewConnections ? 'Check for a saved connection before adding or importing the same account.'
            : 'You can continue without a bank connection.'}
          {canContinuePausedReview ? ' For other accounts, you can continue here.' : null}
        </Text>
      ) : null}
      {showAlternativeActions && (!reviewConnections || canContinuePausedReview) ? (
        <>
          {preferImport ? importAction : null}
          {alternatives ? <Button label="Add manual account" variant={reviewConnections ? 'ghost' : 'secondary'}
            onPress={(event) => { if (canContinue()) open(alternatives.manualHref, event.currentTarget, () => heading.current); }} /> : null}
          {preferImport && !alternatives && !(enrollmentPaused && hasStatementImport) ? <Button label="Record activity" variant="secondary"
            onPress={(event) => open('/transaction/new', event.currentTarget, () => heading.current)} /> : null}
          {!preferImport ? importAction : null}
          {preferImport && !enrollmentPaused ? (
            <>
              <SimplefinBankOption allowManagement onPress={(event) => open(simplefinImportHref, event.currentTarget, () => heading.current)} />
              <BankCoverageRequest />
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
