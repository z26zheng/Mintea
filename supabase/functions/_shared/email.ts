import { alertUnsubscribeHeader } from './alertUnsubscribe.ts';
import { publicMailFrom, publicSupportEmail } from './publicSender.mjs';
import { workerRelease } from './release.ts';

/**
 * P11 boundary: this module is delivery infrastructure, not a notification
 * generator. The standalone welcome endpoint is paused. Product alerts
 * originate in the in-app notification store.
 */
const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const RESEND_ERROR_MAX_BYTES = 4_096;
const RESEND_ERROR_TIMEOUT_MS = 500;
export const EMAIL_RETRY_FALLBACK_SECONDS = 60;
export const EMAIL_RETRY_MAX_SECONDS = 86_400;
export const NOTIFICATION_DELIVERY_TAG = 'mintea_delivery';
type Environment = (name: string) => string | undefined;

export type EmailMessage = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  replyTo?: string;
  unsubscribeUrl?: string;
  deliveryReference?: string;
};

export type EmailDelivery = {
  id: string;
};

export type EmailProviderStatus = {
  id: string;
  lastEvent: string | null;
};

export type EmailDeliveryMode = 'log' | 'send';

export type EmailConfig = {
  deliveryMode?: EmailDeliveryMode;
  apiKey?: string;
  from?: string;
  replyTo?: string;
};

/** Only the local fixture may substitute a fictional sender. The deployer
 * stamps the worker revision in its upload, independently of environment flags. */
export function approvedDeliverySender(config: EmailConfig, revision: string = workerRelease): boolean {
  return revision === 'local' || (config.from === publicMailFrom && config.replyTo === publicSupportEmail);
}

type DeliveryOptions = {
  config?: EmailConfig;
  fetcher?: typeof fetch;
  env?: Environment;
};

export class EmailDeliveryError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function retryAfterFromHeader(header: string | null, now: number): number {
  const raw = header?.trim() ?? '';
  let seconds = EMAIL_RETRY_FALLBACK_SECONDS;
  if (/^\d+$/.test(raw)) seconds = Number(raw);
  else if (raw.length === 29) {
    const date = new Date(raw);
    // Reject dates JS would silently normalize, including impossible calendar dates.
    if (date.toUTCString() === raw) seconds = Math.ceil((date.getTime() - now) / 1000);
  }
  return Number.isNaN(seconds) ? EMAIL_RETRY_FALLBACK_SECONDS
    : Math.min(EMAIL_RETRY_MAX_SECONDS, Math.max(EMAIL_RETRY_FALLBACK_SECONDS, seconds));
}

async function readResendQuota(response: Response, requestDeadline: AbortSignal) {
  const body = response.body;
  if (!body) return;
  if (Number(response.headers.get('Content-Length')) > RESEND_ERROR_MAX_BYTES) {
    void body.cancel().catch(() => {});
    return;
  }
  if (body.locked) return;

  const reader = body.getReader();
  const signal = AbortSignal.any([requestDeadline, AbortSignal.timeout(RESEND_ERROR_TIMEOUT_MS)]);
  // Immediately available chunks can delay the timer callback.
  const deadline = performance.now() + RESEND_ERROR_TIMEOUT_MS;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const bytes = new Uint8Array(RESEND_ERROR_MAX_BYTES);
    let length = 0;
    while (!signal.aborted && performance.now() < deadline) {
      const { value, done } = await reader.read();
      if (signal.aborted || performance.now() >= deadline) return;
      if (done) {
        const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
        if (payload && typeof payload === 'object' && 'name' in payload &&
            (payload.name === 'daily_quota_exceeded' || payload.name === 'monthly_quota_exceeded')) {
          return payload.name;
        }
        return;
      }
      if (value.byteLength > bytes.length - length) return;
      bytes.set(value, length);
      length += value.byteLength;
    }
  } catch {
    // Unknown, unreadable and malformed bodies use the normal 429 delay.
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function notificationDeliveryReference(id: string, version: number): Promise<string> {
  return sha256Hex(`mintea-mail:v1:${id.toLowerCase()}:${version}`);
}

export function isNotificationDeliveryReference(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
}

function required(env: Environment, name: string): string {
  const value = env(name)?.trim();
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

export function parseEmailDeliveryMode(value: string | undefined): EmailDeliveryMode {
  const mode = value?.trim() || 'log';
  if (mode !== 'log' && mode !== 'send') {
    throw new Error('EMAIL_DELIVERY_MODE must be either "log" or "send"');
  }
  return mode;
}

export function emailConfigFromEnv(
  env: Environment = (name) => Deno.env.get(name),
  deliveryMode = parseEmailDeliveryMode(env('EMAIL_DELIVERY_MODE')),
): EmailConfig {
  if (deliveryMode === 'log') {
    return { deliveryMode };
  }

  return {
    deliveryMode,
    apiKey: required(env, 'RESEND_API_KEY'),
    from: required(env, 'EMAIL_FROM'),
    replyTo: env('EMAIL_REPLY_TO')?.trim() || undefined,
  };
}

async function requestProvider(url: string, init: RequestInit, fetcher: typeof fetch, timeoutMs: number) {
  const requestDeadline = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: requestDeadline,
    });
  } catch {
    throw new Error('Email provider request failed');
  }
  if (response.redirected || !response.ok) {
    // Provider errors can echo the message or address. Retain only the status and bounded retry delay.
    let retryAfterSeconds: number | undefined;
    if (response.status === 429) {
      // Measure both delays from receipt, even if reading the body crosses midnight.
      const now = Date.now();
      retryAfterSeconds = retryAfterFromHeader(response.headers.get('Retry-After'), now);
      const quota = response.redirected ? undefined : await readResendQuota(response, requestDeadline);
      if (quota === 'monthly_quota_exceeded') retryAfterSeconds = EMAIL_RETRY_MAX_SECONDS;
      if (quota === 'daily_quota_exceeded') {
        const midnight = new Date(now).setUTCHours(24, 0, 0, 0);
        const resetSeconds = Math.ceil((midnight - now) / 1000);
        retryAfterSeconds = Number.isFinite(resetSeconds)
          ? Math.min(EMAIL_RETRY_MAX_SECONDS, Math.max(retryAfterSeconds, resetSeconds))
          : EMAIL_RETRY_MAX_SECONDS;
      }
    }
    if (response.status !== 429 || response.redirected) void response.body?.cancel().catch(() => {});
    throw new EmailDeliveryError(`Email provider returned ${response.status}`, response.status, retryAfterSeconds);
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object' || !('id' in payload) ||
      typeof payload.id !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(payload.id)) {
    throw new Error('Email provider returned an invalid response');
  }
  return {
    id: payload.id,
    lastEvent: 'last_event' in payload && typeof payload.last_event === 'string' ? payload.last_event : null,
  };
}

/**
 * Sends one transactional message through Resend's HTTPS API, or records a
 * log-only delivery when the environment is not configured for real sending.
 *
 * This intentionally uses fetch instead of the Node SDK so every Edge
 * Function shares a small, dependency-free delivery path. Callers must supply
 * a stable event key; Resend uses it to suppress duplicate retries for 24h.
 * Durable deduplication for recurring product events belongs in the database.
 */
export async function sendEmail(
  message: EmailMessage,
  options: DeliveryOptions = {},
): Promise<EmailDelivery> {
  const prepared = await prepareEmail(message, options);
  return await prepared.send();
}

/** Fingerprint the exact immutable bytes before reserving an alert delivery.
 * The database receives neither the rendered message nor the one-click URL. */
export async function prepareEmail(message: EmailMessage, options: DeliveryOptions = {}) {
  if (!message.idempotencyKey.trim() || message.idempotencyKey.length > 256) {
    throw new Error('Email idempotencyKey must contain 1 to 256 characters');
  }

  const config = options.config ?? emailConfigFromEnv(options.env);
  const deliveryMode = config.deliveryMode ?? (options.config ? 'send' : 'log');

  if (deliveryMode === 'log') {
    // Keep local and fixture E2E runs useful without logging message contents or
    // making a provider request. The fixture identity is intentionally not
    // deliverable; this mode is not a bounce or suppression mechanism.
    return { payloadDigest: null, send: () => {
      console.info('[email:log-only]');
      return Promise.resolve({ id: 'log-only' });
    } };
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  const from = config.from?.trim();
  if (!from) throw new Error('EMAIL_FROM is not configured');
  const replyTo = message.replyTo ?? config.replyTo;
  if (!approvedDeliverySender({ from, replyTo })) throw new Error('The public email sender is unavailable');
  const unsubscribe = message.unsubscribeUrl === undefined
    ? undefined
    : alertUnsubscribeHeader(message.unsubscribeUrl, options.env);
  const { deliveryReference } = message;
  if (deliveryReference !== undefined && !isNotificationDeliveryReference(deliveryReference)) {
    throw new Error('Email delivery reference is invalid');
  }

  const idempotencyKey = message.idempotencyKey;
  const body = JSON.stringify({
    from,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    ...(unsubscribe ? { headers: {
      'List-Unsubscribe': unsubscribe,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    } } : {}),
    ...(replyTo ? { reply_to: replyTo } : {}),
    ...(deliveryReference === undefined ? {} : { tags: [{ name: NOTIFICATION_DELIVERY_TAG, value: deliveryReference }] }),
  });
  const payloadDigest = await sha256Hex(body);
  return {
    payloadDigest,
    async send() {
      const payload = await requestProvider(RESEND_EMAILS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          'User-Agent': 'Mintea/transactional-email',
        },
        body,
      }, options.fetcher ?? fetch, 8_000);
      console.info('[email:provider-accepted]');
      return { id: payload.id };
    },
  };
}

/**
 * Reads the provider-side lifecycle event for a sent message. This is an
 * explicitly separate diagnostic operation: a successful POST is already a
 * valid delivery handoff, so a status lookup failure must never turn a sent
 * message into a retry.
 */
export async function getEmailProviderStatus(
  providerId: string,
  options: {
    config?: EmailConfig;
    fetcher?: typeof fetch;
  } = {},
): Promise<EmailProviderStatus> {
  if (!providerId.trim()) throw new Error('Email providerId is required');

  const config = options.config ?? emailConfigFromEnv();
  const deliveryMode = config.deliveryMode ?? (options.config ? 'send' : 'log');
  if (deliveryMode === 'log') {
    return { id: providerId, lastEvent: 'log-only' };
  }

  const apiKey = config.apiKey?.trim();
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');

  return await requestProvider(
    `${RESEND_EMAILS_URL}/${encodeURIComponent(providerId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'Mintea/transactional-email',
      },
    },
    options.fetcher ?? fetch,
    5_000,
  );
}
