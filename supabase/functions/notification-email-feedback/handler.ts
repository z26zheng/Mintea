import { Webhook } from 'npm:standardwebhooks@1.1.1';
import {
  alertBrowserWithdrawalPublicPath, alertBrowserWithdrawalWorkerPath, alertUnsubscribeDigest,
  alertUnsubscribePublicPath, alertUnsubscribeToken, alertUnsubscribeWorkerPath,
} from '../_shared/alertUnsubscribe.ts';
import { isNotificationDeliveryReference, NOTIFICATION_DELIVERY_TAG } from '../_shared/email.ts';
import { emailOrigin, emailWithdrawalPagePath } from '../_shared/emailOrigin.ts';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_UNSUBSCRIBE_BODY_BYTES = 2 * 1024;
const PROVIDER_EMAIL_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const EVENT_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?(?:Z|\+00:00)$/;
const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

type DeliveryOutcome = 'sent' | 'delivered' | 'delayed' | 'failed' | 'suppressed';
const deliveryOutcomes = new Map<string, DeliveryOutcome>([
  ['email.sent', 'sent'],
  ['email.delivered', 'delivered'],
  ['email.delivery_delayed', 'delayed'],
  ['email.failed', 'failed'],
  ['email.suppressed', 'suppressed'],
]);

type Feedback = {
  providerId: string;
  email: string;
  reference?: string;
} & ({ reason: 'hard-bounce' | 'complaint' } | { outcome: DeliveryOutcome; occurredAt: string });

function response(status: number, headers: Record<string, string> = {}) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function normalizeRecipient(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 254) return null;
  const [mailbox, domain, other] = value.split('@');
  if (other !== undefined || !mailbox || mailbox.length > 64 || !LOCAL_PART.test(mailbox) || !domain) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) => !DOMAIN_LABEL.test(label))) return null;
  return value.toLowerCase();
}

function providerEventTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = EVENT_TIME.exec(value);
  if (!match || match[0] !== value || value.startsWith('0000-')) return null;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 19) !== match[1]) return null;
  // Preserve signed sub-millisecond ordering when the provider supplies it.
  return value.replace(/\+00:00$/, 'Z');
}

function pickFeedback(value: unknown): Feedback | 'invalid' | null {
  const event = object(value);
  if (typeof event?.type !== 'string' || !event.type) return 'invalid';
  const outcome = deliveryOutcomes.get(event.type);
  if (!outcome && event.type !== 'email.bounced' && event.type !== 'email.complained') return null;

  const data = object(event.data);
  if (!data) return 'invalid';
  const tags = object(data.tags);
  if (data.tags != null && !tags) return 'invalid';
  const reference = tags && Object.hasOwn(tags, NOTIFICATION_DELIVERY_TAG) ? tags[NOTIFICATION_DELIVERY_TAG] : undefined;
  if (reference !== undefined && !isNotificationDeliveryReference(reference)) return 'invalid';
  if (event.type === 'email.bounced') {
    const bounce = object(data.bounce);
    if (typeof bounce?.type !== 'string' || !bounce.type) return 'invalid';
    if (bounce.type !== 'Permanent') return null;
  }

  if (!Array.isArray(data.to) || data.to.length === 0) return 'invalid';
  // Mintea sends each notification to its one recipient.
  if (data.to.length !== 1) return null;
  const email = normalizeRecipient(data.to[0]);
  if (!email || typeof data.email_id !== 'string' || !PROVIDER_EMAIL_ID.test(data.email_id)) return 'invalid';
  const delivery = {
    providerId: data.email_id.toLowerCase(),
    email,
    ...(reference === undefined ? {} : { reference }),
  };
  if (outcome) {
    const occurredAt = providerEventTime(event.created_at);
    return occurredAt ? { ...delivery, outcome, occurredAt } : 'invalid';
  }
  return { ...delivery, reason: event.type === 'email.bounced' ? 'hard-bounce' : 'complaint' };
}

async function readOriginalPayload(request: Request, maximumBytes = MAX_BODY_BYTES): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const body = new Uint8Array(maximumBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maximumBytes) {
        // Cancellation can wait on the HTTP producer. Reject promptly.
        void reader.cancel().catch(() => {});
        return null;
      }
      body.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }

  // Decode valid UTF-8 without dropping a BOM or substituting bytes.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body.subarray(0, size));
}

async function handleUnsubscribe(
  request: Request, url: URL, unsubscribe: (digest: string) => Promise<boolean>, getAppUrl: () => string | undefined,
) {
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) return response(405, { Allow: 'GET, HEAD, POST' });
  const token = alertUnsubscribeToken(url.search);
  if (!token || url.hash) return response(400);

  if (request.method !== 'POST') {
    // Inbox previews and security scanners must never read or change consent.
    // Old inbox links open the same confirmation as new body links. The
    // fragment never reaches the web server or the Referrer header.
    try {
      return response(303, {
        Location: emailOrigin(getAppUrl()) + emailWithdrawalPagePath + '#token=' + token,
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
      });
    } catch {
      return response(503);
    }
  }

  const contentType = request.headers.get('content-type');
  const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (!contentType || contentType.length > 256 ||
      (mediaType !== 'application/x-www-form-urlencoded' && mediaType !== 'multipart/form-data')) return response(415);
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_UNSUBSCRIBE_BODY_BYTES)) {
    return response(413);
  }

  try {
    const body = await readOriginalPayload(request, MAX_UNSUBSCRIBE_BODY_BYTES);
    if (body === null) return response(413);
    const entries = [...await new Response(body, { headers: { 'content-type': contentType } }).formData()];
    if (entries.length !== 1 || entries[0][0] !== 'List-Unsubscribe' || entries[0][1] !== 'One-Click') return response(400);
  } catch {
    return response(400);
  }

  try {
    const result = await unsubscribe(await alertUnsubscribeDigest(token));
    return response(typeof result === 'boolean' ? 200 : 503);
  } catch {
    return response(503);
  }
}

async function handleBrowserWithdrawal(
  request: Request, url: URL, unsubscribe: (digest: string) => Promise<boolean>, getAppUrl: () => string | undefined,
) {
  let site: string;
  try {
    site = emailOrigin(getAppUrl());
  } catch {
    return response(503);
  }
  const headers = { 'Access-Control-Allow-Origin': site, Vary: 'Origin', 'Referrer-Policy': 'no-referrer' };
  if (request.headers.get('origin') !== site) return response(403, { Vary: 'Origin' });
  if (request.method !== 'POST') return response(405, { ...headers, Allow: 'POST' });
  if (url.search || url.hash) return response(400, headers);
  const type = request.headers.get('content-type');
  if (type?.split(';', 1)[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || type.includes(',')) {
    return response(415, headers);
  }
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 70)) return response(413, headers);

  let token: string | undefined;
  try {
    const body = await readOriginalPayload(request, 70);
    if (body === null) return response(413, headers);
    token = alertUnsubscribeToken('?' + body);
    if (!token) return response(400, headers);
  } catch {
    return response(400, headers);
  }

  try {
    const result = await unsubscribe(await alertUnsubscribeDigest(token));
    // A random, expired, used or withdrawn account token has the same public
    // outcome as a completed withdrawal. Never reveal any account state.
    return response(typeof result === 'boolean' ? 200 : 503, headers);
  } catch {
    return response(503, headers);
  }
}

export function createEmailFeedbackHandler({
  getSigningSecret, getAppUrl = () => undefined, record, unsubscribe,
}: {
  getSigningSecret: () => string | undefined;
  getAppUrl?: () => string | undefined;
  record: (feedback: Feedback) => Promise<'acknowledged' | 'retry'>;
  unsubscribe: (digest: string) => Promise<boolean>;
}) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    // The public gateway uses /functions/v1. The worker can receive the slug-prefixed path without it.
    if (url.pathname === alertUnsubscribeWorkerPath || url.pathname === alertUnsubscribePublicPath) {
      return handleUnsubscribe(request, url, unsubscribe, getAppUrl);
    }
    if (url.pathname === alertBrowserWithdrawalWorkerPath || url.pathname === alertBrowserWithdrawalPublicPath) {
      return handleBrowserWithdrawal(request, url, unsubscribe, getAppUrl);
    }

    if (request.method !== 'POST') return response(405, { Allow: 'POST' });
    const secret = getSigningSecret()?.trim();
    if (!secret || secret.length > 512 || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return response(503);

    const contentType = request.headers.get('content-type');
    if (!contentType || contentType.includes(',') ||
        contentType.split(';')[0].trim().toLowerCase() !== 'application/json') return response(415);
    const contentLength = request.headers.get('content-length');
    if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES)) return response(413);

    const id = request.headers.get('svix-id') ?? '';
    const timestamp = request.headers.get('svix-timestamp') ?? '';
    const signature = request.headers.get('svix-signature') ?? '';
    if (!MESSAGE_ID.test(id) || !/^[1-9]\d{0,12}$/.test(timestamp) || !signature || signature.length > 4096) {
      return response(401);
    }

    let webhook: Webhook;
    try {
      webhook = new Webhook(secret);
    } catch {
      return response(503);
    }
    let payload: string | null;
    try {
      payload = await readOriginalPayload(request);
    } catch {
      return response(400);
    }
    if (payload === null) return response(413);

    let event: unknown;
    try {
      // Match the official Resend SDK's mapping to Standard Webhooks. The SDK
      // verifies the signature and delivery timestamp before parsing the JSON.
      event = webhook.verify(payload, {
        'webhook-id': id,
        'webhook-timestamp': timestamp,
        'webhook-signature': signature,
      });
    } catch {
      return response(401);
    }

    const feedback = pickFeedback(event);
    if (feedback === 'invalid') return response(400);
    if (!feedback) return response(200);

    try {
      const result = await record(feedback);
      return response(result === 'retry' ? 503 : 200);
    } catch {
      // Never expose or log an SDK error, raw request or database response.
      return response(503);
    }
  };
}
