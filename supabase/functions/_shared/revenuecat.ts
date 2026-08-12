export type RevenueCatWebhookEvent = {
  id: string;
  type: string;
  app_user_id: string;
  product_id: string;
  entitlement_ids: string[];
  store: 'app_store' | 'play_store' | 'test_store';
  environment: 'sandbox' | 'production';
  provider_customer_id: string | null;
  provider_subscription_id: string;
  period_type: string | null;
  period_start: string | null;
  period_end: string | null;
  event_at: string;
  cancel_reason: string | null;
  expiration_reason: string | null;
  ownership_type: 'purchased' | 'family_shared' | 'unknown';
};

export type RevenueCatWebhookBody = {
  event?: Record<string, unknown>;
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function millisecondsToIso(value: unknown): string | null {
  const milliseconds =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;

  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return null;

  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeStore(value: unknown): RevenueCatWebhookEvent['store'] | null {
  switch (String(value ?? '').toUpperCase()) {
    case 'APP_STORE':
      return 'app_store';
    case 'PLAY_STORE':
      return 'play_store';
    case 'TEST_STORE':
      return 'test_store';
    default:
      return null;
  }
}

function normalizeEnvironment(
  value: unknown,
): RevenueCatWebhookEvent['environment'] | null {
  switch (String(value ?? '').toUpperCase()) {
    case 'SANDBOX':
      return 'sandbox';
    case 'PRODUCTION':
      return 'production';
    default:
      return null;
  }
}

function normalizeOwnership(
  raw: Record<string, unknown>,
): RevenueCatWebhookEvent['ownership_type'] {
  const ownership = String(raw.ownership_type ?? '').toUpperCase();
  if (ownership === 'FAMILY_SHARED' || raw.is_family_share === true) {
    return 'family_shared';
  }
  if (ownership === 'PURCHASED') return 'purchased';
  return 'unknown';
}

/** Turns a raw RevenueCat event into the small, typed payload our RPC needs. */
export function parseRevenueCatEvent(
  raw: Record<string, unknown>,
): RevenueCatWebhookEvent | null {
  const id = stringValue(raw.id);
  const type = stringValue(raw.type);
  const appUserId = stringValue(raw.app_user_id);
  const productId = stringValue(raw.product_id);
  const store = normalizeStore(raw.store);
  const environment = normalizeEnvironment(raw.environment);
  const entitlementIds = Array.isArray(raw.entitlement_ids)
    ? raw.entitlement_ids.filter(
        (value): value is string => typeof value === 'string' && Boolean(value.trim()),
      )
    : [];

  if (
    !id ||
    !type ||
    !appUserId ||
    !UUID.test(appUserId) ||
    !productId ||
    !store ||
    !environment
  ) {
    return null;
  }

  const eventAt =
    millisecondsToIso(raw.event_timestamp_ms) ??
    millisecondsToIso(raw.purchased_at_ms) ??
    new Date().toISOString();

  return {
    id,
    type: type.toUpperCase(),
    app_user_id: appUserId,
    product_id: productId,
    entitlement_ids: entitlementIds,
    store,
    environment,
    provider_customer_id:
      stringValue(raw.original_app_user_id) ?? stringValue(raw.app_user_id),
    provider_subscription_id:
      stringValue(raw.subscription_id) ??
      stringValue(raw.original_transaction_id) ??
      stringValue(raw.transaction_id) ??
      id,
    period_type: stringValue(raw.period_type),
    period_start:
      millisecondsToIso(raw.purchased_at_ms) ??
      millisecondsToIso(raw.event_timestamp_ms),
    period_end: millisecondsToIso(raw.expiration_at_ms),
    event_at: eventAt,
    cancel_reason: stringValue(raw.cancel_reason),
    expiration_reason: stringValue(raw.expiration_reason),
    ownership_type: normalizeOwnership(raw),
  };
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

function bytesToBase64(bytes: ArrayBuffer): string {
  let binary = '';
  for (const value of new Uint8Array(bytes)) binary += String.fromCharCode(value);
  return btoa(binary);
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  if (leftBytes.length !== rightBytes.length) return false;

  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0;
}

/**
 * Verifies RevenueCat's current `X-RevenueCat-Webhook-Signature` format:
 * `t=<unix-seconds>,v1=<hex-or-base64-hmac>`. The timestamp prevents replay of
 * a captured valid request even when the event id is not yet in our inbox.
 */
export async function verifyRevenueCatWebhookSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  now = Date.now(),
): Promise<boolean> {
  if (!header || !secret) return false;

  const values = new Map(
    header.split(',').flatMap((part) => {
      const separator = part.indexOf('=');
      if (separator < 1) return [];
      return [[part.slice(0, separator).trim(), part.slice(separator + 1).trim()]];
    }),
  );
  const timestamp = Number(values.get('t'));
  const receivedSignature = values.get('v1');

  if (
    !Number.isInteger(timestamp) ||
    !receivedSignature ||
    Math.abs(now - timestamp * 1000) > 5 * 60 * 1000
  ) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );

  return (
    constantTimeEqual(bytesToHex(digest), receivedSignature.toLowerCase()) ||
    constantTimeEqual(bytesToBase64(digest), receivedSignature)
  );
}

export function constantTimeSecretEqual(left: string, right: string): boolean {
  return constantTimeEqual(left, right);
}
