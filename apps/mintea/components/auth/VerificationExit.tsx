import { useEffect, useRef, useState, type RefObject } from 'react';
import { useIsFocused, useRouter } from 'expo-router';
import { Platform, View } from 'react-native';

import { useAuth } from '../../lib/auth';
import { familySwitchDestination } from '../../lib/authFlow';
import { Loading } from '../ui';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLink, AuthTextButton } from './AuthFrame';

export type VerificationAction = RefObject<AbortController | 'cancel' | null>;
export type Cancellation = { action: VerificationAction; cancelling: boolean; onCancelChange: (busy: boolean) => void };

export const interruptedSignOut = {
  title: 'You’re still signed in',
  description: Platform.OS === 'web'
    ? 'Your details are hidden. Close other Mintea tabs and allow site data, then try again.'
    : 'Your details are hidden. Unlock this device and try again.',
};

// The first assurance check usually finishes without a second step.
// Stay on the original route so a password reset, invitation or deep link
// follows its own continuation when the answer arrives.
export function PendingVerification({ label, invite, switchInvite, reviewFamily = false }: {
  label?: string;
  invite?: string | null;
  switchInvite?: string | null;
  reviewFamily?: boolean;
}) {
  const { isLoading, session, credentialScope, sessionScope, mfaStatus, retainingSession, authReturn, resumedInvite, verificationExit } = useAuth();
  const focused = useIsFocused();
  const scope = focused && !isLoading && session && !retainingSession && mfaStatus === 'checking'
    ? credentialScope ?? sessionScope : null;
  const [waiting, setWaiting] = useState<object | null>(null);
  useEffect(() => {
    if (!scope || verificationExit) return;
    const timer = setTimeout(() => setWaiting(scope), 1_500);
    return () => clearTimeout(timer);
  }, [scope, verificationExit]);
  if (!scope || (!verificationExit && waiting !== scope)) return <Loading label={label} />;
  return <SlowVerification invite={reviewFamily ? null : invite ?? authReturn?.invite ?? resumedInvite ?? null}
    switchInvite={reviewFamily ? null : switchInvite ?? null} reviewFamily={reviewFamily} />;
}

function SlowVerification({ invite, switchInvite, reviewFamily }: { invite: string | null; switchInvite: string | null; reviewFamily: boolean }) {
  const { verificationExit } = useAuth();
  const action = useRef<VerificationAction['current']>(null);
  const retry = useRef<View>(null);
  const [cancelling, setCancelling] = useState(false);
  const browser = Platform.OS === 'web';
  const failed = verificationExit === 'failed';
  const description = failed ? interruptedSignOut.description
    : browser ? 'Your details are hidden. Cancelling signs you out of Mintea in all tabs in this browser.'
      : 'Your details are hidden. Cancelling signs you out of Mintea on this device.';
  return (
    <AuthFrame title={failed ? interruptedSignOut.title : verificationExit ? 'Signing out…' : 'Checking your sign-in'} glyph="lock-closed-outline"
      description={description} announceDescription={failed} compact={failed} webFocus={failed && !cancelling ? retry : undefined}>
      <CancelVerification invite={invite} switchInvite={switchInvite} reviewFamily={reviewFamily} action={action} retry={retry}
        cancelling={cancelling} onCancelChange={setCancelling} />
      <AuthResourceLink href={{ pathname: '/help', params: { topic: 'sign-in', from: 'verification' } }}
        label="Sign-in help" disabled={cancelling || verificationExit === 'pending'} />
    </AuthFrame>
  );
}

export function CancelVerification({ invite, switchInvite, reviewFamily, action, cancelling, onCancelChange, retry }: Cancellation & {
  invite: string | null;
  switchInvite?: string | null;
  reviewFamily: boolean;
  retry?: RefObject<View | null>;
}) {
  const { signOut, resumeInvite, familySwitch, switchFamilyAccount, mfaStatus, verificationExit,
    resumeVerification, authTask, retryingAccountSwitch, retryAccountSwitchWithInvite } = useAuth();
  const busy = cancelling || verificationExit === 'pending';
  const failed = verificationExit === 'failed';
  const focused = useIsFocused();
  const pending = reviewFamily ? familySwitch : null;
  const activeSwitch = useRef<typeof pending | undefined>(undefined);
  const activeInvite = useRef<string | null>(null);
  useEffect(() => {
    activeSwitch.current = focused ? pending : undefined;
    activeInvite.current = focused ? switchInvite ?? null : null;
    return () => {
      activeSwitch.current = undefined;
      activeInvite.current = null;
    };
  }, [focused, pending, switchInvite]);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);

  async function resume() {
    if (!focused || busy || resuming || action.current || activeSwitch.current !== pending) return;
    action.current = 'cancel';
    setResuming(true);
    setError(null);
    try {
      await resumeVerification();
    } catch {
      setError(Platform.OS === 'web'
        ? 'Couldn’t verify this sign-in. Allow site data and try again.'
        : 'Couldn’t verify the saved sign-in. Unlock your device and try again.');
    } finally {
      action.current = null;
      setResuming(false);
    }
  }

  async function cancel() {
    if (busy || !focused || activeSwitch.current !== pending || action.current === 'cancel') return;
    const pendingCheck = action.current;
    action.current = 'cancel';
    pendingCheck?.abort();
    onCancelChange(true);
    setError(null);
    try {
      if (pending) {
        // The signed-out route carries only the review intent. Keep the
        // pasted invitation in the provider until the next direct sign-in.
        await switchFamilyAccount(pending, () => activeSwitch.current === pending);
        return;
      }
      if (failed && retryingAccountSwitch) {
        if (switchInvite) {
          // The invitation's route reads its own handoff after sign-out and
          // chooses the next screen, even if this panel has unmounted.
          await retryAccountSwitchWithInvite(switchInvite, () => activeInvite.current === switchInvite);
          return;
        }
        await authTask.endSession('switch-account', signOut);
        if (authTask.signInStatus() === 'switch-account') {
          router.replace({ pathname: '/(auth)/sign-in', params: { status: 'switch-account' } });
        }
        return;
      }
      await signOut();
      resumeInvite(invite);
      router.replace(reviewFamily ? familySwitchDestination('/(auth)/sign-in')
        : { pathname: '/(auth)/sign-in', params: invite ? { resume: 'family' } : {} });
    } catch {
      // An initial check may outlive this route. Its failure and retry are
      // owned by the session, including on return from Help.
      if (mfaStatus !== 'checking') setError('Could not sign out. Try again.');
    } finally {
      action.current = null;
      onCancelChange(false);
    }
  }

  return (
    <View className="gap-2">
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      {failed ? <AuthButton ref={retry} label="Try signing out again" disabled={busy || resuming} onPress={() => { void cancel(); }} />
        : <AuthTextButton label={busy ? 'Signing out…' : 'Cancel and sign out'}
          disabled={busy} onPress={() => { void cancel(); }} />}
      {failed ? <AuthTextButton label={resuming ? 'Checking sign-in…' : 'Continue sign-in'} disabled={busy || resuming}
        onPress={() => { void resume(); }} /> : null}
    </View>
  );
}
