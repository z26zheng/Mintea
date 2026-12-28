import type { PropsWithChildren } from 'react';

export type PushSettings = {
  status: 'checking' | 'off' | 'on' | 'removing' | 'unsupported' | 'permission-blocked' | 'permission-unavailable';
  busy: boolean;
  canEnable: boolean;
  held?: boolean;
  message: string | null;
  enable: () => void;
  disable: () => void;
  openDeviceSettings?: () => void;
  retryPermission?: () => void;
};

export function NativePushProvider({ children }: PropsWithChildren) {
  return children;
}

export function usePushSettings(): PushSettings | null {
  return null;
}
