import {
  createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { queryKeys } from '@mintea/core';
import { onlineManager } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { useNavigationContainerRef, usePathname, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { AppState, Linking } from 'react-native';

import type { PushSettings } from './nativePush';
import { useAuth } from './auth';
import { useAccountAccess } from './accountAccessBoundary';
import { useDeviceLock } from './deviceLock';
import { deviceLockCoversSession } from './deviceLockState';
import { nativePushEnrollmentApproved } from './nativePushRelease';
import {
  PUSH_ID, PUSH_TAP_TTL_MS, pushDeliveryId, samePushReader, waitForPushPermissionReturn, type PushReader,
} from './nativePushState';
import { nativePushPermission, nativePushPermissionStatus, pushEnrollment, pushProjectId as configuredPushProjectId, withPushTimeout } from './pushEnrollment.native';
import { nativeTabHandoff } from './nativeTabIntent';

const PushContext = createContext<PushSettings | null>(null);
const pushProjectId = nativePushEnrollmentApproved ? configuredPushProjectId : null;
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();
const TAP_RETRY_DELAY_MS = 1_000;

export function usePushSettings() {
  return useContext(PushContext);
}

type Tap = { id: string; deviceId: string; expiresAt: number };

export function NativePushProvider({ children }: PropsWithChildren) {
  const { client, session, isLoading, isRecoveringPassword, mfaStatus, queryViewer } = useAuth();
  const access = useAccountAccess();
  const lock = useDeviceLock();
  const router = useRouter();
  const pathname = usePathname();
  const navigation = useRootNavigationState();
  const navigationRef = useNavigationContainerRef();
  const segments = useSegments();
  const lifecycle = useRef({ state: AppState.currentState });
  const [appLifecycle, setAppLifecycle] = useState(lifecycle.current);
  const [identity, setIdentity] = useState<{ token: string; reader: PushReader } | null>(null);
  const [tap, setTap] = useState<Tap | null>(null);
  const [retriedTap, setRetriedTap] = useState<Tap | null>(null);
  const online = useSyncExternalStore(subscribeOnline, readOnline);
  // Native callbacks can supersede a lookup before React commits the new tap.
  const latestTap = useRef<Tap | null>(null);
  const seen = useRef<string[]>([]);
  const snapshot = useSyncExternalStore(pushEnrollment.subscribe, pushEnrollment.getSnapshot);

  const userId = session?.user.id ?? null;
  const token = session?.access_token ?? null;
  const reader = identity?.token === token ? identity?.reader ?? null : null;
  const identityKnown = !isLoading && (!userId || Boolean(reader));
  const authenticated = Boolean(reader && mfaStatus === 'ready' && queryViewer === userId &&
    !isRecoveringPassword && access?.managed && access.status === 'ready');
  const unlocked = Boolean(userId && lock && !deviceLockCoversSession(lock, userId));
  const getLockSnapshot = lock?.getSnapshot;
  const foreground = appLifecycle.state === 'active';
  const monitor = access?.monitor;
  const revision = access?.revision;
  const mayRoute = Boolean(navigation?.key && authenticated && unlocked && foreground && pathname !== '/' &&
    segments[0] !== '(auth)' && pathname !== '/family/accept' && !pathname.startsWith('/security/'));
  const live = useRef({ userId, reader, authenticated, unlocked, mayRoute, monitor, revision });
  const permissionWaiters = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    live.current = { userId, reader, authenticated, unlocked, mayRoute, monitor, revision };
    permissionWaiters.current.forEach((update) => update());
  });

  useEffect(() => {
    function update(state: typeof AppState.currentState) {
      if (lifecycle.current.state === state) return;
      // Retire action handlers immediately, even if React batches departure
      // and return into one render with the same foreground state.
      lifecycle.current = { state };
      setAppLifecycle(lifecycle.current);
    }
    const listener = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => listener.remove();
  }, []);

  useEffect(() => {
    if (!pushProjectId || !userId || !token || mfaStatus !== 'ready') return;
    let canceled = false;
    void client.auth.getClaims(token).then(({ data, error }) => {
      const sessionId = data?.claims.session_id;
      if (!canceled && !error && typeof sessionId === 'string' && PUSH_ID.test(sessionId) && data?.claims.sub === userId) {
        setIdentity({ token, reader: { userId, sessionId } });
      }
    }).catch(() => {});
    return () => { canceled = true; };
  }, [client, mfaStatus, token, userId, foreground]);

  useEffect(() => {
    if (!foreground || !online) return;
    const canReconcile = () => AppState.currentState === 'active' && readOnline();
    const canRenew = () => canReconcile() && live.current.authenticated && live.current.unlocked &&
      samePushReader(reader, live.current.reader);
    void pushEnrollment.reconcile({
      reader, userId, identityKnown, available: Boolean(pushProjectId), canReconcile, canRenew,
      getPermission: nativePushPermission,
      renew: async (id) => {
        const result = await withPushTimeout((signal) => client.rpc('renew_native_push_device', { p_id: id }).abortSignal(signal));
        if (result.error) throw new Error('Could not verify push registration');
        return result.data === true;
      },
    });
  }, [authenticated, client, foreground, identityKnown, online, reader, revision, unlocked, userId]);

  const binding = snapshot.binding;
  const deviceId = binding?.phase === 'active' ? binding.id : null;

  useEffect(() => {
    if (!pushProjectId || !deviceId) return;
    const tokenListener = Notifications.addPushTokenListener(() => { void pushEnrollment.revoke(); });
    return () => tokenListener.remove();
  }, [deviceId]);

  useEffect(() => {
    if (!pushProjectId || !deviceId || !identityKnown || !samePushReader(reader, binding)) return;
    function receive(response: Notifications.NotificationResponse) {
      Notifications.clearLastNotificationResponse();
      if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const id = pushDeliveryId(response.notification.request.content.data);
      if (!id || !deviceId || seen.current.includes(id)) return;
      seen.current = [...seen.current.slice(-31), id];
      const nextTap = { id, deviceId, expiresAt: Date.now() + PUSH_TAP_TTL_MS };
      latestTap.current = nextTap;
      setTap(nextTap);
    }
    const subscription = Notifications.addNotificationResponseReceivedListener(receive);
    const cached = Notifications.getLastNotificationResponse();
    if (cached) receive(cached);
    return () => subscription.remove();
  }, [binding, deviceId, identityKnown, reader]);

  useEffect(() => {
    if (!pushProjectId || !identityKnown || !snapshot.loaded || (deviceId && samePushReader(reader, binding))) return;
    Notifications.clearLastNotificationResponse();
    latestTap.current = null;
    setTap(null);
  }, [binding, deviceId, identityKnown, reader, snapshot.loaded]);

  useEffect(() => {
    if (!tap) return;
    const timeout = setTimeout(() => {
      if (latestTap.current !== tap) return;
      latestTap.current = null;
      setTap(null);
    }, Math.max(0, tap.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [tap]);

  useEffect(() => {
    if (!tap || !online || !mayRoute || !monitor || !reader || !getLockSnapshot ||
      tap.deviceId !== deviceId || !samePushReader(reader, binding)) return;
    let canceled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const canNavigate = () => !canceled && latestTap.current === tap && AppState.currentState === 'active' &&
      readOnline() &&
      live.current.mayRoute && live.current.monitor === monitor && live.current.revision === revision &&
      monitor.getSnapshot().status === 'ready' && monitor.getSnapshot().revision === revision &&
      !deviceLockCoversSession(getLockSnapshot(), reader.userId) &&
      samePushReader(live.current.reader, reader) && Date.now() < tap.expiresAt &&
      pushEnrollment.getSnapshot().binding?.phase === 'active' && pushEnrollment.getSnapshot().binding?.id === tap.deviceId;
    function retryLookup() {
      if (retriedTap === tap || !canNavigate()) return;
      retryTimer = setTimeout(() => {
        if (canNavigate()) setRetriedTap(tap);
      }, TAP_RETRY_DELAY_MS);
    }

    void (async () => {
      await monitor.verify({ maxAgeMs: 0 });
      if (!canNavigate()) return;
      const { data, error, status } = await withPushTimeout((signal) =>
        client.rpc('open_native_push_delivery', { p_id: tap.id, p_device_id: tap.deviceId }).abortSignal(signal));
      if (!canNavigate()) return;
      if (error && (status === 0 || status === 408 || status >= 500)) {
        // Keep the intent briefly so reconnecting can recover it even after the OS dismisses the notification.
        retryLookup();
        return;
      }
      latestTap.current = null;
      setTap(null);
      if (error) return;
      if (data === 'review') {
        // The server marked this review as read. Refresh the inbox and badge
        // in the verified reader's cache without waiting to open the review.
        const { cache } = monitor.getSnapshot();
        router.navigate('/review');
        void cache.invalidateQueries({ queryKey: queryKeys.notifications, exact: true }).catch(() => {});
      }
      if (data === 'alerts' && revision !== undefined && navigationRef.isReady()) {
        nativeTabHandoff.open(router, navigationRef.getRootState(), '/(tabs)/notifications',
          { userId: reader.userId, monitor, revision }, tap.expiresAt);
      }
    })().catch(retryLookup);
    return () => {
      canceled = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [binding, client, deviceId, getLockSnapshot, mayRoute, monitor, navigationRef, online, reader, retriedTap, revision, router, tap]);

  const canReadPermission = authenticated && unlocked && foreground && Boolean(pushProjectId) && snapshot.loaded &&
    (binding?.phase === 'revoking' || (binding?.phase === 'active' && samePushReader(reader, binding)) ||
      (!binding && !snapshot.busy));
  type PermissionStatus = Awaited<ReturnType<typeof nativePushPermissionStatus>> | 'unavailable';
  type PermissionRead = {
    reader: PushReader; lifecycle: typeof appLifecycle; monitor: typeof monitor; revision: typeof revision; status: PermissionStatus;
  };
  const [permission, setPermission] = useState<PermissionRead | null>(null);
  const latestPermission = useRef<PermissionRead | null>(null);
  const [permissionRetry, setPermissionRetry] = useState(0);
  const [settingsError, setSettingsError] = useState<PushReader | null>(null);
  const permissionStatus = canReadPermission && permission && permission === latestPermission.current &&
    permission.reader === reader && permission.lifecycle === appLifecycle && permission.monitor === monitor &&
    permission.revision === revision ? permission.status : undefined;
  const canEnable = !binding && !snapshot.busy && (permissionStatus === 'allowed' || permissionStatus === 'requestable');
  useEffect(() => {
    if (!canReadPermission || !reader) return;
    let current = true;
    const finish = (status: PermissionStatus) => {
      if (!current || lifecycle.current !== appLifecycle) return;
      latestPermission.current = { reader, lifecycle: appLifecycle, monitor, revision, status };
      setPermission(latestPermission.current);
    };
    void nativePushPermissionStatus().then(finish, () => finish('unavailable'));
    return () => { current = false; latestPermission.current = null; };
  }, [appLifecycle, canReadPermission, monitor, permissionRetry, reader, revision]);

  function permissionIsCurrent() {
    return !!reader && !!monitor && !!lock && permissionStatus !== undefined && permission === latestPermission.current &&
      appLifecycle === lifecycle.current && AppState.currentState === 'active' && live.current.authenticated &&
      live.current.monitor === monitor && monitor.getSnapshot().status === 'ready' && monitor.getSnapshot().revision === revision &&
      !deviceLockCoversSession(lock.getSnapshot(), reader.userId) && samePushReader(reader, live.current.reader);
  }

  async function openDeviceSettings() {
    if (permissionStatus !== 'blocked' || !reader || !permissionIsCurrent()) return;
    setSettingsError(null);
    try {
      await Linking.openSettings();
    } catch {
      if (permissionIsCurrent()) setSettingsError(reader);
    }
  }

  function enable() {
    if (!canEnable || !reader || !pushProjectId || !monitor || !lock || !permissionIsCurrent()) return;
    const enrollment = pushEnrollment.getSnapshot();
    if (enrollment.binding || enrollment.busy) return;
    const project = pushProjectId;
    const sameScope = () => live.current.userId === reader.userId && live.current.monitor === monitor &&
      monitor.getSnapshot().revision === revision;
    const canContinue = () => AppState.currentState === 'active' && sameScope() &&
      live.current.authenticated && monitor.getSnapshot().status === 'ready' &&
      !deviceLockCoversSession(lock.getSnapshot(), reader.userId) && samePushReader(reader, live.current.reader);
    void pushEnrollment.enable(reader, {
      waitForPermissionReturn: () => waitForPushPermissionReturn(() => {
        const latest = live.current.reader;
        if (!sameScope() || AppState.currentState === 'background' || (latest && !samePushReader(reader, latest))) return 'canceled';
        return canContinue() ? 'ready' : 'waiting';
      }, (update) => {
        permissionWaiters.current.add(update);
        return () => { permissionWaiters.current.delete(update); };
      }),
      reserve: async (id, installationId, proof) => {
        const { data, error } = await withPushTimeout((signal) => client.rpc('reserve_native_push_device', {
          p_id: id, p_installation_id: installationId, p_project_id: project, p_proof: proof,
        }).abortSignal(signal));
        if (error) throw new Error('Push reservation failed');
        return data === true;
      },
      activate: async (id, token) => {
        const { data, error } = await withPushTimeout((signal) =>
          client.rpc('activate_native_push_device', { p_id: id, p_token: token }).abortSignal(signal));
        if (error) throw new Error('Push activation failed');
        return data === true;
      },
    }, canContinue);
  }

  const enrollmentError = snapshot.enrollmentError;
  const enrollmentMessage = enrollmentError && samePushReader(reader, enrollmentError.reader) ? enrollmentError.message : null;
  const controls: PushSettings = {
    status: !pushProjectId ? (binding?.phase === 'active' ? 'on' : binding ? 'removing' : 'unsupported')
      : !snapshot.loaded ? 'checking'
      : binding?.phase === 'revoking' ? 'removing'
      : deviceId && samePushReader(reader, binding) ? 'on'
      : permissionStatus === 'blocked' ? 'permission-blocked'
      : permissionStatus === 'unavailable' ? 'permission-unavailable'
      : 'off',
    busy: snapshot.busy,
    canEnable,
    held: !nativePushEnrollmentApproved,
    message: snapshot.removalFailed ? 'Removal is pending. Connect to the internet and try again.'
      : permissionStatus === 'blocked' && samePushReader(reader, settingsError)
        ? 'Could not open device settings. Open the Settings app to allow Mintea notifications, then return here.'
        : permissionStatus === 'requestable' && samePushReader(reader, snapshot.permissionDeniedFor)
          ? 'Notification access wasn’t granted. Choose Turn on for this device to try again.'
          : enrollmentMessage,
    enable,
    disable: () => { void pushEnrollment.revoke(); },
    openDeviceSettings: permissionStatus === 'blocked' ? openDeviceSettings : undefined,
    retryPermission: permissionStatus === 'unavailable' ? () => {
      if (!permissionIsCurrent()) return;
      latestPermission.current = null;
      setPermissionRetry((attempt) => attempt + 1);
    } : undefined,
  };

  return <PushContext.Provider value={controls}>{children}</PushContext.Provider>;
}
