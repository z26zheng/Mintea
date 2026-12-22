import { useEffect, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

import { focusReturnedControl } from '../lib/modalRouteFocus';

// Mount alongside a whole dialog flow, including transitions such as
// category picker → limit editor. On web, an auto-focused input can claim
// focus before React Native Web remembers which control opened the dialog.
export function DialogFocusReturn({ fallback, section }: {
  fallback?: RefObject<unknown>;
  section?: RefObject<unknown>;
}) {
  const [opener] = useState(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
    const element = document.activeElement;
    return { element: element === document.body ? null : element, route: document.location.href };
  });

  useEffect(() => () => {
    if (!opener) return;
    requestAnimationFrame(() => {
      if (document.location.href !== opener.route) return;
      // The first save may replace an empty-state action. Deleting the item
      // can remove its action altogether, leaving the section heading.
      const result = focusReturnedControl({ opener: opener.element, fallback: () => fallback?.current }, document);
      if (result === 'wait' && section?.current) {
        focusReturnedControl({ opener: section.current, fallback: () => null }, document);
      }
    });
  }, [opener, fallback, section]);

  return null;
}
