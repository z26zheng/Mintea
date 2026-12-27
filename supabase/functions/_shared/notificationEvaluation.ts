import type { Caller } from './supabase.ts';
import {
  refreshBudgetNotifications,
  resolveMissingConditions,
  upsertConditionNotification,
} from './notificationStore.ts';

async function evaluateConnections(caller: Caller, now: Date): Promise<Set<string>> {
  const { admin, householdId, userId } = caller;
  const { data, error } = await admin.rpc('notification_connection_conditions', {
    p_household_id: householdId,
    p_user_id: userId,
    p_as_of: now.toISOString(),
  }).single();
  if (error || !data) throw new Error('Could not load connection alerts');
  const conditions = data as { reconnect: boolean; critical: boolean; stale: boolean };
  const activeKeys = new Set<string>();

  if (conditions.reconnect) {
    await upsertConditionNotification(admin, {
      householdId,
      recipientUserId: userId,
      notificationKey: 'condition:connection-reconnect',
      notificationClass: 'condition',
      notificationKind: 'connection-health',
      severity: conditions.critical ? 'critical' : 'warning',
      icon: 'alert-circle-outline',
      title: 'Review your connections',
      message: 'Open Mintea to review your current connection alerts.',
      actionLabel: 'Review connections',
      href: '/(tabs)/settings',
      occurredAt: now.toISOString(),
    });
    activeKeys.add('condition:connection-reconnect');
  }

  if (conditions.stale) {
    await upsertConditionNotification(admin, {
      householdId,
      recipientUserId: userId,
      notificationKey: 'condition:connection-stale',
      notificationClass: 'condition',
      notificationKind: 'connection-health',
      severity: 'warning',
      icon: 'time-outline',
      title: 'Review your connections',
      message: 'Open Mintea to review your current connection alerts.',
      actionLabel: 'Review connections',
      href: '/(tabs)/settings',
      occurredAt: now.toISOString(),
    });
    activeKeys.add('condition:connection-stale');
  }

  return activeKeys;
}

export async function refreshNotificationConditions(caller: Caller, now = new Date()) {
  const { admin, householdId, userId } = caller;
  const { data: preferences, error: preferenceError } = await admin
    .from('notification_preferences')
    .select('notification_kind, in_app_enabled, email_enabled')
    .eq('user_id', userId)
    .in('notification_kind', ['connection-health', 'budget']);
  if (preferenceError) throw new Error('Could not load alert preferences');

  const budgetPreference = preferences?.find((preference) => preference.notification_kind === 'budget');
  const connectionPreference = preferences?.find((preference) => preference.notification_kind === 'connection-health');
  const budget = budgetPreference?.in_app_enabled !== false || budgetPreference.email_enabled
    ? await refreshBudgetNotifications(admin, householdId, userId)
    : await resolveDisabledBudget(caller, now);

  let activeKeys = new Set<string>();
  if (connectionPreference?.in_app_enabled !== false || connectionPreference.email_enabled) {
    activeKeys = await evaluateConnections(caller, now);
  }
  const { data: weekly, error: weeklyError } = await admin.rpc('refresh_weekly_review_notification', {
    p_household_id: householdId,
    p_recipient_user_id: userId,
  });
  if (weeklyError) throw new Error('Could not refresh the weekly review reminder');

  const resolved = await resolveMissingConditions(
    admin, householdId, userId, ['condition:connection-reconnect', 'condition:connection-stale'],
    activeKeys, now.toISOString(),
  );

  return {
    evaluated: true,
    month: budget.month,
    notificationsUpserted: activeKeys.size + budget.upserted + (typeof weekly === 'number' ? weekly : 0),
    conditionsResolved: resolved + budget.resolved,
  };
}

async function resolveDisabledBudget(caller: Caller, now: Date) {
  const { admin, householdId, userId } = caller;
  const { data: household, error } = await admin.from('households').select('timezone').eq('id', householdId).single();
  if (error || !household) throw new Error('Could not load the alert calendar');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: household.timezone, year: 'numeric', month: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const resolved = await resolveMissingConditions(
    admin, householdId, userId, ['condition:budget-'], new Set(), now.toISOString(),
  );
  return { month: `${year}-${month}-01`, upserted: 0, resolved };
}
