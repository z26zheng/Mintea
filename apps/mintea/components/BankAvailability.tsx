import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useIsFocused, useNavigation } from 'expo-router';
import { AppState, Platform, Text, View } from 'react-native';
import type { PlaidLinkAvailability } from '@mintea/core';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import type { PlaidExchangeReview, PlaidExchangeStore } from '../lib/usePlaidConnect';
import { Button } from './ui';

type CheckAvailability = () => Promise<PlaidLinkAvailability>;
type CheckState = { view: object; result?: PlaidLinkAvailability; checkedAt?: number };

const checkNote = 'Only starting setup can reserve a slot.';
const otherOptions = 'You can still import statements or disconnect a bank. Review unfinished setup before importing the same account.';
const unknownAvailability: PlaidLinkAvailability = { availability: 'unknown', periodEndsAt: null };
const availabilityLifetimeMs = 60_000;
const maxTimerDelayMs = 2_147_483_647;
const noSubscription = () => () => {};
const initialPauseRevision = () => 0;
const utcDateTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const detail = 'min-w-0 text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function BankAvailability({ check, automatic = false, scope, disabled = false, enrollment, reviewRequired = false,
  showCheck = true, renderSetup }: {
  check?: CheckAvailability;
  automatic?: boolean;
  scope?: PlaidExchangeReview;
  disabled?: boolean;
  enrollment?: Pick<PlaidExchangeStore, 'subscribe' | 'getEnrollmentPauseRevision' | 'clearEnrollmentPause' | 'beginReviewAvailabilityCheck'>;
  reviewRequired?: boolean;
  showCheck?: boolean;
  renderSetup?: (available: boolean, availabilityControl: ReactNode, canStartSetup: () => boolean) => ReactNode;
}) {
  const { queryViewer, sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const device = useDeviceLock();
  const readLock = device?.getSnapshot;
  const monitor = access?.monitor;
  const revision = access?.revision;
  const readPauseRevision = enrollment?.getEnrollmentPauseRevision ?? initialPauseRevision;
  const pauseRevision = useSyncExternalStore(enrollment?.subscribe ?? noSubscription, readPauseRevision, initialPauseRevision);
  const ready = showCheck && !!check && !disabled && focused && !!queryViewer && access?.status === 'ready' &&
    access.recoveryExit?.scope !== sessionScope && (!device || (device.appState === 'active' && !deviceLockCoversSession(device, queryViewer)));
  const view = useMemo(() => ({}), [ready, queryViewer, sessionScope, monitor, revision, scope,
    device?.nativeResumeGeneration, automatic, enrollment, pauseRevision]);
  const visible = useRef<object | null>(null);
  const pending = useRef<object | null>(null);
  const latest = useRef({ check, isCurrentSession, view });
  latest.current = { check, isCurrentSession, view };
  const [state, setState] = useState<CheckState | null>(null);
  const currentCheck = useRef<CheckState | null>(null);
  const publish = useCallback((next: CheckState | null) => {
    currentCheck.current = next;
    setState(next);
  }, []);
  const [clock, setClock] = useState(Date.now());
  const noteId = useId();

  const isCurrent = useCallback(() => {
    const current = monitor?.getSnapshot();
    const lock = readLock?.();
    const foreground = Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
      : AppState.currentState === 'active';
    return latest.current.view === view && visible.current === view && readPauseRevision() === pauseRevision &&
      navigation.isFocused() && foreground && latest.current.isCurrentSession() &&
      current?.status === 'ready' && current.revision === revision && current.recoveryExit?.scope !== sessionScope &&
      (!lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, queryViewer)));
  }, [monitor, navigation, pauseRevision, queryViewer, readLock, readPauseRevision, revision, sessionScope, view]);

  const run = useCallback(async () => {
    const start = latest.current.check;
    if (!start || pending.current || !isCurrent()) return;
    const attempt = {};
    pending.current = attempt;
    const recordAvailability = !automatic && scope ? enrollment?.beginReviewAvailabilityCheck(scope) : undefined;
    publish({ view });
    let result: PlaidLinkAvailability;
    try {
      result = await start() ?? unknownAvailability;
    } catch {
      result = unknownAvailability;
    }
    if (pending.current !== attempt) return;
    pending.current = null;
    if (!isCurrent()) {
      publish(null);
      return;
    }
    if (!automatic && result.availability === 'available') enrollment?.clearEnrollmentPause(pauseRevision);
    recordAvailability?.(result.availability);
    publish({ view, result, checkedAt: Date.now() });
  }, [automatic, enrollment, isCurrent, pauseRevision, publish, scope, view]);

  useLayoutEffect(() => {
    if (!ready) return;
    visible.current = view;
    const clear = () => { pending.current = null; publish(null); };
    const leave = () => { visible.current = null; clear(); };
    const stop = navigation.addListener('blur', leave);
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') clear();
      else if (automatic) void run();
    };
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (next) => {
      if (next !== 'active') clear();
      else if (automatic) void run();
    });
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    if (automatic) void run();
    return () => {
      stop();
      appState?.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      leave();
    };
  }, [automatic, navigation, publish, ready, run, view]);

  const current = ready && state?.view === view ? state : null;
  const result = current?.result;
  const periodEnd = Date.parse(result?.periodEndsAt ?? '');
  const expiresAt = automatic || current?.checkedAt === undefined ? 0
    : Math.min(current.checkedAt + availabilityLifetimeMs, Number.isFinite(periodEnd) ? periodEnd : Infinity);
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(...[expiresAt, periodEnd].filter((date) => date > now));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(next - now, maxTimerDelayMs));
    return () => clearTimeout(timer);
  }, [clock, expiresAt, periodEnd]);

  if (!renderSetup && (!showCheck || !check || (automatic && !ready))) return null;
  const now = Math.max(clock, Date.now());
  const period = periodEnd > now
    ? `The current period ends ${utcDateTime.format(periodEnd)} UTC. Availability needs review after it ends.` : '';
  const fallback = renderSetup && !scope ? 'You can add a manual account or import statements for free.' : otherOptions;
  const status = expiresAt <= now ? '' : result?.availability === 'available'
    ? `Setup was available at this check. ${reviewRequired ? 'Review the earlier connection before starting again.' : 'Mintea checks again when you start.'}`
    : result?.availability === 'unavailable' ? `New bank setup is paused. ${fallback}`
      : `Couldn’t verify bank availability. ${fallback}`;
  const message = automatic ? period : [status, period].filter(Boolean).join(' ');
  const announcement = <Text role="status" accessibilityLiveRegion="polite" className={message ? detail : 'h-0'}>
    {message || undefined}
  </Text>;
  if (automatic) return announcement;

  const availabilityControl = showCheck && check ? <View className="min-w-0 gap-1">
    <Button label={renderSetup ? 'Check bank linking availability' : 'Check availability'} variant="ghost" className="max-w-full self-start px-2"
      disabled={!ready} loading={!!current && !result} describedBy={noteId}
      accessibilityHint={Platform.OS === 'web' ? undefined : checkNote} onPress={() => void run()} />
    <Text nativeID={noteId} className={detail}>{checkNote}</Text>
    {announcement}
  </View> : null;
  const canStartSetup = () => expiresAt > Date.now() && result?.availability === 'available' &&
    currentCheck.current === current && isCurrent();
  return renderSetup ? renderSetup(canStartSetup(), availabilityControl, canStartSetup) : availabilityControl;
}
