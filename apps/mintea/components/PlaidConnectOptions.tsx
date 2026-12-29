import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigation, useRouter } from 'expo-router';
import { Platform, Pressable, Text, View } from 'react-native';
import { normalizePlaidPhoneNumber } from '@mintea/core';

import { BankAvailability } from './BankAvailability';
import { LinkAccountButton } from './PlaidLink';
import type { BankLinkAlternatives } from './PlaidLinkFailure';
import { Button, Field } from './ui';
import { plaidExchangeReviewBusy, usePlaidConnectionFeedback, usePlaidExchangeReview } from '../lib/usePlaidConnect';
import { bankConnectionIntent, bankConnectionsHref } from '../lib/bankConnectionNavigation';
import { useRouteModal } from '../lib/routeModal';

const bankAlternatives: BankLinkAlternatives = { manualHref: '/account/new', importCsv: true };
const firstBankAlternatives: BankLinkAlternatives = {
  manualHref: { pathname: '/account/new', params: { recordActivity: '1' } }, importCsv: true, firstAccount: true,
};
const newConnectionLimit = 'Starting a new login may count toward a household connection limit, even if setup is interrupted.';
const newConnectionDetails = `One bank login can cover several accounts. ${newConnectionLimit}`;

/**
 * New Link sessions normally let Plaid reuse the returning-user profile it
 * recognizes on the device. This gives households an explicit path to verify
 * another Plaid profile and label every account imported from that connection.
 */
export function PlaidConnectOptions({
  primaryLabel = 'Connect an account',
  primaryVariant = 'primary',
  hasManualActions = false,
  statementHelp = true,
  firstSetup,
}: {
  primaryLabel?: string;
  primaryVariant?: 'primary' | 'secondary';
  /** The Accounts card already shows manual entry and CSV next to this control. */
  hasManualActions?: boolean;
  statementHelp?: boolean;
  firstSetup?: { actions: ReactNode; fitContent: boolean; bankStatus?: ReactNode; alternateProfileScope: object | undefined };
}) {
  const navigation = useNavigation();
  const [profileDraft, setProfileDraft] = useState<{ scope: object | undefined; phoneNumber: string } | null>(null);
  const { review, enrollmentPaused, unavailableReview, checkAvailability, isCurrentSession, store: exchange } = usePlaidExchangeReview();
  const pausedFirstReview = firstSetup && (enrollmentPaused || unavailableReview) && review && !plaidExchangeReviewBusy(review);
  const canContinuePausedReview = pausedFirstReview && exchange
    ? () => isCurrentSession() && exchange.read() === review &&
      (unavailableReview ? exchange.readUnavailableReview() === unavailableReview : exchange.isEnrollmentPaused())
    : undefined;
  const alternatives = firstSetup ? { ...firstBankAlternatives, canContinuePausedReview }
    : hasManualActions ? undefined : bankAlternatives;
  const scope = firstSetup?.alternateProfileScope;
  const canKeepDraft = !enrollmentPaused && !review && (!firstSetup || scope !== undefined);
  const showCheck = !pausedFirstReview && (!review || Boolean(review.differentBank)) && firstSetup?.bankStatus === undefined;
  const draft = canKeepDraft && profileDraft?.scope === scope ? profileDraft : null;
  const hasDraft = draft !== null;
  const phoneNumber = draft?.phoneNumber ?? '';
  const differentAccountButton = useRef<View>(null);
  const profileArea = useRef<View>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!hasDraft && returnFocus.current) {
      returnFocus.current = false;
      (differentAccountButton.current ?? profileArea.current)?.focus();
    }
  }, [hasDraft]);
  useLayoutEffect(() => {
    if (!profileDraft || hasDraft) return;
    returnFocus.current = false;
    setProfileDraft(null);
  }, [hasDraft, profileDraft]);
  useLayoutEffect(() => {
    const clearDraft = () => { returnFocus.current = false; setProfileDraft(null); };
    const unsubscribe = navigation.addListener('blur', clearDraft);
    // Hidden account access and lock scenes disconnect layout effects.
    return () => { unsubscribe(); clearDraft(); };
  }, [navigation]);

  const normalizedPhoneNumber = normalizePlaidPhoneNumber(phoneNumber);
  const phoneError =
    phoneNumber.trim() && !normalizedPhoneNumber
      ? 'Enter a valid phone number. Include + and the country code outside the US or Canada.'
      : undefined;

  const closeDifferentAccount = () => setProfileDraft(null);
  const recentActivity = 'The initial Plaid request covers up to 90 days of activity.';
  const connectionDescription = firstSetup
    ? `Approve read-only access to balances and transactions through Plaid and your bank. You don’t need a separate Plaid account. ${recentActivity} ${newConnectionLimit}`
    : `${newConnectionDetails} ${recentActivity}`;

  function renderSetup(available: boolean, availabilityControl: ReactNode, canStartSetup: () => boolean) {
    const canChooseProfile = available && canKeepDraft && firstSetup?.bankStatus === undefined;
    return <>
      <LinkAccountButton label={primaryLabel} variant={primaryVariant} alternatives={alternatives}
        beforeLink={firstSetup?.actions} bankStatus={firstSetup?.bankStatus} fitContent={firstSetup?.fitContent}
        disabled={!available} canStartSetup={canStartSetup} description={available ? connectionDescription : undefined}
        statementHelp={statementHelp && !hasDraft} hasStatementImport={hasManualActions} />
      {availabilityControl}

      {draft ? (
        <View className="rounded-2xl border border-ink-200 dark:border-ink-800 bg-ink-50 dark:bg-ink-950 p-4 gap-3">
          <View>
            <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
              Different Plaid account
            </Text>
            <Text className="mt-1 text-sm text-ink-500 dark:text-ink-400 web:[overflow-wrap:anywhere]">
              Enter the phone number associated with the other Plaid profile.
              Mintea saves it on this connection so each imported account shows
              which Plaid profile it uses.
            </Text>
          </View>

          <Field
            label="Plaid phone number"
            value={phoneNumber}
            autoFocus={Platform.OS === 'web'}
            onChangeText={(value) => setProfileDraft((current) => current && current.scope === draft.scope
              ? { ...current, phoneNumber: value } : current)}
            autoComplete="tel"
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            placeholder="(415) 555-0010"
            error={phoneError}
          />

          <LinkAccountButton
            label="Continue with this number"
            phoneNumber={normalizedPhoneNumber ?? undefined}
            disabled={!canChooseProfile || !normalizedPhoneNumber}
            canStartSetup={canStartSetup}
            onLinked={closeDifferentAccount}
            alternatives={alternatives}
            description={newConnectionLimit}
            statementHelp={statementHelp} hasStatementImport={hasManualActions || Boolean(firstSetup?.actions)}
          />

          <Pressable
            onPress={() => { returnFocus.current = Platform.OS === 'web'; closeDifferentAccount(); }}
            accessibilityRole="button"
            className="min-h-11 justify-center self-center rounded-lg px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300"
          >
            <Text className="text-sm font-semibold text-ink-500 dark:text-ink-400">
              Cancel
            </Text>
          </Pressable>
        </View>
      ) : canChooseProfile ? (
        <Pressable
          ref={differentAccountButton}
          onPress={() => { if (canStartSetup()) setProfileDraft({ scope, phoneNumber: '' }); }}
          accessibilityRole="button"
          aria-expanded={false}
          accessibilityState={{ expanded: false }}
          className={`min-h-11 justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${firstSetup ? 'max-w-full self-start px-2' : 'self-center px-3'}`}
        >
          <Text className={`text-sm font-semibold text-mint-600 dark:text-mint-400 web:[overflow-wrap:anywhere] ${firstSetup ? '' : 'text-center'}`}>
            {firstSetup ? 'Use a different Plaid profile' : 'Connect to a different Plaid account'}
          </Text>
        </Pressable>
      ) : null}
    </>;
  }

  return (
    <View ref={profileArea} tabIndex={Platform.OS === 'web' ? -1 : undefined}
      className={firstSetup ? 'min-w-0 gap-1' : 'min-w-0 gap-3'}>
      <BankAvailability check={checkAvailability} scope={review ?? undefined} enrollment={exchange}
        showCheck={showCheck} renderSetup={renderSetup} />
    </View>
  );
}

/** Mount near the top of Accounts and Dashboard so initial-sync feedback stays visible. */
export function PlaidConnectionFeedback() {
  const router = useRouter();
  const open = useRouteModal();
  const dismissButton = useRef<View>(null);
  const { feedback, isPending, dismiss, retry } = usePlaidConnectionFeedback();
  if (!feedback) return null;
  const { notice, linked, initialImport } = feedback;
  return (
    <View className="mb-3 gap-3 rounded-2xl border border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950/60">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text className="font-semibold text-ink-900 dark:text-ink-50">
          {initialImport ? 'Bank connection saved'
            : linked && notice.kind !== 'unsupported' && notice.kind !== 'setup' ? 'Bank connected' : 'Bank connection'}
        </Text>
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">{notice.message}</Text>
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {notice.kind === 'coverage' ? <>
          <Button label="Open Mintea Help" variant="secondary" onPress={() => router.push('/help')} />
          <Button label="Import a statement" variant="secondary"
            onPress={(event) => open('/import', event.currentTarget, () => dismissButton.current)} />
        </> : null}
        {notice.action === 'refresh' ? (
          <Button label="Retry sync" onPress={retry} loading={isPending} variant="secondary" />
        ) : notice.action === 'connections' ? (
          <Button label="Review connections" onPress={() => { bankConnectionIntent.clear(); router.navigate(bankConnectionsHref); }} variant="secondary" />
        ) : null}
        <Button ref={dismissButton} label="Dismiss" onPress={dismiss} variant="ghost" />
      </View>
    </View>
  );
}
