import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, BackHandler, Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '../../lib/auth';
import type { SignInStatus } from '../../lib/authFlow';
import { useTheme } from '../../lib/theme';
import { Button, DecorativeIcon, ErrorNotice } from '../ui';

type SessionProps = {
  hasDrafts: boolean;
  children?: ReactNode;
  targetRef?: Ref<View>;
  onStart?: () => void;
  revealSession?: (node: View) => void;
};

// Profile and Access use the same two-step flow. Opening a shortcut, a search
// result or a deep link can focus the controls but never ends a session.
export function SessionSettings({ hasDrafts, children, targetRef, onStart, revealSession }: SessionProps) {
  const { session, signOut, authTask } = useAuth();
  const { colors } = useTheme();
  const focused = useIsFocused();
  const queries = useQueryClient();
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const [action, setAction] = useState<SignInStatus | null>(null);
  const signOutButton = useRef<View>(null);
  const switchButton = useRef<View>(null);
  const confirmation = useRef<Text>(null);
  const decision = useRef<View>(null);
  const previous = useRef<SignInStatus | null>(null);
  const submitting = useRef(false);
  const leave = useMutation({
    mutationKey: ['settings'],
    // Never queue an exit to run when another user comes online.
    networkMode: 'always',
    retry: false,
    meta: { shareChanges: false },
    mutationFn: async (status: SignInStatus) => {
      // RequireAuth owns the redirect so the two navigations cannot race.
      await authTask.endSession(status, signOut);
      queries.clear();
    },
    onError: () => { submitting.current = false; },
  });
  useImperativeHandle(targetRef, () => (action ? confirmation.current : switchButton.current)! as View, [action]);

  function start(status: SignInStatus) {
    if (busy || submitting.current) return;
    onStart?.();
    setAction(status);
  }

  function cancel() {
    if (submitting.current) return;
    leave.reset();
    setAction(null);
  }

  useEffect(() => {
    if (!focused) {
      previous.current = null;
      if (action && !submitting.current) cancel();
      return;
    }
    const last = previous.current;
    previous.current = action;
    if (!action && !last) return;
    const target = action ? confirmation.current : last === 'switch-account' ? switchButton.current : signOutButton.current;
    if (!target) return;
    if (Platform.OS === 'web') target.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [action, focused]);

  useEffect(() => {
    if (Platform.OS !== 'android' || !focused || !action) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { cancel(); return true; });
    return () => back.remove();
  }, [action, focused]);

  const escape = Platform.OS === 'web' && action ? {
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    },
  } : {};
  const disabled = busy || leave.isPending;
  const switching = action === 'switch-account';
  const control = 'min-h-11 max-w-full flex-row items-center justify-center gap-1 rounded-xl px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
  return (
    <View className="gap-3" {...escape} onAccessibilityEscape={action ? cancel : undefined}>
      <View className="flex-row flex-wrap items-center justify-between gap-3">
        {children ?? (
          <Text selectable className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{session?.user.email}</Text>
        )}
        {!action ? (
          <View className={`max-w-full flex-row flex-wrap items-center gap-1 ${disabled ? 'opacity-50' : ''}`}>
            <Pressable ref={switchButton} accessibilityRole="button" accessibilityLabel="Switch account"
              disabled={disabled} accessibilityState={{ disabled }} onPress={() => start('switch-account')}
              className={`${control} bg-mint-50 hover:bg-mint-100 active:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900`}>
              <DecorativeIcon name="swap-horizontal-outline" size={17} color={colors.accent} />
              <Text className="min-w-0 shrink text-center text-sm font-semibold text-mint-800 dark:text-mint-300">Switch account</Text>
            </Pressable>
            <Pressable ref={signOutButton} accessibilityRole="button" accessibilityLabel="Sign out"
              disabled={disabled} accessibilityState={{ disabled }} onPress={() => start('signed-out')}
              className={`${control} hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800`}>
              <DecorativeIcon name="log-out-outline" size={17} color={colors.textMuted} />
              <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-700 dark:text-ink-200">Sign out</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      {action ? (
        <View ref={decision} collapsable={false}
          onLayout={() => { if (focused && decision.current) revealSession?.(decision.current); }}
          className="gap-2 border-t border-ink-200 pt-3 dark:border-ink-800 web:scroll-my-2">
          <Text ref={confirmation} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
            {switching ? 'Switch accounts?' : 'Sign out of Mintea?'}
          </Text>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {switching ? 'Sign out here to use another account. ' : ''}
            Other devices stay signed in. Your banks stay connected.
            {hasDrafts ? ' You’ll lose unsaved settings drafts and scenarios on this device.' : ' Unsaved scenarios on this device will close.'}
          </Text>
          {leave.isError ? <ErrorNotice message={Platform.OS === 'web'
            ? 'Couldn’t sign out. Close other Mintea tabs, allow site data and try again.'
            : 'Couldn’t sign out. Check your connection and try again.'} /> : null}
          <View className="flex-row flex-wrap justify-end gap-2 pt-1">
            <Button label="Cancel" className="!px-3" variant="secondary" disabled={leave.isPending} onPress={cancel} />
            <Button label={switching ? 'Switch account' : 'Sign out'} className="!px-3" loading={leave.isPending} disabled={busy && !leave.isPending}
              onPress={() => {
                if (disabled || submitting.current) return;
                submitting.current = true;
                leave.mutate(action);
              }} />
          </View>
        </View>
      ) : null}
    </View>
  );
}
