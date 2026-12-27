import { getEmailProviderStatus, notificationDeliveryReference, prepareEmail, type EmailConfig } from '../_shared/email.ts';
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
  attempts: number;
  notification_version: number;
  idempotency_key: string;
  notification_kind: string;
};
const MAX_ATTEMPTS = 5;
const EMAIL_DESTINATIONS: Record<string, string> = {
  'connection-health': '/settings?section=banks&task=connections',
  budget: '/budget',
  'family-membership': '/family',
};

async function prepare(
  delivery: DeliveryRow, userId: string, email: string, config: EmailConfig, options: DeliveryOptions,
) {
  const optOut = await alertUnsubscribe({ userId, idempotencyKey: delivery.idempotency_key, email }, options.env);
  const site = options.env?.('MINTEA_APP_URL');
  const content = delivery.notification_kind === 'weekly-review'
    ? weeklyReviewEmail(site)
    : notificationEmail(site, EMAIL_DESTINATIONS[delivery.notification_kind]);
  const prepared = await prepareEmail({
    to: email,
    subject: content.subject,
    html: content.html,
    text: content.text,
    idempotencyKey: delivery.idempotency_key,
    unsubscribeUrl: optOut.url,
    deliveryReference: await notificationDeliveryReference(delivery.id, delivery.notification_version),
  }, { config, ...options });
  if (!prepared.payloadDigest) throw new Error('Alert email dispatch is paused');
  return { ...prepared, tokenDigest: optOut.digest };
}

async function dispatchOne(
  caller: Caller,
  delivery: DeliveryRow,
  config: EmailConfig,
  options: DeliveryOptions,
  email: string | undefined,
): Promise<'sent' | 'suppressed' | 'failed' | 'skipped'> {
  const { admin, userId, householdId } = caller;
  const attempt = delivery.attempts + 1;
  const prepared = email ? await prepare(delivery, userId, email, config, options) : null;
  const claim = {
    p_delivery_id: delivery.id,
    p_recipient_user_id: userId,
    p_version: delivery.notification_version,
    p_attempt: attempt,
  };
  // The DB rechecks the highest priority candidate and reserves its slot in
  // the same transaction. A stale page cannot claim a different household.
  const { data: status, error } = await admin.rpc('begin_notification_email_handoff', {
    ...claim,
    p_household_id: householdId,
    p_email: email ?? null,
    p_token_digest: prepared?.tokenDigest ?? null,
    p_payload_digest: prepared?.payloadDigest ?? null,
  });
  if (error) throw new Error('Could not verify notification delivery');
  if (status === 'skipped' || status === 'failed' || status === 'suppressed') return status;
  if (status !== 'ready' || !prepared) throw new Error('Unrecognized notification delivery decision');

  let sent;
  try {
    sent = await prepared.send();
  } catch (error) {
    const code = error instanceof Error && 'status' in error ? error.status : null;
    const message = typeof code === 'number' ? `Email provider returned ${code}` : 'Email delivery failed';
    const { error: finishError } = await admin.from('notification_deliveries')
      .update({
        status: attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed',
        last_error: message,
        available_at: new Date(Date.now() + (2 ** delivery.attempts) * 60 * 1000).toISOString(),
      })
      .eq('id', delivery.id)
      .eq('recipient_user_id', userId)
      .eq('status', 'sending')
      .eq('notification_version', delivery.notification_version)
      .eq('attempts', attempt);
    if (finishError) throw new Error('Could not record failed email delivery');
    return 'failed';
  }

  // Preserve acceptance independently of the mutable outbox. Never turn an
  // uncertain database reply into a second send or a failed provider call.
  const { data: saved, error: acceptanceError } = await admin.rpc('accept_notification_email_handoff', {
    ...claim, p_provider_id: sent.id,
  });
  if (acceptanceError || saved !== true) throw new Error('Could not confirm notification delivery receipt');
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
}

export async function dispatchRecipient(caller: Caller, config: EmailConfig, options: DeliveryOptions = {}) {
  if (config.deliveryMode !== 'send') throw new Error('Alert email dispatch is paused');
  const env = options.env ?? ((name: string) => Deno.env.get(name));
  requireAlertUnsubscribe(env);
  emailOrigin(env('MINTEA_APP_URL'));
  await refreshNotificationConditions(caller);
  const { data: deliveries, error } = await caller.admin.rpc('notification_email_page', {
    p_recipient_user_id: caller.userId, p_household_id: caller.householdId,
  });
  if (error || !Array.isArray(deliveries) || deliveries.length > 25) throw new Error('Could not load pending alerts');
  const results = { attempted: 0, sent: 0, suppressed: 0, failed: 0 };
  if (!deliveries.length) return results;

  const recipient = await caller.admin.auth.admin.getUserById(caller.userId);
  const user = recipient.data.user;
  const email = !recipient.error && user?.id === caller.userId && user.email_confirmed_at
    ? user.email?.trim().toLowerCase() : undefined;
  for (const delivery of deliveries as DeliveryRow[]) {
    const result = await dispatchOne(caller, delivery, config, { ...options, env }, email);
    if (result === 'skipped') continue;
    results.attempted += 1;
    results[result] += 1;
  }
  return results;
}
