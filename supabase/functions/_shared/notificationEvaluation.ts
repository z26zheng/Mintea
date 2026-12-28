import type { Caller } from './supabase.ts';
import {
  refreshBudgetNotifications,
  resolveMissingConditions,
} from './notificationStore.ts';

export async function refreshNotificationConditions(caller: Caller, now = new Date()) {
  const { admin, householdId, userId } = caller;
  const { data: preferences, error: preferenceError } = await admin
    .from('notification_preferences')
    .select('notification_kind, in_app_enabled, email_enabled')
    .eq('user_id', userId)
    .in('notification_kind', ['budget']);
  if (preferenceError) throw new Error('Could not load alert preferences');

  const budgetPreference = preferences?.find((preference) => preference.notification_kind === 'budget');
  const budget = budgetPreference?.in_app_enabled !== false || budgetPreference.email_enabled
    ? await refreshBudgetNotifications(admin, householdId, userId)
    : await resolveDisabledBudget(caller, now);

  // Derive and retire both connection cards together under the recipient
  // lock. A delayed evaluator must never resolve a more recent failure.
  const evaluateBanks = () => admin.rpc('refresh_connection_notifications', {
    p_household_id: householdId,
    p_user_id: userId,
  });
  let bankResult = await evaluateBanks();
  // A simultaneous budget evaluation briefly locks the same membership.
  // NOWAIT prevents a lock cycle. Only a confirmed lock refusal is safe
  // to retry, with a fresh membership and permission check each time.
  for (const delayMs of [50, 150]) {
    if (bankResult.error?.code !== '55P03') break;
    await new Promise(resolve => setTimeout(resolve, delayMs));
    bankResult = await evaluateBanks();
  }
  const { data: connections, error: connectionError } = bankResult;
  if (connectionError || !Number.isInteger(connections?.upserted) || !Number.isInteger(connections?.resolved)) {
    throw new Error('Could not refresh connection alerts');
  }

  const { data: weekly, error: weeklyError } = await admin.rpc('refresh_weekly_review_notification', {
    p_household_id: householdId,
    p_recipient_user_id: userId,
  });
  if (weeklyError) throw new Error('Could not refresh the weekly review reminder');

  return {
    evaluated: true,
    month: budget.month,
    notificationsUpserted: connections.upserted + budget.upserted + (typeof weekly === 'number' ? weekly : 0),
    conditionsResolved: connections.resolved + budget.resolved,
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
