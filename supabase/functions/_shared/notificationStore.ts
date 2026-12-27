import type { SupabaseClient } from './supabase.ts';

export type NotificationClass = 'condition' | 'event';
export type NotificationSeverity = 'critical' | 'warning' | 'info' | 'success';

export type NotificationInput = {
  householdId: string;
  recipientUserId: string;
  notificationKey: string;
  notificationClass: NotificationClass;
  notificationKind: string;
  severity: NotificationSeverity;
  icon: string;
  title: string;
  message: string;
  actionLabel: string;
  href: string;
  payload?: Record<string, unknown>;
  occurredAt?: string;
};

function fail(error: { message?: string } | null, fallback: string): never {
  throw new Error(error?.message ?? fallback);
}

/** The database versions recurring connection conditions and reopens delivery. */
export async function upsertConditionNotification(admin: SupabaseClient, input: NotificationInput): Promise<void> {
  const { error } = await admin.from('notifications').upsert({
    household_id: input.householdId,
    recipient_user_id: input.recipientUserId,
    notification_key: input.notificationKey,
    notification_class: input.notificationClass,
    notification_kind: input.notificationKind,
    severity: input.severity,
    icon: input.icon,
    title: input.title,
    message: input.message,
    action_label: input.actionLabel,
    href: input.href,
    payload: input.payload ?? {},
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    resolved_at: null,
  }, { onConflict: 'recipient_user_id,notification_key' });
  if (error) fail(error, 'Could not save notification');
}

/** Inserts a discrete event once; the database trigger creates its outbox row. */
export async function insertEventNotification(
  admin: SupabaseClient,
  input: NotificationInput,
): Promise<void> {
  const { error } = await admin.from('notifications').upsert(
    {
      household_id: input.householdId,
      recipient_user_id: input.recipientUserId,
      notification_key: input.notificationKey,
      notification_class: 'event',
      notification_kind: input.notificationKind,
      severity: input.severity,
      icon: input.icon,
      title: input.title,
      message: input.message,
      action_label: input.actionLabel,
      href: input.href,
      payload: input.payload ?? {},
      occurred_at: input.occurredAt ?? new Date().toISOString(),
    },
    { onConflict: 'recipient_user_id,notification_key', ignoreDuplicates: true },
  );

  if (error) fail(error, 'Could not save notification event');
}

/** Resolves only the condition families owned by one evaluator. */
export async function resolveMissingConditions(
  admin: SupabaseClient,
  householdId: string,
  recipientUserId: string,
  scopePrefixes: string[],
  activeKeys: Set<string>,
  now = new Date().toISOString(),
): Promise<number> {
  let resolved = 0;
  let afterId: string | undefined;
  for (;;) {
    const query = admin.from('notifications').select('id, notification_key, version, updated_at')
      .eq('household_id', householdId)
      .eq('recipient_user_id', recipientUserId)
      .eq('notification_class', 'condition')
      .is('resolved_at', null)
      .order('id')
      .limit(250);
    const { data, error } = await (afterId ? query.gt('id', afterId) : query);

    if (error || !data) fail(error, 'Could not load active notification conditions');
    if (data.length === 0) return resolved;
    for (const row of data) {
      const key = row.notification_key as string;
      if (!scopePrefixes.some((prefix) => key.startsWith(prefix))) continue;
      if (activeKeys.has(key)) continue;

      const { data: updated, error: updateError } = await admin
        .from('notifications')
        .update({ resolved_at: now })
        .eq('id', row.id as string)
        .eq('version', row.version as number)
        .eq('updated_at', row.updated_at as string)
        .is('resolved_at', null)
        .select('id')
        .maybeSingle();
      if (updateError) fail(updateError, 'Could not resolve notification condition');
      if (!updated) continue;

      const { error: deliveryError } = await admin
        .from('notification_deliveries')
        .update({ status: 'suppressed', last_error: 'Condition resolved before delivery' })
        .eq('notification_id', row.id as string)
        .eq('notification_version', row.version as number)
        .eq('channel', 'email')
        .in('status', ['pending', 'sending', 'failed']);
      if (deliveryError) fail(deliveryError, 'Could not close resolved email delivery');
      resolved += 1;
    }
    afterId = data.at(-1)!.id as string;
  }
}

export async function refreshBudgetNotifications(
  admin: SupabaseClient,
  householdId: string,
  recipientUserId: string,
): Promise<{ month: string; upserted: number; resolved: number }> {
  const { data, error } = await admin.rpc('refresh_budget_notifications', {
    p_household_id: householdId,
    p_recipient_user_id: recipientUserId,
  }).single();
  if (error || !data) throw new Error('Could not refresh budget alerts');
  return data as { month: string; upserted: number; resolved: number };
}
