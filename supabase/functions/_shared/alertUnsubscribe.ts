import { emailOrigin } from './emailOrigin.ts';

type Environment = (name: string) => string | undefined;
const edgeEnv: Environment = (name) => Deno.env.get(name);
const encoder = new TextEncoder();

export const alertUnsubscribeWorkerPath = '/notification-email-feedback/unsubscribe';
export const alertUnsubscribePublicPath = `/functions/v1${alertUnsubscribeWorkerPath}`;
export const alertBrowserWithdrawalWorkerPath = '/notification-email-feedback/withdrawal';
export const alertBrowserWithdrawalPublicPath = `/functions/v1${alertBrowserWithdrawalWorkerPath}`;

const lowerHex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

function unsubscribeOrigin(env: Environment): string {
  const value = env('SUPABASE_URL');
  if (value) {
    try {
      return emailOrigin(value);
    } catch {
      // Keep invalid project configuration out of diagnostics.
    }
  }
  throw new Error('Alert unsubscribe needs a public HTTPS Supabase URL');
}

export function alertUnsubscribeToken(search: string): string | undefined {
  if (search.length === 71) return /^\?token=([a-f0-9]{64})$/.exec(search)?.[1];
}

export async function alertUnsubscribeDigest(token: string): Promise<string> {
  return lowerHex(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
}

function unsubscribeSettings(env: Environment) {
  const origin = unsubscribeOrigin(env);
  const secret = env('MINTEA_ALERT_UNSUBSCRIBE_SECRET');
  if (secret?.length !== 64 || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error('Alert unsubscribe requires a configured 32-byte secret');
  }
  return { origin, secret };
}

/** Check settings before reading recipients or changing queue state. */
export function requireAlertUnsubscribe(env: Environment = edgeEnv): void {
  unsubscribeSettings(env);
}

/** Generates a stable one-click credential without including the reader or address in the URL. */
export async function alertUnsubscribe({ userId, idempotencyKey, email }: {
  userId: string;
  idempotencyKey: string;
  email: string;
}, env: Environment = edgeEnv): Promise<{ url: string; token: string; digest: string }> {
  const { origin, secret } = unsubscribeSettings(env);
  const address = email.trim().toLowerCase();
  if (!userId.trim() || userId.length > 128 || !idempotencyKey.trim() || idempotencyKey.length > 256 ||
      address.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(address) || /\p{C}/u.test(address)) {
    throw new Error('Alert unsubscribe requires a valid delivery scope');
  }

  const keyBytes = Uint8Array.from(secret.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  try {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const input = encoder.encode(JSON.stringify(['mintea:alert-unsubscribe:v1', userId, idempotencyKey, address]));
    const token = lowerHex(await crypto.subtle.sign('HMAC', key, input));
    return { url: `${origin}${alertUnsubscribePublicPath}?token=${token}`, token, digest: await alertUnsubscribeDigest(token) };
  } finally {
    keyBytes.fill(0);
  }
}

export function alertUnsubscribeHeader(url: string, env: Environment = edgeEnv): string {
  const prefix = unsubscribeOrigin(env) + alertUnsubscribePublicPath;
  if (!url.startsWith(prefix) || !alertUnsubscribeToken(url.slice(prefix.length))) {
    throw new Error('Email unsubscribe URL is invalid');
  }
  return `<${url}>`;
}
