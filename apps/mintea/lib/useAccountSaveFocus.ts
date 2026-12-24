import { useLayoutEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, type ScrollView, type Text } from 'react-native';

/** Save is at the foot of a long form. A failed save replaces it with a
 * verification step above the fields. Don't leave the user at an empty footer. */
export function useAccountSaveFocus(focused: boolean, step: string | undefined) {
  const scroll = useRef<ScrollView>(null);
  const message = useRef<Text>(null);
  const pending = useRef<{ origin: Element | null } | null>(null);

  function request() {
    pending.current = { origin: Platform.OS === 'web' ? document.activeElement : null };
  }

  useLayoutEffect(() => {
    if (!focused) {
      pending.current = null;
      return;
    }
    const intent = pending.current;
    if (!step || !intent || !message.current) return;
    const frame = requestAnimationFrame(() => {
      if (pending.current !== intent || !message.current) return;
      pending.current = null;
      if (Platform.OS === 'web' && (document.visibilityState !== 'visible' ||
          (document.activeElement !== document.body && document.activeElement !== intent.origin))) return;
      scroll.current?.scrollTo({ y: 0, animated: false });
      if (Platform.OS === 'web') message.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(message.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, step]);
  return { scroll, message, request };
}
