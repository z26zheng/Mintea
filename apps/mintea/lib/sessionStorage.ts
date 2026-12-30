import AsyncStorage from '@react-native-async-storage/async-storage';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { guardSessionWrites } from './authSession';
import { createNativeExitWarning, createNativeSessionStorage } from './nativeSessionStorage';
import { createWebAuthStorage } from './webAuthStorage';

export type { SessionStorage } from './nativeSessionStorage';

/** Store native credentials on this device and only make them available while it is unlocked. */
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
export const authSessionKey = url ? `sb-${new URL(url).hostname.split('.')[0]}-auth-token` : '';
export const nativeExitWarning = Platform.OS !== 'web' && authSessionKey
  ? createNativeExitWarning(AsyncStorage, authSessionKey) : null;
type AuthStore = ReturnType<typeof createWebAuthStorage> | ReturnType<typeof createNativeSessionStorage>;
export const sessionStorage: AuthStore = Platform.OS === 'web' ? createWebAuthStorage() : createNativeSessionStorage({
  getItem: (key) => SecureStore.getItemAsync(key, KEYCHAIN_OPTIONS),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, KEYCHAIN_OPTIONS),
  removeItem: (key) => SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS),
  activateSignIn(key, pointer) {
    // No biometric prompt. Only this tiny pointer shares a JS turn with
    // accepting a new login. A failed write can already have landed.
    try {
      SecureStore.setItem(key, pointer, KEYCHAIN_OPTIONS);
    } catch (error) {
      if (SecureStore.getItem(key, KEYCHAIN_OPTIONS) !== pointer) throw error;
    }
  },
}, AsyncStorage, Platform.OS === 'ios' ? randomUUID : undefined);

export const sdkSessionStorage = guardSessionWrites<AuthStore>(sessionStorage, authSessionKey,
  // A retryable SDK error discards the refresh without removing a replacement.
  () => new AuthRetryableFetchError('Your session changed. Try again.', 409));
