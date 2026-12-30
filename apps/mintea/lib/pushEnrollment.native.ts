import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { nativePushEnrollmentApproved } from './nativePushRelease';
import { createPushEnrollment, PUSH_CHANNEL, PUSH_ID, type PushBinding } from './nativePushState';

const bindingKey = 'mintea.native-push.binding';
const installationKey = 'mintea.native-push.installation';
const deviceOnly = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// The package check validates these embedded values. Metro may run in a
// different environment from native prebuild, so it must not decide enrollment.
const extra = Constants.expoConfig?.extra;
const expoProject: unknown = extra?.nativePushProjectId;
const boundProject = Constants.easConfig?.projectId;
export const pushProjectId = nativePushEnrollmentApproved && typeof expoProject === 'string' && PUSH_ID.test(expoProject) &&
  expoProject === extra?.eas?.projectId && (boundProject == null || expoProject === boundProject) &&
  Constants.executionEnvironment !== ExecutionEnvironment.StoreClient ? expoProject : null;

export async function withPushTimeout<T>(request: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

type PhonePermission = Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;

function isAllowed(permission: PhonePermission) {
  return Platform.OS === 'ios'
    ? permission.ios?.status === Notifications.IosAuthorizationStatus.AUTHORIZED
    : permission.granted && permission.status !== 'denied';
}

function canRequest(permission: PhonePermission) {
  // Android can report a granted runtime permission while notifications for
  // the app are turned off. Requesting the runtime permission again cannot help.
  return permission.canAskAgain && !(Platform.OS === 'android' && permission.granted && permission.status === 'denied');
}

export async function nativePushPermission() {
  const permission = await Notifications.getPermissionsAsync();
  if (!isAllowed(permission)) return false;
  if (Platform.OS !== 'android') return true;
  const channel = await Notifications.getNotificationChannelAsync(PUSH_CHANNEL);
  return Boolean(channel && channel.importance !== Notifications.AndroidImportance.NONE);
}

export async function nativePushPermissionStatus() {
  const permission = await Notifications.getPermissionsAsync();
  if (!isAllowed(permission)) return canRequest(permission) ? 'requestable' : 'blocked';
  if (Platform.OS === 'android') {
    const channel = await Notifications.getNotificationChannelAsync(PUSH_CHANNEL);
    if (channel?.importance === Notifications.AndroidImportance.NONE) return 'blocked';
  }
  return 'allowed';
}

async function getPermissionFromSettingsAction() {
  if (!pushProjectId) return false;
  const current = await Notifications.getPermissionsAsync();
  if (!isAllowed(current) && !canRequest(current)) return false;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(PUSH_CHANNEL, {
      name: 'Mintea alerts',
      importance: Notifications.AndroidImportance.DEFAULT,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      sound: null,
      enableVibrate: false,
      showBadge: false,
    });
  }
  if (isAllowed(current)) return nativePushPermission();
  const result = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: false, allowSound: false },
  });
  return isAllowed(result) && await nativePushPermission();
}

export const pushEnrollment = createPushEnrollment({
  registrationAllowed: Boolean(pushProjectId),
  load: async () => {
    const value = await SecureStore.getItemAsync(bindingKey, deviceOnly);
    if (!value) return null;
    const stored = JSON.parse(value) as PushBinding;
    if (!PUSH_ID.test(stored.id) || !PUSH_ID.test(stored.sessionId) || !PUSH_ID.test(stored.userId) ||
      !/^[0-9a-f]{64}$/.test(stored.proof) || !['pending', 'active', 'revoking'].includes(stored.phase)) return null;
    return stored;
  },
  save: (binding) => binding
    ? SecureStore.setItemAsync(bindingKey, JSON.stringify(binding), deviceOnly)
    : SecureStore.deleteItemAsync(bindingKey, deviceOnly),
  identifiers: async () => {
    let installationId = await SecureStore.getItemAsync(installationKey, deviceOnly);
    if (!installationId || !PUSH_ID.test(installationId)) {
      installationId = Crypto.randomUUID();
      await SecureStore.setItemAsync(installationKey, installationId, deviceOnly);
    }
    const entropy = await Crypto.getRandomBytesAsync(32);
    const proof = Array.from(entropy, (value) => value.toString(16).padStart(2, '0')).join('');
    return { id: Crypto.randomUUID(), installationId, proof };
  },
  requestPermission: getPermissionFromSettingsAction,
  getToken: async () => {
    if (!pushProjectId) throw new Error('Push project unavailable');
    // Providing the official base URL avoids enabling Expo's automatic token
    // re-registration. A changed device token invalidates our consent binding.
    const token = await Notifications.getExpoPushTokenAsync({
      projectId: pushProjectId,
      baseUrl: 'https://exp.host/--/api/v2/',
    });
    return token.data;
  },
  revokeRemote: async (binding) => {
    // The proof can disable only this existing binding. Use the public key
    // so the same request works after the old account session disappears.
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Push revocation unavailable');
    const response = await withPushTimeout((signal) => fetch(
      `${url.replace(/\/$/, '')}/rest/v1/rpc/revoke_native_push_device`, {
        method: 'POST',
        ...(Platform.OS === 'android' ? { credentials: 'omit' as const } : {}),
        headers: { 'Content-Type': 'application/json', apikey: key },
        body: JSON.stringify({ p_id: binding.id, p_proof: binding.proof }),
        signal,
      },
    ));
    if (!response.ok) throw new Error('Could not revoke push registration');
  },
});

export async function revokeNativePushForSignOut() {
  // Clear this device at local exit. A delayed revocation must not clear
  // notifications that arrive after another account signs in.
  try { Notifications.clearLastNotificationResponse(); } catch { /* Native module unavailable. */ }
  try {
    void Notifications.dismissAllNotificationsAsync().catch(() => {});
  } catch { /* Native module unavailable. */ }
  await pushEnrollment.revoke();
}
