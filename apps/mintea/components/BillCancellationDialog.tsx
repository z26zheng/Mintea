import { useState, type ReactNode } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, isValidIsoDate, type VisibleBill } from '@mintea/core';
import { useTheme } from '../lib/theme';
import { BillDateInput } from './BillDateInput';
import { BillDialog } from './BillEditor';
import { Button, ErrorNotice } from './ui';

export const BILL_CANCELLATION_CHANNELS = [
  { label: 'Provider', steps: 'Use the provider’s app or the website where you pay. Open your account’s billing settings and find the subscription. Use the support option in that account if you need help.', link: null },
  { label: 'Apple App Store', steps: 'Sign in with the Apple Account used to subscribe. On iPhone or iPad, you can also open Settings, tap your name, and choose Subscriptions.', link: 'https://apps.apple.com/account/subscriptions' },
  { label: 'Google Play', steps: 'Sign in with the Google Account used to subscribe. In the Play Store app, tap your profile, then Payments & subscriptions and Subscriptions.', link: 'https://play.google.com/store/account/subscriptions' },
] as const;
type CancellationChannel = (typeof BILL_CANCELLATION_CHANNELS)[number]['label'];

export function CancellationChannelInstructions({ channel }: { channel: CancellationChannel }) {
  const { colors } = useTheme();
  const [failedLink, setFailedLink] = useState<CancellationChannel | null>(null);
  const option = BILL_CANCELLATION_CHANNELS.find(({ label }) => label === channel);
  if (!option) return null;
  const link = option.link;
  return (
    <View className="gap-1.5">
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{option.steps}</Text>
      {link ? (
        <Pressable accessibilityRole="link"
          className="min-h-11 flex-row items-center gap-1.5 self-start rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500"
          {...(Platform.OS === 'web' ? { href: link, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } } : {
            onPress: () => {
              setFailedLink(null);
              void Linking.openURL(link).catch(() => setFailedLink(channel));
            },
          })}>
          <Text className="shrink text-sm font-semibold text-mint-800 dark:text-mint-300">Open {channel} subscriptions</Text>
          <Ionicons aria-hidden name="open-outline" size={16} color={colors.accent} accessible={false} />
        </Pressable>
      ) : null}
      {failedLink === channel ? <ErrorNotice message="Couldn’t open the store. Follow the steps above to find your subscription." /> : null}
    </View>
  );
}

export function BillCancellationDialog({ bill, today, visible, busy, stale, error, confirmedDate, request, onGetHelp, onClose, onReload, onRecord }: {
  bill: VisibleBill;
  today: string;
  visible: boolean;
  busy: boolean;
  stale?: boolean;
  error?: string;
  confirmedDate?: string | undefined;
  request?: ReactNode;
  onGetHelp?: () => void;
  onClose: () => void;
  onReload?: () => void;
  onRecord: (date: string) => void;
}) {
  const { colors } = useTheme();
  const [channel, setChannel] = useState<CancellationChannel>('Provider');
  const [recording, setRecording] = useState(Boolean(confirmedDate));
  const [date, setDate] = useState(confirmedDate ?? '');
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const valid = isValidIsoDate(date) && date >= '1900-01-01';
  const confirmationKey = JSON.stringify([bill.id, bill.plan?.updated_at, bill.payeeKey, channel, date]);
  const confirmed = confirmation === confirmationKey;
  const canRecord = valid && confirmed && !stale && !busy;

  return (
    <BillDialog title={recording ? 'Record cancellation' : 'Cancellation options'} onClose={onClose} visible={visible} busy={busy}>
      <Text className="text-base font-semibold text-ink-900 dark:text-ink-100">{bill.name}</Text>
      {stale ? (
        <View className="items-start gap-2">
          <ErrorNotice message={onReload ? 'The subscription changed. Check the latest schedule before recording the date.'
            : 'This schedule is unavailable for recording a cancellation. Close this dialog to review the current schedule.'} />
          {onReload ? <Button label="Check latest schedule" variant="secondary" onPress={() => { setConfirmation(null); onReload(); }} /> : null}
        </View>
      ) : null}
      {recording ? (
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
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
            This updates your Mintea schedule and future reminders. Remove any reminders you already imported into your calendar.
          </Text>
          {error ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{error}</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Back to instructions" variant="secondary" disabled={busy} onPress={() => setRecording(false)} />
            <Button label="Record cancellation" loading={busy} disabled={!canRecord} onPress={() => {
              if (canRecord) onRecord(date);
            }} />
          </View>
        </>
      ) : (
        <>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Cancel with whoever bills you. Keep their confirmation and the effective date to record here.</Text>
          {bill.nextTrackedDue ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            Next scheduled charge {formatFullDate(bill.nextTrackedDue)}. Check the billing service’s last charge and notice deadline.
          </Text> : null}
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">Who bills you?</Text>
          <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
            {BILL_CANCELLATION_CHANNELS.map(({ label }) => (
              <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked: channel === label }}
                aria-checked={channel === label} onPress={() => {
                  if (channel !== label) setConfirmation(null);
                  setChannel(label);
                }}
                className={`min-h-11 justify-center rounded-xl border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${channel === label
                  ? 'border-mint-400 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                  : 'border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900'}`}>
                <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">{label}</Text>
              </Pressable>
            ))}
          </View>
          <CancellationChannelInstructions key={channel} channel={channel} />
          {request}
          <View className="flex-row flex-wrap gap-2">
            <Button label="I have confirmation" variant="secondary" disabled={stale} onPress={() => setRecording(true)} />
            {onGetHelp ? <Button label="Get free cancellation help" variant="ghost" disabled={stale} onPress={onGetHelp} /> : null}
          </View>
        </>
      )}
    </BillDialog>
  );
}
