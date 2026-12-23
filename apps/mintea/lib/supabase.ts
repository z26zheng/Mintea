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
      fetch: sdkSessionStorage.fetch,
      // AuthProvider exchanges PKCE returns only on the routes Mintea issues.
      detectSessionInUrl: false,
    })
  : null;

/** Run a PKCE operation without giving the SDK write access to the live session. */
export async function withWebOAuthClient<T>(verifier: string | null,
  run: (auth: Pick<MinteaClient['auth'], 'signInWithOAuth' | 'exchangeCodeForSession' | 'resetPasswordForEmail' | 'signUp' | 'resend'>,
    readVerifier: () => string | null) => Promise<T>, publishVerifier?: (value: string) => Promise<void>): Promise<T> {
  const storageKey = `${authSessionKey}-web-oauth-${Crypto.randomUUID()}`;
  const verifierKey = `${storageKey}-code-verifier`;
  const auth = new AuthClient({
    url: new URL('auth/v1', `${url.replace(/\/$/, '')}/`).href,
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'X-Client-Info': 'mintea/ledger-v2' },
    flowType: 'pkce',
    detectSessionInUrl: false,
    autoRefreshToken: false,
    skipAutoInitialize: true,
    persistSession: true,
    storageKey,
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
  run: (auth: Pick<MinteaClient['auth'], 'getUser' | 'updateUser'>) => Promise<T>): Promise<T> {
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
      return globalThis.fetch(input, { ...init, redirect: 'error', signal: controller.signal });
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

/** Data requests retain their reader. Authentication uses the single storage-owning client. */
export function sessionDataClient(client: MinteaClient, accessToken: () => Promise<string | null>): MinteaClient {
  let constructing = true;
  const data = createClient<Database>(url, anonKey, {
    global: { headers: { 'X-Client-Info': 'mintea/ledger-v2' } },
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
