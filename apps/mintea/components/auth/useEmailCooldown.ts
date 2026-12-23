import { useCallback, useEffect, useRef, useState } from 'react';

import { CONFIRMATION_RESEND_DELAY_MS } from '../../lib/authFlow';

function remainingSeconds(deadline: number) {
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1_000));
}

export function useEmailCooldown(resumeUntil = 0) {
  const deadline = useRef(0);
  // The final tick must change state even when the panel reopens with <1s left.
  const [localSeconds, setSeconds] = useState(() => remainingSeconds(resumeUntil));
  const seconds = Math.max(localSeconds, remainingSeconds(resumeUntil));
  const running = seconds > 0;
  const clear = useCallback(() => {
    deadline.current = 0;
    setSeconds(0);
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const remaining = remainingSeconds(Math.max(deadline.current, resumeUntil));
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [resumeUntil, running]);

  return {
    seconds,
    canResend: () => Date.now() >= Math.max(deadline.current, resumeUntil),
    start() {
      deadline.current = Date.now() + CONFIRMATION_RESEND_DELAY_MS;
      setSeconds(CONFIRMATION_RESEND_DELAY_MS / 1_000);
      return deadline.current;
    },
    clear,
  };
}
