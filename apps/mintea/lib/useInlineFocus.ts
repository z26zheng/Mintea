import { useEffect, useRef, type RefObject } from 'react';
import { AccessibilityInfo, Platform, type Text, type TextInput, type View } from 'react-native';

type Control = Text | View | TextInput;
type Key = string | number;

type EscapeEvent = {
  key: string; defaultPrevented?: boolean; isComposing?: boolean; nativeEvent?: { isComposing?: boolean };
  preventDefault(): void; stopPropagation(): void;
};

/** Let a nested calendar or dialog consume Escape before the enclosing step. */
export function inlineEscape(close: () => void) {
  if (Platform.OS !== 'web') return {};
  function capture(event: EscapeEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.nativeEvent?.isComposing) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return {
    onKeyDown: capture,
    onKeyUp: (event: EscapeEvent) => { if (capture(event)) close(); },
  };
}

/** Focus a newly mounted step or the first added row, only after an explicit user action.
 * Async responses must leave a subsequent choice of focus alone. */
export function useInlineFocus<K extends Key = string>() {
  const pending = useRef<{ key: K; origin: Element | null; target?: Control; input?: boolean } | null>(null);
  function request(key: K) {
    pending.current = { key, origin: Platform.OS === 'web' ? document.activeElement : null };
  }
  function target<T extends Control>(key: K, input?: RefObject<T | null>) {
    return (node: T | null) => {
      if (input) input.current = node;
      const intent = pending.current;
      if (!intent || intent.key !== key || !node) return;
      intent.target = node;
      intent.input = Boolean(input);
    };
  }
  useEffect(() => {
    const intent = pending.current;
    if (!intent?.target) return;
    pending.current = null;
    const node = intent.target;
    if (Platform.OS === 'web') {
      if (document.visibilityState !== 'visible' ||
          (document.activeElement !== document.body && document.activeElement !== intent.origin)) return;
      node.focus();
    } else if (intent.input) node.focus();
    else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  });
  return { request, target, cancel() { pending.current = null; } };
}
