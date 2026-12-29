import { familyInvitationsOpen } from '../../lib/familyLaunchScope';
import { useCallback, useRef, useState } from 'react';
import { BackHandler, Platform, Text, TextInput, View } from 'react-native';
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { useAuth } from '../../lib/auth';
import { PendingVerification } from '../../components/auth/VerificationExit';
import { FAMILY_SWITCH_RESUME, familySwitchDestination, normalizeSignInStatus, validateAuthEmail } from '../../lib/authFlow';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, authKeyboardSubmit, dismissNativeAuthKeyboard } from '../../components/auth/AuthFrame';
import { SignedInAccountHelp } from '../../components/auth/SignedInAccountHelp';
import { useClearOnLeave } from '../../components/auth/useClearOnLeave';
import { useEmailCooldown } from '../../components/auth/useEmailCooldown';
import { Field, Loading } from '../../components/ui';

export default function ForgotPassword() {
  const { session, isLoading, isRecoveringPassword, mfaStatus } = useAuth();
  const { setup } = useLocalSearchParams<{ setup?: string | string[] }>();
  const fromAccountInvite = Platform.OS === 'web' && setup === 'account-invite';
  if (isLoading) return <Loading label="Opening Mintea…" />;
  if (mfaStatus === 'checking') return <PendingVerification label="Opening Mintea…" />;
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (session && mfaStatus !== 'ready') return <Redirect href="/(auth)/verify-mfa" />;
  if (session) return <SignedInAccountHelp password />;
  return <ResetRequest key={fromAccountInvite ? 'account-invite' : 'reset'} setup={setup} fromAccountInvite={fromAccountInvite} />;
}

function ResetRequest({ setup, fromAccountInvite }: { setup?: string | string[]; fromAccountInvite: boolean }) {
  const { requestPasswordReset, resumedInvite, providers, authTask,
    passwordResetDraft, setPasswordResetDraft } = useAuth();
  const router = useRouter();
  const { resume, status: statusParam, task } = useLocalSearchParams<{ resume?: string; status?: string | string[]; task?: string }>();
  // The hint changes copy only. This uses the usual reset flow and never
  // creates a second account or accepts a provider password.
  const fromGoogle = setup === 'google' && !providers.includes('google');
  const linkLocation = Platform.OS === 'web' ? 'in this browser' : 'in Mintea on this device';
  const reviewFamily = familyInvitationsOpen && !fromAccountInvite && resume === FAMILY_SWITCH_RESUME;
  const status = fromAccountInvite ? null : normalizeSignInStatus(statusParam);
  const invite = familyInvitationsOpen && !fromAccountInvite && (reviewFamily || resume === 'family') ? resumedInvite : null;
  const input = useRef<TextInput>(null);
  const request = useRef<AbortController>(null);
  const [email, setEmail] = useState(fromAccountInvite ? '' : passwordResetDraft);
  const [touched, setTouched] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cooldown = useEmailCooldown(0, 'password-reset');

  useFocusEffect(useCallback(() => {
    if (!passwordResetDraft) return;
    if (!fromAccountInvite) setEmail(passwordResetDraft);
    setSentTo(null);
    setNotice(null);
    setError(null);
    setTouched(false);
    setPasswordResetDraft('');
  }, [fromAccountInvite, passwordResetDraft, setPasswordResetDraft]));

  const stopWaiting = useCallback(() => {
    const pending = request.current;
    if (!pending) return;
    request.current = null;
    pending.abort();
    setBusy(false);
  }, []);

  useClearOnLeave(stopWaiting);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web' || typeof task !== 'string') return;
    return () => {
      requestAnimationFrame(() => authTask.leaveWebSignIn(task, window.location));
    };
  }, [authTask, task]));

  const backToSignIn = useCallback(() => {
    stopWaiting();
    dismissNativeAuthKeyboard();
    router.dismissTo(reviewFamily ? familySwitchDestination('/(auth)/sign-in') : {
      pathname: '/(auth)/sign-in',
      ...(invite || status ? { params: {
        ...(invite ? { resume: 'family' } : {}),
        ...(status ? { status } : {}),
      } } : {}),
    });
  }, [invite, reviewFamily, router, status, stopWaiting]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      backToSignIn();
      return true;
    });
    return () => back.remove();
  }, [backToSignIn]));

  async function submit() {
    if (request.current || !cooldown.canResend()) return;
    setTouched(true);
    const address = sentTo ?? email.trim();
    if (validateAuthEmail(address)) {
      input.current?.focus();
      return;
    }
    const pending = new AbortController();
    request.current = pending;
    setError(null);
    setNotice(null);
    setBusy(true);
    dismissNativeAuthKeyboard();
    try {
      await requestPasswordReset(address, invite, pending.signal);
      if (request.current !== pending) return;
      setSentTo(address);
      if (sentTo) setNotice('If a Mintea account uses this address, check your inbox for the newest reset link.');
      cooldown.start();
    } catch (caught) {
      if (request.current === pending) {
        if (cooldown.applyThrottle(caught)) {
          setEmail(address);
          setSentTo(null);
        }
        setError(caught instanceof Error ? caught.message : 'Could not send a reset link. Try again.');
      }
    } finally {
      if (request.current === pending) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  if (sentTo) {
    return (
      <AuthFrame
        title="Check your inbox"
        glyph="mail-outline"
      >
        <Text className="text-base leading-6 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
          If a Mintea account uses <Text className="font-semibold text-ink-950 dark:text-ink-50">{sentTo}</Text>, check your inbox for a reset link.
          Open the newest link {linkLocation}. If it doesn’t arrive, check spam or use Help for account support.
        </Text>
        {error ? <AuthNotice error>{error}</AuthNotice> : null}
        {notice ? <AuthNotice>{notice}</AuthNotice> : null}
        <AuthButton label={cooldown.seconds ? `Resend in ${cooldown.seconds}s` : 'Resend reset link'}
          onPress={submit} loading={busy} disabled={cooldown.seconds > 0} secondary />
        <View className="flex-row flex-wrap justify-between gap-x-2">
          <AuthTextButton
            label="Use a different email"
            disabled={busy}
            onPress={() => { setSentTo(null); setEmail(''); setTouched(false); setError(null); setNotice(null); cooldown.clear(); }}
          />
          <AuthTextButton label="Back to sign in" onPress={backToSignIn} />
        </View>
        <AuthResourceLinks disabled={busy} />
      </AuthFrame>
    );
  }

  const emailError = touched ? validateAuthEmail(email) : undefined;
  return (
    <AuthFrame
      title={fromGoogle || fromAccountInvite ? 'Set a Mintea password' : 'Reset your password'}
      description={fromAccountInvite
        ? 'Enter the email that received the invitation. Request a reset link and open it in this browser to choose a password.'
        : fromGoogle
        ? `Enter the email you used with Google. Open the reset link ${linkLocation} to keep your existing Mintea account and history. Your Google password stays the same.`
        : 'Enter the email on your Mintea account. If you used Apple’s Hide My Email, enter the relay address Apple shared with Mintea.'}
      glyph="key-outline"
    >
      <Field
        ref={input}
        label="Email address"
        value={email}
        onChangeText={(value) => {
          if (value.trim().toLowerCase() !== email.trim().toLowerCase()) cooldown.clear();
          setEmail(value);
          setError(null);
        }}
        onBlur={() => { if (email) setTouched(true); }}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="email"
        textContentType="emailAddress"
        keyboardType="email-address"
        editable={!busy}
        {...authKeyboardSubmit}
        onSubmitEditing={submit}
        returnKeyType="go"
        {...(emailError ? { error: emailError } : {})}
      />
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthButton label={cooldown.seconds ? `Try again in ${cooldown.seconds}s` : 'Send reset link'}
        onPress={submit} loading={busy} disabled={cooldown.seconds > 0} />
      <View className="items-center">
        <AuthTextButton label="Back to sign in" onPress={backToSignIn} />
      </View>
      <AuthResourceLinks disabled={busy} />
    </AuthFrame>
  );
}
