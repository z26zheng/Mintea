import { useEffectEvent, useLayoutEffect } from 'react';
import { Platform } from 'react-native';

/**
 * A native window can disappear without an onDismiss callback, even when
 * its owner stays on screen. Expiry may restore or cancel the source. Only a
 * confirmed dismissal can open the next window or apply the user's choice.
 * Owners also check the attempt synchronously in case a callback or a lock
 * has already retired it before React commits the next render.
 */
export function useIosDismissalRecovery<T>(attempt: T | null, cancel: (attempt: T) => void) {
  const recover = useEffectEvent(cancel);
  useLayoutEffect(() => {
    if (Platform.OS !== 'ios' || attempt === null) return;
    const timer = setTimeout(() => recover(attempt), 1_000);
    return () => clearTimeout(timer);
  }, [attempt]);
}
