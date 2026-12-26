import type { RefObject } from 'react';
import { AccessibilityInfo, Platform, type Text, type View } from 'react-native';

import { focusReturnedControl } from '../../lib/modalRouteFocus';

type ReportControl = RefObject<View | Text | null>;

/** Wait for a replacement action to mount and the previous modal's focus trap to release. */
export function focusReportControl(ref: ReportControl, fallback?: ReportControl) {
  const frame = requestAnimationFrame(() => {
    // A suspended dialog may have forgotten its trigger. Restore it only if
    // the browser hasn't already returned focus or moved to another control.
    if (Platform.OS === 'web' && fallback) {
      focusReturnedControl({ opener: ref.current, fallback: () => fallback.current });
      return;
    }
    const node = ref.current ?? fallback?.current;
    if (!node) return;
    if (Platform.OS === 'web') node.focus();
    else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  });
  return () => cancelAnimationFrame(frame);
}
