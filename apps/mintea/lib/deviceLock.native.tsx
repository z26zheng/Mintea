import {
  Activity, createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
  type PropsWithChildren,
} from 'react';
import { AccessibilityInfo, AppState, Modal, Platform, ScrollView, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';
import { usePathname, useRouter } from 'expo-router';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import * as ScreenCapture from 'expo-screen-capture';

import { Button, ErrorNotice, IconBadge, Loading } from '../components/ui';
import { useAuth } from './auth';
import {
  createDeviceLock, deviceLockCoversSession,
  type DeviceAppState, type DeviceLockAction, type DeviceLockControls,
} from './deviceLockState';

const captureKey = 'mintea-device-lock';
const appSwitcherPrivacy = Platform.OS === 'ios'
  ? requireOptionalNativeModule<{
    protectPreviews: (enabled: boolean) => Promise<void>;
    pendingLockResume?: () => Promise<number | null>;
    addListener: (name: 'onLockResume', listener: (event: { generation: number }) => void) => { remove(): void };
  }>('MinteaAppSwitcherPrivacy')
  : null;
const LockResumeMarker = appSwitcherPrivacy?.pendingLockResume
  ? requireNativeView<{ generation: number; lockDisabled?: boolean; style?: StyleProp<ViewStyle> }>('MinteaAppSwitcherPrivacy')
  : null;
const resumeMarkerStyle = { position: 'absolute', top: 0, left: 0, width: 1, height: 1 } as const;
const usesSeparateCredentialActivity = Platform.OS === 'android' && Number(Platform.Version) < 30;
const deviceOnly: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

function storageKey(userId: string) {
  return `mintea.device-lock.${userId}`;
}

function appVisibility(value: string | null): DeviceAppState {
  return value === 'active' || value === 'inactive' || value === 'background' ? value : 'unknown';
}

const prompts: Record<DeviceLockAction, string> = {
  unlock: 'Unlock Mintea',
  enable: 'Turn on the Mintea app lock',
  disable: 'Turn off the Mintea app lock',
};

const DeviceLockContext = createContext<{ controls: DeviceLockControls; covered: boolean } | null>(null);

export function useDeviceLock() {
  return useContext(DeviceLockContext)?.controls ?? null;
}

export function DeviceLockProvider({ children }: PropsWithChildren) {
  const { session, isLoading } = useAuth();
  const userId = session?.user.id ?? null;
  const [controller] = useState(() => createDeviceLock({
    appState: appVisibility(AppState.currentState),
    usesSeparateCredentialActivity,
    synchronizePrivacyOnStart: !!LockResumeMarker,
    readPreference: async (id) => {
      const value = await SecureStore.getItemAsync(storageKey(id), deviceOnly);
      if (value !== null && value !== 'on') throw new Error('Invalid device lock preference.');
      return value === 'on';
    },
    writePreference: (id, enabled) => enabled
      ? SecureStore.setItemAsync(storageKey(id), 'on', deviceOnly)
      : SecureStore.deleteItemAsync(storageKey(id), deviceOnly),
    supported: async () => (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE,
    authenticate: (action) => LocalAuthentication.authenticateAsync({
      promptMessage: prompts[action],
      cancelLabel: 'Cancel',
      disableDeviceFallback: false,
      // AndroidX requires the weak biometric flag for credential fallback on Android 10 and earlier.
      biometricsSecurityLevel: usesSeparateCredentialActivity ? 'weak' : 'strong',
      requireConfirmation: true,
    }),
    privacy: (enabled) => {
      if (Platform.OS === 'ios') {
        // The app delegate protects previews even when the lock is disabled.
        if (appSwitcherPrivacy?.pendingLockResume) return appSwitcherPrivacy.protectPreviews(enabled);
        return enabled ? Promise.reject(new Error('Screen privacy requires a Mintea native build.')) : Promise.resolve();
      }
      return enabled ? ScreenCapture.preventScreenCaptureAsync(captureKey) : ScreenCapture.allowScreenCaptureAsync(captureKey);
    },
  }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => {
    let current = true;
    const nativeResume = appSwitcherPrivacy?.pendingLockResume && appSwitcherPrivacy.addListener('onLockResume', ({ generation }) => {
      controller.observeNativeResume(generation);
    });
    const update = (next: string | null) => {
      controller.updateAppState(appVisibility(next));
      if (next === 'active') void appSwitcherPrivacy?.pendingLockResume?.().then((generation) => {
        if (current && generation !== null) controller.observeNativeResume(generation);
      }).catch(() => {});
    };
    const subscription = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => { current = false; subscription.remove(); nativeResume?.remove(); };
  }, [controller]);

  useEffect(() => { if (!isLoading || userId) void controller.setUser(userId); }, [controller, userId, isLoading]);
  useEffect(() => () => { void controller.setUser(null); }, [controller]);

  const covered = deviceLockCoversSession(state, userId);
  const lockDisabled = state.userId === userId && state.preference === 'off' && state.privacyReady && !isLoading;
  const controls = useMemo(() => ({
    ...state,
    getSnapshot: controller.getSnapshot,
    action: controller.action,
    cancelUnlock: controller.cancelUnlock,
    retry: controller.retry,
  }), [controller, state]);

  return (
    <DeviceLockContext.Provider value={{ controls, covered }}>
      {children}
      {covered && userId ? <LockedDevice key={userId} userId={userId} controls={controls} /> : null}
      {!covered && lockDisabled && LockResumeMarker && state.nativeResumeGeneration ? (
        <LockResumeMarker generation={state.nativeResumeGeneration} lockDisabled style={resumeMarkerStyle} />
      ) : null}
    </DeviceLockContext.Provider>
  );
}

function ProtectOlderAndroid({ children }: PropsWithChildren) {
  const id = useId();
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  // Android 12 and earlier have no independent Recents setting. Protect
  // login, authenticator and invitation screens even without a device lock.
  useEffect(() => {
    let current = true;
    // Each attempt owns its tag. A late failure from an earlier attempt
    // must not remove protection installed by a successful retry.
    const tag = `mintea-private-form-${id}-${++generation.current}`;
    void ScreenCapture.preventScreenCaptureAsync(tag).then(
      () => { if (current) setStatus('ready'); },
      () => { if (current) setStatus('unavailable'); },
    );
    return () => {
      current = false;
      void ScreenCapture.allowScreenCaptureAsync(tag).catch(() => {});
    };
  }, [attempt, id]);

  if (status === 'ready') return children;
  return (
    <SafeAreaView className="flex-1 justify-center bg-ink-50 p-6 dark:bg-ink-950">
      {status === 'checking' ? <Loading label="Protecting this screen…" /> : (
        <ErrorNotice message="Could not protect this screen." onRetry={() => {
          setStatus('checking');
          setAttempt((value) => value + 1);
        }} />
      )}
    </SafeAreaView>
  );
}

/** Keep the navigation stack registered, but suspend every signed-in scene below the lock. */
export function DeviceLockScene({ children, sensitive }: PropsWithChildren<{ sensitive?: boolean }>) {
  const covered = useContext(DeviceLockContext)?.covered ?? false;
  const scene = <Activity mode={covered ? 'hidden' : 'visible'}>{children}</Activity>;
  return sensitive && Platform.OS === 'android' && Number(Platform.Version) < 33
    ? <ProtectOlderAndroid>{scene}</ProtectOlderAndroid>
    : scene;
}

function LockedDevice({ userId, controls }: { userId: string; controls: DeviceLockControls }) {
  const { signOut } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const heading = useRef<Text>(null);
  const leavingRef = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const sameUser = userId === controls.userId;
  const enabling = sameUser && controls.busy === 'enable';
  const loading = !sameUser || controls.preference === 'loading';
  const unavailable = controls.preference === 'unavailable' || !controls.privacyReady;
  const ready = controls.appState === 'active';

  const focusHeading = useCallback(() => {
    if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !ready) return;
    const focus = requestAnimationFrame(focusHeading);
    return () => cancelAnimationFrame(focus);
  }, [focusHeading, pathname, ready]);

  function runDeviceAction(action: () => Promise<void>) {
    if (!leavingRef.current) void action();
  }

  async function leave() {
    const current = controls.getSnapshot();
    if (leavingRef.current || current.userId !== userId || current.preference === 'loading' ||
      current.busy === 'enable' || current.busy === 'disable' ||
      !deviceLockCoversSession(current, userId)) return;
    leavingRef.current = true;
    // Signing out can wait for the network. A late device proof must never
    // uncover the workspace while this exit is underway.
    controls.cancelUnlock();
    setLeaving(true);
    setSignOutError(false);
    try {
      await signOut();
      router.replace({ pathname: '/(auth)/sign-in', params: { status: 'signed-out' } });
    } catch {
      setSignOutError(true);
      leavingRef.current = false;
      setLeaving(false);
    }
  }

  const content = (
    <SafeAreaView accessibilityViewIsModal className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow justify-center p-6">
        <View className="w-full max-w-sm self-center gap-5">
          <IconBadge name="lock-closed-outline" size={52} tone="accent" />
          <Text ref={heading} accessibilityRole="header" aria-level={1} className="text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">
            Mintea is locked
          </Text>
          {loading || enabling ? <Loading label={enabling ? 'Turning on device lock…' : 'Checking your device lock…'} /> : (
            <>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                {unavailable ? 'Mintea needs to verify the device lock setting before opening your workspace.'
                  : 'Use your device biometrics or passcode to continue.'}
              </Text>
              {controls.error ? <ErrorNotice message={controls.error} /> : null}
              {unavailable ? (
                <>
                  <Button label="Retry device lock" disabled={!ready || leaving || Boolean(controls.busy)}
                    onPress={() => runDeviceAction(controls.retry)} />
                  {controls.preference === 'on' ? <Button label="Turn off device lock" variant="secondary"
                    disabled={!ready || leaving} loading={controls.busy === 'disable'}
                    onPress={() => runDeviceAction(() => controls.action('disable'))} /> : null}
                </>
              ) : (
                <Button label="Unlock Mintea" disabled={!ready || leaving}
                  loading={controls.busy === 'unlock'} onPress={() => runDeviceAction(() => controls.action('unlock'))} />
              )}
            </>
          )}
          {signOutError ? <ErrorNotice message="Could not sign out. Try again." /> : null}
          <Button label="Sign out" variant="secondary" loading={leaving}
            disabled={loading || controls.busy === 'enable' || controls.busy === 'disable'} onPress={() => { void leave(); }} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );

  if (Platform.OS === 'ios') {
    return <FullWindowOverlay key={pathname} unstable_accessibilityContainerViewIsModal>
      {content}
      {LockResumeMarker && controls.nativeResumeGeneration ? <LockResumeMarker generation={controls.nativeResumeGeneration}
        lockDisabled={false} style={resumeMarkerStyle} /> : null}
    </FullWindowOverlay>;
  }
  // Mount after the Activity resumes so this window sits above any existing native modal.
  return ready ? (
    <Modal key={pathname} visible animationType="none" statusBarTranslucent navigationBarTranslucent
      onShow={focusHeading} onRequestClose={() => {}}>
      <SafeAreaProvider>{content}</SafeAreaProvider>
    </Modal>
  ) : null;
}
