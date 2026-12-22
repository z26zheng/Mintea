import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { createNativeSessionStorage, type SessionStorage } from './nativeSessionStorage';
import { createWebAuthStorage } from './webAuthStorage';

export type { SessionStorage } from './nativeSessionStorage';

/** Store native credentials on this device and only make them available while it is unlocked. */
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

type AuthStorage = SessionStorage & Partial<Pick<ReturnType<typeof createWebAuthStorage>, 'removeIfCurrent' | 'setIfCurrent'>>;

export const sessionStorage: AuthStorage = Platform.OS === 'web' ? createWebAuthStorage() : createNativeSessionStorage({
  getItem: (key) => SecureStore.getItemAsync(key, KEYCHAIN_OPTIONS),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, KEYCHAIN_OPTIONS),
  removeItem: (key) => SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS),
}, AsyncStorage);
