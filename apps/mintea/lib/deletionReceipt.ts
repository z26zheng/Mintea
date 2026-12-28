import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { localSessionId } from './authSession';
import { authSessionKey } from './sessionStorage';
import type { Session } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
const storageKey = `${authSessionKey}.deletion-receipt`;
const generationKey = `${storageKey}.generation`;
const keychain = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const ttl = 7 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[0-9a-f]{64}$/;

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type PlanOwner = { userId: string; householdId?: string };
type Receipt = { token: string; login: string; expiresAt: number; generation?: string; plans?: PlanOwner };

// Only the secure, device-local record can supply a cleanup target. Never
// derive one from a server response, a route, or the next signed-in profile.
function deviceOwner(value?: PlanOwner): PlanOwner | undefined {
  if (Platform.OS === 'web' || !value || typeof value.userId !== 'string' || !uuid.test(value.userId)) return;
  if (value.householdId === undefined) return { userId: value.userId };
  if (typeof value.householdId === 'string' && uuid.test(value.householdId)) {
    return { userId: value.userId, householdId: value.householdId };
  }
}

function randomHex(size: number) {
  return Array.from(Crypto.getRandomValues(new Uint8Array(size)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// A different login can retire a receipt even if the keychain is locked
// or refuses deletion. This second store holds only an unrelated nonce.
async function generation() {
  return Platform.OS === 'web' ? window.sessionStorage.getItem(generationKey) : AsyncStorage.getItem(generationKey);
}

async function setGeneration(value: string | null) {
  if (Platform.OS === 'web') {
    if (value) window.sessionStorage.setItem(generationKey, value);
    else window.sessionStorage.removeItem(generationKey);
  } else if (value) await AsyncStorage.setItem(generationKey, value);
  else await AsyncStorage.removeItem(generationKey);
}

export function deletionReceiptLogin(session: Session | null) {
  return session && localSessionId(session);
}

async function stored(): Promise<Receipt | null> {
  const raw = Platform.OS === 'web' ? window.sessionStorage.getItem(storageKey)
    : await SecureStore.getItemAsync(storageKey, keychain);
  const entry: Partial<Receipt> | null = raw ? JSON.parse(raw) : null;
  if (!entry || typeof entry.token !== 'string' || entry.token.length !== 64 || !tokenPattern.test(entry.token) ||
      typeof entry.login !== 'string' || !entry.login || typeof entry.expiresAt !== 'number' ||
      !Number.isSafeInteger(entry.expiresAt)) return null;
  if (entry.generation !== undefined && (typeof entry.generation !== 'string' || !/^[0-9a-f]{32}$/.test(entry.generation))) return null;
  return { token: entry.token, login: entry.login, expiresAt: entry.expiresAt, generation: entry.generation,
    plans: entry.generation ? deviceOwner(entry.plans) : undefined };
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

async function discard() {
  // Always attempt both, and wait for both before a new login can write.
  const results = await Promise.allSettled([setGeneration(null), write(null)]);
  if (results.some(item => item.status === 'rejected')) throw new Error('Could not clear deletion status.');
}

async function freshReceipt(login: string | null) {
  const entry = await stored();
  if (!entry) return null;
  if (entry.expiresAt <= Date.now() || entry.expiresAt > Date.now() + ttl) {
    await discard();
    return null;
  }
  // An older unmarked receipt can only be checked inside the exact login.
  if (!entry.generation) return entry.login === login ? entry : null;
  return entry.generation === await generation() ? entry : null;
}

export function rememberDeletionReceipt(login: string, isCurrent: () => boolean, plans?: PlanOwner) {
  return serial(async () => {
    const previous = await freshReceipt(login);
    const current = () => isCurrent() && (lastLogin === undefined || lastLogin === login);
    if (!current()) return null;
    const reuse = previous?.login === login ? previous : null;
    const owner = deviceOwner(plans);
    if (reuse?.plans && owner && owner.userId !== reuse.plans.userId) return null;
    const token = reuse?.token ?? randomHex(32);
    const nonce = reuse?.generation ?? randomHex(16);
    // A retry cannot outlive the server's retirement window for an evicted device.
    await write({ token, login, generation: nonce, expiresAt: reuse?.expiresAt ?? Date.now() + ttl,
      plans: owner?.householdId ? owner : reuse?.plans ?? owner });
    if (current()) {
      await setGeneration(nonce);
      if (current()) return token;
    }
    if (reuse && (lastLogin === undefined || lastLogin === login)) {
      await write(reuse);
      await setGeneration(reuse.generation ?? null);
    } else await discard();
    return null;
  });
}

export function retireOtherDeletionReceipt(login: string | null) {
  lastLogin = login;
  return serial(async () => {
    try {
      const nonce = await generation();
      if (nonce) await setGeneration(null);
      const entry = await stored();
      if (!entry) return;
      if (entry.login !== login || lastLogin !== login || entry.expiresAt <= Date.now() ||
          (entry.generation && entry.generation !== nonce)) await write(null);
      else if (entry.generation) await setGeneration(entry.generation);
    } catch (error) {
      await discard().catch(() => {});
      throw error;
    }
  });
}

// A public status check may run after local sign-out. A live login can only
// read the exact receipt it saved, including across an app restart.
export function readDeletionReceiptDetails(login: string | null) {
  return serial(async () => {
    const entry = await freshReceipt(login);
    if (!entry || (lastLogin !== undefined && entry.login !== lastLogin) || (login !== null && entry.login !== login)) return null;
    return { token: entry.token, plans: entry.plans };
  });
}

export async function readDeletionReceipt(login: string | null) {
  return (await readDeletionReceiptDetails(login))?.token ?? null;
}

export function forgetDeletionReceipt(token: string) {
  return serial(async () => {
    if ((await stored())?.token === token) await discard();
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
