import 'react-native-url-polyfill/auto';

import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import { AuthClient, createClient, type Session } from '@supabase/supabase-js';
import { createMinteaClient, type Database, type MinteaClient } from '@mintea/core';

import { authSessionKey, sdkSessionStorage } from './sessionStorage';
import { installNativeAuthPrimitives } from './nativeAuth';

export { authSessionKey } from './sessionStorage';

if (Platform.OS !== 'web') {
  installNativeAuthPrimitives(globalThis, {
    getRandomValues: Crypto.getRandomValues,
    randomUUID: Crypto.randomUUID,
    sha256: (data) => Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, data),
  });
}

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const isSupabaseConfigured = Boolean(url && anonKey);

// Supabase uses explicit headers. Expo otherwise consults Android's WebView
// cookie store on each request, even on devices with no WebView provider.
// Keep this local to the SDK clients so browser sign-in is unaffected.
function withoutCookies(send: typeof fetch): typeof fetch {
  return (input, init) => send(input, { ...init, credentials: 'omit' });
}

const androidFetch = Platform.OS === 'android' ? withoutCookies(globalThis.fetch) : undefined;

/**
 * Built lazily rather than at import time so a missing `.env.local` shows the
 * setup screen instead of a white screen and a stack trace.
 *
 * Native sessions live in the device keystore (see `sessionStorage`); web keeps
 * localStorage and serializes credential updates across tabs.
 */
export const supabase: MinteaClient | null = isSupabaseConfigured
  ? createMinteaClient({
      url,
      anonKey,
      storage: sdkSessionStorage,
      fetch: Platform.OS === 'android' ? withoutCookies(sdkSessionStorage.fetch) : sdkSessionStorage.fetch,
      // AuthProvider exchanges PKCE returns only on the routes Mintea issues.
      detectSessionInUrl: false,
    })
  : null;

/** Run an auth operation without giving the SDK write access to the live session. */
export async function withWebOAuthClient<T>(verifier: string | null,
  run: (auth: Pick<MinteaClient['auth'], 'signInWithPassword' | 'signInWithOAuth' | 'exchangeCodeForSession' | 'resetPasswordForEmail' | 'signUp' | 'resend' | 'refreshSession' | 'mfa'>,
    readVerifier: () => string | null) => Promise<T>, publishVerifier?: (value: string) => Promise<void>, signal?: AbortSignal,
  beforeRequest?: () => Promise<void>, emailThrottle?: { endpoint: 'signup' | 'resend' | 'recover'; onThrottle: () => void }): Promise<T> {
  const storageKey = `${authSessionKey}-web-oauth-${Crypto.randomUUID()}`;
  const verifierKey = `${storageKey}-code-verifier`;
  const authUrl = new URL('auth/v1', `${url.replace(/\/$/, '')}/`).href;
  const emailEndpoint = emailThrottle ? new URL(`${authUrl}/${emailThrottle.endpoint}`) : null;
  const auth = new AuthClient({
    url: authUrl,
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'X-Client-Info': 'mintea/ledger-v2' },
    flowType: 'pkce',
    detectSessionInUrl: false,
    autoRefreshToken: false,
    skipAutoInitialize: true,
    persistSession: true,
    storageKey,
    ...(signal || beforeRequest || emailEndpoint ? { fetch: async (input, init) => {
      if (beforeRequest) await beforeRequest();
      const response = await (androidFetch ?? globalThis.fetch)(input, { ...init, signal });
      // The SDK can drop the HTTP status when an upstream 429 has no JSON
      // body. Observe only this isolated operation's email POST.
      if (response.status === 429 && emailEndpoint && init?.method === 'POST') {
        const target = new URL(typeof input === 'object' && 'url' in input ? input.url : String(input), authUrl);
        if (target.origin === emailEndpoint.origin && target.pathname === emailEndpoint.pathname) emailThrottle?.onThrottle();
      }
      return response;
    } } : { fetch: androidFetch }),
    storage: {
      getItem: (key) => key === verifierKey ? verifier : null,
      setItem: (key, value) => {
        if (key !== verifierKey) return;
        verifier = value;
        return publishVerifier?.(value);
      },
      removeItem: (key) => { if (key === verifierKey) verifier = null; },
    },
  });
  try {
    return await run(auth, () => verifier);
  } finally {
    await auth.dispose();
  }
}

/** Run the email request and status read without writing primary auth storage. */
export async function withSignInEmailClient<T>(session: Session, isCurrent: () => Promise<boolean>,
  run: (auth: Pick<MinteaClient['auth'], 'getUser' | 'updateUser'>) => Promise<T>, onThrottle?: () => void): Promise<T> {
  const storageKey = `${authSessionKey}-email-change-${Crypto.randomUUID()}`;
  const values = new Map([[storageKey, JSON.stringify(session)]]);
  const authUrl = new URL('auth/v1', `${url.replace(/\/$/, '')}/`).href;
  const controller = new AbortController();
  const auth = new AuthClient({
    url: authUrl,
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'X-Client-Info': 'mintea/ledger-v2' },
    flowType: 'pkce',
    detectSessionInUrl: false,
    autoRefreshToken: false,
    skipAutoInitialize: true,
    persistSession: true,
    storageKey,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
      removeItem: (key) => { values.delete(key); },
    },
    fetch: async (input, init) => {
      const target = new URL(input.toString());
      const endpoint = new URL(`${authUrl}/user`);
      const authorization = new Headers(init?.headers).get('Authorization');
      // This client cannot rotate the live refresh token or act on a different session.
      if (target.origin !== endpoint.origin || target.pathname !== endpoint.pathname ||
          (init?.method !== 'GET' && init?.method !== 'PUT') ||
          authorization !== `Bearer ${session.access_token}` || !await isCurrent()) throw new Error('Your session changed. Try again.');
      if (init.method === 'PUT') {
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
        if (body?.code_challenge_method !== 's256' || !/^[A-Za-z0-9_-]{43}$/.test(body.code_challenge)) {
          throw new Error('This device cannot start a secure email change.');
        }
      }
      const response = await (androidFetch ?? globalThis.fetch)(input, { ...init, redirect: 'error', signal: controller.signal });
      // An upstream 429 without JSON can lose its status in the SDK.
      if (init.method === 'PUT' && response.status === 429) onThrottle?.();
      return response;
    },
  });
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    // GoTrue applies the change after both mail confirmations. The unused code
    // grant must never replace the active session or lower its assurance.
    return await run(auth);
  } finally {
    clearTimeout(timeout);
    values.clear();
    await auth.dispose();
  }
}

export type MfaOperation = string | null | { kind: 'enroll'; name: string } | { kind: 'remove'; id: string };

/**
 * Factor management and sign-in challenges must stay with their original login.
 * A private client keeps a stalled request out of the main SDK's session lock.
 * Only AuthProvider may publish the session returned by a verification.
 */
export async function withSignInMfaClient<T>(session: Session, operation: MfaOperation, signal: AbortSignal,
  isCurrent: () => Promise<boolean>, run: (auth: Pick<MinteaClient['auth'], 'getUser' | 'mfa'>) => Promise<T>): Promise<T> {
  const factorId = typeof operation === 'string' ? operation : operation?.kind === 'remove' ? operation.id : null;
  if (signal.aborted || (factorId !== null && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(factorId))) {
    throw new Error('This verification is unavailable.');
  }
  const authUrl = new URL('auth/v1', `${url.replace(/\/$/, '')}/`).href;
  const storageKey = `${authSessionKey}-mfa-${Crypto.randomUUID()}`;
  // The SDK requires the refresh_token field to load a session. Leave
  // it empty so this client can never renew the original credential.
  const values = new Map([[storageKey, JSON.stringify({
    access_token: session.access_token, expires_at: session.expires_at, refresh_token: '', user: { id: session.user.id },
  })]]);
  const method = operation === null ? 'GET' : typeof operation === 'object' && operation.kind === 'remove' ? 'DELETE' : 'POST';
  const endpoints = operation === null ? [`${authUrl}/user`]
    : typeof operation === 'object' ? [operation.kind === 'enroll' ? `${authUrl}/factors` : `${authUrl}/factors/${operation.id}`]
    : [`${authUrl}/factors/${factorId}/challenge`, `${authUrl}/factors/${factorId}/verify`];
  const auth = new AuthClient({
    url: authUrl,
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'X-Client-Info': 'mintea/ledger-v2' },
    detectSessionInUrl: false,
    autoRefreshToken: false,
    skipAutoInitialize: true,
    persistSession: true,
    storageKey,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { if (!signal.aborted) values.set(key, value); },
      removeItem: (key) => { values.delete(key); },
    },
    fetch: async (input, init) => {
      const target = new URL(input.toString());
      // The SDK may attempt a refresh near expiry. Only the primary client
      // can rotate a live refresh token, even for a still-current sign-in.
      if (signal.aborted || target.href !== endpoints.shift() || init?.method !== method ||
          new Headers(init.headers).get('Authorization') !== `Bearer ${session.access_token}` ||
          !await isCurrent() || signal.aborted) throw new Error('Your session changed. Try again.');
      if (operation && typeof operation === 'object' && operation.kind === 'enroll') {
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
        if (body?.factor_type !== 'totp' || body.issuer !== 'Mintea' || body.friendly_name !== operation.name) {
          throw new Error('This setup changed. Try again.');
        }
      }
      return globalThis.fetch(input, { ...init, signal, credentials: 'omit', redirect: 'error' });
    },
  });
  try {
    return await run(auth);
  } finally {
    values.clear();
    await auth.dispose();
  }
}

/** Data requests retain their reader. Authentication uses the single storage-owning client. */
export function sessionDataClient(client: MinteaClient, accessToken: () => Promise<string | null>): MinteaClient {
  let constructing = true;
  const data = createClient<Database>(url, anonKey, {
    global: { headers: { 'X-Client-Info': 'mintea/ledger-v2' }, fetch: androidFetch },
    // The SDK makes an eager Realtime token read inside its constructor.
    // Real requests run after construction and always use the session guard.
    accessToken: () => constructing ? Promise.resolve(null) : accessToken(),
  });
  constructing = false;
  return Object.assign(data, { auth: client.auth });
}

export function requireSupabase(): MinteaClient {
  if (!supabase) {
    throw new Error(
      'Supabase is not configured. Copy apps/mintea/.env.example to .env.local.',
    );
  }

  return supabase;
}
