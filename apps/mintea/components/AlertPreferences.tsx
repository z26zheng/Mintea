import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigation } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { Switch } from './Switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchAccountAlertSettings,
  fetchAlertPreferences,
  formatBudgetAmount,
  isAlertEnabled,
  parseBudgetAmount,
  queryKeys,
  saveAccountAlertSettings,
  setAlertPreference,
  turnOffAllAlertEmails,
  type AccountAlertRuleRow,
  type AlertPreference,
  type AlertPreferenceKind,
} from '@mintea/core';

import { useAuth, useClient } from '../lib/auth';
import { decimalFormAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { Button, Card, ErrorNotice, Field, IconBadge, Skeleton } from './ui';

type Channel = 'in_app_enabled' | 'email_enabled';
type Scope = { userId: string; householdId: string };
type DeliveryChange = { kind: AlertPreferenceKind; channel: Channel; enabled: boolean } | 'off';
type DeliveryView = { scope: object };
type DeliveryNotice = { view: DeliveryView } & ({ status: 'unconfirmed'; change: DeliveryChange } | { status: 'off' });

const ALERT_TYPES: { kind: AlertPreferenceKind; label: string; email?: boolean; description?: string }[] = [
  { kind: 'connection-health', label: 'Connection health', email: true },
  { kind: 'budget', label: 'Budget updates', email: true },
  { kind: 'family-membership', label: 'Family membership', email: true },
  { kind: 'family-sharing', label: 'Shared account updates', description: 'When another member changes which accounts they share.' },
  { kind: 'duplicate-accounts', label: 'Possible duplicate accounts' },
  { kind: 'bill-due', label: 'Upcoming bills' },
  { kind: 'budget-funding-due', label: 'Savings deadlines' },
  { kind: 'budget-expense-due', label: 'Upcoming irregular expenses' },
  { kind: 'weekly-review', label: 'Weekly review reminder', email: true },
];
const EMAIL_ALERT_TYPES = ALERT_TYPES.filter(({ email }) => email);

function hasOptionalEmails(rows: readonly AlertPreference[]) {
  return rows.some(({ notification_kind, email_enabled }) =>
    email_enabled && EMAIL_ALERT_TYPES.some(({ kind }) => kind === notification_kind));
}

const MAX_THRESHOLD_CENTS = 1_000_000_000_000;
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function DeliveryPreferences({ userId, householdId }: Scope) {
  const { client, queryViewer, session, sessionScope, isCurrentSession } = useAuth();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const active = useRef<AbortController | null>(null);
  const reading = useRef<object | null>(null);
  const scope = useMemo(() => ({}), [householdId, queryClient, queryViewer, sessionScope, userId]);
  const view = useRef<DeliveryView | null>(null);
  const [notice, setNotice] = useState<DeliveryNotice | null>(null);
  const visibleNotice = notice?.view.scope === scope ? notice : null;
  const email = queryViewer === userId && session?.user.id === userId ? session.user.email : undefined;
  const key = [...queryKeys.notifications, 'preferences', userId] as const;
  const preferences = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchAlertPreferences(client, userId, signal),
    enabled: queryViewer === userId,
    refetchOnMount: 'always',
  });
  useLayoutEffect(() => {
    view.current = { scope };
    setNotice(null);
    return () => {
      view.current = null;
      active.current?.abort();
      active.current = null;
      reading.current = null;
    };
  }, [scope]);
  const mutation = useMutation({
    meta: { refreshOnError: true },
    mutationFn: ({ change, signal, current }: { change: DeliveryChange; signal: AbortSignal; current: () => boolean }) => {
      if (!current()) throw new Error('Your alert preferences changed. Open Preferences again.');
      return change === 'off' ? turnOffAllAlertEmails(client, userId, signal)
        : setAlertPreference(client, userId, change.kind, { [change.channel]: change.enabled }, signal);
    },
  });
  const rows = preferences.data ?? [];
  const optionalEmailsEnabled = hasOptionalEmails(rows);
  const disabled = !preferences.isSuccess || preferences.isFetching || preferences.isPaused || mutation.isPending || queryViewer !== userId;

  function isCurrentView(entry: DeliveryView | null): entry is DeliveryView {
    const profile = queryClient.getQueryState<{ id: string; household_id: string }>(queryKeys.profile);
    return entry?.scope === scope && view.current === entry && queryViewer === userId && navigation.isFocused() && isCurrentSession() &&
      profile?.status === 'success' && profile.fetchStatus !== 'paused' && profile.data?.id === userId && profile.data.household_id === householdId;
  }

  async function retry(entry: DeliveryView | null) {
    if (!isCurrentView(entry) || reading.current) return;
    const attempt = {};
    reading.current = attempt;
    try {
      const result = await preferences.refetch({ cancelRefetch: false });
      if (!isCurrentView(entry) || reading.current !== attempt || !result.isSuccess || result.fetchStatus !== 'idle') return;
      setNotice((pending) => {
        if (pending?.view !== entry || pending.status !== 'unconfirmed') return pending;
        return pending.change === 'off' && !hasOptionalEmails(result.data) ? { view: entry, status: 'off' } : null;
      });
    } catch {
      // Keep the existing notice until a current read verifies the saved settings.
    } finally {
      if (reading.current === attempt) reading.current = null;
    }
  }

  async function save(change: DeliveryChange) {
    const entry = view.current;
    const current = () => isCurrentView(entry);
    const read = queryClient.getQueryState<AlertPreference[]>(key);
    if (disabled || active.current || reading.current || !isCurrentView(entry) || read?.status !== 'success' || read.fetchStatus !== 'idle' ||
        read.isInvalidated || read.data !== preferences.data || (change === 'off' && !optionalEmailsEnabled)) return;
    const controller = new AbortController();
    active.current = controller;
    setNotice(null);
    try {
      await mutation.mutateAsync({ change, signal: controller.signal, current });
      if (!current()) return;
      if (change === 'off') {
        queryClient.setQueryData<AlertPreference[]>(key, (cached) => cached?.map((row) => ({ ...row, email_enabled: false })));
        setNotice({ view: entry, status: 'off' });
      }
    } catch {
      if (current()) setNotice({ view: entry, status: 'unconfirmed', change });
    } finally {
      // The response can be lost after the write commits. Check the saved
      // settings before accepting another change.
      if (current()) await queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      if (active.current === controller) active.current = null;
    }
  }

  function preferenceSwitch({ kind, label, description }: typeof ALERT_TYPES[number], channel: Channel) {
    return <View key={kind} className="min-h-14 flex-row items-center gap-3 border-t border-ink-100 py-2 dark:border-ink-800">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{label}</Text>
        {description ? <Text className={detail}>{description}</Text> : null}
      </View>
      <Switch accessibilityLabel={`${label} ${channel === 'email_enabled' ? 'by email' : 'in app'}`}
        accessibilityHint={description}
        value={channel === 'in_app_enabled' ? isAlertEnabled(kind, rows) : rows.some((row) => row.notification_kind === kind && row.email_enabled)}
        disabled={disabled} onValueChange={(enabled) => { void save({ kind, channel, enabled }); }}
        trackColor={{ true: colors.accent }} />
    </View>;
  }

  return (
    <Card className="gap-3 p-4 sm:p-5">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className={heading}>Optional alert emails</Text>
        {email ? <Text className={`${detail} web:[overflow-wrap:anywhere]`}>Signed in as {email}</Text> : null}
        <Text className={detail}>Choose the topics you want by email. The four topics share a limit of one alert email per rolling 24 hours and three per rolling seven days, including weekly review reminders.</Text>
        <Text className={detail}>Account security emails and emails you request follow their own delivery rules.</Text>
      </View>
      {preferences.isPending ? <Skeleton className="h-24" /> : null}
      {visibleNotice?.status === 'unconfirmed' ? <ErrorNotice message="Could not confirm the change. Check the saved preferences before trying again."
        onRetry={() => { void retry(visibleNotice.view); }} /> : preferences.isError || preferences.isPaused ?
        <ErrorNotice message="Could not load delivery preferences." onRetry={() => { void retry(view.current); }} /> : null}
      {preferences.data ? <>
        <View>{EMAIL_ALERT_TYPES.map((topic) => preferenceSwitch(topic, 'email_enabled'))}</View>
        <Button label="Turn off optional alert emails" variant="secondary" className="self-start"
          disabled={disabled || !optionalEmailsEnabled} loading={mutation.isPending && mutation.variables.change === 'off'}
          onPress={() => { void save('off'); }} />
        {visibleNotice?.status === 'off' && !optionalEmailsEnabled ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>Optional alert emails are off.</Text> : null}
      </> : null}
      <View className="flex-row items-start gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950">
        <IconBadge name="shield-checkmark-outline" size={36} />
        <View className="min-w-0 flex-1 gap-1">
          <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Family access notices</Text>
          <Text className={detail}>In-app notices are always on when your Family role changes or a new member gains access to accounts you share.</Text>
          <Text className={detail}>Mintea may also email your verified address even when optional alert emails are off. Family access notices are outside the optional email limits.</Text>
        </View>
      </View>
      {preferences.data ? <>
        <View className="gap-1">
          <Text accessibilityRole="header" aria-level={2} className={heading}>In-app alerts</Text>
          <Text className={detail}>Choose what appears in Alerts. Supported phone notifications also use these choices.</Text>
        </View>
        <View>{ALERT_TYPES.map((topic) => preferenceSwitch(topic, 'in_app_enabled'))}</View>
      </> : null}
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        Weekly reminders start Mondays at 9 AM in your household’s time zone. Your review covers the last seven days, including today.
      </Text>
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        Bill reminders appear on the due date and up to three days before it, based on your tracked Bills schedule.
      </Text>
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        Savings deadline reminders can appear up to seven days before a Budget target is due. Irregular expense reminders can appear up to three days before.
      </Text>
    </Card>
  );
}

function ThresholdFields({
  account, rule, userId, onSaved,
}: {
  account: Awaited<ReturnType<typeof fetchAccountAlertSettings>>['accounts'][number];
  rule?: AccountAlertRuleRow;
  userId: string;
  onSaved: () => Promise<void>;
}) {
  const client = useClient();
  const saved = {
    low: rule?.low_balance_cents != null ? formatBudgetAmount(rule.low_balance_cents) : '',
    large: rule?.large_transaction_cents != null ? formatBudgetAmount(rule.large_transaction_cents) : '',
    rule,
  };
  const [draft, setDraft] = useState<typeof saved | null>(null);
  const { low, large } = draft ?? saved;
  const stale = Boolean(draft && (draft.rule?.low_balance_cents !== rule?.low_balance_cents ||
    draft.rule?.large_transaction_cents !== rule?.large_transaction_cents));
  const lowCents = account.is_asset && low.trim() ? parseBudgetAmount(decimalFormAmount(low) ?? '') : null;
  const largeCents = large.trim() ? parseBudgetAmount(decimalFormAmount(large) ?? '') : null;
  const lowError = account.is_asset && Boolean(low.trim()) && (lowCents === null || lowCents > MAX_THRESHOLD_CENTS);
  const largeError = Boolean(large.trim()) && (largeCents === null || largeCents === 0 || largeCents > MAX_THRESHOLD_CENTS);
  const changed = lowCents !== (rule?.low_balance_cents ?? null) || largeCents !== (rule?.large_transaction_cents ?? null);
  const currency = account.currency.toUpperCase();

  const mutation = useMutation({
    mutationFn: () => saveAccountAlertSettings(client, {
      account_id: account.id,
      user_id: userId,
      currency,
      low_balance_cents: lowCents,
      large_transaction_cents: largeCents,
    }, draft?.rule),
    onSuccess: async () => { await onSaved(); setDraft(null); },
  });

  return (
    <View className="gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950 sm:p-4">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{account.name} · {currency}</Text>
      <View className="flex-row flex-wrap gap-3">
        {account.is_asset ? (
          <Field
            className="min-w-[140px] flex-1"
            label={`Low balance (${currency})`}
            value={low}
            onChangeText={(value) => setDraft((current) => ({ ...current ?? saved, low: value }))}
            editable={!mutation.isPending}
            placeholder="Off"
            keyboardType="decimal-pad"
            maxLength={19}
            error={lowError ? 'Enter a valid balance, or clear this field.' : undefined}
          />
        ) : null}
        <Field
          className="min-w-[140px] flex-1"
          label={`Large debit (${currency})`}
          value={large}
          onChangeText={(value) => setDraft((current) => ({ ...current ?? saved, large: value }))}
          editable={!mutation.isPending}
          placeholder="Off"
          keyboardType="decimal-pad"
          maxLength={19}
          error={largeError ? 'Enter a positive amount, or clear this field.' : undefined}
        />
      </View>
      {stale ? <ErrorNotice message="The saved thresholds changed while you were editing."
        onRetry={() => { setDraft(null); mutation.reset(); }} /> : null}
      {mutation.error && !stale ? <ErrorNotice message={mutation.error.message}
        onRetry={() => { void onSaved(); }} /> : null}
      {mutation.isSuccess && !changed ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-mint-700 dark:text-mint-300">Thresholds saved.</Text>
      ) : null}
      <Button
        label="Save thresholds"
        className="self-start"
        disabled={!changed || stale || lowError || largeError}
        loading={mutation.isPending}
        onPress={() => mutation.mutate()}
      />
    </View>
  );
}

function AccountAlertSettings({ userId, householdId }: Scope) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState<string | null>(null);
  const key = [...queryKeys.notifications, 'account-rules', userId, householdId] as const;
  const settings = useQuery({ queryKey: key, queryFn: () => fetchAccountAlertSettings(client, userId, householdId) });
  const accounts = settings.data?.accounts.filter((account) => /^[A-Z]{3}$/i.test(account.currency)) ?? [];
  const account = accounts.find(({ id }) => id === accountId) ?? accounts[0];

  return (
    <Card className="gap-3 p-4 sm:p-5">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className={heading}>Account thresholds</Text>
        <Text className={detail}>Choose thresholds in each account’s currency. Low-balance alerts use recorded balances. Large-debit alerts cover posted purchases and withdrawals from the last seven days.</Text>
        <Text className={detail}>Clear a field and save to turn that alert off.</Text>
      </View>
      {settings.isPending ? <Skeleton className="h-24" /> : null}
      {settings.isError ? <ErrorNotice message="Could not load account thresholds." onRetry={() => { void settings.refetch(); }} /> : null}
      {settings.data && !account ? <Text className={detail}>Your active accounts will appear here.</Text> : null}
      {account ? (
        <>
          {accounts.length > 1 ? (
            <View className="flex-row flex-wrap gap-2">
              {accounts.map((option) => {
                const selected = account.id === option.id;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    aria-pressed={selected}
                    onPress={() => setAccountId(option.id)}
                    className={`min-h-11 max-w-full justify-center rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}
                  >
                    <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{option.name}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <ThresholdFields
            key={`${account.id}:${account.currency}`}
            account={account}
            userId={userId}
            rule={settings.data?.rules.find((rule) => rule.account_id === account.id)}
            onSaved={() => queryClient.invalidateQueries({ queryKey: queryKeys.notifications })}
          />
        </>
      ) : null}
    </Card>
  );
}

export function AlertPreferences(scope: Scope) {
  return (
    <View className="gap-3">
      <DeliveryPreferences {...scope} />
      <AccountAlertSettings {...scope} />
    </View>
  );
}
