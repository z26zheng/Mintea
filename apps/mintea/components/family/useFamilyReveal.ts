import { useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, type Text, type View } from 'react-native';

import { focusRevealedFamilyRow, newlyRevealedRows } from './familyReveal';

export function useFamilyReveal(visible = true) {
  const rows = useRef(new Map<string, Text>());
  const [request, setRequest] = useState<{ id: string; opener: View | null } | null>(null);

  useLayoutEffect(() => {
    if (!visible || !request || !rows.current.has(request.id)) return;
    const frame = requestAnimationFrame(() => {
      const target = rows.current.get(request.id);
      if (target) {
        if (Platform.OS === 'web') focusRevealedFamilyRow(target, request.opener);
        else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      }
      setRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  });

  function rowRef(id: string, node: Text | null) {
    if (node) rows.current.set(id, node);
    else rows.current.delete(id);
  }

  function reveal(before: readonly string[], after: readonly string[], opener: View | null) {
    const ids = newlyRevealedRows(before, after);
    if (ids.length) setRequest({ id: ids[0], opener });
    return ids.length;
  }

  return { reveal, rowRef };
}
