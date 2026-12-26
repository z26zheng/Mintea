import { useCallback, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useIsFocused, useNavigation } from 'expo-router';
import { AccessibilityInfo, Platform, type Text, type View } from 'react-native';

import { focusReturnedControl } from './modalRouteFocus';

/** Restore focus after a screen re-verifies and remounts its evidence. */
export function useEvidenceFocus(scope: string | object, ready: boolean, fallback: RefObject<unknown>, nativeTarget?: (key: string) => View | Text | undefined) {
  const prefix = useId();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const [update, setUpdate] = useState(0);
  const pending = useRef<{
    scope: string | object;
    key: string | undefined;
    opener: Element | null;
    fallbackKey: string | undefined;
    departed: boolean;
    stillCurrent?: () => boolean;
  } | null>(null);
  const idFor = useCallback((key: string) => `${prefix}-${key}`, [prefix]);

  useLayoutEffect(() => {
    const target = pending.current;
    if (!target) return;
    if (target.scope !== scope) {
      pending.current = null;
      return;
    }
    if (!focused || !ready || !target.departed) return;

    if (Platform.OS !== 'web') {
      if (!nativeTarget) return;
      const frame = requestAnimationFrame(() => {
        if (pending.current !== target) return;
        pending.current = null;
        if (target.stillCurrent && !target.stillCurrent()) return;
        const find = (key?: string) => key ? nativeTarget(key) : undefined;
        const control = find(target.key) ?? find(target.fallbackKey) ?? (fallback.current as View | null);
        if (control) AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
      });
      return () => cancelAnimationFrame(frame);
    }

    let frame: number;
    const deadline = performance.now() + 500;
    const find = (key: string | undefined) => key ? document.getElementById(idFor(key)) : null;
    function restore() {
      if (pending.current !== target || !target) return;
      if (target.stillCurrent && !target.stillCurrent()) {
        pending.current = null;
        return;
      }
      const result = focusReturnedControl({
        opener: find(target.key) ?? target.opener,
        fallback: () => find(target.fallbackKey) ?? fallback.current,
      });
      if (result === 'wait' && performance.now() < deadline) frame = requestAnimationFrame(restore);
      else pending.current = null;
    }
    frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [fallback, focused, idFor, nativeTarget, ready, scope, update]);

  function remember(key?: string, fallbackKey?: string, stillCurrent?: () => boolean) {
    if (Platform.OS !== 'web' && !nativeTarget) return;
    const target = {
      scope, key, fallbackKey, ...(stillCurrent && { stillCurrent }),
      opener: Platform.OS === 'web' && document.activeElement !== document.body ? document.activeElement : null,
      departed: false,
    };
    pending.current = target;
    // A covering route can hide this screen's effects before it renders unfocused.
    const unsubscribe = navigation.addListener('blur', () => {
      target.departed = true;
      unsubscribe();
    });
    setTimeout(() => {
      unsubscribe();
      if (pending.current === target && !target.departed) pending.current = null;
    }, 1_000);
  }

  function restoreAfterUpdate(key?: string) {
    if (Platform.OS !== 'web' && !nativeTarget) return;
    pending.current = { scope, key, fallbackKey: undefined, opener: null, departed: true };
    setUpdate((previous) => previous + 1);
  }

  return { idFor, remember, restoreAfterUpdate };
}
