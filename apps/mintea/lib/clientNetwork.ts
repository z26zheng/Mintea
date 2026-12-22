import { onlineManager } from '@tanstack/react-query';

// TanStack already listens for browser online/offline events after mount.
// Seed it on an offline reload as well.
export function watchClientNetwork() {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    onlineManager.setOnline(navigator.onLine);
  }
}
