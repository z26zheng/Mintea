import type { PropsWithChildren, ReactNode } from 'react';
import type { DeviceLockControls } from './deviceLockState';

export function DeviceLockProvider({ children }: PropsWithChildren) {
  return children;
}

export function DeviceLockScene({ children }: PropsWithChildren<{ sensitive?: boolean }>) {
  return children;
}

export function ProtectOlderAndroid({ children }: PropsWithChildren<{ fallback?: (retry?: () => void) => ReactNode }>) {
  return children;
}

export function useDeviceLock(): DeviceLockControls | null {
  return null;
}
