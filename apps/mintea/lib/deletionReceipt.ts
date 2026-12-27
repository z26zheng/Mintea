import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { localSessionId } from './authSession';
import { authSessionKey } from './sessionStorage';
import type { Session } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
const storageKey = `${authSessionKey}.deletion-receipt`;
const keychain = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const ttl = 7 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[0-9a-f]{64}$/;

type Receipt = { token: string; login: string; expiresAt: number };

export function deletionReceiptLogin(session: Session | null) {
  return session && localSessionId(session);
}

async function stored(): Promise<Receipt | null> {
  const raw = Platform.OS === 'web' ? window.sessionStorage.getItem(storageKey)
    : await SecureStore.getItemAsync(storageKey, keychain);
  const entry: Partial<Receipt> | null = raw ? JSON.parse(raw) : null;
  if (!entry || typeof entry.token !== 'string' || entry.token.length !== 64 || !tokenPattern.test(entry.token) ||
      typeof entry.login !== 'string' || !entry.login || typeof entry.expiresAt !== 'number') return null;
  return { token: entry.token, login: entry.login, expiresAt: entry.expiresAt };
}

async function write(entry: Receipt | null) {
  if (Platform.OS === 'web') {
    if (entry) window.sessionStorage.setItem(storageKey, JSON.stringify(entry));
    else window.sessionStorage.removeItem(storageKey);
  } else if (entry) {
    await SecureStore.setItemAsync(storageKey, JSON.stringify(entry), keychain);
  } else {
    await SecureStore.deleteItemAsync(storageKey, keychain);
  }
}

// SecureStore operations may finish after a sign-in or an earlier attempt.
// Serialize their commits so an old completion can't remove a newer receipt.
let pendingStorage = Promise.resolve();
let lastLogin: string | null | undefined;
function serial<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingStorage.then(action);
  pendingStorage = result.then(() => {}, () => {});
  return result;
}

async function freshReceipt() {
  const entry = await stored();
  if (!entry || entry.expiresAt > Date.now()) return entry;
  await write(null);
  return null;
}

export function rememberDeletionReceipt(login: string, isCurrent: () => boolean) {
  return serial(async () => {
    const previous = await freshReceipt();
    if (!isCurrent() || (lastLogin !== undefined && lastLogin !== login)) return null;
    const token = previous?.login === login ? previous.token
      : Array.from(Crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    await write({ token, login, expiresAt: Date.now() + ttl });
    if (isCurrent()) return token;
    await write(previous?.login === login ? previous : null);
    return null;
  });
}

export function retireOtherDeletionReceipt(login: string | null) {
  lastLogin = login;
  return serial(async () => {
    const entry = await freshReceipt();
    if (entry && entry.login !== login) await write(null);
  });
}

// A public status check may run after local sign-out. A live login can only
// read the exact receipt it saved, including across an app restart.
export function readDeletionReceipt(login: string | null) {
  return serial(async () => {
    const entry = await freshReceipt();
    if (!entry || (lastLogin !== undefined && entry.login !== lastLogin) || (login !== null && entry.login !== login)) return null;
    return entry.token;
  });
}

export function forgetDeletionReceipt(token: string) {
  return serial(async () => {
    if ((await stored())?.token === token) await write(null);
  });
}

export async function checkDeletionReceipt(token: string, signal: AbortSignal): Promise<boolean> {
  if (!url || !anonKey || token.length !== 64 || !tokenPattern.test(token)) throw new Error('Could not check deletion status.');
  const endpoint = new URL('rest/v1/rpc/check_account_deletion_receipt', `${url.replace(/\/$/, '')}/`);
  const response = await fetch(endpoint.href, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_receipt_token: token }),
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  });
  if (!response.ok) throw new Error('Could not check deletion status.');
  const verified: unknown = await response.json();
  if (typeof verified !== 'boolean') throw new Error('Could not check deletion status.');
  return verified;
}
