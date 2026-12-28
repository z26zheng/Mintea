import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { BackHandler, Platform, Text, TextInput, View } from 'react-native';

import { AuthActionError } from '../../lib/auth';
import { validateAuthEmail } from '../../lib/authFlow';
import { Field } from '../ui';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, authKeyboardSubmit, dismissNativeAuthKeyboard, type NativeAuthHome } from './AuthFrame';
import { useClearOnLeave } from './useClearOnLeave';
import type { useEmailCooldown } from './useEmailCooldown';

export function RequestConfirmationLink({ linkError, initialEmail = '', nativeHome, familyPaste, cooldown,
  onSend, goToSignIn, backLabel = 'Go to sign in' }: {
  linkError?: string | null;
  initialEmail?: string;
  nativeHome?: NativeAuthHome | undefined;
  familyPaste?: boolean;
  cooldown: ReturnType<typeof useEmailCooldown>;
  backLabel?: string;
  onSend: (email: string, signal: AbortSignal) => Promise<void>;
  goToSignIn: () => void;
}) {
  const input = useRef<TextInput>(null);
  const submitting = useRef<AbortController | null>(null);
  const [email, setEmail] = useState(initialEmail);
  const [touched, setTouched] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stopWaiting = useCallback(() => {
    const pending = submitting.current;
    if (!pending) return;
    submitting.current = null;
    pending.abort();
    setBusy(false);
  }, []);
  useClearOnLeave(stopWaiting);

  const backToSignIn = useCallback(() => {
    stopWaiting();
    dismissNativeAuthKeyboard();
    goToSignIn();
  }, [goToSignIn, stopWaiting]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      backToSignIn();
      return true;
    });
    return () => back.remove();
  }, [backToSignIn]));

  const emailError = touched ? validateAuthEmail(email) : undefined;
  const noticeError = error ?? (sent ? null : linkError);
  const linkLocation = Platform.OS === 'web' ? 'in this browser' : 'in Mintea on this device';
  const success = `If this address still needs confirmation, look for a Mintea email. Open the newest link ${linkLocation}.`;
  const headingNotice = sent && Platform.OS === 'ios' ? success : null;
  const sendLabel = cooldown.seconds > 0 ? `Resend in ${cooldown.seconds}s`
    : sent ? 'Resend confirmation email' : 'Send confirmation email';

  async function send() {
    if (submitting.current || !cooldown.canResend()) return;
    setTouched(true);
    if (validateAuthEmail(email)) {
      input.current?.focus();
      return;
    }
    const pending = new AbortController();
    submitting.current = pending;
    setBusy(true);
    setError(null);
    setSent(false);
    dismissNativeAuthKeyboard();
    try {
      await onSend(email.trim(), pending.signal);
      if (submitting.current === pending) {
        cooldown.start();
        setSent(true);
      }
    } catch (caught) {
      if (submitting.current === pending) {
        cooldown.applyThrottle(caught);
        setError(caught instanceof AuthActionError ? caught.message : 'Could not send the confirmation email. Try again.');
      }
    } finally {
      if (submitting.current === pending) {
        submitting.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <AuthFrame title={sent ? 'Check your inbox' : linkError ? 'Confirmation link unavailable' : 'Send a new confirmation email'}
      glyph="mail-outline" headingNotice={headingNotice} nativeHome={nativeHome ? { ...nativeHome, disabled: nativeHome.disabled || busy } : undefined}
      description={sent ? undefined : 'Enter the email address you used to create your account.'}>
      {noticeError ? <AuthNotice error>{noticeError}</AuthNotice> : null}
      {linkError && !sent ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Already confirmed your address? Go to sign in. If you still need to confirm, request a new link here and open it {linkLocation}.
      </Text> : null}
      <Field
        ref={input}
        label="Email address"
        value={email}
        onChangeText={(value) => {
          if (value.trim().toLowerCase() !== email.trim().toLowerCase()) cooldown.clear();
          setEmail(value);
          setError(null);
          setSent(false);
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
        onSubmitEditing={send}
        returnKeyType="go"
        {...(emailError ? { error: emailError } : {})}
      />
      {familyPaste ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        After signing in, open Family → Join a family and paste your invitation again.
      </Text> : null}
      {sent || Platform.OS === 'web' ? (
        <AuthNotice readWithHeading={Boolean(headingNotice)}>{sent ? success : ''}</AuthNotice>
      ) : null}
      <AuthButton label={sendLabel} onPress={send} loading={busy} disabled={cooldown.seconds > 0} />
      <View className="items-center">
        <AuthTextButton label={backLabel} onPress={backToSignIn} />
      </View>
      <AuthResourceLinks disabled={busy} />
    </AuthFrame>
  );
}
