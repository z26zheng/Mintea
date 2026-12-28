import { useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { AccessibilityInfo, BackHandler, Platform, Pressable, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '../../lib/auth';
import type { SignInStatus } from '../../lib/authFlow';
import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, DecorativeIcon, ErrorNotice } from '../ui';
import { LockMinteaButton } from './LockMinteaButton';
import { sessionExitBlockingMutations, settingsSessionExitKey } from './settingsMutations';

type SessionProps = {
  hasDrafts: boolean;
  children?: ReactNode;
  /** Keep the name and avatar above the decision when there is room for both actions. */
  keepIdentity?: boolean;
  targetRef?: Ref<View>;
  identityHeading?: RefObject<Text | null>;
  onStart?: () => void;
  revealSession?: (node: View) => void;
  profileLayout?: 'inline' | 'below' | 'stacked';
  invitationSwitch?: { enabled: boolean; mayNeedRepaste?: boolean; confirm: () => Promise<void> };
  alertPreferencesSwitch?: boolean;
};

const androidFocusBorder = 'android:border-2 android:focus:border-ink-950 dark:android:focus:border-ink-50';
// NativeWind resolves rem dimensions against 14pt on phones.
const minimumTarget = 'ios:min-h-[44px] android:min-h-[48px]';

// Profile and Access use the same two-step flow. Opening a shortcut, a search
// result or a deep link can focus the controls but never ends a session.
export function SessionSettings({ hasDrafts, children, keepIdentity, targetRef, identityHeading, onStart, revealSession,
  invitationSwitch, alertPreferencesSwitch, profileLayout }: SessionProps) {
  const { session, signOut, authTask, dismissExitWarning } = useAuth();
  const { colors } = useTheme();
  const android = Platform.OS === 'android';
  const focused = useIsFocused();
  const queries = useQueryClient();
  const busy = useIsMutating(sessionExitBlockingMutations) > 0;
  const [action, setAction] = useState<SignInStatus | null>(null);
  const signOutButton = useRef<View>(null);
  const switchButton = useRef<View>(null);
  const confirmation = useRef<Text>(null);
  const warningId = useId();
  const decision = useRef<View>(null);
  const previous = useRef<SignInStatus | null>(null);
  const submitting = useRef(false);
  const retryFocus = useInlineFocus<'retry'>();
  const leave = useMutation({
    mutationKey: settingsSessionExitKey,
    // Never queue an exit to run when another user comes online.
    networkMode: 'always',
    retry: false,
    meta: { shareChanges: false },
    mutationFn: async (status: SignInStatus) => {
      // The route's signed-out guard owns the redirect.
      if (invitationSwitch) await invitationSwitch.confirm();
      else await authTask.endSession(status, signOut, alertPreferencesSwitch ? 'alert-preferences' : undefined);
      queries.clear();
    },
    onError: () => { submitting.current = false; },
  });
  const disabled = busy || leave.isPending || invitationSwitch?.enabled === false;
  useImperativeHandle(targetRef, () => {
    if (action) return confirmation.current! as View;
    return (disabled ? identityHeading?.current ?? switchButton.current : switchButton.current)! as View;
  }, [action, disabled, identityHeading]);

  function start(status: SignInStatus) {
    if (submitting.current || invitationSwitch?.enabled === false || queries.isMutating(sessionExitBlockingMutations)) return;
    onStart?.();
    setAction(status);
  }

  function resetReview() {
    retryFocus.cancel();
    leave.reset();
    setAction(null);
  }

  function cancel() {
    if (submitting.current) return;
    if (leave.isError && Platform.OS === 'web') dismissExitWarning();
    resetReview();
  }

  useEffect(() => {
    if (!focused) {
      retryFocus.cancel();
      previous.current = null;
      if (action && !submitting.current) resetReview();
      return;
    }
    const last = previous.current;
    previous.current = action;
    // Failed sign-out reveals the same decision after covering the workspace.
    // React reconnects effects then. Leave focus on Retry instead of the title.
    if (action === last) return;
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
  const switching = action === 'switch-account';
  const account = session?.user.email?.trim() || 'Current Mintea account';
  const profile = profileLayout !== undefined;
  const reviewIdentity = profile && keepIdentity && !invitationSwitch && !!children;
  const belowIdentity = profile && profileLayout !== 'inline';
  const stacked = profileLayout === 'stacked';
  const control = 'min-h-11 max-w-full flex-row items-center justify-center gap-1 rounded-xl px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 web:motion-safe:transition-colors web:motion-safe:duration-150';
  const initialRow = `max-w-full ${belowIdentity ? 'w-full' : ''} ${stacked ? 'gap-2' : `flex-row flex-wrap items-center ${profile ? 'gap-2' : 'gap-1'}`} ${disabled ? 'opacity-50' : ''}`;
  const decisionStyle = `gap-2 web:scroll-my-2 ${profile ? '' : 'border-t border-ink-200 pt-3 dark:border-ink-800'}`;
  const decisionRow = 'flex-row flex-wrap justify-end gap-2 pt-1';
  const switchSurface = profile
    ? 'border border-mint-300 bg-white/90 hover:bg-mint-100 active:bg-mint-200 dark:border-mint-600 dark:bg-mint-950 dark:hover:bg-mint-800 dark:active:bg-mint-900'
    : 'bg-mint-50 hover:bg-mint-100 active:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900';
  const signOutSurface = profile
    ? 'border border-mint-300 bg-white/70 hover:bg-white active:bg-mint-100 dark:border-mint-600 dark:bg-mint-950 dark:hover:bg-mint-800 dark:active:bg-mint-900'
    : 'hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800';
  const switchLabelColor = 'text-mint-800 dark:text-mint-300';

  function revealDecision() {
    if (focused && decision.current) revealSession?.(decision.current);
  }

  function sessionButton(status: SignInStatus) {
    const switchAction = status === 'switch-account';
    const cancelAction = android && action === status;
    const hidden = android && action !== null && !cancelAction;
    const inactive = cancelAction ? leave.isPending : disabled;
    const label = cancelAction ? 'Cancel' : switchAction ? 'Switch account' : 'Sign out';
    const profileAction = profile && !cancelAction;
    const surface = cancelAction ? 'min-h-12 min-w-11 border-ink-300 bg-white px-3 dark:border-ink-700 dark:bg-ink-800'
      : switchAction ? switchSurface : signOutSurface;
    const border = cancelAction || profileAction ? '' : 'android:border-transparent';
    const sizing = profileAction ? `!px-3 ${stacked ? 'w-full' : belowIdentity ? 'grow' : ''}` : '';
    const opacity = cancelAction && inactive ? 'opacity-50' : '';
    const labelColor = switchAction && !cancelAction ? switchLabelColor : 'text-ink-700 dark:text-ink-200';
    return (
      <Pressable ref={switchAction ? switchButton : signOutButton} accessibilityRole="button" accessibilityLabel={label}
        disabled={inactive || hidden} accessibilityState={{ disabled: inactive || hidden }}
        tabIndex={hidden ? -1 : undefined} importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
        onPress={cancelAction ? cancel : () => start(status)}
        className={`${control} ${minimumTarget} ${androidFocusBorder} ${surface} ${border} ${sizing} ${opacity} ${hidden ? 'hidden' : ''}`}>
        {!cancelAction ? <DecorativeIcon name={switchAction ? 'swap-horizontal-outline' : 'log-out-outline'} size={17}
          color={switchAction ? colors.accent : colors.textMuted} /> : null}
        <Text className={`min-w-0 shrink text-center text-sm font-semibold ${labelColor}`}>{label}</Text>
      </Pressable>
    );
  }

  const question = switching ? 'Switch accounts?' : 'Sign out of Mintea?';
  const exitScope = Platform.OS === 'web' ? 'You’ll sign out in all tabs at this Mintea web address.' : 'You’ll sign out on this device.';
  const nextSignIn = !switching ? '' : alertPreferencesSwitch
    ? ' Sign in to open Alerts preferences for the other account.' : ' Then sign in to another Mintea account.';
  const deviceDraftWarning = hasDrafts ? 'You’ll lose unsaved settings drafts and scenarios on this device.'
    : 'Unsaved scenarios on this device will close.';
  const draftWarning = Platform.OS === 'web' ? 'Unsaved drafts and scenarios will be lost.' : deviceDraftWarning;
  const reassurance = 'Other devices stay signed in. Banks stay connected.';
  const invitationDetails = invitationSwitch
    ? 'Mintea will keep this invitation so you can review it after signing in.'
      + (invitationSwitch.mayNeedRepaste ? ' If you use Google or follow an email link, paste it again after signing in.' : '')
    : '';
  const warning = Platform.OS === 'web'
    ? { describedBy: warningId }
    : { accessibilityHint: `${exitScope}${nextSignIn} ${draftWarning} ${reassurance}${invitationDetails ? ` ${invitationDetails}` : ''}` };
  const webFailure = Platform.OS === 'web' && leave.isError;
  const explanation = action ? (
    <>
      {reviewIdentity ? (
        <View className="w-full flex-row border-b border-mint-200 pb-3 dark:border-mint-700">
          {children}
        </View>
      ) : null}
      <Text accessibilityLabel={reviewIdentity ? `${question} ${account}` : undefined} ref={confirmation} tabIndex={-1} accessibilityRole="header" aria-level={3}
        className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
        {question}
        {!invitationSwitch && !reviewIdentity ? (
          <Text className="text-sm font-semibold tracking-normal text-ink-800 dark:text-ink-100">{'\n'}{account}</Text>
        ) : null}
      </Text>
      {webFailure ? (
        <Text nativeID={warningId} accessibilityRole="alert" accessibilityLiveRegion="polite"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm leading-5 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Sign-out hasn’t been confirmed. Close other tabs at this Mintea web address, allow site data, and try again.
        </Text>
      ) : (
        <Text nativeID={Platform.OS === 'web' ? warningId : undefined}
          className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          <Text className="font-semibold text-ink-900 dark:text-ink-50">{exitScope}</Text>
          {nextSignIn}{'\n'}
          <Text className="font-semibold text-ink-900 dark:text-ink-50">{draftWarning}</Text>
          {'\n'}{reassurance}
          {invitationDetails ? `\n${invitationDetails}` : ''}
        </Text>
      )}
      {leave.isError && !webFailure ? <ErrorNotice message="Couldn’t sign out on this device. Unlock your device and try again." /> : null}
    </>
  ) : null;
  const confirm = action ? (
    <Button {...warning} ref={leave.isError && focused && !disabled ? retryFocus.target('retry') : undefined}
      label={switching ? 'Switch account' : 'Sign out'} className={`!px-3 android:border-transparent ${androidFocusBorder} ${minimumTarget}`}
      loading={leave.isPending} disabled={disabled && !leave.isPending}
      onPress={() => {
        if (disabled || submitting.current || queries.isMutating(sessionExitBlockingMutations)) return;
        submitting.current = true;
        retryFocus.request('retry');
        leave.mutate(action);
      }} />
  ) : null;
  const lockAction = Platform.OS !== 'web' && profile && !invitationSwitch && !action
    ? <LockMinteaButton disabled={disabled} className={stacked ? 'w-full' : undefined} /> : null;

  return (
    <View className="max-w-full gap-3" {...escape} onAccessibilityEscape={action ? cancel : undefined}>
      {busy && !leave.isPending ? (
        <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          A change is still saving. You can sign out or switch accounts when it finishes.
        </Text>
      ) : null}
      {android || !action ? (
        <View collapsable={android ? false : undefined}
          className={belowIdentity ? 'items-stretch gap-3' : 'flex-row flex-wrap items-center justify-between gap-3'}>
          {!action ? children ?? (invitationSwitch ? null : (
            <Text selectable className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{account}</Text>
          )) : null}
          {android ? (
            // Keep the initiating native view attached. Its keyboard focus stays
            // on Cancel, with the confirmation after it in the normal Tab order.
            <View ref={decision} collapsable={false} className={action ? `${decisionStyle} w-full` : 'max-w-full'}
              onLayout={action ? revealDecision : undefined}>
              {explanation}
              <View collapsable={false} className={action ? decisionRow : initialRow}>
                {sessionButton('switch-account')}
                {!invitationSwitch && !alertPreferencesSwitch ? sessionButton('signed-out') : null}
                {lockAction}
                {confirm}
              </View>
            </View>
          ) : (
            <View nativeID={profile && Platform.OS === 'web' ? 'profile-session-actions' : undefined}
              className={`${initialRow} web:scroll-my-2`}>
              {sessionButton('switch-account')}
              {!invitationSwitch && !alertPreferencesSwitch ? sessionButton('signed-out') : null}
              {lockAction}
            </View>
          )}
        </View>
      ) : null}
      {!android && action ? (
        <View ref={decision} collapsable={false} onLayout={revealDecision} className={decisionStyle}>
          {explanation}
          <View className={decisionRow}>
            <Button label="Cancel" className={`!px-3 ${minimumTarget}`} variant="secondary" disabled={leave.isPending} onPress={cancel} />
            {confirm}
          </View>
        </View>
      ) : null}
    </View>
  );
}
