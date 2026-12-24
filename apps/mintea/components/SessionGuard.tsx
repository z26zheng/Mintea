import { useEffect, useRef, type ReactNode } from 'react';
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
  const { exit, signOut } = useAuth();
  const focused = useIsFocused();
  const heading = useRef<Text>(null);
  const working = useRef(false);
  const switching = exit?.status === 'switch-account';
  const pending = exit?.pending;

  useEffect(() => {
    if (focused && !pending && Platform.OS === 'web') heading.current?.focus();
  }, [focused, pending]);

  async function retry() {
    if (!exit || exit.pending || working.current || !focused) return;
    working.current = true;
    try {
      await signOut(exit.status);
    } catch {
      // The sign-out attempt owns the cover. A saved login alone is
      // never permission to reopen the previous person's workspace.
    } finally {
      working.current = false;
    }
  }

  if (pending) return <Loading label="Signing out…" />;
  return (
    <Screen>
      <ScrollView contentContainerClassName="flex-grow justify-center px-5 py-12">
        <View className="w-full max-w-sm self-center gap-4">
          <Text ref={heading} tabIndex={-1} accessibilityRole="header"
            className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
            {switching ? 'Couldn’t switch accounts' : 'Couldn’t confirm sign-out'}
          </Text>
          <Text accessibilityRole="alert" className="text-base leading-6 text-ink-700 dark:text-ink-200">
            Your details are hidden. Wait for the sign-in screen before sharing this device.{' '}
            {Platform.OS === 'web'
              ? 'Close other Mintea tabs and allow site data, then try again.'
              : 'Unlock your device and try again.'}
          </Text>
          <Button label={switching ? 'Retry account switch' : 'Try signing out again'} onPress={() => void retry()} />
        </View>
      </ScrollView>
    </Screen>
  );
}
