import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { AccessibilityInfo, Platform, type Text, type TextInput, type View } from 'react-native';

type Control = Text | View | TextInput;
type Key = string | number;

type EscapeEvent = {
  key: string; defaultPrevented?: boolean; isComposing?: boolean; nativeEvent?: { isComposing?: boolean };
  currentTarget?: Node | null; target?: Node | null;
  preventDefault(): void; stopPropagation(): void;
};

/** Let a nested calendar or dialog consume Escape before the enclosing step. */
export function inlineEscape(close: () => void) {
  if (Platform.OS !== 'web') return {};
  function capture(event: EscapeEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.nativeEvent?.isComposing) return false;
    // React propagates key events from a modal portal through its logical
    // parents. Leave those events for the dialog and keep its opener mounted.
    if (event.currentTarget && event.target && !event.currentTarget.contains(event.target)) return false;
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
  const cancel = useCallback(() => { pending.current = null; }, []);
  // A file picker can finish in several places. Record the opener before
  // waiting for the file, then choose the destination once the result is known.
  function captureOrigin() {
    return Platform.OS === 'web' ? document.activeElement : null;
  }
  function request(key: K, origin = captureOrigin()) {
    pending.current = { key, origin };
  }
  function target<T extends Control>(key: K, ref?: RefObject<T | null>, kind: 'heading' | 'input' = ref ? 'input' : 'heading') {
    return (node: T | null) => {
      if (ref) ref.current = node;
      const intent = pending.current;
      if (!intent || intent.key !== key || !node) return;
      intent.target = node;
      intent.input = kind === 'input';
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
  return { request, target, captureOrigin, cancel };
}
