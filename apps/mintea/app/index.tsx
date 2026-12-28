import { useCallback } from 'react';
import { Redirect, useFocusEffect } from 'expo-router';
import { Platform, Text, View } from 'react-native';

import { isSupabaseConfigured } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { canShowWelcomeWhileOpening, initialHomeAuthHelp, startedWithHomeAuthReturn } from '../lib/webAuthStartup';
import { MinteaMark } from '../components/BrandMark';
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
  const { session, isLoading, isRecoveringPassword, linkError, mfaStatus, authTask, authReturn, verificationExit,
    isSigningOut, signInRestore, resumedInvite, familySwitch } = useAuth();

  useFocusEffect(useCallback(() => {
    if (Platform.OS === 'web' && !isLoading && !session) authTask.abandon();
  }, [authTask, isLoading, session]));

  if (isLoading) {
    if (Platform.OS !== 'web') return <Loading />;
    if (!session && !isRecoveringPassword && !authReturn && !linkError && !verificationExit && !isSigningOut &&
        !signInRestore && !resumedInvite && !familySwitch && !authTask.peek() && !authTask.signInStatus() &&
        canShowWelcomeWhileOpening()) {
      return <LandingPage authPending />;
    }
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-ink-50 p-6 dark:bg-ink-950">
        <View aria-hidden><MinteaMark size={52} /></View>
        <Text role="status" className="text-center text-base font-medium text-ink-700 dark:text-ink-200">Opening Mintea…</Text>
      </View>
    );
  }

  if (Platform.OS === 'web' && session && (isSigningOut || verificationExit === 'pending')) {
    return <Loading label="Signing out…" />;
  }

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

  const failedHomeLink = Platform.OS === 'web' && startedWithHomeAuthReturn && linkError && !signInRestore && !isSigningOut
    ? initialHomeAuthHelp ?? (authReturn?.flow === 'recovery' ? 'recovery' : 'sign-in')
    : null;
  return <LandingPage isAuthenticated={Boolean(session)} interruptedSignOut={verificationExit === 'failed'}
    failedHomeLink={failedHomeLink} />;
}
