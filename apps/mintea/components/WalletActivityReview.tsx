import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsFocused, useNavigation } from 'expo-router';
import { AccessibilityInfo, AppState, Text, View, type AppStateStatus } from 'react-native';
import { formatExactMoney, formatFullDate } from '@mintea/core';

import { chooseWalletTransactions, dismissWalletPicker, walletPickerAvailable } from '../lib/walletPicker';
import type { WalletSelection } from '../lib/walletSelection';
import { Button, Card } from './ui';

type WalletActivityProps = { scope: string; timeZone: string; disabled: boolean; isAccessCurrent: () => boolean };
type Attempt = { result?: WalletSelection };

const pageSize = 10;
const body = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
const heading = 'text-base font-semibold tracking-tight text-ink-950 dark:text-ink-50';
const errors: Record<Exclude<WalletSelection['status'], 'selected' | 'cancelled'>, string> = {
  unavailable: 'Wallet transaction review is unavailable on this iPhone.',
  too_many: 'Choose up to 100 Wallet transactions at a time.',
  mixed_accounts: 'Choose transactions from one Wallet account.',
  failed: 'Couldn’t review the Wallet selection. Try choosing transactions again.',
};

export function WalletActivityReview({ scope, timeZone, disabled, isAccessCurrent }: WalletActivityProps) {
  return walletPickerAvailable() ? (
    <WalletReview key={JSON.stringify([scope, timeZone])} timeZone={timeZone} disabled={disabled} isAccessCurrent={isAccessCurrent} />
  ) : null;
}

function WalletReview({ timeZone, disabled, isAccessCurrent }: Omit<WalletActivityProps, 'scope'>) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [selection, setSelection] = useState<WalletSelection | 'choosing' | null>(null);
  const [page, setPage] = useState(0);
  const attempt = useRef<Attempt | null>(null);
  const connected = useRef(false);
  const access = useRef(isAccessCurrent);
  useLayoutEffect(() => { access.current = isAccessCurrent; }, [isAccessCurrent]);
  const requestedFocus = useRef<'choose' | 'error' | 'selection' | 'page' | null>(null);
  const chooseButton = useRef<View>(null);
  const errorText = useRef<Text>(null);
  const selectionHeading = useRef<Text>(null);
  const pageHeading = useRef<Text>(null);

  const retire = useCallback(() => {
    const previous = attempt.current;
    attempt.current = null;
    requestedFocus.current = null;
    setSelection(null);
    setPage(0);
    if (previous && !previous.result) {
      try { dismissWalletPicker(); } catch { /* The retired attempt can no longer show a result. */ }
    }
  }, []);

  const publish = useCallback((current: Attempt) => {
    if (attempt.current !== current || !current.result || !connected.current || !navigation.isFocused() ||
        AppState.currentState !== 'active') return;
    if (!access.current()) {
      retire();
      return;
    }
    attempt.current = null;
    const result = current.result;
    requestedFocus.current = result.status === 'selected' ? 'selection' : result.status === 'cancelled' ? 'choose' : 'error';
    setSelection(result.status === 'cancelled' ? null : result);
  }, [navigation, retire]);

  useLayoutEffect(() => {
    if (!focused || disabled) return;
    connected.current = true;
    function appChanged(state: AppStateStatus) {
      setForeground(state === 'active');
      const current = attempt.current;
      if (state === 'active') {
        if (current) publish(current);
      // iOS can report inactive while its own picker is on top.
      } else if (state !== 'inactive' || !current) retire();
    }
    const stopBlur = navigation.addListener('blur', retire);
    const listener = AppState.addEventListener('change', appChanged);
    if (AppState.currentState) appChanged(AppState.currentState);
    return () => {
      connected.current = false;
      stopBlur();
      listener.remove();
      // Also runs when a device lock suspends this screen with React Activity.
      retire();
    };
  }, [disabled, focused, navigation, publish, retire]);

  useEffect(() => {
    if (!requestedFocus.current || !foreground || !focused || disabled) return;
    const frame = requestAnimationFrame(() => {
      if (!connected.current || !navigation.isFocused() || AppState.currentState !== 'active') return;
      const target = requestedFocus.current === 'choose' ? chooseButton.current
        : requestedFocus.current === 'error' ? errorText.current
          : requestedFocus.current === 'selection' ? selectionHeading.current
            : requestedFocus.current === 'page' ? pageHeading.current : null;
      requestedFocus.current = null;
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [disabled, focused, foreground, navigation, page, selection]);

  async function choose() {
    if (!connected.current || !navigation.isFocused() || !access.current() || AppState.currentState !== 'active' || attempt.current) return;
    const current: Attempt = {};
    attempt.current = current;
    requestedFocus.current = null;
    setPage(0);
    setSelection('choosing');
    let result: WalletSelection;
    try {
      result = await chooseWalletTransactions(timeZone);
    } catch {
      result = { status: 'failed' };
    }
    if (attempt.current !== current) return;
    current.result = result;
    publish(current);
  }

  function clear() {
    if (!connected.current || !navigation.isFocused() || AppState.currentState !== 'active') return;
    retire();
    requestedFocus.current = 'choose';
  }

  if (!focused || !foreground || AppState.currentState !== 'active' || !isAccessCurrent()) return null;
  const choosing = !disabled && selection === 'choosing';
  const result = disabled || selection === 'choosing' ? null : selection;
  const review = result?.status === 'selected' ? result : null;
  const error = result && result.status !== 'selected' && result.status !== 'cancelled' ? errors[result.status] : null;
  const count = review?.rows.length ?? 0;
  const start = page * pageSize;
  const end = Math.min(count, start + pageSize);
  const money = (cents: number | bigint) => formatExactMoney(cents, 'USD');

  function turnPage(offset: number) {
    if (!connected.current || !navigation.isFocused() || AppState.currentState !== 'active' || attempt.current) return;
    requestedFocus.current = 'page';
    setPage((previous) => Math.max(0, Math.min(previous + offset, Math.ceil(count / pageSize) - 1)));
  }

  return (
    <Card className="min-w-0 gap-3 p-4">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className={heading}>Review Wallet activity</Text>
        <Text className={body}>Choose up to 100 transactions from one Apple Wallet account. This review stays on your iPhone. Nothing is added to Mintea.</Text>
      </View>
      {error ? <Text ref={errorText} accessibilityRole="alert" accessibilityLiveRegion="polite"
        className="rounded-xl bg-red-50 p-3 text-sm leading-5 text-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button ref={chooseButton} label={review ? 'Choose again' : 'Choose Wallet transactions'}
          accessibilityLabel={choosing ? 'Opening Wallet' : review ? 'Choose again from Wallet' : undefined}
          variant="secondary" loading={choosing} disabled={disabled} onPress={() => { void choose(); }} />
        {review || choosing ? <Button label={choosing ? 'Cancel selection' : 'Clear review'} variant="ghost" onPress={clear} /> : null}
      </View>
      {review ? (
        <View className="gap-3">
          <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
            <Text ref={selectionHeading} accessibilityRole="header" aria-level={3} className={heading}
              accessibilityLabel={`Wallet selection, ${count} posted USD ${count === 1 ? 'transaction' : 'transactions'}`}>
              Wallet selection
            </Text>
            <Text className={body}>{count ? `${count} posted USD ${count === 1 ? 'transaction' : 'transactions'}` : 'No posted USD transactions in this selection.'}</Text>
            {count ? (
              <View className="flex-row flex-wrap gap-x-5 gap-y-1">
                <Text className={body}>Debits {money(review.debitCents)}</Text>
                <Text className={body}>Credits {money(review.creditCents)}</Text>
              </View>
            ) : null}
            {review.pending ? <Text className={body}>{review.pending} pending skipped</Text> : null}
            {review.unsupported ? <Text className={body}>{review.unsupported} unsupported skipped</Text> : null}
          </View>
          {count > pageSize ? <Text ref={pageHeading} accessibilityRole="header" aria-level={4} className={body}>
            Transactions {start + 1}–{end} of {count}
          </Text> : null}
          {review.rows.slice(start, end).map((row, index) => (
            <View key={start + index} className="min-w-0 gap-1 border-t border-ink-200 pt-3 dark:border-ink-800">
              <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <Text className="min-w-0 max-w-full shrink text-sm font-semibold text-ink-950 dark:text-ink-50">{row.label}</Text>
                <Text className="max-w-full shrink text-sm font-semibold tabular-nums text-ink-950 dark:text-ink-50">
                  {row.direction === 'debit' ? 'Debit' : 'Credit'} {money(Math.abs(row.cents))}
                </Text>
              </View>
              <Text className={body}>Posted {formatFullDate(row.postingDay)}</Text>
              {row.transactionDay !== row.postingDay ? <Text className={body}>Transaction date {formatFullDate(row.transactionDay)}</Text> : null}
            </View>
          ))}
          {count > pageSize ? (
            <View className="flex-row flex-wrap gap-2">
              <Button label="Previous transactions" variant="secondary" disabled={page === 0} onPress={() => turnPage(-1)} />
              <Button label="Next transactions" variant="secondary" disabled={end === count} onPress={() => turnPage(1)} />
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
