import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused, useNavigation } from 'expo-router';
import { Platform, Pressable, Text, View } from 'react-native';
import { Switch } from './Switch';
import { SessionSettings } from './settings/SessionSettings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  alertQuietHoursSnapshot,
  fetchAccountAlertSettings,
  fetchAlertDeliverySettings,
  fetchOptionalEmailConsentOffer,
  formatAlertQuietTime,
  formatBudgetAmount,
  isAlertEnabled,
  isOptionalAlertEmailKind,
  isValidTimeZone,
  parseAlertQuietTime,
  parseBudgetAmount,
  queryKeys,
  saveAccountAlertSettings,
  savedAlertQuietHours,
  setAlertEmailPreference,
  setAlertQuietHours,
  setInAppAlertPreference,
  turnOffAllAlertEmails,
  turnOffLegacyAlertEmails,
  type AccountAlertRuleRow,
  type AlertPreference,
  type AlertPreferenceKind,
  type AlertQuietHoursUpdate,
  type OptionalAlertEmailKind,
} from '@mintea/core';

import { useAuth, useClient } from '../lib/auth';
import { decimalFormAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { useInlineFocus } from '../lib/useInlineFocus';
import { Button, Card, ErrorNotice, Field, IconBadge, Skeleton } from './ui';

type Channel = 'in_app_enabled' | 'email_enabled';
type Scope = { userId: string; householdId: string; timeZone?: string; profileRefreshing?: boolean; narrow?: boolean };
type DeliveryChoice =
  | { kind: AlertPreferenceKind; channel: 'in_app_enabled'; enabled: boolean }
  | { kind: OptionalAlertEmailKind; channel: 'email_enabled'; enabled: boolean;
      expected: AlertPreference['email_choice_version']; reviewId?: string; expectedEmail?: string }
  | 'off';
type DeliveryChange = DeliveryChoice | { quietHours: AlertQuietHoursUpdate };
type DeliveryView = { scope: object };
type DeliveryNotice = { view: DeliveryView } & ({ status: 'unconfirmed'; change: DeliveryChoice } | { status: 'off' });
type QuietHoursNotice = { view: DeliveryView; change: AlertQuietHoursUpdate; status: 'unconfirmed' | 'saved' | 'cleared' | 'different' };
type QuietHoursDraft = { view: DeliveryView; basis: string; start: string; end: string };
type DeliverySettings = Awaited<ReturnType<typeof fetchAlertDeliverySettings>> & {
  emailOffer: Awaited<ReturnType<typeof fetchOptionalEmailConsentOffer>>;
};

const ALERT_TYPES: { kind: AlertPreferenceKind; label: string; description?: string }[] = [
  { kind: 'connection-health', label: 'Connection health' },
  { kind: 'budget', label: 'Budget updates' },
  { kind: 'family-membership', label: 'Family membership' },
  { kind: 'family-sharing', label: 'Shared account updates', description: 'When another member changes which accounts they share.' },
  { kind: 'duplicate-accounts', label: 'Possible duplicate accounts' },
  { kind: 'bill-due', label: 'Upcoming bills', description: 'On the due date and up to three days before.' },
  { kind: 'budget-funding-due', label: 'Savings deadlines', description: 'Up to seven days before a Budget target is due.' },
  { kind: 'budget-expense-due', label: 'Upcoming irregular expenses', description: 'Up to three days before the expense is due.' },
  { kind: 'weekly-review', label: 'Weekly review reminder', description: 'Mondays from 9 AM in your household’s time zone.' },
];
const EMAIL_ALERT_TYPES = ALERT_TYPES.filter(({ kind }) => isOptionalAlertEmailKind(kind))
  .map((topic) => {
    switch (topic.kind) {
      case 'connection-health': return { ...topic, description: 'When a bank needs attention.' };
      case 'budget': return { ...topic, description: 'Overspending or unassigned income.' };
      case 'family-membership': return { ...topic, description: 'When someone joins or leaves. A join that grants access to accounts you share is covered by a Family access notice.' };
      case 'weekly-review': return { ...topic, description: 'Up to one email per household week, eligible from Monday at 9 AM in your household’s time zone.' };
      default: return topic;
    }
  });
const QUIET_HOURS_PRESETS = [['22:00', '07:00'], ['23:00', '08:00']] as const;
const NO_PREFERENCES: readonly AlertPreference[] = [];

function selectedEmailTopics(rows: readonly AlertPreference[]) {
  return EMAIL_ALERT_TYPES.filter(({ kind }) => rows.some((row) => row.notification_kind === kind && row.email_enabled));
}

function matchesChoice(rows: readonly AlertPreference[], choice: DeliveryChoice) {
  if (choice === 'off') return selectedEmailTopics(rows).length === 0;
  const enabled = choice.channel === 'in_app_enabled'
    ? isAlertEnabled(choice.kind, rows)
    : rows.some((row) => row.notification_kind === choice.kind && row.email_enabled);
  return enabled === choice.enabled;
}

function quietHoursMatch(rows: readonly AlertPreference[], change: AlertQuietHoursUpdate) {
  const saved = savedAlertQuietHours(alertQuietHoursSnapshot(rows));
  if (change.start === null) return saved.kind === 'off';
  return saved.kind === 'scheduled' && saved.start === change.start && saved.end === change.end && saved.timeZone === change.timeZone;
}

const MAX_THRESHOLD_CENTS = 1_000_000_000_000;
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const narrowCard = 'gap-[16px] p-[12px]';
const narrowSection = 'gap-[12px] border-t border-ink-200 pt-[16px] dark:border-ink-700';
const narrowButton = 'w-full !px-[12px] !py-[8px] web:!min-h-[48px]';

function DeliveryPreferences({ userId, householdId, timeZone, profileRefreshing, narrow }: Scope) {
  const { client, queryViewer, session, sessionScope, isCurrentSession } = useAuth();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const focus = useInlineFocus<'quiet-result' | 'quiet-retry' | 'topics' | 'email-result' | 'email-retry'>();
  const active = useRef<AbortController | null>(null);
  const reading = useRef<object | null>(null);
  const wasFocused = useRef(focused);
  const email = queryViewer === userId && session?.user.id === userId ? session.user.email : undefined;
  const scope = useMemo(() => ({}), [email, focused, householdId, queryClient, queryViewer, sessionScope, timeZone, userId]);
  const view = useRef<DeliveryView | null>(null);
  const [notice, setNotice] = useState<DeliveryNotice | null>(null);
  const [quietNotice, setQuietNotice] = useState<QuietHoursNotice | null>(null);
  const [quietDraft, setQuietDraft] = useState<QuietHoursDraft | null>(null);
  const key = [...queryKeys.notifications, 'preferences', userId] as const;
  const preferences = useQuery<DeliverySettings>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const [settings, emailOffer] = await Promise.all([
        fetchAlertDeliverySettings(client, userId, signal), fetchOptionalEmailConsentOffer(client, signal),
      ]);
      return { ...settings, emailOffer };
    },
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
      focus.cancel();
      active.current?.abort();
      active.current = null;
      reading.current = null;
    };
  }, [focused, scope, focus.cancel]);
  useLayoutEffect(() => {
    if (focused && !wasFocused.current) {
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.notifications, 'preferences', userId], exact: true });
    }
    wasFocused.current = focused;
  }, [focused, queryClient, userId]);
  const mutation = useMutation({
    meta: { refreshOnError: true },
    mutationFn: ({ change, signal, current, versionedEmailChoices }: {
      change: DeliveryChange; signal: AbortSignal; current: () => boolean; versionedEmailChoices: boolean;
    }) => {
      if (!current()) throw new Error('Your alert preferences changed. Open Preferences again.');
      if (change === 'off') return versionedEmailChoices
        ? turnOffAllAlertEmails(client, userId, householdId, signal)
        : turnOffLegacyAlertEmails(client, userId, null, signal);
      if ('quietHours' in change) return setAlertQuietHours(client, change.quietHours, signal);
      if (change.channel === 'email_enabled') {
        const { kind, enabled, expected, reviewId, expectedEmail } = change;
        if (!versionedEmailChoices) {
          if (enabled) throw new Error('Turning on optional alert emails is temporarily unavailable.');
          return turnOffLegacyAlertEmails(client, userId, kind, signal);
        }
        return setAlertEmailPreference(client, { userId, householdId, kind, enabled, expected, ...(enabled ? { reviewId, expectedEmail } : {}) }, signal);
      }
      return setInAppAlertPreference(client, userId, change.kind, change.enabled, signal);
    },
  });
  const rows = preferences.data?.rows ?? NO_PREFERENCES;
  const versionedEmailChoices = preferences.data?.versionedEmailChoices ?? false;
  const offer = versionedEmailChoices ? preferences.data?.emailOffer : null;
  const emailOffer = email && offer !== 'paused' ? offer : null;
  const emailPaused = offer === 'paused' && preferences.isSuccess && !preferences.isFetching && !preferences.isPaused;
  const selectedTopics = selectedEmailTopics(rows);
  const optionalEmailsEnabled = selectedTopics.length > 0;
  const visibleNotice = notice?.view.scope === scope ? notice : null;
  useLayoutEffect(() => {
    if (notice && !visibleNotice) setNotice(null);
  }, [notice, visibleNotice]);
  const disabled = !preferences.isSuccess || preferences.isFetching || preferences.isPaused || mutation.isPending || queryViewer !== userId;
  const saving = mutation.isPending || preferences.isFetching;
  // A background refresh must not unmount the focused confirmation. Use
  // the latest verified choices, including changes made from another tab.
  const optOutResult = saving ? 'Checking saved email choices…'
    : disabled ? 'Check your saved choices before making another change.'
    : optionalEmailsEnabled ? 'Your email choices changed. Review the topics above.'
    : 'Optional alert emails are off.';
  const selection = mutation.isPending ? 'Saving…' : preferences.isFetching ? 'Checking…'
    : disabled ? null : !optionalEmailsEnabled ? 'All topics off'
    : !emailOffer ? `${selectedTopics.length} of ${EMAIL_ALERT_TYPES.length} saved`
    : selectedTopics.length === 1 && selectedTopics[0].kind === 'weekly-review' ? 'Weekly only'
    : `${selectedTopics.length} of ${EMAIL_ALERT_TYPES.length} on`;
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
    const origin = focus.captureOrigin();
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
        focus.request('quiet-result', origin);
        showQuietResult(entry, quietChange, quietHoursMatch(result.data.rows, quietChange));
        return;
      }
      focus.request(visibleNotice?.status === 'unconfirmed' && visibleNotice.change === 'off' && matchesChoice(result.data.rows, 'off')
        ? 'email-result' : 'topics', origin);
      setNotice((pending) => {
        if (pending?.view !== entry || pending.status !== 'unconfirmed') return pending;
        return pending.change === 'off' && matchesChoice(result.data.rows, 'off') ? { view: entry, status: 'off' } : null;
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
    const read = queryClient.getQueryState<DeliverySettings>(key);
    if (disabled || (quietHours && quietUnconfirmed) || active.current || reading.current || !isCurrentView(entry) || !current() ||
        read?.status !== 'success' || read.fetchStatus !== 'idle' || read.isInvalidated || read.data !== preferences.data ||
        (change === 'off' && !optionalEmailsEnabled)) return;
    const controller = new AbortController();
    const origin = focus.captureOrigin();
    active.current = controller;
    if (quietHours) setQuietNotice(null);
    else setNotice(null);
    try {
      await mutation.mutateAsync({ change, signal: controller.signal, current, versionedEmailChoices });
    } catch {
      // The same readback below can confirm a committed write after a lost response.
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
      if (isCurrentView(entry)) {
        const saved = queryClient.getQueryState<DeliverySettings>(key);
        const verified = saved?.status === 'success' && saved.fetchStatus === 'idle' && !saved.isInvalidated
          ? saved.data?.rows : undefined;
        if (change !== 'off' && 'quietHours' in change) {
          const matches = !!verified && quietHoursMatch(verified, change.quietHours);
          focus.request(matches ? 'quiet-result' : 'quiet-retry', origin);
          if (matches) showQuietResult(entry, change.quietHours, true);
          else setQuietNotice({ view: entry, status: 'unconfirmed', change: change.quietHours });
        } else {
          // A second device may have opted back in while the reply was in transit.
          const matches = !!verified && matchesChoice(verified, change);
          if (!matches) {
            focus.request('email-retry', origin);
            setNotice({ view: entry, status: 'unconfirmed', change });
          } else if (change === 'off') {
            focus.request('email-result', origin);
            setNotice({ view: entry, status: 'off' });
          }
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
    const preference = rows.find((row) => row.notification_kind === kind);
    const emailStartUnavailable = channel === 'email_enabled' && !emailOffer && !preference?.email_enabled;
    return <View key={kind} className="min-h-[56px] flex-row flex-wrap items-center gap-x-[12px] gap-y-[4px] border-t border-ink-100 py-[8px] dark:border-ink-800">
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{label}</Text>
        {!narrow && description ? <Text className={detail}>{description}</Text> : null}
      </View>
      <Switch accessibilityLabel={`${label} ${channel === 'email_enabled' ? 'by email' : 'in app'}`}
        accessibilityHint={description}
        value={channel === 'in_app_enabled' ? isAlertEnabled(kind, rows) : preference?.email_enabled ?? false}
        disabled={emailStartUnavailable || (disabled && !(Platform.OS === 'web' && saving))}
        aria-disabled={disabled || emailStartUnavailable || undefined} aria-busy={saving || undefined}
        onValueChange={(enabled) => {
          if (channel === 'in_app_enabled') void save({ kind, channel, enabled });
          else if (isOptionalAlertEmailKind(kind) && (enabled ? emailOffer : preference?.email_enabled)) {
            void save({ kind, channel, enabled, expected: preference?.email_choice_version ?? null,
              ...(enabled ? { reviewId: emailOffer?.review_id, expectedEmail: email } : {}) });
          }
        }}
        trackColor={{ true: colors.accent }} />
      {narrow && description ? <Text className={`w-full ${detail}`}>{description}</Text> : null}
    </View>;
  }

  return (
    <Card className={narrow ? narrowCard : 'gap-3 p-4 sm:p-5'}>
      <View className="gap-1">
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text ref={focus.target('topics')} tabIndex={-1} accessibilityRole="header" aria-level={2} className={`${heading} shrink`}>Optional alert emails</Text>
          {selection ? (
            <View className={emailOffer && optionalEmailsEnabled && !disabled ? 'rounded-full bg-mint-50 px-3 py-1 dark:bg-mint-950' : 'rounded-full bg-ink-100 px-3 py-1 dark:bg-ink-800'}>
              <Text className={emailOffer && optionalEmailsEnabled && !disabled ? 'text-xs font-semibold text-mint-800 dark:text-mint-200' : 'text-xs font-semibold text-ink-700 dark:text-ink-200'}>{selection}</Text>
            </View>
          ) : null}
        </View>
        {email ? (
          <SessionSettings hasDrafts={Boolean(draft)} alertPreferencesSwitch>
            <Text className={`min-w-0 max-w-full shrink ${detail} web:[overflow-wrap:anywhere]`}>Signed in as {email}</Text>
          </SessionSettings>
        ) : null}
        {emailPaused ? (
          <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">Optional email delivery is paused. You can still turn off saved topics.</Text>
        ) : null}
        <Text className={detail}>When available, Mintea starts sending at most 1 new optional email in any 24 hours and 3 in any 7 days across all four topics. Emails can reach your inbox later.</Text>
        {emailOffer ? <Text className={detail}>Connection, budget and Family emails can go out at the next delivery check after an event.</Text> : null}
        <Text className={detail}>Security emails and messages you request are separate.</Text>
      </View>
      {preferences.isPending ? <Skeleton className="h-24" /> : null}
      {visibleNotice?.status === 'unconfirmed' ? <ErrorNotice message="Could not confirm the change. Check the saved preferences before trying again."
        retryRef={focus.target('email-retry')} onRetry={() => { void retry(visibleNotice.view); }} /> : preferences.isError || preferences.isPaused ?
        <ErrorNotice message="Could not load delivery preferences." onRetry={() => { void retry(view.current); }} /> : null}
      {preferences.data ? <>
        {emailOffer ? <Text className={detail}>Turn on a topic to receive optional Mintea alerts from {emailOffer.legal_name}, {emailOffer.postal_address}.
          Changing your account email turns these topics off. Unsubscribe here or from an email. For help, contact {emailOffer.reply_to}.</Text>
          : !emailPaused && !preferences.isFetching && preferences.isSuccess ?
            <Text className={detail}>You can turn optional emails off. Turning them on is temporarily unavailable. Saved choices don’t confirm delivery.</Text> : null}
        <View>{EMAIL_ALERT_TYPES.map((topic) => preferenceSwitch(topic, 'email_enabled'))}</View>
        <Button label="Turn off optional alert emails" variant="secondary" className={narrow ? narrowButton : 'self-start'}
          disabled={disabled || !optionalEmailsEnabled} loading={mutation.isPending && mutation.variables.change === 'off'}
          onPress={() => { void save('off'); }} />
        {visibleNotice?.status === 'off' ? (
          <Text ref={focus.target('email-result')} tabIndex={-1} role="status" accessibilityLiveRegion="polite"
            aria-busy={saving || undefined} className={detail}>{optOutResult}</Text>
        ) : null}
      </> : null}
      {preferences.data ? (
        <View className={narrow ? narrowSection : 'gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950 sm:p-4'}>
          <View className="flex-row items-start gap-3">
            {!narrow ? <IconBadge name="moon-outline" size={36} /> : null}
            <View className="min-w-0 flex-1 gap-1">
              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Quiet hours</Text>
              <Text className={detail}>Quiet hours pause new optional emails, including urgent bank alerts, and new phone notifications. Messages already on their way can still arrive. Afterward, Mintea checks which alerts are still eligible. You can still check Alerts, and quiet hours don’t affect requested or security emails.</Text>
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
              retryRef={focus.target('quiet-retry')} onRetry={() => { void retry(visibleQuietNotice.view, visibleQuietNotice.change); }} />
          ) : null}
          {visibleQuietNotice && visibleQuietNotice.status !== 'unconfirmed' ? (
            <Text ref={focus.target('quiet-result')} tabIndex={-1} role="status" accessibilityLiveRegion="polite" className={detail}>
              {visibleQuietNotice.status === 'saved' ? 'Quiet hours saved.' : visibleQuietNotice.status === 'cleared'
                ? 'Quiet hours are off.' : 'Review your saved quiet hours before making another change.'}
            </Text>
          ) : null}
          {!profileRefreshing && !quietZoneReady ? <Text className={detail}>Verify your household time zone to change quiet hours.</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={draft ? 'Cancel' : savedQuiet.kind === 'off' ? 'Set quiet hours' : 'Edit quiet hours'} variant="secondary"
              className={narrow ? narrowButton : ''}
              expanded={Boolean(draft)} disabled={draft ? quietSaving : quietDisabled} onPress={() => {
                if (draft) setQuietDraft((previous) => previous?.view === draft.view ? null : previous);
                else beginQuietEdit();
              }} />
            {!draft && savedQuiet.kind !== 'off' ? <Button label="Turn off quiet hours" variant="ghost"
              className={narrow ? narrowButton : ''}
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
                    className={narrow ? narrowButton : ''}
                    disabled={quietDisabled || staleDraft} onPress={() => editQuietHours({ start: startLabel, end: endLabel })} />;
                })}
              </View>
              <View className={narrow ? 'gap-[12px]' : 'gap-2 sm:flex-row'}>
                <Field compact={narrow} label="Start time" value={draft.start} onChangeText={(start) => editQuietHours({ start })}
                  error={draft.start.trim() && !draftStart ? 'Enter a time like 10:00 PM or 22:00.' : undefined}
                  autoComplete="off" autoCorrect={false} maxLength={12} editable={!quietDisabled && !staleDraft} className={narrow ? '' : 'sm:flex-1'} />
                <Field compact={narrow} label="End time" value={draft.end} onChangeText={(end) => editQuietHours({ end })}
                  error={draft.end.trim() && !draftEnd ? 'Enter a time like 7:00 AM or 07:00.'
                    : draftEnd && draftEnd === draftStart ? 'Choose an end time different from the start.' : undefined}
                  autoComplete="off" autoCorrect={false} maxLength={12} editable={!quietDisabled && !staleDraft} className={narrow ? '' : 'sm:flex-1'} />
              </View>
              <Button label="Save quiet hours" className={narrow ? narrowButton : 'self-start'} onPress={() => saveQuietHours()} loading={quietSaving}
                disabled={quietDisabled || staleDraft || !quietChanged || !draftStart || !draftEnd || draftStart === draftEnd} />
            </View>
          ) : null}
        </View>
      ) : null}
      <View className={narrow ? narrowSection : 'flex-row items-start gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-700 dark:bg-ink-950'}>
        {!narrow ? <IconBadge name="shield-checkmark-outline" size={36} /> : null}
        <View className={narrow ? 'gap-1' : 'min-w-0 flex-1 gap-1'}>
          <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Family access notices</Text>
          <Text className={detail}>In-app notices are always on when your Family role changes or a new member gains access to accounts you share.</Text>
          <Text className={detail}>When Family access email is available, Mintea may email your verified address even when optional alert emails are off. Family access notices are outside the optional email limits. Check Alerts for every change.</Text>
        </View>
      </View>
      {preferences.data ? <>
        <View className="gap-1">
          <Text accessibilityRole="header" aria-level={2} className={heading}>In-app alerts</Text>
          <Text className={detail}>Choose what appears in Alerts. Phone notifications use these choices when available.</Text>
        </View>
        <View>{ALERT_TYPES.map((topic) => preferenceSwitch(topic, 'in_app_enabled'))}</View>
      </> : null}
    </Card>
  );
}

function ThresholdFields({
  account, rule, userId, onSaved, narrow,
}: {
  narrow?: boolean;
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
    <View className={narrow ? narrowSection : 'gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950 sm:p-4'}>
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{account.name} · {currency}</Text>
      <View className={narrow ? 'gap-[12px]' : 'flex-row flex-wrap gap-3'}>
        {account.is_asset ? (
          <Field
            compact={narrow} className={narrow ? '' : 'min-w-[140px] flex-1'}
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
          compact={narrow} className={narrow ? '' : 'min-w-[140px] flex-1'}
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
        className={narrow ? narrowButton : 'self-start'}
        disabled={!changed || stale || lowError || largeError}
        loading={mutation.isPending}
        onPress={() => mutation.mutate()}
      />
    </View>
  );
}

function AccountAlertSettings({ userId, householdId, narrow }: Scope) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState<string | null>(null);
  const key = [...queryKeys.notifications, 'account-rules', userId, householdId] as const;
  const settings = useQuery({ queryKey: key, queryFn: () => fetchAccountAlertSettings(client, userId, householdId) });
  const accounts = settings.data?.accounts.filter((account) => /^[A-Z]{3}$/i.test(account.currency)) ?? [];
  const account = accounts.find(({ id }) => id === accountId) ?? accounts[0];

  return (
    <Card className={narrow ? narrowCard : 'gap-3 p-4 sm:p-5'}>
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
            narrow={narrow}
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
