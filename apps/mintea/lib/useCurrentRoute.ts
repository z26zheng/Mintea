import { useCallback, useLayoutEffect, useRef } from 'react';
import { useNavigation } from 'expo-router';
import { Platform } from 'react-native';

import { useAuth } from './auth';
import { browserExitWarning, localSessionId, matchesStoredSession, storedPasswordRecovery } from './authSession';
import { interruptedExit } from './sessionState';
import { authSessionKey } from './sessionStorage';

/** Navigation after an async operation belongs to the originating screen and sign-in. */
export function useCurrentRoute() {
  const { exit, isRecoveringPassword, session, sessionVersion } = useAuth();
  const navigation = useNavigation();
  const mountedVersion = useRef<number | null>(null);
  useLayoutEffect(() => {
    mountedVersion.current = sessionVersion;
    return () => { mountedVersion.current = null; };
  }, [sessionVersion]);

  return useCallback(() => {
    if (mountedVersion.current !== sessionVersion || !navigation.isFocused() || exit) return false;
    if (Platform.OS !== 'web' || !session) return true;

    // Shared browser state can change before this tab handles the storage event.
    try {
      const stored = window.localStorage.getItem(authSessionKey);
      if (!matchesStoredSession(stored, session) || storedPasswordRecovery(stored) !== isRecoveringPassword) return false;
      const login = localSessionId(session);
      return !interruptedExit(authSessionKey, login) && !browserExitWarning(window, authSessionKey, login)?.read();
    } catch {
      return false;
    }
  }, [exit, isRecoveringPassword, navigation, session, sessionVersion]);
}
