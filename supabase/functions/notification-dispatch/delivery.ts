import { getEmailProviderStatus, sendEmail, type EmailConfig } from '../_shared/email.ts';
import { alertUnsubscribe, requireAlertUnsubscribe } from '../_shared/alertUnsubscribe.ts';
import { emailOrigin } from '../_shared/emailOrigin.ts';
import { notificationEmail } from '../_shared/emailTemplates.ts';
import { weeklyReviewEmail } from '../_shared/weeklyReviewEmail.ts';
import { refreshNotificationConditions } from '../_shared/notificationEvaluation.ts';
import type { Caller } from '../_shared/supabase.ts';

type DeliveryOptions = {
  env?: (name: string) => string | undefined;
  fetcher?: typeof fetch;
};

type DeliveryRow = {
  id: string;
  notification_id: string;
  attempts: number;
  notification_version: number;
  idempotency_key: string;
};
type NotificationRow = {
  id: string;
  notification_kind: string;
  severity: string;
  version: number;
};
const MAX_ATTEMPTS = 5;
const EMAIL_DESTINATIONS: Record<string, string> = {
  'connection-health': '/settings?section=banks&task=connections',
  budget: '/budget',
  'family-membership': '/family',
};

// Process a possible retry before a new event. Among new alerts, prioritize
// an inaccessible connection and the requested review over routine activity.
function priority(delivery: DeliveryRow, source?: NotificationRow): number {
  if (!source || source.version !== delivery.notification_version) return 6;
  if (delivery.attempts > 0) return 0;
  if (source.notification_kind === 'connection-health') return source.severity === 'critical' ? 1 : 3;
  if (source.notification_kind === 'weekly-review') return 2;
  return source.notification_kind === 'family-membership' ? 4 : 5;
}

async function dispatchOne(
  caller: Caller,
  delivery: DeliveryRow,
  config: EmailConfig,
  options: DeliveryOptions,
  notification: NotificationRow | undefined,
  email: string | undefined,
): Promise<'sent' | 'suppressed' | 'failed' | 'skipped'> {
  const { admin, userId } = caller;
  if (!notification || notification.version !== delivery.notification_version) {
    const { data: suppressed, error } = await admin
      .from('notification_deliveries')
      .update({ status: 'suppressed', last_error: 'Notification no longer current' })
      .eq('id', delivery.id)
      .eq('recipient_user_id', userId)
      .eq('notification_version', delivery.notification_version)
      .in('status', ['pending', 'failed'])
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return suppressed ? 'suppressed' : 'skipped';
  }

  const row = notification;
  const attempt = delivery.attempts + 1;
  const { data: claimed, error: claimError } = await admin
    .from('notification_deliveries')
    .update({ status: 'sending', attempts: attempt, last_error: null })
    .eq('id', delivery.id)
    .eq('recipient_user_id', userId)
    .eq('notification_version', delivery.notification_version)
    .eq('attempts', delivery.attempts)
    .in('status', ['pending', 'failed'])
    .lte('available_at', new Date().toISOString())
    .select('id')
    .maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) return 'skipped';

  const finish = async (status: string, fields: Record<string, unknown> = {}) => {
    const { error } = await admin
      .from('notification_deliveries')
      .update({ status, ...fields })
      .eq('id', delivery.id)
      .eq('recipient_user_id', userId)
      .eq('status', 'sending')
      .eq('notification_version', delivery.notification_version)
      .eq('attempts', attempt);
    if (error) throw new Error(error.message);
  };

  if (!email) {
    await finish(attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed', {
      last_error: 'A verified recipient email is unavailable',
      available_at: retryAt(delivery.attempts),
    });
    return 'failed';
  }
  const optOut = await alertUnsubscribe({ userId, idempotencyKey: delivery.idempotency_key, email }, options.env);
  const { data: status, error: statusError } = await admin.rpc('begin_notification_email_handoff', {
    p_token_digest: optOut.digest,
    p_delivery_id: delivery.id,
    p_recipient_user_id: userId,
    p_version: delivery.notification_version,
    p_attempt: attempt,
    p_email: email,
  });
  if (statusError) {
    await finish(attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed', {
      last_error: 'Could not verify notification delivery',
      available_at: retryAt(delivery.attempts),
    });
    return 'failed';
  }
  if (status === 'quiet') {
    await finish('pending', {
      attempts: delivery.attempts,
      available_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      last_error: 'Held for quiet hours',
    });
    return 'skipped';
  }
  if (status !== 'ready') {
    const reason = status === 'limited' ? 'Shared alert email limit reached'
      : status === 'expired' ? 'Alert email expired' : 'Notification no longer current or eligible';
    await finish('suppressed', { last_error: reason });
    return 'suppressed';
  }

  // Authorization can change after the final check and before provider
  // handoff. Email copy keeps account, institution, amount, and member
  // details behind authenticated in-app reads.
  try {
    const site = options.env?.('MINTEA_APP_URL');
    const content = row.notification_kind === 'weekly-review'
      ? weeklyReviewEmail(site)
      : notificationEmail(site, EMAIL_DESTINATIONS[row.notification_kind]);
    const sent = await sendEmail({
      to: email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      idempotencyKey: delivery.idempotency_key,
      unsubscribeUrl: optOut.url,
    }, { config, ...options });
    await finish('sent', {
      provider_id: sent.id,
      sent_at: new Date().toISOString(),
      last_error: null,
    });
    // Make the provider ID available to feedback handlers before optional diagnostics.
    if (options.env?.('EMAIL_TRACE_PROVIDER')?.trim() === 'true') {
      try {
        const providerStatus = await getEmailProviderStatus(sent.id, { config, fetcher: options.fetcher });
        const event = providerStatus.lastEvent;
        const known = ['sent', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'failed', 'suppressed', 'log-only'];
        console.info('[email:provider-status]', event && known.includes(event) ? event : 'other');
      } catch {
        console.warn('[email:provider-status-unavailable]');
      }
    }
    return 'sent';
  } catch (error) {
    const status = error instanceof Error && 'status' in error ? error.status : null;
    const message = typeof status === 'number' ? `Email provider returned ${status}` : 'Email delivery failed';
    const next = attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed';
    await finish(next, {
      last_error: message,
      available_at: retryAt(delivery.attempts),
    });
    return 'failed';
  }
}

function retryAt(previousAttempts: number) {
  return new Date(Date.now() + Math.min(60, 2 ** previousAttempts) * 60 * 1000).toISOString();
}

export async function dispatchRecipient(caller: Caller, config: EmailConfig, options: DeliveryOptions = {}) {
  if (config.deliveryMode !== 'send') throw new Error('Alert email dispatch is paused');
  const env = options.env ?? ((name: string) => Deno.env.get(name));
  requireAlertUnsubscribe(env);
  emailOrigin(env('MINTEA_APP_URL'));
  // Reconcile current conditions and their preferences before draining the outbox.
  await refreshNotificationConditions(caller);
  const abandonedBefore = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const abandoned = (status: 'failed' | 'suppressed', lastError: string) => caller.admin
    .from('notification_deliveries')
    .update({ status, last_error: lastError })
    .eq('recipient_user_id', caller.userId)
    .eq('channel', 'email')
    .eq('status', 'sending')
    .lt('updated_at', abandonedBefore);
  const [recovered, exhausted] = await Promise.all([
    abandoned('failed', 'Recovered an abandoned email attempt').lt('attempts', MAX_ATTEMPTS),
    abandoned('suppressed', 'Final email attempt abandoned').gte('attempts', MAX_ATTEMPTS),
  ]);
  if (recovered.error || exhausted.error) throw new Error('Could not recover abandoned email attempts');

  const { data: deliveries, error } = await caller.admin
    .from('notification_deliveries')
    .select('id, notification_id, attempts, notification_version, idempotency_key')
    .eq('recipient_user_id', caller.userId)
    .eq('channel', 'email')
    .in('status', ['pending', 'failed'])
    .lt('attempts', MAX_ATTEMPTS)
    .lte('available_at', new Date().toISOString())
    .order('created_at', { ascending: true })
    .limit(25);
  if (error) throw new Error(error.message);

  const results = { attempted: 0, sent: 0, suppressed: 0, failed: 0 };
  if (!deliveries?.length) return results;
  // One scoped lookup for the page. SQL still rechecks the active claim,
  // recipient, address, live scope and preferences at every handoff.
  const page = deliveries as DeliveryRow[];
  const [notices, recipient] = await Promise.all([
    caller.admin.from('notifications').select('id, notification_kind, severity, version')
      .eq('recipient_user_id', caller.userId).eq('household_id', caller.householdId)
      .in('id', page.map(item => item.notification_id)),
    caller.admin.auth.admin.getUserById(caller.userId),
  ]);
  if (notices.error || !notices.data) throw new Error('Could not load notification sources');
  const user = recipient.data.user;
  const email = !recipient.error && user?.id === caller.userId && user.email_confirmed_at
    ? user.email?.trim().toLowerCase() : undefined;
  const sources = new Map((notices.data as NotificationRow[]).map(item => [item.id, item]));
  const rank = (item: DeliveryRow) => priority(item, sources.get(item.notification_id));
  for (const delivery of page.sort((a, b) => rank(a) - rank(b))) {
    const result = await dispatchOne(caller, delivery, config, { ...options, env },
      sources.get(delivery.notification_id), email);
    if (result === 'skipped') continue;
    results.attempted += 1;
    results[result] += 1;
  }
  return results;
}
