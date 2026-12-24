import 'react-native-url-polyfill/auto';

import { Platform } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import { createMinteaClient, type Database, type MinteaClient } from '@mintea/core';

import { sdkSessionStorage } from './sessionStorage';
import { takeWebAuthReturn } from './webAuthStartup';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const isSupabaseConfigured = Boolean(url && anonKey);

/**
 * Built lazily rather than at import time so a missing `.env.local` shows the
 * setup screen instead of a white screen and a stack trace.
 *
 * Native sessions live in the device keystore. Web serializes updates across
 * tabs to keep a late request from undoing an account switch.
 */
export const supabase: MinteaClient | null = isSupabaseConfigured
  ? createMinteaClient({
      url,
      anonKey,
      storage: sdkSessionStorage,
      fetch: sdkSessionStorage.fetch,
      detectSessionInUrl: false,
    })
  : null;

function openWebReturn(client: MinteaClient) {
  const callback = takeWebAuthReturn();
  if (!callback) return null;
  const failed = 'This sign-in link is unavailable. Request a new link and open it in the same browser.';
  const { code, recovery } = callback;
  if (!code) return Promise.resolve(failed);
  const exchange = () => client.auth.exchangeCodeForSession(code);
  return (recovery ? sdkSessionStorage.withRecoveryCode(code, exchange) : exchange())
    .then(({ error }) => error ? failed : null, () => failed);
}

export const initialWebExchange = supabase && Platform.OS === 'web' ? openWebReturn(supabase) : null;

/** A delayed financial request must never adopt a replacement login. */
export function sessionDataClient(client: MinteaClient, accessToken: () => Promise<string | null>): MinteaClient {
  let constructing = true;
  const data = createClient<Database>(url, anonKey, {
    // Skip the SDK's eager Realtime read. All real requests check their reader.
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
