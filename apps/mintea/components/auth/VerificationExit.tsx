import { useEffect, useRef, useState, type RefObject } from 'react';
import { useIsFocused, useRouter } from 'expo-router';
import { Platform, View } from 'react-native';

import { useAuth } from '../../lib/auth';
import { familySwitchDestination } from '../../lib/authFlow';
import { Loading } from '../ui';
import { AuthFrame, AuthNotice, AuthResourceLink, AuthTextButton } from './AuthFrame';

export type VerificationAction = RefObject<AbortController | 'cancel' | null>;
export type Cancellation = { action: VerificationAction; cancelling: boolean; onCancelChange: (busy: boolean) => void };

// The first assurance check usually finishes without a second step.
// Stay on the original route so a password reset, invitation or deep link
// follows its own continuation when the answer arrives.
export function PendingVerification({ label, invite, reviewFamily = false }: {
  label?: string;
  invite?: string | null;
  reviewFamily?: boolean;
}) {
  const { isLoading, session, credentialScope, sessionScope, mfaStatus, retainingSession, authReturn, resumedInvite } = useAuth();
  const focused = useIsFocused();
  const scope = focused && !isLoading && session && !retainingSession && mfaStatus === 'checking'
    ? credentialScope ?? sessionScope : null;
  const [waiting, setWaiting] = useState<object | null>(null);
  useEffect(() => {
    if (!scope) return;
    const timer = setTimeout(() => setWaiting(scope), 1_500);
    return () => clearTimeout(timer);
  }, [scope]);
  if (!scope || waiting !== scope) return <Loading label={label} />;
  return <SlowVerification invite={reviewFamily ? null : invite ?? authReturn?.invite ?? resumedInvite ?? null}
    reviewFamily={reviewFamily} />;
}

function SlowVerification({ invite, reviewFamily }: { invite: string | null; reviewFamily: boolean }) {
  const action = useRef<VerificationAction['current']>(null);
  const [cancelling, setCancelling] = useState(false);
  return (
    <AuthFrame title="Checking your sign-in" glyph="lock-closed-outline"
      description={Platform.OS === 'web'
        ? 'Your details are hidden. Cancelling signs you out of Mintea in all tabs in this browser.'
        : 'Your details are hidden. Cancelling signs you out of Mintea on this device.'}>
      <CancelVerification invite={invite} reviewFamily={reviewFamily} action={action}
        cancelling={cancelling} onCancelChange={setCancelling} />
      <AuthResourceLink href="/help" label="Sign-in help" disabled={cancelling} />
    </AuthFrame>
  );
}

export function CancelVerification({ invite, reviewFamily, action, cancelling, onCancelChange }: Cancellation & {
  invite: string | null;
  reviewFamily: boolean;
}) {
  const { signOut, resumeInvite, familySwitch, switchFamilyAccount } = useAuth();
  const focused = useIsFocused();
  const pending = reviewFamily ? familySwitch : null;
  const activeSwitch = useRef<typeof pending | undefined>(undefined);
  useEffect(() => {
    activeSwitch.current = focused ? pending : undefined;
    return () => { activeSwitch.current = undefined; };
  }, [focused, pending]);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (!focused || activeSwitch.current !== pending || action.current === 'cancel') return;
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
      await signOut();
      resumeInvite(invite);
      router.replace(reviewFamily ? familySwitchDestination('/(auth)/sign-in')
        : { pathname: '/(auth)/sign-in', params: invite ? { resume: 'family' } : {} });
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      action.current = null;
      onCancelChange(false);
    }
  }

  return (
    <View className="gap-2">
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthTextButton label={cancelling ? 'Signing out…' : 'Cancel and sign out'}
        disabled={cancelling} onPress={() => { void cancel(); }} />
    </View>
  );
}
