import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

/** Animate only after the OS preference is known. All mounted charts,
 * placeholders and sample views share one subscription and initial read. */
const listeners = new Set<(allowed: boolean) => void>();
let allowed = false;
let stop: (() => void) | undefined;

function update(value: boolean) {
  if (value === allowed) return;
  allowed = value;
  for (const notify of listeners) notify(allowed);
}

function observe() {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => update(!query.matches);
    query.addEventListener('change', sync);
    sync();
    return () => query.removeEventListener('change', sync);
  }

  let live = true;
  let changed = false;
  const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (reduced) => {
    changed = true;
    if (live) update(!reduced);
  });
  void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
    if (live && !changed) update(!reduced);
  }).catch(() => {
    // A later OS change can still enable motion if the initial check failed.
  });
  return () => {
    live = false;
    subscription.remove();
  };
}

export function useMotionAllowed(enabled = true) {
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setMotion(false);
      return;
    }
    listeners.add(setMotion);
    if (listeners.size === 1) stop = observe();
    setMotion(allowed);
    return () => {
      listeners.delete(setMotion);
      if (!listeners.size) {
        stop?.();
        stop = undefined;
        allowed = false;
      }
    };
  }, [enabled]);
  return enabled && motion;
}
