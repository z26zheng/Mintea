import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';

import { AuthActionError } from '../../lib/auth';
import { validateAuthEmail } from '../../lib/authFlow';
import { Field } from '../ui';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks, AuthTextButton, authKeyboardSubmit, dismissNativeAuthKeyboard, type NativeAuthHome } from './AuthFrame';
import type { useEmailCooldown } from './useEmailCooldown';

export function RequestConfirmationLink({ linkError, initialEmail = '', nativeHome, familyPaste, cooldown,
  onSend, goToSignIn, backLabel = 'Go to sign in' }: {
  linkError?: string | null;
  initialEmail?: string;
  nativeHome?: NativeAuthHome | undefined;
  familyPaste?: boolean;
  cooldown: ReturnType<typeof useEmailCooldown>;
  backLabel?: string;
  onSend: (email: string) => Promise<void>;
  goToSignIn: () => void;
}) {
  const input = useRef<TextInput>(null);
  const submitting = useRef(false);
  const [email, setEmail] = useState(initialEmail);
  const [touched, setTouched] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const emailError = touched ? validateAuthEmail(email) : undefined;
  const noticeError = error ?? (sent ? null : linkError);
  const success = `If this address still needs confirmation, a new link is on its way. Open it ${Platform.OS === 'web' ? 'in this browser' : 'in Mintea on this device'}.`;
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
    submitting.current = true;
    setBusy(true);
    setError(null);
    setSent(false);
    dismissNativeAuthKeyboard();
    try {
      await onSend(email.trim());
      if (mounted.current) {
        cooldown.start();
        setSent(true);
      }
    } catch (caught) {
      if (mounted.current) setError(caught instanceof AuthActionError ? caught.message : 'Could not send the confirmation email. Try again.');
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <AuthFrame title={sent ? 'Check your inbox' : linkError ? 'Confirmation link unavailable' : 'Send a new confirmation email'}
      glyph="mail-outline" headingNotice={headingNotice} nativeHome={nativeHome ? { ...nativeHome, disabled: nativeHome.disabled || busy } : undefined}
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
      {familyPaste ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        After signing in, open Family → Join a family and paste your invitation again.
      </Text> : null}
      {sent ? <AuthNotice readWithHeading={Boolean(headingNotice)}>{success}</AuthNotice> : null}
      <AuthButton label={sendLabel} onPress={send} loading={busy} disabled={cooldown.seconds > 0} />
      <View className="items-center">
        <AuthTextButton label={backLabel} onPress={goToSignIn} disabled={busy} />
      </View>
      <AuthResourceLinks disabled={busy} />
    </AuthFrame>
  );
}
