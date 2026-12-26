import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { recoverySessionId } from './authSession';
import { createManualRecordingStore } from './manualRecordingStore';

const storage = Platform.OS === 'web' ? {
  getItem: (key: string) => window.sessionStorage.getItem(key),
  setItem: (key: string, value: string) => window.sessionStorage.setItem(key, value),
  removeItem: (key: string) => window.sessionStorage.removeItem(key),
} : AsyncStorage;

export const manualRecordingStore = createManualRecordingStore(storage);

export function manualRecordingScope(
  session: Parameters<typeof recoverySessionId>[0] | null, viewerId: string | null, householdId: string | undefined,
) {
  if (!session || session.user.id !== viewerId || !householdId) return null;
  // Local correlation only. The status RPC verifies the original session
  // against the capture receipt even on devices without a base64 decoder.
  const sessionId = typeof atob === 'function' ? recoverySessionId(session, atob) : null;
  return `${viewerId}:${householdId}:${sessionId ?? 'session'}`;
}
