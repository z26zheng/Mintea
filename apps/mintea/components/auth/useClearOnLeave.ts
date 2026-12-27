import { useCallback, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import { Platform } from 'react-native';

/** Auth screens can stay mounted behind another route or in browser history. */
export function useClearOnLeave(clear: () => void) {
  const current = useRef(clear);
  current.current = clear;
  useFocusEffect(useCallback(() => {
    const hide = () => current.current();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) hide(); };
    if (Platform.OS === 'web') {
      window.addEventListener('pagehide', hide);
      window.addEventListener('pageshow', restore);
    }
    return () => {
      hide();
      if (Platform.OS === 'web') {
        window.removeEventListener('pagehide', hide);
        window.removeEventListener('pageshow', restore);
      }
    };
  }, []));
}
