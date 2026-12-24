import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { Redirect, useIsFocused } from 'expo-router';

import { useAuth } from '../lib/auth';
import { Button, Loading, Screen } from './ui';

// Gate every private screen, including modals restored from browser history.
// An interrupted exit takes precedence even on a public route in this tab.
export function SessionGuard({ name, children }: { name: string; children: ReactNode }) {
  const { isLoading, session, exit, signOutStatus, isRecoveringPassword } = useAuth();
  if (isLoading) return <Loading />;
  if (exit) return <ExitCover />;
  if (isRecoveringPassword && name !== '(auth)' && name !== '(auth)/reset-password') {
    return <Redirect href="/(auth)/reset-password" />;
  }
  const isAuthRoute = name === '(auth)' || name.startsWith('(auth)/');
  if (!session && !isAuthRoute && name !== 'index' && name !== 'family/accept') {
    return <Redirect href={signOutStatus
      ? { pathname: '/(auth)/sign-in', params: { status: signOutStatus } }
      : '/(auth)/sign-in'} />;
  }
  return children;
}

function ExitCover() {
  const { exit, signOut, resumeSession } = useAuth();
  const focused = useIsFocused();
  const heading = useRef<Text>(null);
  const working = useRef(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(false);
  const pending = exit?.pending;

  useEffect(() => {
    if (focused && !pending && Platform.OS === 'web') heading.current?.focus();
  }, [focused, pending]);

  async function retry(resume: boolean) {
    if (!exit || exit.pending || working.current || !focused) return;
    working.current = true;
    setError(false);
    setChecking(resume);
    try {
      if (resume) await resumeSession();
      else await signOut(exit.status);
    } catch {
      setError(resume);
    } finally {
      working.current = false;
      setChecking(false);
    }
  }

  if (pending) return <Loading label="Signing out…" />;
  return (
    <Screen>
      <ScrollView contentContainerClassName="flex-grow justify-center px-5 py-12">
        <View className="w-full max-w-sm self-center gap-4">
          <Text ref={heading} tabIndex={-1} accessibilityRole="header"
            className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
            Couldn’t confirm sign-out
          </Text>
          <Text accessibilityRole="alert" className="text-base leading-6 text-ink-700 dark:text-ink-200">
            Your details are hidden. You may still be signed in.{' '}
            {Platform.OS === 'web'
              ? 'Close other Mintea tabs and allow site data, then try again.'
              : 'Unlock your device and try again.'}
          </Text>
          {error ? (
            <Text accessibilityRole="alert" className="text-sm text-red-800 dark:text-red-300">
              Couldn’t verify this sign-in. Check your connection and try again.
            </Text>
          ) : null}
          <Button label="Try signing out again" disabled={checking} onPress={() => void retry(false)} />
          <Button label="Continue sign-in" variant="secondary" loading={checking} onPress={() => void retry(true)} />
        </View>
      </ScrollView>
    </Screen>
  );
}
