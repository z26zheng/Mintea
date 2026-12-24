import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { useFocusEffect, useNavigation, useRouter, type Href } from 'expo-router';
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
  type InAppNotification,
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
const noNotices: InAppNotification[] = [];
const closedGroups: ReadonlySet<string> = new Set();

const PANES: { value: AlertPane; label: string }[] = [
  { value: 'inbox', label: 'Inbox' },
  { value: 'preferences', label: 'Preferences' },
];

export default function Notifications() {
  const { client, session } = useAuth();
  const router = useRouter();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const notifications = useQuery(notificationsQuery(client));
  const profile = useQuery(profileQuery(client));
  const userId = session?.user.id;
  const householdId = profile.data?.id === userId ? profile.data?.household_id : undefined;
  const [pane, setPane] = useState<AlertPane>('inbox');
  const [checkingVisibility, setCheckingVisibility] = useState(true);
  const scopeKey = `${userId ?? ''}:${householdId ?? ''}`;
  const timeZone = householdId ? profile.data?.timezone : undefined;
  const heading = useRef<Text>(null);
  const controls = useRef(new Map<string, View>());
  const registerControl = useCallback((key: string, control: View | null) => {
    if (control) controls.current.set(key, control);
    else controls.current.delete(key);
  }, []);
  const nativeControl = useCallback((key: string) => controls.current.get(key), []);
  const [expansion, setExpansion] = useState<{ scope: string; keys: ReadonlySet<string> }>();
  const expanded = expansion?.scope === scopeKey ? expansion.keys : closedGroups;
  const latestInbox = useRef({ scopeKey, expanded });
  useLayoutEffect(() => {
    latestInbox.current = { scopeKey, expanded };
  }, [scopeKey, expanded]);
  const toggleGroup = (key: string) => {
    setExpansion((current) => {
      const next = new Set(current?.scope === scopeKey ? current.keys : closedGroups);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { scope: scopeKey, keys: next };
    });
  };
  const openRequest = useRef(0);
  const profileUnavailable = profile.isError || profile.isPaused || (profile.isSuccess && !householdId);
  const unavailable = !householdId || profileUnavailable || notifications.isError || notifications.isPaused;
  const loading = !notifications.isError && !notifications.isPaused && !profileUnavailable &&
    (checkingVisibility || notifications.isPending || profile.isPending);
  const parsed = unavailable || checkingVisibility ? noNotices : notifications.data ?? noNotices;
  const sections = useMemo(() => buildAlertInbox(parsed), [parsed]);
  const unread = countUnreadNotifications(parsed);
  const refresh = useMutation({
    mutationFn: () => evaluateNotifications(client),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  });

  useFocusEffect(useCallback(() => {
    let active = true;
    let generation = 0;
    const verify = () => {
      const requested = ++generation;
      setCheckingVisibility(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications, exact: true })
        .finally(() => { if (active && requested === generation) setCheckingVisibility(false); });
    };
    verify();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') verify();
      else {
        generation += 1;
        openRequest.current += 1;
        setCheckingVisibility(true);
      }
    });
    return () => {
      active = false;
      openRequest.current += 1;
      subscription.remove();
      setCheckingVisibility(true);
    };
  }, [householdId, queryClient, userId]));
  const [actionError, setActionError] = useState<{ scope: string; message: string }>();
  const accountScope = userId && householdId ? { userId, householdId } : null;
  const stateMutation = useMutation({
    mutationFn: ({ key, action, scope }: { key: string; action: NotificationAction; scope: NotificationStateScope }) => {
      const now = new Date();
      if (action === 'read') return markNotificationRead(client, key, now, scope);
      if (action === 'unread') return markNotificationUnread(client, key, scope);
      if (action === 'dismiss') return dismissNotificationEvent(client, key, now, scope);
      return dismissNotification(client, key, now, scope);
    },
    onMutate: () => setActionError(undefined),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
    },
    onError: (caught, { scope }) => {
      setActionError({
        scope: `${scope.userId}:${scope.householdId}`,
        message: caught instanceof Error ? caught.message : 'Could not update this notification',
      });
    },
  });
  const { idFor, remember, restoreAfterUpdate } = useEvidenceFocus(`${scopeKey}:${pane}`,
    pane === 'inbox' && !loading && !unavailable && !stateMutation.isPending, heading, nativeControl);
  const refreshedSections = () => buildAlertInbox(queryClient.getQueryData<InAppNotification[]>(queryKeys.notifications) ?? noNotices);

  const openNotification = async (notification: InAppNotification) => {
    if (!accountScope) return;
    const request = ++openRequest.current;
    const { key, href, kind, isUnread } = notification;
    const target = isBudgetReminderKind(kind) && 'budgetTarget' in notification && notification.budgetTarget
      ? parseBudgetReminderTarget(notification.budgetTarget) : null;
    if (isBudgetReminderKind(kind) && !target) {
      setActionError({ scope: scopeKey, message: 'This Budget reminder is unavailable. Refresh your alerts and try again.' });
      return;
    }
    if (isUnread) {
      try {
        await stateMutation.mutateAsync({ key, action: 'read', scope: accountScope });
      } catch {
        return;
      }
    }
    if (request !== openRequest.current || latestInbox.current.scopeKey !== scopeKey || !navigation.isFocused()) return;
    remember(key, inboxFocusTarget(isUnread ? refreshedSections() : sections, latestInbox.current.expanded, key));
    if (target) {
      router.push({ pathname: '/(tabs)/budget', params: { fromBudgetAlert: '1', ...target } });
      return;
    }
    if (kind === 'bill-due' && href === '/(tabs)/bills') {
      if ('billTarget' in notification && notification.billTarget) {
        const billAlert = stageBillAlert(accountScope, notification.billTarget);
        router.push({ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billAlert } });
      } else {
        const billDay = inboxDueDate(notification) ?? undefined;
        router.push({ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billDay } });
      }
      return;
    }
    router.push(href as Href);
  };

  const changeNotification = async ({ key }: InAppNotification, action: NotificationAction) => {
    if (!accountScope) return;
    const request = ++openRequest.current;
    try {
      await stateMutation.mutateAsync({ key, action, scope: accountScope });
    } catch {
      return;
    }
    if (request === openRequest.current && latestInbox.current.scopeKey === scopeKey && navigation.isFocused()) {
      restoreAfterUpdate(inboxFocusAfterAction(sections, refreshedSections(), latestInbox.current.expanded, key));
    }
  };

  const card = (notification: InAppNotification) => (
    <NotificationCard key={notification.key} actionId={idFor(notification.key)} timeZone={timeZone}
      actionRef={(control) => registerControl(notification.key, control)} notification={notification} busy={stateMutation.isPending}
      onOpen={(current) => void openNotification(current)}
      onToggleRead={(current) => void changeNotification(current, current.isUnread ? 'read' : 'unread')}
      onDismiss={(current) => void changeNotification(current, current.class === 'event' ? 'dismiss' : 'snooze')} />
  );

  // An inaccessible calendar can also arrive as a failed alerts query.
  // Use the current profile to send the view to the route's recovery UI.
  if (timeZone) toIsoDateInTimeZone(new Date(), timeZone);

  return (
    <Screen scroll maxWidth="3xl">
      <View className="gap-3 px-4 pb-4 pt-4 sm:gap-4 sm:pt-6">
        <View className="min-h-11 flex-row flex-wrap items-center justify-between gap-3">
          <View className="min-w-0 flex-1">
            <Title ref={heading}>Alerts</Title>
            {pane === 'inbox' && unread > 0 ? <Text accessibilityLiveRegion="polite"
              className="text-sm leading-5 text-ink-600 dark:text-ink-300">{unread} unread {unread === 1 ? 'alert' : 'alerts'}</Text> : null}
          </View>
          {pane === 'inbox' ? (
            <IconButton name="refresh-outline" label={refresh.isPending ? 'Refreshing alerts' : 'Refresh alerts'} disabled={refresh.isPending}
              onPress={() => refresh.mutate()} />
          ) : null}
          <ProfileShortcut placement="header" current="notifications" />
        </View>
        <SegmentedControl options={PANES} value={pane} onChange={(next) => {
          if (next !== pane) openRequest.current += 1;
          setPane(next);
        }} className="w-full sm:max-w-[320px]" />
        {pane === 'preferences' ? (
          userId && householdId ? <AlertPreferences key={householdId} userId={userId} householdId={householdId} /> :
            profile.isError ? <ErrorNotice message="Could not load your alert preferences." onRetry={() => { void profile.refetch(); }} /> :
            <Loading label="Loading preferences…" />
        ) : (
          <>
            {actionError?.scope === scopeKey ? <ErrorNotice message={actionError.message} /> : null}
            {refresh.error ? <ErrorNotice message="Could not update all alerts. Check your connection and try again." /> : null}
            {loading ? <Loading label="Checking your alerts…" /> : null}
            {profileUnavailable ? <ErrorNotice message="Could not verify your household." onRetry={() => { void profile.refetch(); }} /> : null}
            {notifications.isError || notifications.isPaused ? <ErrorNotice message="Could not load your alerts." onRetry={() => { void notifications.refetch(); }} /> : null}
            {notifications.isSuccess && !unavailable && !checkingVisibility && !sections.length ? (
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
