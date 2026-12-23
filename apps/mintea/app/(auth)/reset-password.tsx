import { useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, dismissNativeAuthKeyboard } from '../../components/auth/AuthFrame';
import { useClearOnLeave } from '../../components/auth/useClearOnLeave';
import { AuthPasswordField } from '../../components/auth/AuthPasswordField';
import { SignedInAccountHelp } from '../../components/auth/SignedInAccountHelp';
import { FinishSignIn } from '../../components/auth/FinishSignIn';
import { Loading } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { PendingVerification } from '../../components/auth/VerificationExit';
import { completedPasswordReset, MIN_PASSWORD_LENGTH, validateAuthPassword, type PasswordResetCompletion } from '../../lib/authFlow';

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
  const { session, isLoading, isRecoveringPassword, mfaStatus, updatePassword, signOut, authReturn, authTask, linkError, resumeInvite } = useAuth();
  const router = useRouter();
  const passwordInput = useRef<TextInput>(null);
  const confirmInput = useRef<TextInput>(null);
  const submitting = useRef(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [confirmationTouched, setConfirmationTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'cancel' | null>(null);
  const [updated, setUpdated] = useState<PasswordResetCompletion | null>(null);

  function clearPasswords() {
    setPassword('');
    setConfirmation('');
    setPasswordTouched(false);
    setConfirmationTouched(false);
  }

  useClearOnLeave(clearPasswords);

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
  if (busy === 'save' && session && !isRecoveringPassword) return <Loading label="Saving your password…" />;

  if (session && !isRecoveringPassword) return <SignedInAccountHelp password linkError={linkError} />;
  const invite = authReturn?.flow === 'recovery' ? authReturn.invite : null;
  if (!session) {
    return (
      <AuthFrame
        title="Get a new reset link"
        description={linkError ? undefined : 'Open the link in your reset email to choose a new password.'}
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
          <AuthTextButton label="Back to sign in" onPress={backToSignIn} />
        </View>
        <AuthResourceLinks />
      </AuthFrame>
    );
  }

  function backToSignIn() {
    resumeInvite(invite);
    router.replace({
      pathname: '/(auth)/sign-in',
      ...(invite ? { params: { resume: 'family' } } : {}),
    });
  }

  async function submit() {
    if (submitting.current || !session) return;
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

  async function cancel() {
    if (submitting.current) return;
    submitting.current = true;
    setError(null);
    setBusy('cancel');
    clearPasswords();
    dismissNativeAuthKeyboard();
    try {
      await signOut();
      backToSignIn();
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  const passwordError = passwordTouched ? validateAuthPassword(password, true) : undefined;
  const confirmError = confirmationTouched ? validateConfirmation(password, confirmation) : undefined;
  return (
    <AuthFrame title="Choose a new password" glyph="lock-closed-outline">
      <AuthPasswordField
        ref={passwordInput}
        label="New password"
        value={password}
        onChangeText={(value) => { setPassword(value); setError(null); }}
        onBlur={() => { if (password) setPasswordTouched(true); }}
        autoComplete="new-password"
        textContentType="newPassword"
        editable={!busy}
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
        editable={!busy}
        onSubmitEditing={submit}
        returnKeyType="go"
        error={confirmError}
      />
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthButton label="Save password" onPress={submit} loading={busy === 'save'} disabled={busy === 'cancel'} />
      <View className="items-center">
        <AuthTextButton label="Cancel and sign out" onPress={cancel} disabled={Boolean(busy)} />
      </View>
    </AuthFrame>
  );
}
