import { useEffect, useRef, useState } from 'react';
import { useIsFocused } from 'expo-router';
import {
  AccessibilityInfo,
  BackHandler,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import { useAuth } from '../lib/auth';
import type { SignInStatus } from '../lib/authFlow';
import { IconBadge } from './ui';

type Props = {
  name?: string | null;
  fromDashboard: boolean;
  busy?: boolean;
  busyMessage?: string;
  revealReview: (y: number, height: number) => void;
  recovery?: boolean;
  onReviewChange?: (active: boolean) => void;
};

export function ProfileAccess({ name, fromDashboard, busy = false, busyMessage, revealReview, recovery = false, onReviewChange }: Props) {
  const { session, signOut } = useAuth();
  const focused = useIsFocused();
  const { width, fontScale } = useWindowDimensions();
  const inline = !recovery && width >= 960 && fontScale < 1.4;
  const [choice, setChoice] = useState<SignInStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);
  const heading = useRef<Text>(null);
  const switchButton = useRef<View>(null);
  const signOutButton = useRef<View>(null);
  const previous = useRef<SignInStatus | null>(null);
  const switching = choice === 'switch-account';
  const web = Platform.OS === 'web';
  const blocker = busyMessage ?? (busy ? 'Wait for your password to finish saving before signing out or switching accounts.' : undefined);
  const blocked = Boolean(blocker);
  const inlineProfile = inline && !choice && !blocked;
  useEffect(() => { onReviewChange?.(Boolean(choice)); }, [choice, onReviewChange]);

  function cancel() {
    if (submitting.current) return;
    setChoice(null);
    setFailed(false);
  }

  useEffect(() => {
    if (!focused) {
      previous.current = null;
      cancel();
      return;
    }
    const last = previous.current;
    previous.current = choice;
    if (!choice && !last && !fromDashboard) return;
    const target = choice || !last ? heading
      : last === 'switch-account' ? switchButton : signOutButton;
    const frame = requestAnimationFrame(() => {
      if (!target.current) return;
      if (web) target.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(target.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [choice, focused, fromDashboard, web]);

  useEffect(() => {
    if (!choice || !focused || Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel();
      return true;
    });
    return () => back.remove();
  }, [choice, focused]);

  async function confirm() {
    if (!choice || !focused || blocked || submitting.current) return;
    submitting.current = true;
    setPending(true);
    setFailed(false);
    try {
      // The root guard redirects only after the session actually ends.
      await signOut(choice);
    } catch {
      submitting.current = false;
      setPending(false);
      setFailed(true);
    }
  }

  const escape = web && choice ? {
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      cancel();
    },
  } : {};

  const button = `min-h-[48px] max-w-full items-center justify-center rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-200 ${inline ? 'min-w-[120px]' : 'grow'}`;
  const secondary = 'border border-mint-300 bg-white hover:bg-mint-100 active:bg-mint-200 dark:border-mint-700 dark:bg-mint-900 dark:hover:bg-mint-800';
  const disabled = pending || blocked;
  const firstDisabled = choice ? pending : disabled;

  return (
    <View {...escape} onAccessibilityEscape={cancel}
      onLayout={({ nativeEvent: { layout } }) => {
        if (focused && choice) revealReview(layout.y, layout.height);
      }}
      className={`gap-4 rounded-2xl border border-mint-200 bg-mint-50 p-4 dark:border-mint-800 dark:bg-mint-950 ${recovery ? 'mt-6' : 'mx-4 mb-6'} ${inlineProfile ? 'flex-row items-center' : ''}`}>
      <View className={`flex-row items-center gap-3 ${inlineProfile ? 'min-w-0 flex-1' : ''}`}>
        <IconBadge name="person-outline" size={40} />
        <View className="min-w-0 flex-1 gap-1">
          <Text ref={heading} tabIndex={-1} accessibilityRole="header"
            className="text-lg font-semibold tracking-tight text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            {choice ? (switching ? 'Switch Mintea accounts?' : 'Sign out of Mintea?')
              : recovery ? 'Resetting password for' : name?.trim() || 'Your profile'}
          </Text>
          <Text selectable className="text-sm text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">
            {session?.user.email || 'Your Mintea account'}
          </Text>
        </View>
      </View>
      {choice ? (
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          {web ? 'All Mintea tabs in this browser will sign out.' : 'Mintea will sign out on this device.'}
          {switching ? ' You can then sign in to another account.' : ''}
          {recovery
            ? ' Leaving will discard anything you entered here. Request a new reset link to start again.'
            : ' Unsaved changes will be lost. Other devices stay signed in and banks stay connected.'}
        </Text>
      ) : null}
      {blocker ? (
        <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          {blocker}
        </Text>
      ) : null}
      {failed ? (
        <Text accessibilityRole="alert" className="text-sm font-medium text-red-800 dark:text-red-300">
          Couldn’t confirm sign-out. You may still be signed in. {web ? 'Allow site data and try again.' : 'Unlock your device and try again.'}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        <Pressable ref={switchButton} accessibilityRole="button"
          disabled={firstDisabled}
          accessibilityState={{ disabled: firstDisabled }}
          onPress={() => choice ? cancel() : setChoice('switch-account')}
          className={`${button} ${secondary} ${firstDisabled ? 'opacity-50' : ''}`}>
          <Text className="text-center text-base font-semibold text-mint-900 dark:text-mint-100">
            {choice ? 'Cancel' : 'Switch account'}
          </Text>
        </Pressable>
        <Pressable ref={signOutButton} accessibilityRole="button" disabled={disabled}
          accessibilityState={{ disabled, busy: pending }}
          onPress={() => choice ? void confirm() : setChoice('signed-out')}
          className={`${button} ${choice
            ? 'bg-mint-800 hover:bg-mint-900 active:bg-mint-950 dark:bg-mint-200 dark:hover:bg-mint-300'
            : secondary} ${disabled ? 'opacity-50' : ''}`}>
          <Text className={`text-center text-base font-semibold ${choice ? 'text-white dark:text-mint-950' : 'text-mint-900 dark:text-mint-100'}`}>
            {pending ? 'Signing out…' : switching ? 'Switch account' : 'Sign out'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
