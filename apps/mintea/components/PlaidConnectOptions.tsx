import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'expo-router';
import { Platform, Pressable, Text, View } from 'react-native';
import { normalizePlaidPhoneNumber } from '@mintea/core';

import { LinkAccountButton } from './PlaidLink';
import type { BankLinkAlternatives } from './PlaidLinkFailure';
import { Button, Field } from './ui';
import { usePlaidConnectionFeedback, usePlaidExchangeReview } from '../lib/usePlaidConnect';
import { bankConnectionIntent, bankConnectionsHref } from '../lib/bankConnectionNavigation';

const bankAlternatives: BankLinkAlternatives = { manualHref: '/account/new', importCsv: true };
const firstBankAlternatives: BankLinkAlternatives = {
  manualHref: { pathname: '/account/new', params: { recordActivity: '1' } }, importCsv: true,
};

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
  firstSetup?: { actions: ReactNode; fitContent: boolean; bankStatus?: ReactNode };
}) {
  const alternatives = firstSetup ? firstBankAlternatives : hasManualActions ? undefined : bankAlternatives;
  const [showDifferentAccount, setShowDifferentAccount] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState('');
  const { review } = usePlaidExchangeReview();
  const needsReview = !!review && (!!firstSetup || review.phase !== 'exchanging');
  const canChooseProfile = !needsReview && firstSetup?.bankStatus === undefined;
  const differentAccountButton = useRef<View>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!showDifferentAccount && returnFocus.current) {
      returnFocus.current = false;
      differentAccountButton.current?.focus();
    }
  }, [showDifferentAccount]);
  useEffect(() => {
    if (canChooseProfile) return;
    returnFocus.current = false;
    setShowDifferentAccount(false);
    setPhoneNumber('');
  }, [canChooseProfile]);

  const normalizedPhoneNumber = normalizePlaidPhoneNumber(phoneNumber);
  const phoneError =
    phoneNumber.trim() && !normalizedPhoneNumber
      ? 'Enter a valid phone number. Include + and the country code outside the US or Canada.'
      : undefined;

  const closeDifferentAccount = () => {
    setShowDifferentAccount(false);
    setPhoneNumber('');
  };

  return (
    <View className={firstSetup ? 'min-w-0 gap-1' : 'min-w-0 gap-3'}>
      <LinkAccountButton label={primaryLabel} variant={primaryVariant} alternatives={alternatives}
        beforeLink={firstSetup?.actions} bankStatus={firstSetup?.bankStatus} fitContent={firstSetup?.fitContent}
        description={firstSetup ? 'Optional. Read-only sync of balances and transactions.' : undefined}
        statementHelp={statementHelp && !showDifferentAccount} hasStatementImport={hasManualActions} />

      {!canChooseProfile ? null : showDifferentAccount ? (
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
            onChangeText={setPhoneNumber}
            autoComplete="tel"
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            placeholder="(415) 555-0010"
            error={phoneError}
          />

          <LinkAccountButton
            label="Continue with this number"
            phoneNumber={normalizedPhoneNumber ?? undefined}
            disabled={!normalizedPhoneNumber}
            onLinked={closeDifferentAccount}
            alternatives={alternatives}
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
      ) : (
        <Pressable
          ref={differentAccountButton}
          onPress={() => setShowDifferentAccount(true)}
          accessibilityRole="button"
          aria-expanded={false}
          accessibilityState={{ expanded: false }}
          className={`min-h-11 justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${firstSetup ? 'max-w-full self-start px-2' : 'self-center px-3'}`}
        >
          <Text className={`text-sm font-semibold text-mint-600 dark:text-mint-400 web:[overflow-wrap:anywhere] ${firstSetup ? '' : 'text-center'}`}>
            {firstSetup ? 'Use a different Plaid profile' : 'Connect to a different Plaid account'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** Mount near the top of Accounts and Dashboard so initial-sync feedback stays visible. */
export function PlaidConnectionFeedback() {
  const router = useRouter();
  const { feedback, isPending, dismiss, retry } = usePlaidConnectionFeedback();
  if (!feedback) return null;
  const { notice, linked } = feedback;
  return (
    <View className="mb-3 gap-3 rounded-2xl border border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950/60">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text className="font-semibold text-ink-900 dark:text-ink-50">
          {linked && notice.kind !== 'unsupported' && notice.kind !== 'setup' ? 'Bank connected' : 'Bank connection'}
        </Text>
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">{notice.message}</Text>
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {notice.action === 'refresh' ? (
          <Button label="Retry sync" onPress={retry} loading={isPending} variant="secondary" />
        ) : notice.action === 'connections' ? (
          <Button label="Review connections" onPress={() => { bankConnectionIntent.clear(); router.navigate(bankConnectionsHref); }} variant="secondary" />
        ) : null}
        <Button label="Dismiss" onPress={dismiss} variant="ghost" />
      </View>
    </View>
  );
}
