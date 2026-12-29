import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter, type Href } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  buildAlertInbox,
  countUnreadNotifications,
  dismissNotification,
  dismissNotificationEvent,
  evaluateNotifications,
  markNotificationRead,
  markNotificationUnread,
  inboxDueDate,
  inboxFocusAfterAction,
  inboxFocusTarget,
  isBudgetReminderKind,
  parseBudgetReminderTarget,
  notificationsQuery,
  profileQuery,
  queryKeys,
  toIsoDateInTimeZone,
  type BillReminderTarget,
  type ConnectionNotificationSeverity,
  type InAppNotification,
  type InAppNotificationInbox,
  type NotificationStateScope,
} from '@mintea/core';

import { ProfileShortcut } from '../../components/AppNavigation';
import { useAuth } from '../../lib/auth';
import { stageBillAlert } from '../../lib/billAlertHandoff';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { AlertPreferences } from '../../components/AlertPreferences';
import {
  EmptyState,
  ErrorNotice,
  IconButton,
  Loading,
  Screen,
  SegmentedControl,
  Title,
} from '../../components/ui';
import { NotificationCard, NotificationGroupCard } from '../../components/Notifications';

type NotificationAction = 'read' | 'unread' | 'snooze' | 'dismiss';
type AlertPane = 'inbox' | 'preferences';
type AlertDestination = { href: Href; billTarget?: BillReminderTarget };
const noNotices: InAppNotification[] = [];
const closedGroups: ReadonlySet<string> = new Set();

function availableNotices(inbox: InAppNotificationInbox, fetching: boolean) {
  // A background retry can replace optional alerts. The verified Family
  // access events are durable and belong to the same reader and household.
  return inbox.incomplete && fetching ? inbox.notices.filter(({ kind }) => kind === 'family-access') : inbox.notices;
}

const PANES: { value: AlertPane; label: string }[] = [
  { value: 'inbox', label: 'Inbox' },
  { value: 'preferences', label: 'Preferences' },
];

function destinationFor(notification: InAppNotification): AlertDestination | null {
  const { kind, href } = notification;
  if (isBudgetReminderKind(kind)) {
    const target = 'budgetTarget' in notification && notification.budgetTarget
      ? parseBudgetReminderTarget(notification.budgetTarget) : null;
    return target ? { href: { pathname: '/(tabs)/budget', params: { fromBudgetAlert: '1', ...target } } } : null;
  }
  if (kind === 'bill-due' && href === '/(tabs)/bills') {
    if ('billTarget' in notification && notification.billTarget) {
      const { planId, nominalDate, date } = notification.billTarget;
      return { href, billTarget: { planId, nominalDate, date } };
    }
    return { href: { pathname: href, params: { fromOverview: 'calendar', billDay: inboxDueDate(notification) ?? undefined } } };
  }
  if (href === '/family') {
    if (kind === 'family-access' || kind === 'family-membership') return { href: { pathname: '/family', params: { task: 'people' } } };
    if (kind === 'family-sharing') return { href: { pathname: '/family', params: { task: 'shared-money' } } };
  }
  return { href: href as Href };
}

function connectionSeverity({ key, severity }: InAppNotification): ConnectionNotificationSeverity | undefined {
  if ((key === 'condition:connection-reconnect' || key === 'condition:connection-stale') &&
      (severity === 'warning' || severity === 'critical')) return severity;
  return undefined;
}

export default function Notifications() {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const { width, fontScale } = useWindowDimensions();
  const [columnWidth, setColumnWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  // The sidebar and enlarged browser text can both narrow the usable column.
  const narrow = (columnWidth || width) / Math.max(1, fontScale, webTextScale) < 320;
  const router = useRouter();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const profile = useQuery(profileQuery(client));
  const userId = session?.user.id;
  const householdId = profile.data?.id === userId ? profile.data?.household_id : undefined;
  const params = useLocalSearchParams<{ pane?: string | string[] }>();
  const knownParams = Object.entries(params).every(([name, value]) => name === 'pane' || value === undefined);
  const pane: AlertPane = knownParams && params.pane === 'preferences' ? 'preferences' : 'inbox';
  const notifications = useQuery(notificationsQuery(client, pane === 'inbox'));
  const inboxScope = useMemo(() => ({ pending: new Set<string>() }), [userId, householdId, sessionScope]);
  const [checkedScope, setCheckedScope] = useState<typeof inboxScope | null>(null);
  const focusScope = useMemo(() => ({ inboxScope, pane }), [inboxScope, pane]);
  const timeZone = householdId ? profile.data?.timezone : undefined;
  const heading = useRef<Text>(null);
  const controls = useRef(new Map<string, View>());
  const registerControl = useCallback((key: string, control: View | null) => {
    if (control) controls.current.set(key, control);
    else controls.current.delete(key);
  }, []);
  const nativeControl = useCallback((key: string) => controls.current.get(key), []);
  const [expansion, setExpansion] = useState<{ scope: object; keys: ReadonlySet<string> }>();
  const expanded = expansion?.scope === inboxScope ? expansion.keys : closedGroups;
  const latestInbox = useRef<{ scope: object; expanded: ReadonlySet<string> } | null>(null);
  useLayoutEffect(() => {
    latestInbox.current = { scope: inboxScope, expanded };
    return () => { latestInbox.current = null; };
  }, [inboxScope, expanded]);
  const toggleGroup = (key: string) => {
    setExpansion((current) => {
      const next = new Set(current?.scope === inboxScope ? current.keys : closedGroups);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { scope: inboxScope, keys: next };
    });
  };
  const openRequest = useRef(0);
  useLayoutEffect(() => { openRequest.current += 1; }, [pane]);
  const profileUnavailable = profile.isError || profile.isPaused || (profile.isSuccess && !householdId);
  const inbox = notifications.data;
  const matchesScope = inbox && inbox.scope.userId === userId && inbox.scope.householdId === householdId;
  const checkingVisibility = checkedScope !== inboxScope;
  const recheckingOptional = inbox?.incomplete === true && notifications.isFetching;
  const inboxUnavailable = notifications.isError || notifications.isPaused ||
    (!checkingVisibility && notifications.isSuccess && !matchesScope);
  const unavailable = !householdId || profileUnavailable || inboxUnavailable || !isCurrentSession();
  const parsed = unavailable || checkingVisibility || !matchesScope ? noNotices : availableNotices(inbox, notifications.isFetching);
  const sections = useMemo(() => buildAlertInbox(parsed), [parsed]);
  const loading = !notifications.isError && !notifications.isPaused && !profileUnavailable &&
    (checkingVisibility || notifications.isPending || profile.isPending || (recheckingOptional && !sections.length));
  const incomplete = !unavailable && !checkingVisibility && !recheckingOptional && inbox?.incomplete;
  const unread = countUnreadNotifications(parsed);
  const refresh = useMutation({
    mutationFn: () => evaluateNotifications(client),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  });

  useFocusEffect(useCallback(() => {
    // A direct preference link should not generate or poll the inbox.
    // The sidebar owns its badge. Recheck visibility on return to Inbox.
    if (pane !== 'inbox') return;
    let active = true;
    let generation = 0;
    const verify = () => {
      const requested = ++generation;
      setCheckedScope(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications, exact: true })
        .finally(() => { if (active && requested === generation) setCheckedScope(inboxScope); });
    };
    verify();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') verify();
      else {
        generation += 1;
        openRequest.current += 1;
        setCheckedScope(null);
      }
    });
    return () => {
      active = false;
      openRequest.current += 1;
      subscription.remove();
      setCheckedScope(null);
    };
  }, [inboxScope, pane, queryClient]));
  const [actionError, setActionError] = useState<{ scope: object; message: string }>();
  const [pending, setPending] = useState<{ scope: object; keys: ReadonlySet<string> }>();
  const accountScope = userId && householdId ? { userId, householdId } : null;
  const canAct = () => {
    if (!accountScope || latestInbox.current?.scope !== inboxScope || !isCurrentSession()) return false;
    const currentProfile = queryClient.getQueryState<typeof profile.data>(queryKeys.profile);
    return currentProfile?.status === 'success' && currentProfile.fetchStatus !== 'paused' &&
      currentProfile.data?.id === accountScope.userId && currentProfile.data?.household_id === accountScope.householdId;
  };
  const stateMutation = useMutation({
    mutationFn: ({ key, action, scope, severity, allowed }: {
      key: string; action: NotificationAction; scope: NotificationStateScope;
      severity?: ConnectionNotificationSeverity; allowed: () => boolean;
    }) => {
      if (!allowed()) throw new Error('Your alert workspace changed. Open Alerts again.');
      const now = new Date();
      if (action === 'read') return markNotificationRead(client, key, now, scope, severity);
      if (action === 'unread') return markNotificationUnread(client, key, scope);
      if (action === 'dismiss') return dismissNotificationEvent(client, key, now, scope);
      return dismissNotification(client, key, now, scope);
    },
  });
  const { idFor, remember, restoreAfterUpdate } = useEvidenceFocus(focusScope,
    pane === 'inbox' && !loading && !unavailable, heading, nativeControl);
  const cachedNotices = () => {
    const cached = queryClient.getQueryState<InAppNotificationInbox>(queryKeys.notifications);
    const data = cached?.data;
    return cached?.status === 'success' && cached.fetchStatus !== 'paused' && data &&
      data.scope.userId === userId && data.scope.householdId === householdId
      ? availableNotices(data, cached.fetchStatus === 'fetching') : noNotices;
  };
  const refreshInbox = () => { void queryClient.invalidateQueries({ queryKey: queryKeys.notifications, exact: true }); };
  const refreshChangedConnection = () => {
    setActionError({ scope: inboxScope, message: 'This bank alert changed. Review your alerts and try again.' });
    refreshInbox();
  };
  const currentNotice = (key: string) => {
    return cachedNotices().find((notice) => notice.key === key && !notice.isDismissed &&
      (!('resolvedAt' in notice) || notice.resolvedAt === null));
  };

  const saveAction = async (key: string, action: NotificationAction, scope: NotificationStateScope,
    severity?: ConnectionNotificationSeverity) => {
    inboxScope.pending.add(key);
    setPending({ scope: inboxScope, keys: new Set(inboxScope.pending) });
    try {
      const saved = await stateMutation.mutateAsync({ key, action, scope, severity, allowed: canAct });
      if (!canAct()) return false;
      const current = currentNotice(key);
      if (severity && current?.severity !== severity) {
        refreshChangedConnection();
        return false;
      }
      // Use the confirmed write for the card and focus target while the inbox refreshes.
      if (current) {
        queryClient.setQueryData<InAppNotificationInbox>(queryKeys.notifications, (inbox) => inbox && ({
          ...inbox,
          notices: inbox.notices.flatMap((notice) => {
            if (notice.key !== key) return [notice];
            if (action === 'snooze' || action === 'dismiss') return [];
            return [{ ...notice, readAt: saved.read_at, isUnread: !saved.read_at }];
          }),
        }));
      }
      return true;
    } catch (caught) {
      if (canAct()) {
        setActionError({
          scope: inboxScope,
          message: caught instanceof Error ? caught.message : 'Could not update this notification',
        });
        if (severity) refreshInbox();
      }
      return false;
    } finally {
      inboxScope.pending.delete(key);
      setPending((current) => current?.scope === inboxScope
        ? { scope: inboxScope, keys: new Set(inboxScope.pending) } : current);
    }
  };

  const openNotification = async (notification: InAppNotification) => {
    const { key, kind } = notification;
    if (!accountScope || !canAct() || !navigation.isFocused() || inboxScope.pending.has(key)) return;
    const request = ++openRequest.current;
    setActionError(undefined);
    const unavailableTarget = () => setActionError({
      scope: inboxScope,
      message: isBudgetReminderKind(kind)
        ? 'This Budget reminder is unavailable. Refresh your alerts and try again.'
        : 'This alert is unavailable. Refresh your alerts and try again.',
    });
    const destination = destinationFor(notification);
    const reviewed = JSON.stringify(destination);
    const before = currentNotice(key);
    const severity = connectionSeverity(notification);
    if (severity && before?.severity !== severity) {
      refreshChangedConnection();
      return;
    }
    if (!destination || before?.kind !== kind || JSON.stringify(destinationFor(before)) !== reviewed) {
      unavailableTarget();
      return;
    }
    const needsRead = before.isUnread || severity !== undefined;
    if (needsRead && !await saveAction(key, 'read', accountScope, severity)) return;
    if (!canAct()) return;
    try {
      const latest = latestInbox.current;
      if (request !== openRequest.current || !latest || !navigation.isFocused()) return;
      const after = currentNotice(key);
      if (after?.kind !== kind || (severity && after.severity !== severity) || JSON.stringify(destinationFor(after)) !== reviewed) {
        unavailableTarget();
        return;
      }
      remember(key, inboxFocusTarget(buildAlertInbox(cachedNotices()), latest.expanded, key));
      if (destination.billTarget) {
        const billAlert = stageBillAlert(accountScope, destination.billTarget);
        router.push({ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billAlert } });
      } else {
        router.push(destination.href);
      }
    } finally {
      if (needsRead && isCurrentSession()) refreshInbox();
    }
  };

  const changeNotification = async (notification: InAppNotification, action: NotificationAction) => {
    const { key } = notification;
    if (!accountScope || !canAct() || !navigation.isFocused() || inboxScope.pending.has(key)) return;
    const before = currentNotice(key);
    if (!before) return;
    const request = ++openRequest.current;
    setActionError(undefined);
    const severity = action === 'read' ? connectionSeverity(notification) : undefined;
    if (severity && before.severity !== severity) {
      refreshChangedConnection();
      return;
    }
    if (!await saveAction(key, action, accountScope, severity) || !canAct()) return;
    const latest = latestInbox.current;
    if (request === openRequest.current && latest && navigation.isFocused()) {
      restoreAfterUpdate(inboxFocusAfterAction(sections, buildAlertInbox(cachedNotices()), latest.expanded, key));
    }
    refreshInbox();
  };

  const card = (notification: InAppNotification) => (
    <NotificationCard key={notification.key} actionId={idFor(notification.key)} timeZone={timeZone}
      actionRef={(control) => registerControl(notification.key, control)} notification={notification}
      busy={pending?.scope === inboxScope && pending.keys.has(notification.key)}
      onOpen={(current) => void openNotification(current)}
      onToggleRead={(current) => void changeNotification(current, current.isUnread ? 'read' : 'unread')}
      onDismiss={(current) => void changeNotification(current, current.class === 'event' ? 'dismiss' : 'snooze')} />
  );

  // An inaccessible calendar can also arrive as a failed alerts query.
  // Use the current profile to send the view to the route's recovery UI.
  if (timeZone) toIsoDateInTimeZone(new Date(), timeZone);

  return (
    <Screen scroll={pane === 'preferences' ? 'form' : true} maxWidth="3xl">
      <View onLayout={({ nativeEvent }) => setColumnWidth(nativeEvent.layout.width)}
        className={narrow ? 'gap-[12px] p-[12px]' : 'gap-3 px-4 pb-4 pt-4 sm:gap-4 sm:pt-6'}>
        {Platform.OS === 'web' ? (
          <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
            onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
        ) : null}
        <View className="min-h-[44px] flex-row flex-wrap items-center justify-between gap-[12px]">
          <View className="min-w-0 max-w-full grow">
            <Title ref={heading} compact={narrow}>Alerts</Title>
            {pane === 'inbox' && unread > 0 ? <Text accessibilityLiveRegion="polite"
              className="text-sm leading-5 text-ink-600 dark:text-ink-300">{unread} unread {unread === 1 ? 'alert' : 'alerts'}</Text> : null}
          </View>
          {pane === 'inbox' ? (
            <IconButton name="refresh-outline" label={refresh.isPending ? 'Refreshing alerts' : 'Refresh alerts'} disabled={refresh.isPending}
              onPress={() => refresh.mutate()} />
          ) : null}
          <ProfileShortcut placement="header" current="notifications" />
        </View>
        <SegmentedControl options={PANES} value={pane} compact={narrow} columns={narrow ? 1 : undefined} onChange={(next) => {
          if (next === pane) return;
          openRequest.current += 1;
          if (knownParams) router.setParams({ pane: next });
          else router.replace({ pathname: '/(tabs)/notifications', params: { pane: next } });
        }} className="w-full sm:max-w-xs" />
        {pane === 'preferences' ? (
          profileUnavailable ? <ErrorNotice message="Could not load your alert preferences." onRetry={() => { void profile.refetch(); }} /> :
            userId && householdId ? <AlertPreferences key={`${userId}:${householdId}`} userId={userId} householdId={householdId} narrow={narrow}
              timeZone={profile.isSuccess && !profile.isPlaceholderData ? timeZone : undefined} profileRefreshing={profile.isFetching} /> :
              <Loading label="Loading preferences…" />
        ) : (
          <>
            {actionError?.scope === inboxScope ? <ErrorNotice message={actionError.message} /> : null}
            {refresh.error ? <ErrorNotice message="Could not update all alerts. Check your connection and try again." /> : null}
            {loading ? <Loading label="Checking your alerts…" /> : null}
            {profileUnavailable ? <ErrorNotice message="Could not verify your household." onRetry={() => { void profile.refetch(); }} /> : null}
            {inboxUnavailable ? <ErrorNotice message="Could not load your alerts." onRetry={() => { void notifications.refetch(); }} /> : null}
            {incomplete ? <ErrorNotice message="Some alerts could not be checked. Showing alerts Mintea could verify."
              onRetry={() => { void notifications.refetch(); }} /> : null}
            {notifications.isSuccess && !unavailable && !loading && !incomplete && !sections.length ? (
              <EmptyState icon="checkmark-circle-outline" title="You’re all caught up" message="New alerts will appear here." />
            ) : null}
            {sections.length ? (
              <View testID="notifications-center" className="gap-5">
                {sections.map(({ id, label, count, entries }) => (
                  <View key={id} className="gap-2">
                    <Text accessibilityRole="header" aria-level={2} className={`text-sm font-semibold ${id === 'critical'
                      ? 'text-red-800 dark:text-red-200' : 'text-ink-800 dark:text-ink-100'}`}>{label} · {count}</Text>
                    {entries.map((entry) => entry.type === 'notice' ? card(entry.notice) : (
                      <NotificationGroupCard key={entry.key} group={entry} actionId={idFor(entry.key)}
                        actionRef={(control) => registerControl(entry.key, control)} expanded={expanded.has(entry.key)}
                        toggle={() => toggleGroup(entry.key)}>
                        {expanded.has(entry.key) ? entry.notices.map(card) : null}
                      </NotificationGroupCard>
                    ))}
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
      </View>
    </Screen>
  );
}
