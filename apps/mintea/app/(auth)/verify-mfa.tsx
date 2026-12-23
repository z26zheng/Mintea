import { useEffect, useRef, useState, type RefObject } from 'react';
import { Redirect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import type { Session } from '@supabase/supabase-js';
import { isAuthenticatorCode } from '@mintea/core';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLink, AuthTextButton, authKeyboardSubmit, dismissNativeAuthKeyboard } from '../../components/auth/AuthFrame';
import { FinishSignIn } from '../../components/auth/FinishSignIn';
import { useClearOnLeave } from '../../components/auth/useClearOnLeave';
import { Field, Loading } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { FAMILY_SWITCH_RESUME, authenticatorCodeInput, familyInviteDestination, familyInviteFromFragment, familySwitchDestination, normalizeInviteToken } from '../../lib/authFlow';

type Authenticator = NonNullable<Session['user']['factors']>[number];
type VerificationAction = RefObject<AbortController | 'cancel' | null>;
type Cancellation = { action: VerificationAction; cancelling: boolean; onCancelChange: (busy: boolean) => void };

export default function VerifyMfaRoute() {
  const { sessionScope } = useAuth();
  const [owner, setOwner] = useState(() => ({ scope: sessionScope, revision: 0 }));
  if (owner.scope !== sessionScope) {
    setOwner({ scope: sessionScope, revision: owner.revision + 1 });
    return null;
  }
  return <VerificationSession key={owner.revision} />;
}

function VerificationSession() {
  const { session, isLoading, isRecoveringPassword, mfaStatus, recheckMfa, authReturn, familySwitch, resumedInvite } = useAuth();
  const action = useRef<VerificationAction['current']>(null);
  const [cancelling, setCancelling] = useState(false);
  const cancellation = { action, cancelling, onCancelChange: setCancelling };
  const params = useLocalSearchParams<{ invite?: string | string[]; '#'?: string; resume?: string }>();
  const reviewFamily = params.resume === FAMILY_SWITCH_RESUME;
  const invite = familyInviteFromFragment(params['#']) ?? normalizeInviteToken(params.invite) ?? (reviewFamily ? familySwitch?.token : null) ??
    authReturn?.invite ?? resumedInvite;

  if (isLoading || mfaStatus === 'checking') {
    return (
      <AuthFrame title="Checking your sign-in" glyph="lock-closed-outline">
        <Loading />
        <AuthenticatorHelp disabled={cancelling} />
        {!isLoading && session ? (
          <CancelVerification invite={reviewFamily ? null : invite} reviewFamily={reviewFamily} {...cancellation} />
        ) : null}
      </AuthFrame>
    );
  }
  if (!session) return <Redirect href={reviewFamily ? familySwitchDestination('/(auth)/sign-in')
    : familyInviteDestination('/(auth)/sign-in', invite, Platform.OS === 'web')} />;
  if (mfaStatus === 'ready') {
    if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
    return <FinishSignIn invite={invite} reviewFamily={reviewFamily} />;
  }
  if (mfaStatus === 'unavailable') {
    return (
      <AuthFrame title="Check your sign-in" glyph="lock-closed-outline"
        description="Mintea could not confirm whether this session needs a second step.">
        <AuthButton label="Try again" disabled={cancelling} onPress={() => { if (!action.current) recheckMfa(); }} />
        <AuthenticatorHelp disabled={cancelling} />
        <CancelVerification invite={reviewFamily ? null : invite} reviewFamily={reviewFamily} {...cancellation} />
      </AuthFrame>
    );
  }
  return <AuthenticatorChallenge key={session.user.id} invite={reviewFamily ? null : invite} reviewFamily={reviewFamily} {...cancellation} />;
}

function AuthenticatorHelp({ disabled }: { disabled?: boolean }) {
  return (
    <View className="gap-1">
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        You can use a backup authenticator you’ve already added. From an already verified session, you can add one in Settings → Access → Two-factor sign-in.
      </Text>
      <View className="items-start">
        <AuthResourceLink href={{ pathname: '/help', params: { topic: 'authenticator' } }}
          label="Help with a lost authenticator" disabled={disabled} />
      </View>
    </View>
  );
}

function CancelVerification({ invite, reviewFamily, action, cancelling, onCancelChange }: Cancellation & {
  invite: string | null;
  reviewFamily: boolean;
}) {
  const { signOut, resumeInvite, familySwitch, switchFamilyAccount } = useAuth();
  const focused = useIsFocused();
  const pending = reviewFamily ? familySwitch : null;
  const activeSwitch = useRef(pending);
  useEffect(() => {
    activeSwitch.current = focused ? pending : null;
    return () => { activeSwitch.current = null; };
  }, [focused, pending]);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (!focused || action.current === 'cancel') return;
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

function AuthenticatorChallenge({ invite, reviewFamily, ...cancellation }: Cancellation & { invite: string | null; reviewFamily: boolean }) {
  const { listSignInAuthenticators, verifySignInAuthenticator, recheckMfa } = useAuth();
  const focused = useIsFocused();
  const [factors, setFactors] = useState<Authenticator[] | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { action, cancelling } = cancellation;
  const input = useRef<TextInput>(null);
  const disabled = busy || cancelling;
  useClearOnLeave(() => {
    if (action.current && action.current !== 'cancel') {
      action.current.abort();
      action.current = null;
    }
    setBusy(false);
    setCode('');
    setError(null);
  });

  useEffect(() => {
    if (!focused || cancelling) return;
    const request = new AbortController();
    setLoadError(false);
    setFactors(null);
    void listSignInAuthenticators(request.signal).then((items) => {
      if (!request.signal.aborted) setFactors(items);
    }).catch(() => {
      if (!request.signal.aborted) setLoadError(true);
    });
    return () => request.abort();
  }, [attempt, cancelling, focused, listSignInAuthenticators]);

  const chosen = factors?.find((factor) => factor.id === selection) ?? factors?.[0];

  useEffect(() => {
    if (!error || disabled || !focused) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [error, disabled, focused]);

  async function verify() {
    if (!focused || !chosen || action.current) return;
    if (!isAuthenticatorCode(code)) {
      setError('Enter the six-digit code from your authenticator app.');
      input.current?.focus();
      return;
    }
    const request = new AbortController();
    action.current = request;
    setBusy(true);
    setError(null);
    dismissNativeAuthKeyboard();
    try {
      await verifySignInAuthenticator(chosen.id, code, request.signal);
    } catch (caught) {
      if (action.current === request) {
        setError(caught instanceof Error ? caught.message : 'Could not verify the code. Try again.');
      }
    } finally {
      if (action.current === request) {
        setCode('');
        action.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <AuthFrame title="Verify your sign-in" glyph="shield-checkmark-outline"
      description="Enter the current six-digit code from your authenticator app.">
      {loadError ? (
        <>
          <AuthNotice error>Could not load your authenticators.</AuthNotice>
          <AuthButton label="Refresh authenticators" disabled={disabled} onPress={() => setAttempt((current) => current + 1)} />
        </>
      ) : factors === null ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-600 dark:text-ink-300">Loading your authenticators…</Text>
      ) : !chosen ? (
        <>
          <AuthNotice error>No supported authenticator is available for this session.</AuthNotice>
          <AuthButton label="Refresh authenticators" disabled={disabled} onPress={() => setAttempt((current) => current + 1)} />
          <AuthTextButton label="Check sign-in again" disabled={disabled} onPress={() => { if (!action.current) recheckMfa(); }} />
        </>
      ) : (
        <>
          {factors.length > 1 ? (
            <View className="gap-2" role="group" accessibilityLabel="Authenticator">
              {factors.map((factor, index) => (
                <Pressable key={factor.id} accessibilityRole="button"
                  accessibilityState={{ selected: chosen.id === factor.id, disabled }}
                  aria-pressed={chosen.id === factor.id}
                  disabled={disabled}
                  onPress={() => { if (action.current) return; setSelection(factor.id); setCode(''); setError(null); }}
                  className={`min-h-12 justify-center rounded-xl border px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${chosen.id === factor.id ? 'border-mint-600 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                  <Text className="text-base text-ink-900 dark:text-ink-100">
                    {factor.friendly_name || `Authenticator ${index + 1}`}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Field ref={input} label="Authenticator code" value={code} error={error ?? undefined} {...authKeyboardSubmit}
            onChangeText={(value) => { setCode(authenticatorCodeInput(value)); setError(null); }}
            keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" returnKeyType="go"
            style={{ fontVariant: ['tabular-nums'] }}
            onSubmitEditing={() => { void verify(); }} editable={!disabled} />
          <AuthButton label={busy ? 'Verifying…' : 'Verify sign-in'} loading={busy}
            disabled={cancelling} onPress={() => { void verify(); }} />
        </>
      )}
      <AuthenticatorHelp disabled={disabled} />
      <CancelVerification invite={invite} reviewFamily={reviewFamily} {...cancellation}
        onCancelChange={(leaving) => {
          if (leaving) {
            setCode('');
            setBusy(false);
            setError(null);
          }
          cancellation.onCancelChange(leaving);
        }} />
    </AuthFrame>
  );
}
