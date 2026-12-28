import { requestWithin } from './deadline.ts';
import { getEmailProviderStatus, notificationDeliveryReference, prepareEmail, type EmailConfig } from '../_shared/email.ts';
import { alertUnsubscribe, requireAlertUnsubscribe } from '../_shared/alertUnsubscribe.ts';
import { emailOrigin, emailWithdrawalPagePath } from '../_shared/emailOrigin.ts';
import { notificationEmail } from '../_shared/emailTemplates.ts';
import { weeklyReviewEmail } from '../_shared/weeklyReviewEmail.ts';
import { refreshNotificationConditions } from '../_shared/notificationEvaluation.ts';
import type { Caller } from '../_shared/supabase.ts';
import { claimRetryAfterSeconds, pauseProvider, providerRetryAfterSeconds } from './throttle.ts';

export type DeliveryOptions = {
  env?: (name: string) => string | undefined;
  fetcher?: typeof fetch;
  requestTimeoutMs?: number;
};

type DeliveryRow = {
  id: string;
  attempts: number;
  notification_version: number;
  idempotency_key: string;
  notification_kind: string;
};
type DeliveryOutcome = 'sent' | 'suppressed' | 'failed' | 'skipped' | 'uncertain'
  | { state: 'deferred'; retryAfterSeconds: number }
  | { state: 'rate-limited'; retryAfterSeconds: number; failureRecorded: boolean; pauseRecorded: boolean };

type OptionalEmailReview = {
  review_id: string;
  sender: string;
  reply_to: string;
  legal_name: string;
  postal_address: string;
  app_origin: string;
  project_origin: string;
};

type RecipientResult = {
  attempted: number;
  sent: number;
  suppressed: number;
  failed: number;
  uncertain?: number;
  deferred?: number;
  rateLimited?: number;
  retryAfterSeconds?: number;
};

const MAX_ATTEMPTS = 5;
const RECIPIENT_WORK_WINDOW_MS = 20_000;
const EMAIL_DESTINATIONS: Record<string, string> = {
  'connection-health': '/settings?section=banks&task=connections',
  budget: '/budget',
  'family-membership': '/family',
};

function approvedSender(value: unknown, config: EmailConfig, env: NonNullable<DeliveryOptions['env']>): OptionalEmailReview | undefined {
  const review = value as Partial<OptionalEmailReview> | null;
  const appUrl = env('MINTEA_APP_URL');
  const projectUrl = env('SUPABASE_URL');
  if (!review || !appUrl || !projectUrl || typeof review.review_id !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(review.review_id) ||
      review.review_id !== env('MINTEA_OPTIONAL_EMAIL_REVIEW_ID') ||
      typeof review.sender !== 'string' || review.sender !== config.from ||
      typeof review.reply_to !== 'string' || review.reply_to !== config.replyTo ||
      !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(review.reply_to) ||
      typeof review.legal_name !== 'string' || !review.legal_name.trim() ||
      typeof review.postal_address !== 'string' || !review.postal_address.trim() ||
      review.app_origin !== emailOrigin(appUrl) || review.project_origin !== emailOrigin(projectUrl)) return;
  return review as OptionalEmailReview;
}

async function prepare(
  delivery: DeliveryRow, userId: string, email: string, config: EmailConfig, review: OptionalEmailReview, options: DeliveryOptions,
) {
  const optOut = await alertUnsubscribe({ userId, idempotencyKey: delivery.idempotency_key, email }, options.env);
  const site = review.app_origin;
  const footer = {
    withdrawalUrl: `${site}${emailWithdrawalPagePath}#token=${optOut.token}`,
    legalName: review.legal_name,
    postalAddress: review.postal_address,
    contactEmail: review.reply_to,
  };
  const content = delivery.notification_kind === 'weekly-review'
    ? weeklyReviewEmail(site, footer)
    : notificationEmail(site, EMAIL_DESTINATIONS[delivery.notification_kind], footer);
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
  review: OptionalEmailReview,
  options: DeliveryOptions,
  email: string | undefined,
): Promise<DeliveryOutcome> {
  const { admin, userId, householdId } = caller;
  const attempt = delivery.attempts + 1;
  const prepared = email ? await prepare(delivery, userId, email, config, review, options) : null;
  const claim = {
    p_delivery_id: delivery.id,
    p_recipient_user_id: userId,
    p_version: delivery.notification_version,
    p_attempt: attempt,
  };
  // The DB rechecks the highest priority candidate and reserves its slot in
  // the same transaction. A stale page cannot claim a different household.
  const authorization = await requestWithin(() => admin.rpc('begin_notification_email_handoff', {
    ...claim,
    p_household_id: householdId,
    p_email: email ?? null,
    p_token_digest: prepared?.tokenDigest ?? null,
    p_payload_digest: prepared?.payloadDigest ?? null,
    p_sender_review_id: review.review_id,
  }), options.requestTimeoutMs);
  const claimRetry = claimRetryAfterSeconds(authorization?.error);
  if (claimRetry !== undefined) return { state: 'deferred', retryAfterSeconds: claimRetry };
  if (!authorization || authorization.error) return 'uncertain';
  const status: unknown = authorization.data;
  if (status === 'skipped' || status === 'failed' || status === 'suppressed') return status;
  if (status !== 'ready' || !prepared) return 'uncertain';

  let sent;
  try {
    sent = await prepared.send();
  } catch (error) {
    const code = error instanceof Error && 'status' in error ? error.status : null;
    const message = typeof code === 'number' ? `Email provider returned ${code}` : 'Email delivery failed';
    const retryAfterSeconds = providerRetryAfterSeconds(error);
    const pause = retryAfterSeconds === undefined ? null : pauseProvider(admin, retryAfterSeconds, options.requestTimeoutMs);
    const finish = await requestWithin(() => admin.from('notification_deliveries')
      .update({
        status: attempt >= MAX_ATTEMPTS ? 'suppressed' : 'failed',
        last_error: message,
        available_at: new Date(Date.now() + (2 ** delivery.attempts) * 60 * 1000).toISOString(),
      }, { count: 'exact' })
      .eq('id', delivery.id)
      .eq('recipient_user_id', userId)
      .eq('status', 'sending')
      .eq('notification_version', delivery.notification_version)
      .eq('attempts', attempt), options.requestTimeoutMs);
    const failureRecorded = !finish?.error && finish?.count === 1;
    if (retryAfterSeconds !== undefined) {
      const pauseRecorded = await pause;
      return { state: 'rate-limited', retryAfterSeconds, failureRecorded, pauseRecorded: pauseRecorded === true };
    }
    return failureRecorded ? 'failed' : 'uncertain';
  }

  // Preserve acceptance independently of the mutable outbox. Never turn an
  // uncertain database reply into a second send or a failed provider call.
  const receipt = await requestWithin(() => admin.rpc('accept_notification_email_handoff', {
    ...claim, p_provider_id: sent.id,
  }), options.requestTimeoutMs);
  if (receipt?.error || receipt?.data !== true) return 'uncertain';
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

export async function dispatchRecipient(caller: Caller, config: EmailConfig, options: DeliveryOptions = {}): Promise<RecipientResult> {
  if (config.deliveryMode !== 'send') throw new Error('Alert email dispatch is paused');
  const deadline = performance.now() + RECIPIENT_WORK_WINDOW_MS;
  const env = options.env ?? ((name: string) => Deno.env.get(name));
  requireAlertUnsubscribe(env);
  const results = { attempted: 0, sent: 0, suppressed: 0, failed: 0 };
  const approved = await requestWithin(() => caller.admin.rpc('read_optional_email_review'), options.requestTimeoutMs);
  const review = approved?.error ? undefined : approvedSender(approved?.data, config, env);
  if (!review) return { ...results, deferred: 1, retryAfterSeconds: 3600 };
  const evaluation = await requestWithin(() => refreshNotificationConditions(caller), options.requestTimeoutMs);
  if (!evaluation) throw new Error('Could not refresh alert conditions');
  const page = await requestWithin(() => caller.admin.rpc('notification_email_page', {
    p_recipient_user_id: caller.userId, p_household_id: caller.householdId,
  }), options.requestTimeoutMs);
  const pageRetry = claimRetryAfterSeconds(page?.error);
  if (pageRetry !== undefined) return { ...results, deferred: 1, retryAfterSeconds: pageRetry };
  const deliveries = page?.data;
  if (page?.error || !Array.isArray(deliveries) || deliveries.length > 25) throw new Error('Could not load pending alerts');
  if (!deliveries.length) return results;

  const recipient = await requestWithin(() => caller.admin.auth.admin.getUserById(caller.userId), options.requestTimeoutMs);
  const user = recipient?.data?.user;
  const email = !recipient?.error && user?.id === caller.userId && user.email_confirmed_at && typeof user.email === 'string'
    ? user.email.trim().toLowerCase() : undefined;
  for (const delivery of deliveries as DeliveryRow[]) {
    if (performance.now() >= deadline) break;
    const result = await dispatchOne(caller, delivery, config, review, { ...options, env }, email);
    if (typeof result !== 'string' && result.state === 'deferred') {
      return { ...results, deferred: 1, retryAfterSeconds: result.retryAfterSeconds };
    }
    if (result === 'skipped') continue;
    results.attempted += 1;
    if (typeof result !== 'string') {
      if (result.failureRecorded) results.failed += 1;
      return { ...results, rateLimited: 1, retryAfterSeconds: result.retryAfterSeconds,
        ...(!result.failureRecorded || !result.pauseRecorded ? { uncertain: 1 } : {}) };
    }
    // Later jobs share this recipient's allowance. Let the next pass read
    // the committed queue after an unconfirmed write.
    if (result === 'uncertain') return { ...results, uncertain: 1 };
    results[result] += 1;
  }
  return results;
}
