import { HttpError } from './http.ts';

export type StripeWebhookEvent = {
  id: string;
  type: string;
  app_user_id: string | null;
  provider_customer_id: string | null;
  provider_subscription_id: string;
  product_id: string | null;
  stripe_status: string | null;
  period_start: string | null;
  period_end: string | null;
  cancel_at_period_end: boolean;
  event_at: string;
};

type StripeObject = Record<string, unknown>;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function uuidValue(value: unknown): string | null {
  const candidate = stringValue(value);
  return candidate && UUID.test(candidate) ? candidate : null;
}

function secondsToIso(value: unknown): string | null {
  const seconds =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function nestedObject(value: unknown): StripeObject | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as StripeObject)
    : null;
}

function firstPriceId(object: StripeObject): string | null {
  const direct = stringValue(object.price_id);
  if (direct) return direct;
  const metadata = nestedObject(object.metadata);
  const metadataPrice = stringValue(metadata?.price_id);
  if (metadataPrice) return metadataPrice;

  const items = nestedObject(object.items);
  const lines = nestedObject(object.lines);
  const data = Array.isArray(items?.data)
    ? items.data
    : Array.isArray(lines?.data)
      ? lines.data
      : [];
  const first = nestedObject(data[0]);
  const price = nestedObject(first?.price);
  return stringValue(price?.id) ?? stringValue(first?.price_id);
}

function metadataUserId(object: StripeObject): string | null {
  const metadata = nestedObject(object.metadata);
  return uuidValue(
    metadata?.mintea_user_id ??
      metadata?.user_id ??
      object.client_reference_id,
  );
}

function subscriptionIdFor(type: string, object: StripeObject): string | null {
  if (type.startsWith('customer.subscription.')) return stringValue(object.id);
  return (
    stringValue(object.subscription) ??
    stringValue(nestedObject(object.lines)?.subscription) ??
    stringValue(nestedObject(object.metadata)?.subscription_id)
  );
}

/** Normalize the small part of Stripe's event envelope the SQL RPC needs. */
export function parseStripeEvent(raw: unknown): StripeWebhookEvent | null {
  const envelope = nestedObject(raw);
  const data = nestedObject(envelope?.data);
  const object = nestedObject(data?.object);
  const id = stringValue(envelope?.id);
  const type = stringValue(envelope?.type);
  if (!id || !type || !object) return null;

  const subscriptionId = subscriptionIdFor(type, object);
  if (!subscriptionId) return null;

  const eventCreated = secondsToIso(envelope?.created) ?? new Date().toISOString();
  const items = nestedObject(object.items);
  const itemsData = Array.isArray(items?.data) ? items.data : [];
  const firstItem = nestedObject(itemsData[0]);
  const lines = nestedObject(object.lines);
  const linesData = Array.isArray(lines?.data) ? lines.data : [];
  const firstLine = nestedObject(linesData[0]);
  const period = nestedObject(firstItem?.period) ?? nestedObject(firstLine?.period);

  return {
    id,
    type,
    app_user_id: metadataUserId(object),
    provider_customer_id: stringValue(object.customer),
    provider_subscription_id: subscriptionId,
    product_id: firstPriceId(object),
    stripe_status:
      stringValue(object.subscription_status) ??
      stringValue(object.status) ??
      (type === 'invoice.paid' ? 'active' : null) ??
      (type === 'invoice.payment_failed' ? 'past_due' : null),
    period_start:
      secondsToIso(object.current_period_start) ??
      secondsToIso(period?.start),
    period_end:
      secondsToIso(object.current_period_end) ??
      secondsToIso(period?.end),
    cancel_at_period_end: object.cancel_at_period_end === true,
    event_at: eventCreated,
  };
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

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

/** Verifies Stripe-Signature against the exact raw request body. */
export async function verifyStripeWebhookSignature(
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
  return constantTimeEqual(bytesToHex(digest), receivedSignature.toLowerCase());
}

export function requireStripeSecret(): string {
  const secret = Deno.env.get('STRIPE_SECRET_KEY');
  if (!secret) {
    throw new HttpError(
      500,
      'Missing STRIPE_SECRET_KEY. Set it with: supabase secrets set STRIPE_SECRET_KEY=…',
    );
  }
  return secret;
}

export async function stripeRequest<T>(
  path: string,
  params: URLSearchParams,
  idempotencyKey?: string,
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${requireStripeSecret()}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers,
    body: params.toString(),
  });
  const payload = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) {
    throw new HttpError(
      response.status >= 400 && response.status < 500 ? response.status : 502,
      payload.error?.message ?? 'Stripe request failed',
    );
  }
  return payload as T;
}
