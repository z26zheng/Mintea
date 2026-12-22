import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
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
  type AccountAlertRuleRow,
  type AlertPreferenceKind,
} from '@mintea/core';

import { useClient } from '../lib/auth';
import { decimalKeyboardAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { Button, Card, ErrorNotice, Field, Skeleton } from './ui';

type Channel = 'in_app_enabled' | 'email_enabled';
type Scope = { userId: string; householdId: string };

const ALERT_TYPES: { kind: AlertPreferenceKind; label: string; email?: boolean }[] = [
  { kind: 'connection-health', label: 'Connection health', email: true },
  { kind: 'budget', label: 'Budget updates', email: true },
  { kind: 'family-membership', label: 'Family membership', email: true },
  { kind: 'duplicate-accounts', label: 'Possible duplicate accounts' },
  { kind: 'bill-due', label: 'Upcoming bills' },
  { kind: 'budget-funding-due', label: 'Savings deadlines' },
  { kind: 'budget-expense-due', label: 'Upcoming irregular expenses' },
  { kind: 'weekly-review', label: 'Weekly review reminder', email: true },
];

const MAX_THRESHOLD_CENTS = 1_000_000_000_000;
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function DeliveryPreferences({ userId }: { userId: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const key = [...queryKeys.notifications, 'preferences', userId] as const;
  const preferences = useQuery({ queryKey: key, queryFn: () => fetchAlertPreferences(client, userId) });
  const mutation = useMutation({
    mutationFn: ({ kind, channel, enabled }: { kind: AlertPreferenceKind; channel: Channel; enabled: boolean }) =>
      setAlertPreference(client, userId, kind, { [channel]: enabled }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  });

  return (
    <Card className="gap-3 p-4 sm:p-5">
      <View className="gap-1">
        <Text accessibilityRole="header" className={heading}>Delivery preferences</Text>
        <Text className={detail}>Choose what appears in Alerts and opt in to email for future alerts. Phone notifications follow your In app choices for supported alerts.</Text>
      </View>
      {preferences.isPending ? <Skeleton className="h-24" /> : null}
      {preferences.isError ? <ErrorNotice message="Could not load delivery preferences." onRetry={() => { void preferences.refetch(); }} /> : null}
      {mutation.error ? <ErrorNotice message={mutation.error.message} /> : null}
      {preferences.data ? (
        <View>
          <View className="flex-row items-center justify-end gap-2 pb-1">
            <Text className="w-[58px] text-center text-xs font-medium text-ink-600 dark:text-ink-300">In app</Text>
            <Text className="w-[58px] text-center text-xs font-medium text-ink-600 dark:text-ink-300">Email</Text>
          </View>
          {ALERT_TYPES.map(({ kind, label, email }) => (
            <View key={kind} className="min-h-14 flex-row items-center gap-2 border-t border-ink-100 py-2 dark:border-ink-800">
              <Text className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-50">{label}</Text>
              <View className="w-[58px] items-center">
                <Switch
                  accessibilityLabel={`${label} in app`}
                  value={isAlertEnabled(kind, preferences.data)}
                  disabled={mutation.isPending}
                  onValueChange={(enabled) => mutation.mutate({ kind, channel: 'in_app_enabled', enabled })}
                  trackColor={{ true: colors.accent }}
                />
              </View>
              <View className="w-[58px] items-center">
                {email ? (
                  <Switch
                    accessibilityLabel={`${label} by email`}
                    value={preferences.data.find((row) => row.notification_kind === kind)?.email_enabled === true}
                    disabled={mutation.isPending}
                    onValueChange={(enabled) => mutation.mutate({ kind, channel: 'email_enabled', enabled })}
                    trackColor={{ true: colors.accent }}
                  />
                ) : <Text accessibilityLabel="Available in app only" className="text-sm text-ink-500 dark:text-ink-400">—</Text>}
              </View>
            </View>
          ))}
        </View>
      ) : null}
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
  const lowCents = account.is_asset && low.trim() ? parseBudgetAmount(decimalKeyboardAmount(low, Platform.OS) ?? '') : null;
  const largeCents = large.trim() ? parseBudgetAmount(decimalKeyboardAmount(large, Platform.OS) ?? '') : null;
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
        <Text accessibilityRole="header" className={heading}>Account thresholds</Text>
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
      <DeliveryPreferences userId={scope.userId} />
      <AccountAlertSettings {...scope} />
    </View>
  );
}
