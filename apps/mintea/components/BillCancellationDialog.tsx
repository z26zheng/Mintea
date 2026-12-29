import { useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatMoney, isValidIsoDate, type VisibleBill } from '@mintea/core';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { BillDateInput } from './BillDateInput';
import { BillDialog } from './BillEditor';
import { BillProviderDirectory, PublicBillGuideLink } from './BillProviderDirectory';
import { BillSheetSummary } from './BillSheetSummary';
import { Button, ErrorNotice } from './ui';

export const BILL_CANCELLATION_CHANNELS = [
  { label: 'Provider', shortLabel: 'Provider', steps: 'Open the subscription in your provider’s billing settings. Check the notice deadline and final charge.', providerId: null },
  { label: 'Apple App Store', shortLabel: 'App Store', steps: 'Use the Apple Account you subscribed with. In Settings on iPhone or iPad, tap your name, then Subscriptions.', providerId: 'apple' },
  { label: 'Google Play', shortLabel: 'Google Play', steps: 'Use the Google Account you subscribed with. In Google Play, open your profile, then Payments & subscriptions → Subscriptions.', providerId: 'google-play' },
] as const;
type CancellationChannel = (typeof BILL_CANCELLATION_CHANNELS)[number]['label'];
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const colorMotion = 'web:motion-safe:transition-colors web:motion-safe:duration-150';

export function CancellationChannelInstructions({ channel }: { channel: CancellationChannel }) {
  const option = BILL_CANCELLATION_CHANNELS.find(({ label }) => label === channel);
  if (!option) return null;
  return (
    <View className="gap-1.5">
      <Text className={detail}>{option.steps}</Text>
      {option.providerId ? <PublicBillGuideLink providerId={option.providerId} kind="cancel" /> : null}
    </View>
  );
}

export function BillCancellationDialog({
  bill, today, visible, busy, stale, error, confirmedDate, recordedDate, checkedAgainst, showSummary = true, recovery, request,
  onGetHelp, onClose, onReload, onRecord, onCheckStatus, onReviewAgain, onReviewFinalCharge, onRefreshBills, finalChargeStatus, finalChargeDuplicate,
}: {
  bill: VisibleBill;
  today: string;
  visible: boolean;
  busy: boolean;
  stale?: boolean;
  error?: string;
  confirmedDate?: string | undefined;
  recordedDate?: string | undefined;
  checkedAgainst?: string | undefined;
  showSummary?: boolean;
  recovery?: 'unconfirmed' | 'checking' | 'unavailable' | 'check-failed' | 'missing' | undefined;
  request?: ReactNode;
  onGetHelp?: () => void;
  onClose: () => void;
  onReload?: () => void;
  onRecord?: (date: string) => void;
  onCheckStatus?: (() => void) | undefined;
  onReviewAgain?: (() => void) | undefined;
  onReviewFinalCharge?: (() => void) | undefined;
  onRefreshBills?: (() => void) | undefined;
  finalChargeStatus?: 'checking' | 'failed' | 'missing' | 'unavailable' | undefined;
  finalChargeDuplicate?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const readableWidth = width / Math.max(1, fontScale);
  const stackChannels = readableWidth < 360;
  const stackActions = readableWidth < 560;
  const actionWidth = `${stackActions ? 'w-full' : 'min-w-0 flex-1'} ${colorMotion}`;
  const actionRow = `gap-2 ${stackActions ? '' : 'flex-row'}`;
  const guidanceOnly = !onRecord;
  const [channel, setChannel] = useState<CancellationChannel>('Provider');
  const [recording, setRecording] = useState(Boolean(onRecord && confirmedDate));
  const [date, setDate] = useState(confirmedDate ?? '');
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const valid = isValidIsoDate(date) && date >= '1900-01-01';
  const confirmationKey = JSON.stringify([bill.id, bill.plan?.updated_at, bill.payeeKey, channel, date]);
  const confirmed = confirmation === confirmationKey;
  const canRecord = Boolean(onRecord && valid && confirmed && !stale && !busy);
  const checking = recovery === 'checking';
  const checkingFinalCharge = finalChargeStatus === 'checking';
  const finalChargeUnavailable = finalChargeStatus === 'unavailable';
  const finalChargeAction = checkingFinalCharge ? 'Checking final charge…' : finalChargeStatus === 'failed' ? 'Retry final charge check'
    : finalChargeDuplicate ? 'Find saved final charge' : 'Review final charge';
  const lastCharge = guidanceOnly ? bill.payments[0] : undefined;

  return (
    <BillDialog title={guidanceOnly ? 'Find cancellation steps' : recordedDate ? 'Cancellation recorded'
      : recovery ? 'Check cancellation status' : recording ? 'Record cancellation' : 'Cancellation options'}
      onClose={onClose} visible={visible} busy={busy || checking} focusKey={recordedDate ?? recovery} avoidAndroidKeyboard>
      {showSummary ? guidanceOnly ? (
        <View className="gap-1.5 rounded-2xl bg-ink-50 p-4 dark:bg-ink-800">
          <Text accessibilityRole="header" aria-level={3}
            className="text-lg font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">{bill.name}</Text>
          {lastCharge ? <Text className={detail}>
            Last posted charge {formatMoney(lastCharge.amountCents, { currency: bill.currency })} · {formatFullDate(lastCharge.date)}
          </Text> : null}
          {bill.accountName ? <Text className={`${detail} web:[overflow-wrap:anywhere]`}>{bill.accountName}</Text> : null}
          <Text className={detail}>Check your receipt to verify that this repeating payment is for a subscription.</Text>
        </View>
      ) : <BillSheetSummary name={bill.name} amountCents={bill.plan?.amount_cents ?? bill.estimatedAmountCents}
        currency={bill.currency} cadence={bill.cadence} nextDue={bill.nextTrackedDue} /> : null}
      {stale ? (
        <View className="items-start gap-2">
          <ErrorNotice message={onReload ? 'The subscription changed. Check the latest schedule before recording the date.'
            : 'This schedule is unavailable for recording a cancellation. Close this dialog to review the current schedule.'} />
          {onReload ? <Button label="Check latest schedule" variant="secondary" onPress={() => { setConfirmation(null); onReload(); }} /> : null}
        </View>
      ) : null}
      {recordedDate ? (
        <>
          <Text className={detail}>
            Your Mintea schedule shows a cancellation date of {formatFullDate(recordedDate)}. If the provider confirmed a final charge due on or after that date,
            you can review it as a one-time bill.
          </Text>
          {checkedAgainst && checkedAgainst !== recordedDate ? (
            <Text className={detail}>You entered {formatFullDate(checkedAgainst)}. Check the date on the schedule against the provider’s confirmation.</Text>
          ) : null}
          {error ? <ErrorNotice message={error} /> : null}
          {finalChargeDuplicate && !finalChargeUnavailable ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
            This bill couldn’t be saved. Check whether a final charge was recorded.
          </Text> : null}
          {checkingFinalCharge ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Looking for a saved final charge…</Text> : null}
          {finalChargeStatus === 'failed' ? <ErrorNotice message="Could not check for a saved final charge. Try again." /> : null}
          {finalChargeUnavailable ? <ErrorNotice message="The cancellation or its linked account could not be verified. Refresh Bills and reopen the current cancellation." /> : null}
          {finalChargeStatus === 'missing' ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
            No saved final charge was found for this cancellation. You can review a new charge.
          </Text> : null}
          <View className={actionRow}>
            {finalChargeUnavailable && onRefreshBills ? (
              <Button label="Refresh Bills" className={actionWidth} disabled={busy} onPress={onRefreshBills} />
            ) : null}
            {onReviewFinalCharge && !finalChargeUnavailable ? (
              <Button label={finalChargeAction} className={actionWidth} loading={checkingFinalCharge} disabled={busy} onPress={onReviewFinalCharge} />
            ) : null}
            <Button label="Done" className={actionWidth} variant="secondary" disabled={busy} onPress={onClose} />
          </View>
        </>
      ) : recovery ? (
        <>
          <Text accessibilityLiveRegion="polite" className={detail}>{busy ? 'Saving the cancellation date…'
            : checking ? 'Checking the current schedule…'
              : recovery === 'missing' ? 'The current schedule has no cancellation date. Review the provider’s confirmation before recording it again.'
                : recovery === 'unavailable' ? 'This subscription is unavailable. Check again or close this dialog to review Bills.'
                  : recovery === 'check-failed' ? 'Could not check the current schedule. Try checking again.'
                    : 'The cancellation date is unconfirmed. Check the current schedule to see whether it has a recorded date.'}</Text>
          <View className={actionRow}>
            {onCheckStatus ? <Button label="Check cancellation status" className={actionWidth} loading={checking} disabled={busy || checking}
              variant={onReviewAgain ? 'secondary' : 'primary'} onPress={onCheckStatus} /> : null}
            {onReviewAgain ? <Button label="Review cancellation again" className={actionWidth} disabled={busy || checking} onPress={onReviewAgain} /> : null}
          </View>
        </>
      ) : recording ? (
        <>
          <BillDateInput label="Effective cancellation date" value={date} onChange={(next) => {
            if (next !== date) setConfirmation(null);
            setDate(next);
          }}
            today={today} min="1900-01-01" editable={!busy}
            error={date && !valid ? 'Enter the effective date shown in your confirmation.' : undefined} />
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: confirmed, disabled: busy || stale }}
            disabled={busy || stale} aria-checked={confirmed} onPress={() => setConfirmation(confirmed ? null : confirmationKey)}
            className="min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800">
            <Ionicons aria-hidden name={confirmed ? 'checkbox' : 'square-outline'} size={19} color={colors.accent} accessible={false} />
            <Text className="min-w-0 flex-1 text-sm text-ink-800 dark:text-ink-200">
              The provider or app store confirmed the cancellation and effective date.
            </Text>
          </Pressable>
          <Text className={detail}>
            Your Mintea schedule and future reminders will update. Remove any reminders already imported into your calendar.
          </Text>
          {error ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{error}</Text> : null}
          <View className={actionRow}>
            <Button label="Record cancellation" className={actionWidth} loading={busy} disabled={!canRecord} onPress={() => {
              if (canRecord) onRecord?.(date);
            }} />
            <Button label="Back to options" className={actionWidth} variant="secondary" disabled={busy} onPress={() => setRecording(false)} />
          </View>
        </>
      ) : (
        <>
          <View className="gap-2.5">
            <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-950 dark:text-ink-50">Who bills you?</Text>
            <Text className={detail}>Use the service named on your receipt to cancel. If an app store billed you, open Subscriptions there.</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="Who bills you?" className={`gap-1.5 ${stackChannels ? '' : 'flex-row'}`}
              {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
              {BILL_CANCELLATION_CHANNELS.map(({ label, shortLabel }) => (
                <Pressable key={label} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: channel === label }}
                  aria-checked={channel === label} tabIndex={Platform.OS === 'web' ? (channel === label ? 0 : -1) : undefined} onPress={() => {
                    if (channel !== label) setConfirmation(null);
                    setChannel(label);
                  }}
                  className={`min-h-11 justify-center rounded-xl border px-2 py-2 hover:border-mint-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${colorMotion} ${stackChannels ? 'w-full' : 'min-w-0 flex-1'} ${channel === label
                    ? 'border-mint-500 bg-mint-50 dark:border-mint-500 dark:bg-mint-950'
                    : 'border-ink-300 bg-white dark:border-ink-700 dark:bg-ink-900'}`}>
                  <Text className={`text-center text-sm text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere] ${channel === label ? 'font-bold' : 'font-semibold'}`}>
                    {stackChannels ? label : shortLabel}
                  </Text>
                </Pressable>
              ))}
            </View>
            <CancellationChannelInstructions key={channel} channel={channel} />
            <BillProviderDirectory kind="cancel" fullWidth />
            {request}
          </View>
          <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
            <Text className={detail}>Ask for the last charge, when access ends, and written confirmation of the effective date.
              {guidanceOnly ? null : ' Record that date here once the biller confirms.'}
            </Text>
            <View className={actionRow}>
              {guidanceOnly ? <Button label="Done" className={actionWidth} variant="secondary" onPress={onClose} /> : <>
                <Button label="I have confirmation" className={actionWidth} disabled={stale} onPress={() => setRecording(true)} />
                {onGetHelp ? <Button label="Optional concierge help" className={actionWidth} variant="ghost" disabled={stale} onPress={onGetHelp} /> : null}
              </>}
            </View>
          </View>
        </>
      )}
    </BillDialog>
  );
}
