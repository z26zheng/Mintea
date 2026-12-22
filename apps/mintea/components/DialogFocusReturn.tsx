import { useEffect, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

// Mount alongside a whole dialog flow, including transitions such as
// category picker → limit editor. On web, an auto-focused input can claim
// focus before React Native Web remembers which control opened the dialog.
export function DialogFocusReturn({ fallback }: { fallback?: RefObject<unknown> }) {
  const [opener] = useState(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
    const element = document.activeElement;
    return { element: element === document.body ? null : element, route: document.location.href };
  });

  useEffect(() => () => {
    if (!opener) return;
    requestAnimationFrame(() => {
      const { route } = opener;
      // A foreground access check can leave the frame itself focused during
      // the pointer press. In that case use the originating control directly.
      const element = opener.element ?? fallback?.current;
      if (!(element instanceof HTMLElement)) return;
      if (document.location.href !== route || !element.isConnected || element.closest('[inert],[aria-hidden="true"]')) return;
      if (document.activeElement !== document.body || document.querySelector('[aria-modal="true"]')) return;
      element.focus({ preventScroll: true });
    });
  }, [opener, fallback]);

  return null;
}
