import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Platform, TextInput, View } from 'react-native';
import { Redirect, useFocusEffect, useIsFocused, useRouter } from 'expo-router';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, dismissNativeAuthKeyboard } from '../../components/auth/AuthFrame';
import { useClearOnLeave } from '../../components/auth/useClearOnLeave';
import { AuthPasswordField } from '../../components/auth/AuthPasswordField';
import { SignedInAccountHelp } from '../../components/auth/SignedInAccountHelp';
import { FinishSignIn } from '../../components/auth/FinishSignIn';
import { Loading } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { PendingVerification } from '../../components/auth/VerificationExit';
import { completedPasswordReset, MIN_PASSWORD_LENGTH, validateAuthPassword, type PasswordResetCompletion, type SignInStatus } from '../../lib/authFlow';

function validateConfirmation(password: string, confirmation: string): string | undefined {
  if (!confirmation) return 'Confirm your new password.';
  if (confirmation !== password) return 'Those passwords do not match.';
}

export default function ResetPassword() {
  const { sessionScope } = useAuth();
  const [form, setForm] = useState(() => ({ scope: sessionScope, revision: 0 }));
  // A different recovery can arrive while this route stays focused in another
  // browser window. Retire the old form before rendering the replacement.
  if (form.scope !== sessionScope) {
    setForm({ scope: sessionScope, revision: form.revision + 1 });
    return null;
  }
  return <PasswordResetForm key={form.revision} />;
}

function PasswordResetForm() {
  const {
    session, isLoading, isRecoveringPassword, isUpdatingPassword, isSigningOut, mfaStatus,
    updatePassword, signOut, authReturn, authTask, linkError, resumeInvite, dismissExitWarning,
  } = useAuth();
  const router = useRouter();
  const focused = useIsFocused();
  const passwordInput = useRef<TextInput>(null);
  const confirmInput = useRef<TextInput>(null);
  const submitting = useRef(false);
  const activeReview = useRef<{ status: SignInStatus } | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [confirmationTouched, setConfirmationTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'exit' | null>(null);
  const [review, setReview] = useState<typeof activeReview.current>(null);
  const [updated, setUpdated] = useState<PasswordResetCompletion | null>(null);
  const saving = busy === 'save' || isUpdatingPassword;
  const leaving = busy === 'exit' || isSigningOut;

  function clearPasswords() {
    setPassword('');
    setConfirmation('');
    setPasswordTouched(false);
    setConfirmationTouched(false);
  }

  useClearOnLeave(() => {
    clearPasswords();
    activeReview.current = null;
    setReview(null);
    setError(null);
  });

  const cancelReview = useCallback(() => {
    if (submitting.current || leaving || !activeReview.current) return;
    if (error && Platform.OS === 'web') dismissExitWarning();
    activeReview.current = null;
    setReview(null);
    setError(null);
  }, [dismissExitWarning, error, leaving]);

  useFocusEffect(useCallback(() => {
    if (!review || !isRecoveringPassword || isLoading || mfaStatus !== 'ready') return;
    if (Platform.OS === 'web') {
      const escape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        cancelReview();
      };
      window.addEventListener('keydown', escape);
      return () => window.removeEventListener('keydown', escape);
    }
    if (Platform.OS === 'android') {
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        cancelReview();
        return true;
      });
      return () => back.remove();
    }
  }, [cancelReview, isLoading, isRecoveringPassword, mfaStatus, review]));

  const completed = completedPasswordReset(updated, session?.user.id, authTask.getEpoch(), isRecoveringPassword);
  useEffect(() => {
    if (completed?.invite && mfaStatus !== 'ready') resumeInvite(completed.invite);
  }, [completed, mfaStatus, resumeInvite]);

  if (isLoading) return <Loading label={completed ? 'Finishing sign-in…' : 'Checking your reset link…'} />;
  if (mfaStatus === 'checking') return <PendingVerification label={completed ? 'Finishing sign-in…' : 'Checking your reset link…'} invite={completed?.invite} />;
  if (session && mfaStatus !== 'ready') {
    return <Redirect href="/(auth)/verify-mfa" />;
  }
  if (completed) return <FinishSignIn invite={completed.invite} />;
  if (saving && session && !isRecoveringPassword) return <Loading label="Saving your password…" />;

  if (session && !isRecoveringPassword) return <SignedInAccountHelp password linkError={linkError} />;
  const invite = authReturn?.flow === 'recovery' ? authReturn.invite : null;
  if (!session) {
    return (
      <AuthFrame
        title="Get a new reset link"
        description={linkError ? `Request a new link and open it ${Platform.OS === 'web' ? 'in this browser' : 'on this device'}.`
          : 'Open the link in your reset email to choose a new password.'}
        glyph="key-outline"
      >
        {linkError ? <AuthNotice error>{linkError}</AuthNotice> : null}
        <AuthButton
          label="Request a reset link"
          onPress={() => {
            resumeInvite(invite);
            router.replace({
              pathname: '/(auth)/forgot-password',
              ...(invite ? { params: { resume: 'family' } } : {}),
            });
          }}
        />
        <View className="items-center">
          <AuthTextButton label="Back to sign in" onPress={() => backToSignIn()} />
        </View>
        <AuthResourceLinks />
      </AuthFrame>
    );
  }

  function backToSignIn(status?: SignInStatus) {
    resumeInvite(invite);
    router.replace({
      pathname: '/(auth)/sign-in',
      ...(invite || status ? { params: {
        ...(invite ? { resume: 'family' } : {}),
        ...(status ? { status } : {}),
      } } : {}),
    });
  }

  async function submit() {
    if (!focused || !session || submitting.current || saving || leaving || activeReview.current) return;
    setPasswordTouched(true);
    setConfirmationTouched(true);
    if (validateAuthPassword(password, true)) {
      passwordInput.current?.focus();
      return;
    }
    if (validateConfirmation(password, confirmation)) {
      confirmInput.current?.focus();
      return;
    }
    submitting.current = true;
    setError(null);
    setBusy('save');
    dismissNativeAuthKeyboard();
    const epoch = authTask.getEpoch();
    try {
      await updatePassword(password);
      clearPasswords();
      setUpdated({ userId: session.user.id, epoch, invite });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save your password. Try again.');
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  function reviewExit(status: SignInStatus) {
    if (!focused || submitting.current || saving || leaving || activeReview.current) return;
    const next = { status };
    activeReview.current = next;
    setReview(next);
    setError(null);
    dismissNativeAuthKeyboard();
  }

  async function confirmExit(decision: NonNullable<typeof review>) {
    if (!focused || submitting.current || saving || leaving || activeReview.current !== decision) return;
    submitting.current = true;
    setError(null);
    setBusy('exit');
    clearPasswords();
    try {
      await authTask.endSession(decision.status, signOut);
      if (authTask.signInStatus() === decision.status) backToSignIn(decision.status);
    } catch {
      if (activeReview.current === decision) setError('Could not sign out. Try again.');
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  if (review) {
    const switching = review.status === 'switch-account';
    return (
      <AuthFrame title={switching ? 'Switch accounts?' : 'Sign out of Mintea?'} glyph="log-out-outline"
        description={session.user.email}>
        <View className="gap-3" onAccessibilityEscape={cancelReview}>
          <AuthNotice>
            {Platform.OS === 'web' ? 'You’ll sign out in all tabs at this Mintea web address.' : 'You’ll sign out on this device.'}
            {' Leaving will discard your password draft. Request a new reset link to start again.'}
            {switching ? ' You can then sign in to another Mintea account.' : ''}
          </AuthNotice>
          {error ? <AuthNotice error>{error}</AuthNotice> : null}
          <AuthButton label={switching ? 'Switch account' : 'Sign out'}
            onPress={() => confirmExit(review)} loading={leaving} disabled={saving} />
          <AuthButton label="Cancel" onPress={cancelReview} secondary disabled={leaving} />
        </View>
      </AuthFrame>
    );
  }

  const passwordError = passwordTouched ? validateAuthPassword(password, true) : undefined;
  const confirmError = confirmationTouched ? validateConfirmation(password, confirmation) : undefined;
  return (
    <AuthFrame title="Choose a new password" glyph="lock-closed-outline"
      description={session.user.email ? `Resetting the password for ${session.user.email}` : undefined}>
      <AuthPasswordField
        ref={passwordInput}
        label="New password"
        value={password}
        onChangeText={(value) => { setPassword(value); setError(null); }}
        onBlur={() => { if (password) setPasswordTouched(true); }}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!saving && !leaving}
        onSubmitEditing={() => {
          setPasswordTouched(true);
          if (!validateAuthPassword(password, true)) confirmInput.current?.focus();
        }}
        returnKeyType="next"
        error={passwordError}
        description={`At least ${MIN_PASSWORD_LENGTH} characters.`}
      />
      <AuthPasswordField
        ref={confirmInput}
        label="Confirm new password"
        value={confirmation}
        onChangeText={(value) => { setConfirmation(value); setError(null); }}
        onBlur={() => { if (confirmation) setConfirmationTouched(true); }}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!saving && !leaving}
        onSubmitEditing={submit}
        returnKeyType="go"
        error={confirmError}
      />
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthButton label="Save password" onPress={submit} loading={saving} disabled={leaving} />
      <View className="flex-row flex-wrap justify-center gap-x-2">
        <AuthTextButton label="Switch account" onPress={() => reviewExit('switch-account')} disabled={saving || leaving} />
        <AuthTextButton label="Sign out" onPress={() => reviewExit('signed-out')} disabled={saving || leaving} />
      </View>
    </AuthFrame>
  );
}
