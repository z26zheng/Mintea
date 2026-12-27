import { useIsFocused, useNavigation } from 'expo-router';
import { useCallback, useLayoutEffect, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { estimateCardUsagePayment, formatCardUsage, formatExactMoney, formatFullDate, isManualAccountCurrency, parseManualAccountAmount } from '@mintea/core';

import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { Button, Field } from '../ui';

const detail = 'text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const amount = 'max-w-full font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';

type VerifiedCard = { label: string; currency: string; date: string; owedCents: bigint; limitCents: bigint };
type CardPaymentDraft = { target?: string; changeTarget: (target: string | null) => void };

function PaymentEstimate({ card, draft }: { card?: VerifiedCard; draft?: CardPaymentDraft }) {
  const [balance, setBalance] = useState('');
  const [limit, setLimit] = useState('');
  const [currency, setCurrency] = useState('');
  const [enteredTarget, setTarget] = useState('');
  const target = draft?.target ?? enteredTarget;
  const currencyCode = card?.currency ?? currency.trim().toUpperCase();
  const validCurrency = !!card || isManualAccountCurrency(currencyCode);
  const enteredBalance = card ? null : parseManualAccountAmount(balance);
  const enteredLimit = card ? null : parseManualAccountAmount(limit);
  const owedCents = card?.owedCents ?? (enteredBalance !== null && enteredBalance >= 0 ? BigInt(enteredBalance) : null);
  const limitCents = card?.limitCents ?? (enteredLimit !== null && enteredLimit > 0 ? BigInt(enteredLimit) : null);
  const percent = /^\d{1,3}$/.test(target.trim()) ? Number(target) : NaN;
  const validTarget = percent >= 0 && percent <= 100;
  const estimate = validCurrency && owedCents !== null && limitCents !== null && validTarget
    ? estimateCardUsagePayment(owedCents, limitCents, percent) : null;

  return (
    <View className="gap-3 rounded-xl border border-mint-200 bg-mint-50/70 p-3 dark:border-mint-900 dark:bg-mint-950/40">
      <Text className={detail}>See how much it would take to reach your target. This stays on your device and sends no payment.</Text>
      {card ? <Text className={detail}>Based on the card balance recorded {formatFullDate(card.date)} · {currencyCode}</Text> : (
        <>
          <Field label="Amount owed" compact value={balance} onChangeText={setBalance} inputMode="decimal" autoComplete="off"
            maxLength={24} error={balance.trim() && owedCents === null ? 'Enter an amount of zero or more, with up to two decimal places.' : undefined} />
          <Field label="Credit limit" compact value={limit} onChangeText={setLimit} inputMode="decimal" autoComplete="off"
            maxLength={24} error={limit.trim() && limitCents === null ? 'Enter a positive limit with up to two decimal places.' : undefined} />
          <Field label="Currency code" compact value={currency} onChangeText={setCurrency} autoCapitalize="characters"
            autoComplete="off" autoCorrect={false} maxLength={12} placeholder="USD"
            description="Use a three-letter code such as USD or CAD."
            error={(currency.trim().length >= 3 || target.trim().length > 0) && !validCurrency ? 'Enter a currency code that uses two decimal places.' : undefined} />
        </>
      )}
      {validCurrency && owedCents !== null && limitCents !== null ? (
        <Text className={detail}>Current usage · {formatCardUsage(owedCents, limitCents)} of {formatExactMoney(limitCents, currencyCode)}</Text>
      ) : null}
      <Field label="Target usage (%)" accessibilityLabel={card ? `Target usage percentage for ${card.label}` : 'Target usage percentage'}
        compact value={target} onChangeText={draft?.changeTarget ?? setTarget} inputMode="numeric" autoComplete="off"
        maxLength={12} description="Enter a whole percentage from 0 to 100."
        error={target.trim() && !validTarget ? 'Enter a whole percentage from 0 to 100.' : undefined} />
      {estimate && limitCents !== null ? (
        <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-2 rounded-lg bg-white p-3 dark:bg-ink-900">
          <View className="gap-0.5">
            <Text className={detail}>Payment to reach your target</Text>
            <Text className={`${amount} text-2xl`}>{formatExactMoney(estimate.paymentCents, currencyCode)}</Text>
          </View>
          <View className="flex-row flex-wrap gap-x-5 gap-y-2">
            <View className="min-w-0 max-w-full gap-0.5">
              <Text className={detail}>Remaining owed</Text>
              <Text className={`${amount} text-base`}>{formatExactMoney(estimate.remainingCents, currencyCode)}</Text>
            </View>
            <View className="min-w-0 max-w-full gap-0.5">
              <Text className={detail}>New usage</Text>
              <Text className={`${amount} text-base`}>{formatCardUsage(estimate.remainingCents, limitCents)}</Text>
            </View>
          </View>
          <Text className={detail}>{estimate.paymentCents === 0n ? 'You’re already at or below your target. ' : ''}Check your statement for the minimum due. New charges and interest can change the result.</Text>
        </View>
      ) : null}
    </View>
  );
}

export function useCardPaymentAccess(openAtResume: number | null, close: () => void) {
  const route = useNavigation();
  const focused = useIsFocused();
  const device = useDeviceLock();
  const resume = device?.nativeResumeGeneration ?? 0;
  const locked = Boolean(device && (device.appState !== 'active' || deviceLockCoversSession(device, device.userId)));
  const open = focused && !locked && openAtResume === resume;

  useLayoutEffect(() => {
    if (openAtResume === null) return;
    if (!open) { close(); return; }
    const stopBlur = route.addListener('blur', close);
    if (Platform.OS === 'web') {
      const visibility = () => { if (document.visibilityState !== 'visible') close(); };
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', close);
      visibility();
      return () => {
        document.removeEventListener('visibilitychange', visibility);
        window.removeEventListener('pagehide', close);
        stopBlur();
        close();
      };
    }
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') close(); });
    return () => {
      subscription.remove();
      stopBlur();
      // A device lock can disconnect the scene without unmounting it.
      close();
    };
  }, [close, open, openAtResume, route]);

  return { visible: focused && !locked, open, resume };
}

export function CardPaymentWhatIf({ card, className = '', draft }: {
  card?: VerifiedCard; className?: string; draft?: CardPaymentDraft;
}) {
  const [openAtResume, setOpenAtResume] = useState<number | null>(null);
  const close = useCallback(() => setOpenAtResume(null), []);
  const access = useCardPaymentAccess(openAtResume, close);
  const open = draft ? draft.target !== undefined : access.open;
  if (!access.visible) return null;
  const label = card ? 'Payment estimate' : 'Estimate a card payment';
  return (
    <View className={`gap-2 ${className}`}>
      <Button label={label} accessibilityLabel={card ? `${label} for ${card.label}` : label}
        variant="secondary" className="self-start px-3" expanded={open}
        onPress={() => { if (draft) draft.changeTarget(open ? null : ''); else setOpenAtResume(open ? null : access.resume); }} />
      {open ? <PaymentEstimate card={card} draft={draft} /> : null}
    </View>
  );
}
