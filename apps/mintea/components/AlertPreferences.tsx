import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused, useNavigation } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { Switch } from './Switch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  OPTIONAL_ALERT_EMAIL_KINDS,
  alertQuietHoursSnapshot,
  fetchAccountAlertSettings,
  fetchAlertPreferences,
  formatAlertQuietTime,
  formatBudgetAmount,
  isAlertEnabled,
  isValidTimeZone,
  parseAlertQuietTime,
  parseBudgetAmount,
  queryKeys,
  saveAccountAlertSettings,
  savedAlertQuietHours,
  setAlertPreference,
  setAlertQuietHours,
  turnOffAllAlertEmails,
  type AccountAlertRuleRow,
  type AlertPreference,
  type AlertPreferenceKind,
  type AlertQuietHoursUpdate,
} from '@mintea/core';

import { useAuth, useClient } from '../lib/auth';
import { decimalFormAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { Button, Card, ErrorNotice, Field, IconBadge, Skeleton } from './ui';

type Channel = 'in_app_enabled' | 'email_enabled';
type Scope = { userId: string; householdId: string; timeZone?: string; profileRefreshing?: boolean };
type DeliveryChoice = { kind: AlertPreferenceKind; channel: Channel; enabled: boolean } | 'off';
type DeliveryChange = DeliveryChoice | { quietHours: AlertQuietHoursUpdate };
type DeliveryView = { scope: object };
type DeliveryNotice = { view: DeliveryView } & ({ status: 'unconfirmed'; change: DeliveryChoice } | { status: 'off' });
type QuietHoursNotice = { view: DeliveryView; change: AlertQuietHoursUpdate; status: 'unconfirmed' | 'saved' | 'cleared' | 'different' };
type QuietHoursDraft = { view: DeliveryView; basis: string; start: string; end: string };

const ALERT_TYPES: { kind: AlertPreferenceKind; label: string; description?: string }[] = [
  { kind: 'connection-health', label: 'Connection health' },
  { kind: 'budget', label: 'Budget updates' },
  { kind: 'family-membership', label: 'Family membership' },
  { kind: 'family-sharing', label: 'Shared account updates', description: 'When another member changes which accounts they share.' },
  { kind: 'duplicate-accounts', label: 'Possible duplicate accounts' },
  { kind: 'bill-due', label: 'Upcoming bills' },
  { kind: 'budget-funding-due', label: 'Savings deadlines' },
  { kind: 'budget-expense-due', label: 'Upcoming irregular expenses' },
  { kind: 'weekly-review', label: 'Weekly review reminder' },
];
const EMAIL_ALERT_TYPES = ALERT_TYPES.filter(({ kind }) => OPTIONAL_ALERT_EMAIL_KINDS.some((topic) => topic === kind));
const QUIET_HOURS_PRESETS = [['22:00', '07:00'], ['23:00', '08:00']] as const;
const NO_PREFERENCES: readonly AlertPreference[] = [];

function hasOptionalEmails(rows: readonly AlertPreference[]) {
  return rows.some(({ notification_kind, email_enabled }) =>
    email_enabled && EMAIL_ALERT_TYPES.some(({ kind }) => kind === notification_kind));
}

function quietHoursMatch(rows: readonly AlertPreference[], change: AlertQuietHoursUpdate) {
  const saved = savedAlertQuietHours(alertQuietHoursSnapshot(rows));
  if (change.start === null) return saved.kind === 'off';
  return saved.kind === 'scheduled' && saved.start === change.start && saved.end === change.end && saved.timeZone === change.timeZone;
}

const MAX_THRESHOLD_CENTS = 1_000_000_000_000;
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function DeliveryPreferences({ userId, householdId, timeZone, profileRefreshing }: Scope) {
  const { client, queryViewer, session, sessionScope, isCurrentSession } = useAuth();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const active = useRef<AbortController | null>(null);
  const reading = useRef<object | null>(null);
  const wasFocused = useRef(focused);
  const scope = useMemo(() => ({}), [focused, householdId, queryClient, queryViewer, sessionScope, timeZone, userId]);
  const view = useRef<DeliveryView | null>(null);
  const [notice, setNotice] = useState<DeliveryNotice | null>(null);
  const [quietNotice, setQuietNotice] = useState<QuietHoursNotice | null>(null);
  const [quietDraft, setQuietDraft] = useState<QuietHoursDraft | null>(null);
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
    view.current = focused ? { scope } : null;
    setNotice(null);
    setQuietNotice(null);
    setQuietDraft(null);
    return () => {
      view.current = null;
      active.current?.abort();
      active.current = null;
      reading.current = null;
    };
  }, [focused, scope]);
  useLayoutEffect(() => {
    if (focused && !wasFocused.current) {
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.notifications, 'preferences', userId], exact: true });
    }
    wasFocused.current = focused;
  }, [focused, queryClient, userId]);
  const mutation = useMutation({
    meta: { refreshOnError: true },
    mutationFn: ({ change, signal, current }: { change: DeliveryChange; signal: AbortSignal; current: () => boolean }) => {
      if (!current()) throw new Error('Your alert preferences changed. Open Preferences again.');
      if (change === 'off') return turnOffAllAlertEmails(client, userId, signal);
      if ('quietHours' in change) return setAlertQuietHours(client, change.quietHours, signal);
      return setAlertPreference(client, userId, change.kind, { [change.channel]: change.enabled }, signal);
    },
  });
  const rows = preferences.data ?? NO_PREFERENCES;
  const optionalEmailsEnabled = hasOptionalEmails(rows);
  const disabled = !preferences.isSuccess || preferences.isFetching || preferences.isPaused || mutation.isPending || queryViewer !== userId;
  const expected = useMemo(() => alertQuietHoursSnapshot(rows), [rows]);
  const snapshotKey = JSON.stringify(expected);
  const savedQuiet = useMemo(() => savedAlertQuietHours(expected), [expected]);
  // A second tab or device can replace the schedule while this view is open.
  const visibleQuietNotice = quietNotice?.view.scope === scope &&
    (quietNotice.status === 'unconfirmed' || quietNotice.status === 'different' || quietHoursMatch(rows, quietNotice.change))
    ? quietNotice : null;
  useLayoutEffect(() => {
    if (quietNotice && !visibleQuietNotice) setQuietNotice(null);
  }, [quietNotice, visibleQuietNotice]);
  const quietUnconfirmed = visibleQuietNotice?.status === 'unconfirmed';
  const quietZoneReady = !!timeZone && isValidTimeZone(timeZone) && verifiedQuietTimeZone(timeZone);
  const quietDisabled = disabled || !focused || quietUnconfirmed || !!profileRefreshing || !quietZoneReady;
  const draft = quietDraft?.view.scope === scope ? quietDraft : null;
  const staleDraft = draft !== null && draft.basis !== snapshotKey;
  const draftStart = draft ? parseAlertQuietTime(draft.start) : null;
  const draftEnd = draft ? parseAlertQuietTime(draft.end) : null;
  const quietChanged = savedQuiet.kind !== 'scheduled' || savedQuiet.start !== draftStart || savedQuiet.end !== draftEnd || savedQuiet.timeZone !== timeZone;
  const quietSaving = mutation.isPending && mutation.variables.change !== 'off' && 'quietHours' in mutation.variables.change;

  function isCurrentView(entry: DeliveryView | null): entry is DeliveryView {
    const profile = queryClient.getQueryState<{ id: string; household_id: string; timezone: string }>(queryKeys.profile);
    return entry?.scope === scope && view.current === entry && queryViewer === userId && navigation.isFocused() && isCurrentSession() &&
      profile?.status === 'success' && profile.fetchStatus !== 'paused' && profile.data?.id === userId && profile.data.household_id === householdId;
  }

  function verifiedQuietTimeZone(zone: string) {
    const profile = queryClient.getQueryState<{ timezone: string }>(queryKeys.profile);
    return profile?.status === 'success' && profile.fetchStatus === 'idle' && !profile.isInvalidated &&
      profile.data?.timezone === zone;
  }

  function showQuietResult(entry: DeliveryView, change: AlertQuietHoursUpdate, matches: boolean) {
    if (matches) setQuietDraft(null);
    setQuietNotice({ view: entry, change, status: matches ? change.start === null ? 'cleared' : 'saved' : 'different' });
  }

  async function retry(entry: DeliveryView | null, quietChange?: AlertQuietHoursUpdate) {
    if (!isCurrentView(entry) || reading.current || active.current) return;
    const attempt = {};
    reading.current = attempt;
    try {
      // A household change on another device can invalidate the time zone
      // without changing the saved schedule or posting a browser signal.
      const [result] = await Promise.all([
        preferences.refetch({ cancelRefetch: false }),
        quietChange ? queryClient.invalidateQueries({ queryKey: queryKeys.profile, exact: true }) : undefined,
      ]);
      if (!isCurrentView(entry) || reading.current !== attempt || !result.isSuccess || result.fetchStatus !== 'idle') return;
      if (quietChange) {
        showQuietResult(entry, quietChange, quietHoursMatch(result.data, quietChange));
        return;
      }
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
    const quietHours = change !== 'off' && 'quietHours' in change ? change.quietHours : null;
    const current = () => isCurrentView(entry) && (!quietHours || verifiedQuietTimeZone(quietHours.timeZone));
    const read = queryClient.getQueryState<AlertPreference[]>(key);
    if (disabled || (quietHours && quietUnconfirmed) || active.current || reading.current || !isCurrentView(entry) || !current() ||
        read?.status !== 'success' || read.fetchStatus !== 'idle' || read.isInvalidated || read.data !== preferences.data ||
        (change === 'off' && !optionalEmailsEnabled)) return;
    const controller = new AbortController();
    active.current = controller;
    if (quietHours) setQuietNotice(null);
    else setNotice(null);
    try {
      await mutation.mutateAsync({ change, signal: controller.signal, current });
    } catch {
      if (change !== 'off' && 'channel' in change && current()) setNotice({ view: entry, status: 'unconfirmed', change });
    } finally {
      // The response can be lost after the write commits. Check the saved
      // settings before accepting another change.
      if (isCurrentView(entry)) {
        // Email and quiet hours do not affect the inbox or account thresholds.
        // Read back the exact preferences even after an interrupted response.
        const checks = [queryClient.invalidateQueries({ queryKey: key, exact: true })];
        if (change !== 'off' && 'channel' in change && change.channel === 'in_app_enabled') {
          checks.push(queryClient.invalidateQueries({ queryKey: queryKeys.notifications, exact: true }));
        }
        await Promise.allSettled(checks);
      }
      if ((change === 'off' || quietHours) && isCurrentView(entry)) {
        const saved = queryClient.getQueryState<AlertPreference[]>(key);
        const verified = saved?.status === 'success' && saved.fetchStatus === 'idle' && !saved.isInvalidated
          ? saved.data : undefined;
        if (change === 'off') {
          // A second device may have opted back in while the reply was in transit.
          setNotice(verified && !hasOptionalEmails(verified)
            ? { view: entry, status: 'off' } : { view: entry, status: 'unconfirmed', change });
        } else if (quietHours) {
          if (verified && quietHoursMatch(verified, quietHours)) showQuietResult(entry, quietHours, true);
          else setQuietNotice({ view: entry, status: 'unconfirmed', change: quietHours });
        }
      }
      if (active.current === controller) active.current = null;
    }
  }

  function beginQuietEdit() {
    const entry = view.current;
    if (quietDisabled || !isCurrentView(entry)) return;
    const [start, end] = savedQuiet.kind === 'scheduled' ? [savedQuiet.start, savedQuiet.end] : QUIET_HOURS_PRESETS[0];
    setQuietNotice(null);
    setQuietDraft({ view: entry, basis: snapshotKey, start: formatAlertQuietTime(start), end: formatAlertQuietTime(end) });
  }

  function editQuietHours(change: Partial<Pick<QuietHoursDraft, 'start' | 'end'>>) {
    if (quietDisabled || !draft || staleDraft || !isCurrentView(draft.view)) return;
    setQuietDraft((previous) => previous?.view === draft.view && previous.basis === draft.basis ? { ...previous, ...change } : previous);
  }

  function saveQuietHours(clear = false) {
    if (quietDisabled || !timeZone) return;
    const input = { userId, householdId, timeZone, expected };
    if (clear && savedQuiet.kind !== 'off') void save({ quietHours: { ...input, start: null, end: null } });
    else if (!clear && draft && !staleDraft && quietChanged && draftStart && draftEnd && draftStart !== draftEnd) {
      void save({ quietHours: { ...input, start: draftStart, end: draftEnd } });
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
        {visibleNotice?.status === 'off' && !disabled && !optionalEmailsEnabled ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>Optional alert emails are off.</Text> : null}
      </> : null}
      {preferences.data ? (
        <View className="gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950 sm:p-4">
          <View className="flex-row items-start gap-3">
            <IconBadge name="moon-outline" size={36} />
            <View className="min-w-0 flex-1 gap-1">
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Quiet hours</Text>
              <Text className={detail}>Pause optional alert emails and supported phone notifications during a window you choose. In-app alerts and essential emails stay available.</Text>
              {savedQuiet.kind === 'scheduled' ? <>
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                  {formatAlertQuietTime(savedQuiet.start)} to {formatAlertQuietTime(savedQuiet.end)}{savedQuiet.end < savedQuiet.start ? ' the next day' : ''}
                </Text>
                <Text className={`${detail} web:[overflow-wrap:anywhere]`}>Saved time zone is {savedQuiet.timeZone}.</Text>
              </> : (
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                  {savedQuiet.kind === 'off' ? 'Off' : savedQuiet.kind === 'mixed'
                    ? 'Your alert topics have different saved schedules.'
                    : 'Some saved quiet hours couldn’t be displayed.'}
                </Text>
              )}
            </View>
          </View>
          {visibleQuietNotice?.status === 'unconfirmed' ? (
            <ErrorNotice message="Couldn’t confirm the quiet hours change. Check the saved schedule before saving again."
              onRetry={() => { void retry(visibleQuietNotice.view, visibleQuietNotice.change); }} />
          ) : null}
          {visibleQuietNotice && visibleQuietNotice.status !== 'unconfirmed' ? (
            <Text role="status" accessibilityLiveRegion="polite" className={detail}>
              {visibleQuietNotice.status === 'saved' ? 'Quiet hours saved.' : visibleQuietNotice.status === 'cleared'
                ? 'Quiet hours are off.' : 'Review your saved quiet hours before making another change.'}
            </Text>
          ) : null}
          {!profileRefreshing && !quietZoneReady ? <Text className={detail}>Verify your household time zone to change quiet hours.</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={draft ? 'Cancel' : savedQuiet.kind === 'off' ? 'Set quiet hours' : 'Edit quiet hours'} variant="secondary"
              expanded={Boolean(draft)} disabled={draft ? quietSaving : quietDisabled} onPress={() => {
                if (draft) setQuietDraft((previous) => previous?.view === draft.view ? null : previous);
                else beginQuietEdit();
              }} />
            {!draft && savedQuiet.kind !== 'off' ? <Button label="Turn off quiet hours" variant="ghost"
              disabled={quietDisabled} loading={quietSaving} onPress={() => saveQuietHours(true)} /> : null}
          </View>
          {draft ? (
            <View className="gap-3">
              <Text className={`${detail} web:[overflow-wrap:anywhere]`}>Saving uses your household time zone, {timeZone}. Enter a time like 10:00 PM or 22:00.</Text>
              {staleDraft ? <ErrorNotice message="The saved quiet hours changed. Cancel this edit and review the current schedule." /> : null}
              <View className="flex-row flex-wrap gap-2" accessibilityLabel="Overnight quiet hours presets">
                {QUIET_HOURS_PRESETS.map(([start, end]) => {
                  const startLabel = formatAlertQuietTime(start);
                  const endLabel = formatAlertQuietTime(end);
                  return <Button key={start} label={`${startLabel} to ${endLabel}`} variant="secondary"
                    disabled={quietDisabled || staleDraft} onPress={() => editQuietHours({ start: startLabel, end: endLabel })} />;
                })}
              </View>
              <View className="gap-2 sm:flex-row">
                <Field label="Start time" value={draft.start} onChangeText={(start) => editQuietHours({ start })}
                  error={draft.start.trim() && !draftStart ? 'Enter a time like 10:00 PM or 22:00.' : undefined}
                  autoComplete="off" autoCorrect={false} maxLength={12} editable={!quietDisabled && !staleDraft} className="sm:flex-1" />
                <Field label="End time" value={draft.end} onChangeText={(end) => editQuietHours({ end })}
                  error={draft.end.trim() && !draftEnd ? 'Enter a time like 7:00 AM or 07:00.'
                    : draftEnd && draftEnd === draftStart ? 'Choose an end time different from the start.' : undefined}
                  autoComplete="off" autoCorrect={false} maxLength={12} editable={!quietDisabled && !staleDraft} className="sm:flex-1" />
              </View>
              <Button label="Save quiet hours" className="self-start" onPress={() => saveQuietHours()} loading={quietSaving}
                disabled={quietDisabled || staleDraft || !quietChanged || !draftStart || !draftEnd || draftStart === draftEnd} />
            </View>
          ) : null}
        </View>
      ) : null}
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
