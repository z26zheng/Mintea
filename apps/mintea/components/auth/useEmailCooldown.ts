import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { AuthActionError } from '../../lib/auth';
import { CONFIRMATION_RESEND_DELAY_MS } from '../../lib/authFlow';

type EmailAction = 'confirmation' | 'password-reset';
// A rejected request stays throttled across screen changes. Keep only a
// deadline per action in memory, without associating it with an address.
const throttledUntil: Record<EmailAction, number> = { confirmation: 0, 'password-reset': 0 };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const noThrottle = () => 0;

function remainingSeconds(deadline: number) {
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1_000));
}

export function useEmailCooldown(resumeUntil = 0, action: EmailAction = 'confirmation') {
  const deadline = useRef(0);
  const throttle = useSyncExternalStore(subscribe, () => throttledUntil[action], noThrottle);
  // The final tick must change state even when the panel reopens with <1s left.
  const [localSeconds, setSeconds] = useState(() => remainingSeconds(Math.max(resumeUntil, throttle)));
  const seconds = Math.max(localSeconds, remainingSeconds(Math.max(resumeUntil, throttle)));
  const running = seconds > 0;
  const clear = useCallback(() => {
    deadline.current = 0;
    setSeconds(0);
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const remaining = remainingSeconds(Math.max(deadline.current, resumeUntil, throttle));
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [resumeUntil, running, throttle]);

  return {
    seconds,
    throttled: remainingSeconds(throttle) > 0,
    canResend: () => Date.now() >= Math.max(deadline.current, resumeUntil, throttledUntil[action]),
    start() {
      deadline.current = Date.now() + CONFIRMATION_RESEND_DELAY_MS;
      setSeconds(CONFIRMATION_RESEND_DELAY_MS / 1_000);
      return deadline.current;
    },
    applyThrottle(error: unknown) {
      if (!(error instanceof AuthActionError) || error.retryHint !== 'email-cooldown') return false;
      if (error.retryAt !== undefined) {
        // A same-address retry found the original request on this device.
        // Continue its remaining wait without throttling a different address.
        deadline.current = error.retryAt;
        setSeconds(remainingSeconds(error.retryAt));
        return true;
      }
      throttledUntil[action] = Date.now() + CONFIRMATION_RESEND_DELAY_MS;
      for (const listener of listeners) listener();
      return true;
    },
    clear,
  };
}
