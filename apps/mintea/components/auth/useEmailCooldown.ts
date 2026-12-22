import { useEffect, useRef, useState } from 'react';

import { CONFIRMATION_RESEND_DELAY_MS } from '../../lib/authFlow';

export function useEmailCooldown() {
  const deadline = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const running = seconds > 0;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1_000));
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    }, 1_000);
    return () => clearInterval(timer);
  }, [running]);

  return {
    seconds,
    canResend: () => Date.now() >= deadline.current,
    start() {
      deadline.current = Date.now() + CONFIRMATION_RESEND_DELAY_MS;
      setSeconds(CONFIRMATION_RESEND_DELAY_MS / 1_000);
    },
    clear() {
      deadline.current = 0;
      setSeconds(0);
    },
  };
}
