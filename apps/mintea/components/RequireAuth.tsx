import { Activity, useCallback, type ReactNode } from 'react';
import { Redirect, useFocusEffect, usePathname, useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { useAuth } from '../lib/auth';
import { PendingVerification } from './auth/VerificationExit';
import { useTabAccess } from '../lib/accountAccessBoundary';
import { isSupabaseConfigured } from '../lib/supabase';
import { prepareSignedOutWebLogin } from '../lib/webSignInRecovery';
import { Loading } from './ui';

/**
 * Guard for routes outside the `(tabs)` group.
 *
 * Only `(tabs)/_layout` checked for a session, so the modal routes —
 * `account/*`, `transaction/*`, `categories` — rendered for signed-out users
 * when opened directly by URL. They then fired authenticated requests and
 * showed raw "Invalid or expired session" errors instead of a sign-in screen.
 *
 * This is a wrapper rather than a hook on purpose: the guarded screen must not
 * be rendered at all while signed out, so none of its hooks run. An early
 * `return` inside the screen would call hooks conditionally.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  return isSupabaseConfigured ? <Guard>{children}</Guard> : <Redirect href="/" />;
}

function Guard({ children }: { children: ReactNode }) {
  const { session, isLoading, isRecoveringPassword, mfaStatus, retainingSession, authTask } = useAuth();
  const tabAccess = useTabAccess();
  const router = useRouter();
  const pathname = usePathname();
  const checking = isLoading || (mfaStatus === 'checking' && !retainingSession);
  const next = checking ? null
    : !session ? '/(auth)/sign-in'
    : mfaStatus !== 'ready' && !retainingSession ? '/(auth)/verify-mfa'
    : isRecoveringPassword ? '/(auth)/reset-password'
    : null;

  useFocusEffect(useCallback(() => {
    if (checking || retainingSession) return;
    if (next) {
      if (!isRecoveringPassword) {
        authTask.rememberGuarded(pathname, Platform.OS === 'web' && typeof window !== 'undefined' ? window.location : undefined);
      }
      const status = next === '/(auth)/sign-in' ? authTask.signInStatus() : null;
      const task = next === '/(auth)/sign-in' && !status ? authTask.prepareWebSignIn() : null;
      if (Platform.OS === 'web' && next === '/(auth)/sign-in' && !task) prepareSignedOutWebLogin();
      router.replace(status ? { pathname: '/(auth)/sign-in', params: { status } }
        : task ? { pathname: '/(auth)/sign-in', params: { task } } : next);
    } else {
      authTask.arrived(pathname);
    }
  }, [authTask, checking, isRecoveringPassword, next, pathname, retainingSession, router]));

  if (isLoading) return <Loading />;
  if (checking) return <PendingVerification label="Checking your sign-in…" />;
  if (next || !session) return <Loading label="Checking your sign-in…" />;

  // On web the shared tab gate covers the retained session inside the
  // navigator. Never disconnect the active address while rechecking it.
  if (tabAccess) return <Activity key={session.user.id}>{children}</Activity>;

  // Activity hides financial content and disconnects effects while the
  // refreshed token is being checked. Mounted editors keep their drafts.
  return (
    <>
      <Activity key={session.user.id} mode={retainingSession ? 'hidden' : 'visible'}>{children}</Activity>
      {retainingSession ? <Loading label="Checking your sign-in…" /> : null}
    </>
  );
}
