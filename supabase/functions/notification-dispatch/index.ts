import { timingSafeEqual } from 'node:crypto';
import { HttpError, json, readJson } from '../_shared/http.ts';
import { getEmailProviderStatus, sendEmail, type EmailConfig } from '../_shared/email.ts';
import { notificationEmail } from '../_shared/emailTemplates.ts';
import { weeklyReviewEmail } from '../_shared/weeklyReviewEmail.ts';
import { requireCaller, serviceClient, type Caller } from '../_shared/supabase.ts';
import { refreshNotificationConditions } from '../_shared/notificationEvaluation.ts';
import { createNotificationDispatchHandler } from './handler.ts';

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
};
const MAX_ATTEMPTS = 5;
const EMAIL_DESTINATIONS: Record<string, string> = {
  'connection-health': '/settings',
  budget: '/budget',
  'family-membership': '/family',
};

const APP_URL = () =>
  (Deno.env.get('MINTEA_APP_URL')?.trim() || 'https://mintea-seven.vercel.app').replace(/\/$/, '');

async function dispatchOne(
  caller: Caller,
  delivery: DeliveryRow,
  config: EmailConfig,
): Promise<'sent' | 'suppressed' | 'failed' | 'skipped'> {
  const { admin, userId, householdId } = caller;
  const { data: notification, error: notificationError } = await admin
    .from('notifications')
    .select('id, notification_kind')
    .eq('id', delivery.notification_id)
    .eq('recipient_user_id', userId)
    .eq('household_id', householdId)
    .eq('version', delivery.notification_version)
    .maybeSingle();
  if (notificationError) throw new Error(notificationError.message);
  if (!notification) {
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

  const row = notification as NotificationRow;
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

  const { data: authUser, error: authError } = await admin.auth.admin.getUserById(userId);
  if (authError || !authUser.user?.email) {
    await finish(attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed', {
      last_error: 'Recipient email is unavailable',
      available_at: retryAt(delivery.attempts),
    });
    return 'failed';
  }
  const email = authUser.user.email.toLowerCase();

  const statusFunction = row.notification_kind === 'weekly-review'
    ? 'begin_weekly_review_email_handoff'
    : 'notification_dispatch_status';
  const { data: status, error: statusError } = await admin.rpc(statusFunction, {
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
    await finish('suppressed', { last_error: 'Notification no longer current or eligible' });
    return 'suppressed';
  }

  // Authorization can change after the final check and before provider
  // handoff. Email copy keeps account, institution, amount, and member
  // details behind authenticated in-app reads.
  try {
    const template = row.notification_kind === 'weekly-review' ? weeklyReviewEmail(APP_URL()) : {
      title: 'You have a Mintea alert',
      message: 'Open Mintea to review the current details.',
      action: {
        label: 'Open Mintea',
        url: APP_URL() + (EMAIL_DESTINATIONS[row.notification_kind] ?? '/notifications'),
      },
    };
    const content = notificationEmail(template);
    const sent = await sendEmail({
      to: email,
      subject: `Mintea: ${template.title}`,
      html: content.html,
      text: content.text,
      idempotencyKey: delivery.idempotency_key,
    }, { config });
    await finish('sent', {
      provider_id: sent.id,
      sent_at: new Date().toISOString(),
      last_error: null,
    });
    // Make the provider ID available to feedback handlers before optional diagnostics.
    if (Deno.env.get('EMAIL_TRACE_PROVIDER')?.trim() === 'true') {
      try {
        const providerStatus = await getEmailProviderStatus(sent.id, { config });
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

async function dispatchRecipient(caller: Caller, config: EmailConfig) {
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
  for (const delivery of (deliveries ?? []) as DeliveryRow[]) {
    const result = await dispatchOne(caller, delivery, config);
    if (result === 'skipped') continue;
    results.attempted += 1;
    results[result] += 1;
  }
  return results;
}

const SCHEDULE_PAGE_SIZE = 5;
const USER_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

function isScheduler(req: Request): boolean {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = req.headers.get('Authorization');
  if (!serviceKey || !authorization) return false;
  const expected = encoder.encode(`Bearer ${serviceKey}`);
  const provided = encoder.encode(authorization);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

Deno.serve(createNotificationDispatchHandler(async (req, config) => {
  if (!isScheduler(req)) return json(await dispatchRecipient(await requireCaller(req), config));

  const body = await readJson<{ afterUserId?: string }>(req);
  const cursor = body?.afterUserId;
  if (cursor !== undefined && (typeof cursor !== 'string' || !USER_ID.test(cursor))) {
    throw new HttpError(400, 'Invalid dispatch cursor');
  }

  const admin = serviceClient();
  const { data: scopes, error } = await admin.rpc('notification_dispatch_recipients', {
    p_after_user_id: cursor ?? null,
    p_limit: SCHEDULE_PAGE_SIZE + 1,
  });
  if (error || !scopes) throw new Error('Could not load notification recipients');

  const page = (scopes as { user_id: string; household_id: string }[]).slice(0, SCHEDULE_PAGE_SIZE);
  const result = { attempted: 0, sent: 0, suppressed: 0, failed: 0, failedRecipients: 0 };
  const dispatched = await Promise.allSettled(page.map(({ user_id, household_id }) =>
    dispatchRecipient({ admin, userId: user_id, householdId: household_id }, config)));
  for (const item of dispatched) {
    if (item.status === 'rejected') {
      result.failedRecipients += 1;
      continue;
    }
    result.attempted += item.value.attempted;
    result.sent += item.value.sent;
    result.suppressed += item.value.suppressed;
    result.failed += item.value.failed;
  }
  return json({
    ...result,
    nextCursor: scopes.length > SCHEDULE_PAGE_SIZE ? page.at(-1)?.user_id : null,
  });
}));
