import { useRef, useState } from 'react';
import { Platform, TextInput, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, authKeyboardSubmit, dismissNativeAuthKeyboard } from '../../../components/auth/AuthFrame';
import { SignedInAccountHelp } from '../../../components/auth/SignedInAccountHelp';
import { FinishSignIn } from '../../../components/auth/FinishSignIn';
import { useEmailCooldown } from '../../../components/auth/useEmailCooldown';
import { Field, Loading } from '../../../components/ui';
import { AuthActionError, useAuth } from '../../../lib/auth';
import { familySwitchDestination, validateAuthEmail } from '../../../lib/authFlow';

export default function AuthCallback() {
  const router = useRouter();
  const { session, isLoading, isRecoveringPassword, mfaStatus, authReturn, linkError, resumeInvite, clearLinkError,
    resendConfirmation } = useAuth();

  if (isLoading || mfaStatus === 'checking') return <Loading label="Finishing sign in…" />;
  if (session && mfaStatus !== 'ready') return <Redirect href={authReturn?.reviewFamily
    ? familySwitchDestination('/(auth)/verify-mfa') : '/(auth)/verify-mfa'} />;
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (authReturn?.outcome === 'success' && session) {
    return <FinishSignIn invite={authReturn.invite} reviewFamily={authReturn.reviewFamily} />;
  }

  if (session) return <SignedInAccountHelp linkError={linkError} />;
  const isSignup = authReturn?.flow === 'signup';
  const invite = authReturn?.invite ?? null;
  function goToSignIn() {
    clearLinkError();
    resumeInvite(invite);
    router.replace(authReturn?.reviewFamily ? familySwitchDestination('/(auth)/sign-in') : {
      pathname: '/(auth)/sign-in',
      ...(invite ? { params: { resume: 'family' } } : {}),
    });
  }

  if (isSignup && authReturn.outcome === 'failed' && linkError) {
    return (
      <RequestConfirmationLink
        linkError={linkError}
        onSend={(email) => resendConfirmation(email, invite)}
        goToSignIn={goToSignIn}
      />
    );
  }

  const googleIncomplete = authReturn?.flow === 'oauth' && authReturn.outcome === 'failed';
  const title = googleIncomplete ? 'Google sign-in didn’t finish'
    : isSignup ? 'Confirm your email' : 'Continue to Mintea';
  return (
    <AuthFrame
      title={title}
      description={googleIncomplete ? undefined : 'Sign in to open your account.'}
      glyph={isSignup ? 'mail-outline' : 'person-outline'}
    >
      {linkError ? <AuthNotice error={!googleIncomplete}>{linkError}</AuthNotice> : null}
      <AuthButton label="Go to sign in" onPress={goToSignIn} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}

function RequestConfirmationLink({ linkError, onSend, goToSignIn }: {
  linkError: string;
  onSend: (email: string) => Promise<void>;
  goToSignIn: () => void;
}) {
  const input = useRef<TextInput>(null);
  const submitting = useRef(false);
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cooldown = useEmailCooldown();
  const emailError = touched ? validateAuthEmail(email) : undefined;
  const noticeError = error ?? (sent ? null : linkError);
  const sendLabel = cooldown.seconds > 0 ? `Resend in ${cooldown.seconds}s`
    : sent ? 'Resend confirmation email' : 'Send confirmation email';

  async function send() {
    if (submitting.current || !cooldown.canResend()) return;
    setTouched(true);
    if (validateAuthEmail(email)) {
      input.current?.focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    setSent(false);
    dismissNativeAuthKeyboard();
    try {
      await onSend(email.trim());
      cooldown.start();
      setSent(true);
    } catch (caught) {
      setError(caught instanceof AuthActionError ? caught.message : 'Could not send the confirmation email. Try again.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthFrame title="Confirmation link unavailable" glyph="mail-outline"
      description="Enter the email address you used to create your account.">
      {noticeError ? <AuthNotice error>{noticeError}</AuthNotice> : null}
      <Field
        ref={input}
        label="Email address"
        value={email}
        onChangeText={(value) => { setEmail(value); setError(null); setSent(false); }}
        onBlur={() => { if (email) setTouched(true); }}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        autoComplete="email"
        textContentType="emailAddress"
        keyboardType="email-address"
        editable={!busy}
        {...authKeyboardSubmit}
        onSubmitEditing={send}
        returnKeyType="go"
        {...(emailError ? { error: emailError } : {})}
      />
      {sent ? (
        <AuthNotice>
          If this address still needs confirmation, a new link is on its way.
          Open it {Platform.OS === 'web' ? 'in this browser' : 'on this device'}.
        </AuthNotice>
      ) : null}
      <AuthButton label={sendLabel} onPress={send} loading={busy} disabled={cooldown.seconds > 0} />
      <View className="items-center">
        <AuthTextButton label="Go to sign in" onPress={goToSignIn} disabled={busy} />
      </View>
      <AuthResourceLinks disabled={busy} />
    </AuthFrame>
  );
}
