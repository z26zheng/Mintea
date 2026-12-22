import type { RefObject } from 'react';
import { AccessibilityInfo, Platform, type Text, type View } from 'react-native';

/** Wait for a replacement action to mount and the previous modal's focus trap to release. */
export function focusReportControl(ref: RefObject<View | Text | null>) {
  const frame = requestAnimationFrame(() => {
    const node = ref.current;
    if (!node) return;
    if (Platform.OS === 'web') node.focus();
    else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  });
  return () => cancelAnimationFrame(frame);
}
