import type { PropsWithChildren } from 'react';

export type PushSettings = {
  status: 'checking' | 'off' | 'on' | 'removing';
  busy: boolean;
  canEnable: boolean;
  message: string | null;
  enable: () => void;
  disable: () => void;
};

export function NativePushProvider({ children }: PropsWithChildren) {
  return children;
}

export function usePushSettings(): PushSettings | null {
  return null;
}
