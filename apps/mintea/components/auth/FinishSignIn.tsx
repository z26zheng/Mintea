import { useCallback, useRef } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { useAuth } from '../../lib/auth';
import { familySwitchDestination, signedInDestination } from '../../lib/authFlow';
import { Loading } from '../ui';

export function FinishSignIn({ invite = null, reviewFamily = false }: { invite?: string | null; reviewFamily?: boolean }) {
  const { session, finishAuthTask, mfaStatus, isLoading, isRecoveringPassword } = useAuth();
  const router = useRouter();
  const opening = useRef(false);
  const userId = session?.user.id;

  useFocusEffect(useCallback(() => {
    if (!userId || opening.current || isLoading || isRecoveringPassword || mfaStatus !== 'ready') return;
    const continuation = finishAuthTask(userId);
    if (!continuation) return;
    opening.current = true;
    router.replace(reviewFamily ? familySwitchDestination('/family/accept')
      : signedInDestination(invite, continuation.path, Platform.OS === 'web'));
  }, [finishAuthTask, invite, isLoading, isRecoveringPassword, mfaStatus, reviewFamily, router, userId]));

  return <Loading label="Opening Mintea…" />;
}
