import { useCallback } from 'react';
import { Redirect, useFocusEffect } from 'expo-router';
import { Platform } from 'react-native';

import { isSupabaseConfigured } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { PendingVerification } from '../components/auth/VerificationExit';
import { Loading } from '../components/ui';
import { FinishSignIn } from '../components/auth/FinishSignIn';
import { SetupScreen } from '../components/SetupScreen';
import { LandingPage } from '../components/landing/LandingPage';

/**
 * Entry point. Split into two components so the auth hooks are never called
 * conditionally — when Supabase isn't configured there is no provider above us.
 */
export default function Index() {
  if (!isSupabaseConfigured) {
    // Production previews should show the product without offering unavailable
    // sign-in routes. Keep setup instructions local to the developer build.
    return __DEV__ ? <SetupScreen /> : <LandingPage configured={false} />;
  }
  return <AuthGate />;
}

function AuthGate() {
  const { session, isLoading, isRecoveringPassword, linkError, mfaStatus, authTask, authReturn, verificationExit } = useAuth();

  useFocusEffect(useCallback(() => {
    if (Platform.OS === 'web' && !isLoading && !session) authTask.abandon();
  }, [authTask, isLoading, session]));

  if (isLoading) return <Loading />;

  // A recovery link produces a valid session, so this check has to come before
  // the session check or the user sails past the password form.
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;

  if (Platform.OS !== 'web') {
    if (session) {
      if (mfaStatus === 'checking') return <PendingVerification label="Checking your sign-in…" />;
      if (mfaStatus !== 'ready') return <Redirect href="/(auth)/verify-mfa" />;
      return <FinishSignIn invite={authReturn?.invite ?? null} />;
    }
    if (linkError || authTask.peek()) {
      const retryAccountSwitch = linkError && authReturn?.retryAccountSwitch;
      return <Redirect href={{ pathname: '/(auth)/sign-in',
        ...(authReturn?.invite || retryAccountSwitch ? { params: {
          ...(authReturn?.invite ? { resume: 'family' } : {}),
          ...(retryAccountSwitch ? { status: 'switch-account' } : {}),
        } } : {}) }} />;
    }
  }

  return <LandingPage isAuthenticated={Boolean(session)} interruptedSignOut={verificationExit === 'failed'} />;
}
