import {
  Activity, createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type PropsWithChildren, type ReactNode,
} from 'react';
import { AccessibilityInfo, AppState, Keyboard, Modal, Platform, ScrollView, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';
import { useNavigation, usePathname, useRouter } from 'expo-router';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import * as ScreenCapture from 'expo-screen-capture';

import { Button, ErrorNotice, IconBadge, Loading } from '../components/ui';
import { useAuth } from './auth';
import { sessionExitCopy, type SignInStatus } from './authFlow';
import {
  canExitLockedSession, createDeviceLock, deviceLockCoversSession,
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

type LockExit = { scope: object; status: SignInStatus; phase: 'confirm' | 'pending' | 'failed' };

export function useDeviceLock() {
  return useContext(DeviceLockContext)?.controls ?? null;
}

export function DeviceLockProvider({ children }: PropsWithChildren) {
  const { session, isLoading, sessionScope } = useAuth();
  const userId = session?.user.id ?? null;
  const [exit, setExit] = useState<LockExit | null>(null);
  const exitRef = useRef<LockExit | null>(null);
  const activeScope = useRef<object | null>(null);
  useLayoutEffect(() => {
    activeScope.current = sessionScope;
    return () => {
      activeScope.current = null;
      exitRef.current = null;
    };
  }, [sessionScope]);

  function isCurrentExit(expected: LockExit | null) {
    return activeScope.current === sessionScope && exitRef.current === expected;
  }

  function changeExit(expected: LockExit | null, next: LockExit | null) {
    if (!isCurrentExit(expected)) return false;
    exitRef.current = next;
    setExit(next);
    return true;
  }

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

  // A late preference result may turn the lock off. Keep the review and its
  // cover in place until the reader cancels it or the current sign-in ends.
  const currentExit = exit?.scope === sessionScope ? exit : null;
  const covered = Boolean(userId && currentExit) || deviceLockCoversSession(state, userId);
  const lockDisabled = state.userId === userId && state.preference === 'off' && state.privacyReady && !isLoading;
  const controls = useMemo(() => ({
    ...state,
    getSnapshot: controller.getSnapshot,
    action: controller.action,
    lockNow: (id: string) => {
      if (AppState.currentState !== 'active' || !controller.lockNow(id)) return false;
      Keyboard.dismiss();
      return true;
    },
    cancelUnlock: controller.cancelUnlock,
    retry: controller.retry,
  }), [controller, state]);

  return (
    <DeviceLockContext.Provider value={{ controls, covered }}>
      {children}
      {covered && userId ? <LockedDevice key={userId} userId={userId} controls={controls} exit={currentExit}
        isCurrentExit={isCurrentExit} changeExit={changeExit} /> : null}
      {!covered && lockDisabled && LockResumeMarker && state.nativeResumeGeneration ? (
        <LockResumeMarker generation={state.nativeResumeGeneration} lockDisabled style={resumeMarkerStyle} />
      ) : null}
    </DeviceLockContext.Provider>
  );
}

type AndroidCaptureProtectionProps = PropsWithChildren<{ fallback?: (retry?: () => void) => ReactNode }>;

export function ProtectOlderAndroid(props: AndroidCaptureProtectionProps) {
  return Platform.OS === 'android' && Number(Platform.Version) < 33 ? <AndroidCaptureProtection {...props} /> : props.children;
}

function AndroidCaptureProtection({ children, fallback }: AndroidCaptureProtectionProps) {
  const id = useId();
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'checking' | 'ready' | 'unavailable' | 'leaving'>('checking');
  // Android 12 and earlier have no independent Recents setting. Wait for
  // the activity flag before mounting private content or its native Modal.
  useLayoutEffect(() => {
    let current = true;
    let settled = false;
    // Each attempt owns its tag. A late failure from an earlier attempt
    // must not remove protection installed by a successful retry.
    const tag = `mintea-private-form-${id}-${++generation.current}`;
    const release = () => { void ScreenCapture.allowScreenCaptureAsync(tag).catch(() => {}); };
    function finish(result: 'ready' | 'unavailable') {
      settled = true;
      if (current) setStatus((previous) => previous === 'leaving' ? previous : result);
      else release();
    }
    void ScreenCapture.preventScreenCaptureAsync(tag).then(() => finish('ready'), () => finish('unavailable'));
    return () => {
      current = false;
      // Activity can disconnect and reconnect effects while retaining state.
      setStatus((previous) => previous === 'leaving' ? previous : 'checking');
      // A pending native request releases its own tag when it settles.
      if (settled) release();
    };
  }, [attempt, id]);

  if (status === 'ready') return children;
  const retry = status === 'unavailable' ? () => {
    setStatus('checking');
    setAttempt((value) => value + 1);
  } : undefined;
  if (fallback) return fallback(retry);
  return <AndroidCaptureRecovery retry={retry} leaving={status === 'leaving'} leave={() => setStatus('leaving')} />;
}

function AndroidCaptureRecovery({ retry, leaving, leave }: { retry: (() => void) | undefined; leaving: boolean; leave: () => void }) {
  const { sessionScope, queryViewer, isCurrentSession, isSigningOut, verificationExit } = useAuth();
  const navigation = useNavigation();
  const router = useRouter();
  const active = useRef<object | null>(null);
  const busy = leaving || isSigningOut || verificationExit === 'pending';
  const canRetry = Boolean(retry);

  useLayoutEffect(() => {
    active.current = busy ? null : sessionScope;
    return () => { active.current = null; };
  }, [busy, canRetry, sessionScope]);

  function run(action: () => void) {
    if (active.current !== sessionScope || AppState.currentState !== 'active' || !navigation.isFocused() ||
        (queryViewer && !isCurrentSession())) return;
    active.current = null;
    action();
  }

  function openHelp() {
    run(() => {
      leave();
      router.replace('/help');
    });
  }

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView contentContainerClassName="flex-grow justify-center p-6">
        <View className="w-full max-w-sm self-center gap-3">
          {retry ? <ErrorNotice message="Could not protect this screen." onRetry={busy ? undefined : () => run(retry)} />
            : <Loading label={leaving ? 'Opening Help…' : 'Protecting this screen…'} />}
          <Button label="Open Mintea Help" variant="secondary" disabled={busy} onPress={openHelp} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/** Keep the navigation stack registered, but suspend every signed-in scene below the lock. */
export function DeviceLockScene({ children, sensitive }: PropsWithChildren<{ sensitive?: boolean }>) {
  const covered = useContext(DeviceLockContext)?.covered ?? false;
  const scene = <Activity mode={covered ? 'hidden' : 'visible'}>{children}</Activity>;
  return sensitive ? <ProtectOlderAndroid>{scene}</ProtectOlderAndroid> : scene;
}

function LockedDevice({ userId, controls, exit, isCurrentExit, changeExit }: {
  userId: string;
  controls: DeviceLockControls;
  exit: LockExit | null;
  isCurrentExit: (expected: LockExit | null) => boolean;
  changeExit: (expected: LockExit | null, next: LockExit | null) => boolean;
}) {
  const { authTask, signOut, sessionScope } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const heading = useRef<Text>(null);
  const switchButton = useRef<View>(null);
  const signOutButton = useRef<View>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const status = exit?.status ?? null;
  const priorStatus = useRef(status);
  const switching = status === 'switch-account';
  const exitCopy = sessionExitCopy(Platform.OS);
  const leaving = exit?.phase === 'pending';
  const sameUser = userId === controls.userId;
  const enabling = sameUser && controls.busy === 'enable';
  const loading = !sameUser || controls.preference === 'loading';
  const unavailable = controls.preference === 'unavailable' || !controls.privacyReady;
  const ready = controls.appState === 'active';
  const exitDisabled = !canExitLockedSession(controls, userId);

  const focusHeading = useCallback(() => {
    if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  }, []);

  useEffect(() => {
    if (!ready) return;
    const prior = priorStatus.current;
    priorStatus.current = status;
    if (prior === status && Platform.OS !== 'ios') return;
    const target = prior && !status ? (prior === 'switch-account' ? switchButton : signOutButton) : heading;
    const focus = requestAnimationFrame(() => {
      if (target.current) AccessibilityInfo.sendAccessibilityEvent(target.current, 'focus');
    });
    return () => cancelAnimationFrame(focus);
  }, [pathname, ready, status]);

  function runDeviceAction(action: () => Promise<void>) {
    if (isCurrentExit(null)) void action();
  }

  function canLeave() {
    return AppState.currentState === 'active' && canExitLockedSession(controls.getSnapshot(), userId);
  }

  function reviewExit(next: SignInStatus) {
    if (!canLeave() || !deviceLockCoversSession(controls.getSnapshot(), userId) ||
        !changeExit(null, { scope: sessionScope, status: next, phase: 'confirm' })) return;
    // Keep the workspace covered throughout the decision, even if a
    // biometric result arrives before the reader confirms.
    controls.cancelUnlock();
  }

  function cancelExit() {
    if (exit && exit.phase !== 'pending') changeExit(exit, null);
  }

  function backFromLock() {
    if (exit) cancelExit();
    else if (helpOpen) setHelpOpen(false);
  }

  async function leave(review: LockExit) {
    if (review.phase === 'pending' || !canLeave()) return;
    const pending: LockExit = { ...review, phase: 'pending' };
    if (!changeExit(review, pending)) return;
    try {
      await authTask.endSession(review.status, signOut);
      if (authTask.signInStatus() === review.status) {
        router.replace({ pathname: '/(auth)/sign-in', params: { status: review.status } });
      }
    } catch {
      changeExit(pending, { ...review, phase: 'failed' });
    }
  }

  const content = (
    <SafeAreaView accessibilityViewIsModal onAccessibilityEscape={exit || helpOpen ? backFromLock : undefined} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="flex-grow justify-center p-6">
        <View className="w-full max-w-sm self-center gap-5">
          <IconBadge name="lock-closed-outline" size={52} tone="accent" />
          <Text ref={heading} accessibilityRole="header" aria-level={1} className="text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">
            {switching ? 'Switch accounts?' : exit ? 'Sign out of Mintea?' : 'Mintea is locked'}
          </Text>
          {exit ? (
            <>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                {`${exitCopy.scope} ${exitCopy.warning} ${exitCopy.retained}`}
                {switching ? ' You can then sign in with another account.' : ''}
              </Text>
              {exit.phase === 'failed' ? <ErrorNotice message="Could not sign out. Try again." /> : null}
            </>
          ) : (
            <>
              {loading || enabling ? <Loading label={enabling ? 'Turning on device lock…' : 'Checking your device lock…'} /> : (
                <>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                    {unavailable ? 'Mintea needs to verify the device lock setting before opening your workspace.'
                      : 'Use your device biometrics or passcode to continue.'}
                  </Text>
                  {controls.error ? <ErrorNotice message={controls.error} /> : null}
                  {unavailable ? (
                    <>
                      <Button label="Retry device lock" disabled={!ready || Boolean(controls.busy)}
                        onPress={() => runDeviceAction(controls.retry)} />
                      {controls.preference === 'on' ? <Button label="Turn off device lock" variant="secondary"
                        disabled={!ready} loading={controls.busy === 'disable'}
                        onPress={() => runDeviceAction(() => controls.action('disable'))} /> : null}
                    </>
                  ) : (
                    <Button label="Unlock Mintea" disabled={!ready} loading={controls.busy === 'unlock'}
                      onPress={() => runDeviceAction(() => controls.action('unlock'))} />
                  )}
                </>
              )}
            </>
          )}
          <View className="gap-2">
            {/* Keep the opener mounted as Cancel so Android hardware focus stays on it. */}
            {status !== 'signed-out' ? <Button ref={switchButton} label={switching ? 'Cancel' : 'Switch account'}
              variant="secondary" disabled={switching ? leaving : exitDisabled}
              onPress={switching ? cancelExit : () => reviewExit('switch-account')} /> : null}
            {!switching ? <Button ref={signOutButton} label={status ? 'Cancel' : 'Sign out'}
              variant="secondary" disabled={status ? leaving : exitDisabled}
              onPress={status ? cancelExit : () => reviewExit('signed-out')} /> : null}
            {exit ? <Button label={switching ? 'Switch account' : 'Sign out'} disabled={exitDisabled}
              accessibilityLabel={leaving ? (switching ? 'Switching accounts…' : 'Signing out…') : undefined}
              loading={leaving} onPress={() => { void leave(exit); }} /> : null}
          </View>
          {!exit ? (
            <View className="gap-2">
              <Button label="Trouble unlocking?" variant="ghost" expanded={helpOpen} className="self-start"
                onPress={() => setHelpOpen(!helpOpen)} />
              {helpOpen ? (
                <View className="gap-2 rounded-2xl bg-white p-3 dark:bg-ink-900">
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    {Platform.OS === 'ios'
                      ? 'Check Face ID & Passcode or Touch ID & Passcode in Settings. Return to Mintea, tap Unlock Mintea, and use your device passcode if iOS offers it.'
                      : 'Check Screen lock in Android Settings. Return to Mintea, tap Unlock Mintea, and use your device PIN, pattern or password if Android offers it.'}
                  </Text>
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                    If you see Retry device lock, unlock your device first, then try again. Enter your device code only in the system prompt.
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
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
      onShow={focusHeading} onRequestClose={backFromLock}>
      <SafeAreaProvider>{content}</SafeAreaProvider>
    </Modal>
  ) : null;
}
