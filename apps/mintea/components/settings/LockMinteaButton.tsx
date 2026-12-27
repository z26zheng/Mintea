import { useEffect, useRef } from 'react';
import { AccessibilityInfo, type View } from 'react-native';
import { useIsFocused } from 'expo-router';

import { useAuth } from '../../lib/auth';
import { useDeviceLock } from '../../lib/deviceLock';
import { canLockDeviceNow } from '../../lib/deviceLockState';
import { Button } from '../ui';

export function LockMinteaButton({ disabled, className }: { disabled?: boolean; className?: string }) {
  const { session } = useAuth();
  const lock = useDeviceLock();
  const focused = useIsFocused();
  const opener = useRef<View>(null);
  const pressed = useRef(false);
  const userId = session?.user.id;
  const available = !!userId && !!lock && canLockDeviceNow(lock, userId) && !lock.locked;

  useEffect(() => {
    if (!available || !focused || !pressed.current) return;
    const frame = requestAnimationFrame(() => {
      pressed.current = false;
      if (opener.current) AccessibilityInfo.sendAccessibilityEvent(opener.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [available, focused]);

  if (!available || !lock || !userId) return null;
  return <Button ref={opener} label="Lock Mintea" variant="ghost" className={className}
    disabled={disabled || !focused} onPress={() => {
      if (focused && !disabled) pressed.current = lock.lockNow(userId);
    }} />;
}
