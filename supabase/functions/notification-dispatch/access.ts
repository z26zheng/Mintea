import { requestWithin, REQUEST_TIMEOUT_MS } from './deadline.ts';
import { notificationDeliveryReference, prepareEmail, type EmailConfig } from '../_shared/email.ts';
import { emailOrigin } from '../_shared/emailOrigin.ts';
import { accessNoticeEmail, type AccessNoticeKind } from '../_shared/emailTemplates.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { claimRetryAfterSeconds, pauseProvider, providerRetryAfterSeconds } from './throttle.ts';

const PAGE_SIZE = 5;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

type AccessNotice = {
  id: string;
  recipient_id: string;
  household_id: string;
  kind: AccessNoticeKind;
  attempts: number;
};

function isAccessNotice(row: unknown): row is AccessNotice {
  if (!row || typeof row !== 'object') return false;
  const notice = row as Partial<AccessNotice>;
  return isUuid(notice.id) && isUuid(notice.recipient_id) && isUuid(notice.household_id)
    && (notice.kind === 'role' || notice.kind === 'shared-reader')
    && typeof notice.attempts === 'number' && Number.isInteger(notice.attempts)
    && notice.attempts >= 0 && notice.attempts < 5;
}

async function confirmedEmail(admin: SupabaseClient, recipient: string, timeoutMs: number) {
  const lookup = await requestWithin(() => admin.auth.admin.getUserById(recipient), timeoutMs);
  const user = lookup?.data?.user;
  if (lookup?.error || user?.id !== recipient || !user.email_confirmed_at || user.is_anonymous
    || user.deleted_at || (user.banned_until && !(Date.parse(user.banned_until) <= Date.now()))
    || typeof user.email !== 'string') return null;
  const email = user.email.trim().toLowerCase();
  return email && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

export async function dispatchAccessNotices(
  admin: SupabaseClient,
  config: EmailConfig,
  { env = (name) => Deno.env.get(name), fetcher, requestTimeoutMs = REQUEST_TIMEOUT_MS }: {
    env?: (name: string) => string | undefined;
    fetcher?: typeof fetch;
    requestTimeoutMs?: number;
  } = {},
) {
  if (config.deliveryMode !== 'send') throw new Error('Access email dispatch is paused');
  const appUrl = emailOrigin(env('MINTEA_APP_URL'));
  const lookup = await requestWithin(() => admin.rpc('access_notice_page'), requestTimeoutMs);
  const result = { attempted: 0, sent: 0, skipped: 0, held: 0, failed: 0, uncertain: 0 };
  const pageRetry = claimRetryAfterSeconds(lookup?.error);
  if (pageRetry !== undefined) return { ...result, deferred: 1, retryAfterSeconds: pageRetry };
  const page = lookup?.data;
  if (lookup?.error || !Array.isArray(page) || page.length > PAGE_SIZE || !page.every(isAccessNotice)
    || new Set(page.map(({ id }) => id.toLowerCase())).size !== page.length) {
    throw new Error('Could not load pending access notices');
  }

  for (const notice of page) {
    const email = await confirmedEmail(admin, notice.recipient_id, requestTimeoutMs);
    const prepared = email ? await prepareEmail({
      ...accessNoticeEmail(appUrl, notice.kind),
      to: email,
      idempotencyKey: 'access/' + notice.id,
      deliveryReference: await notificationDeliveryReference(notice.id, 1),
    }, { config, fetcher }) : null;
    const attempt = { p_id: notice.id, p_recipient_id: notice.recipient_id, p_attempt: notice.attempts + 1 };
    const claim = await requestWithin(() => admin.rpc('begin_access_notice_handoff', {
      ...attempt,
      p_household_id: notice.household_id,
      p_kind: notice.kind,
      p_email: email,
      p_payload_digest: prepared?.payloadDigest ?? null,
    }), requestTimeoutMs);
    const claimRetry = claimRetryAfterSeconds(claim?.error);
    if (claimRetry !== undefined) return { ...result, deferred: 1, retryAfterSeconds: claimRetry };
    // The database may have committed even when its reply was lost. Only an
    // explicit authorization can start a provider request.
    if (!claim || claim.error) {
      result.uncertain++;
      continue;
    }
    const status: unknown = claim.data;
    if (status === 'skipped' || status === 'held' || status === 'failed') {
      result[status]++;
      continue;
    }
    if (status !== 'ready' || !prepared?.payloadDigest) {
      result.uncertain++;
      continue;
    }

    result.attempted++;
    let providerId: string | null;
    let retryAfterSeconds: number | undefined;
    try {
      const { id } = await prepared.send();
      if (!isUuid(id)) throw new Error('Invalid access notice receipt');
      providerId = id;
    } catch (error) {
      providerId = null;
      retryAfterSeconds = providerRetryAfterSeconds(error);
    }
    const pause = retryAfterSeconds === undefined ? null : pauseProvider(admin, retryAfterSeconds, requestTimeoutMs);

    // An uncertain receipt write must never trigger a second send or a
    // failure write. A later claim can enforce the original handoff policy.
    const finish = await requestWithin(() => admin.rpc('finish_access_notice_handoff', {
      ...attempt, p_provider_id: providerId,
    }), requestTimeoutMs);
    const finished = !finish?.error && finish?.data === true;
    if (finished && providerId) {
      result.sent++;
    } else if (finished) {
      result.failed++;
    }
    if (retryAfterSeconds !== undefined) {
      const pauseRecorded = await pause;
      if (!finished || !pauseRecorded) result.uncertain++;
      return { ...result, rateLimited: 1, retryAfterSeconds };
    }
    if (!finished) result.uncertain++;
  }
  return result;
}
