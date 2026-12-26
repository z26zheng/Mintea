import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Redirect,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
  type Href,
} from 'expo-router';

import { useAuth } from '../../lib/auth';
import { normalizeSignInStatus, signInStatusCopy } from '../../lib/authFlow';
import { MinteaLockup } from '../../components/BrandMark';
import { Button, Field, Screen, Title } from '../../components/ui';

type Mode = 'sign-in' | 'sign-up';
type Submission = { kind: 'sign-in'; controller: AbortController; accepted: boolean } | { kind: 'sign-up' | 'google' };

const MIN_PASSWORD_LENGTH = 8;

export default function SignIn() {
  const { session, signIn, signUp, signInWithGoogle, signOutStatus, linkError, clearLinkError } =
    useAuth();
  const router = useRouter();
  const { mode: requestedMode, status: requestedStatus, invite: requestedInvite } =
    useLocalSearchParams<{
      mode?: string | string[];
      status?: string | string[];
      invite?: string | string[];
    }>();
  const inviteToken = Array.isArray(requestedInvite)
    ? requestedInvite[0] ?? ""
    : requestedInvite ?? "";
  const startsInSignUpMode = Array.isArray(requestedMode)
    ? requestedMode[0] === 'sign-up'
    : requestedMode === 'sign-up';
  const status = signOutStatus ?? normalizeSignInStatus(requestedStatus);
  const statusCopy = signInStatusCopy(status, Platform.OS === 'web');

  const [mode, setMode] = useState<Mode>(
    startsInSignUpMode ? 'sign-up' : 'sign-in',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(statusCopy?.notice ?? null);
  const [busy, setBusy] = useState<Submission['kind'] | 'finishing' | null>(null);
  const current = useRef<Submission | null>(null);
  const passwordInput = useRef<TextInput>(null);
  const refocus = useRef(false);

  const clearPassword = useCallback(() => {
    setPassword('');
    const submitted = current.current;
    if (!submitted || (submitted.kind === 'sign-in' && submitted.accepted)) return;
    current.current = null;
    if (submitted.kind === 'sign-in') submitted.controller.abort();
    setBusy(null);
  }, []);

  useFocusEffect(useCallback(() => {
    const leave = () => { refocus.current = false; clearPassword(); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) leave(); };
    if (Platform.OS === 'web') {
      window.addEventListener('pagehide', leave);
      window.addEventListener('pageshow', restore);
    }
    return () => {
      leave();
      if (Platform.OS === 'web') {
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('pageshow', restore);
      }
    };
  }, [clearPassword]));

  useLayoutEffect(() => {
    if (busy || !refocus.current) return;
    const focusPassword = () => {
      if (!refocus.current || current.current) return;
      refocus.current = false;
      passwordInput.current?.focus();
    };
    if (Platform.OS !== 'android') return focusPassword();
    // Android must apply editable=true before accepting the focus command.
    // An earlier command can leave the keyboard targeting the email field.
    const frame = requestAnimationFrame(focusPassword);
    return () => cancelAnimationFrame(frame);
  }, [busy]);

  if (session) {
    return inviteToken ? (
      <Redirect
        href={
          {
            pathname: "/family/accept",
            params: { token: inviteToken },
          } as unknown as Href
        }
      />
    ) : (
      <Redirect href="/(tabs)/dashboard" />
    );
  }

  const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const submit = async () => {
    if (current.current) return;
    setError(null);
    setNotice(null);
    clearLinkError();

    if (!looksLikeEmail) {
      setError('Enter a valid email address.');
      return;
    }

    if (password.length === 0) {
      setError('Enter your password.');
      return;
    }

    if (mode === 'sign-up' && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    const submitted: Submission = mode === 'sign-in'
      ? { kind: mode, controller: new AbortController(), accepted: false }
      : { kind: mode };
    refocus.current = false;
    if (Platform.OS === 'android') Keyboard.dismiss();
    current.current = submitted;
    setBusy(submitted.kind);

    try {
      if (submitted.kind === 'sign-in') {
        await signIn(email, password, { signal: submitted.controller.signal, accepted: () => {
          submitted.accepted = true;
          if (current.current === submitted) setBusy('finishing');
        } });
        // The auth listener flips `session`, and the redirect above takes over.
      } else {
        const result = await signUp(email, password, () => current.current === submitted);
        if (current.current !== submitted) return;

        if (result.status === 'confirmation-required') {
          setNotice(
            `We sent a confirmation link to ${email.trim()}. Click it, then sign in.`,
          );
          setMode('sign-in');
          setPassword('');
        }
      }
    } catch (caught) {
      if (current.current === submitted) setError(caught instanceof Error ? caught.message : 'Something went wrong.');
    } finally {
      if (current.current === submitted) {
        current.current = null;
        setBusy(null);
      }
    }
  };

  const cancelSignIn = () => {
    if (current.current?.kind !== 'sign-in' || current.current.accepted) return;
    refocus.current = true;
    clearPassword();
    setNotice('Sign-in canceled. Enter your password to try again.');
  };

  const switchMode = () => {
    if (current.current && (current.current.kind !== 'sign-in' || current.current.accepted)) return;
    refocus.current = false;
    clearPassword();
    setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in');
    setError(null);
    setNotice(null);
  };

  const openPasswordRecovery = () => {
    const submitted = current.current;
    if (submitted && (submitted.kind !== 'sign-in' || submitted.accepted)) return;
    refocus.current = false;
    clearPassword();
    if (Platform.OS !== 'web') Keyboard.dismiss();
    router.push('/(auth)/forgot-password');
  };

  return (
    <Screen>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1"
      >
        <ScrollView
          contentContainerClassName="flex-grow justify-center px-6 py-10"
          keyboardShouldPersistTaps="handled"
        >
          {/* Capped so the form doesn't stretch across a desktop window. */}
          <View className="w-full max-w-sm self-center">
            <View className="mb-10">
              <MinteaLockup subtitle="A calmer view of your money" />
            </View>

            <View className="mb-7">
              <Title>
                {mode === 'sign-in' ? 'Welcome back' : 'Create your account'}
              </Title>
              <Text className="text-base text-ink-500 dark:text-ink-400 mt-1.5">
                {mode === 'sign-in'
                  ? (statusCopy?.subtitle ??
                    'Sign in to see where your money went.')
                  : 'Track every account in one place.'}
              </Text>
            </View>

            <Field
              label="Email"
              accessibilityLabel="Email address"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              placeholder="you@example.com"
              className="mb-4"
              editable={!busy}
            />

            <Field
              key={mode}
              ref={passwordInput}
              label="Password"
              accessibilityLabel={mode === 'sign-in' ? 'Password' : 'Create password'}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete={
                mode === 'sign-in' ? 'current-password' : 'new-password'
              }
              textContentType={mode === 'sign-in' ? 'password' : 'newPassword'}
              placeholder={mode === 'sign-in' ? 'Enter your password' : 'Create a password'}
              onSubmitEditing={submit}
              returnKeyType="go"
              error={error ?? undefined}
              editable={!busy}
            />

            {mode === 'sign-up' ? (
              <Text className="text-xs text-ink-400 dark:text-ink-500 mt-1.5">
                At least {MIN_PASSWORD_LENGTH} characters.
              </Text>
            ) : null}

            {/* A dead confirmation or reset link fails outside any form, so
                say so here rather than leaving the user staring at a sign-in
                screen wondering whether the tap registered. */}
            {linkError ? (
              <View className="mt-4 p-3 rounded-xl border border-negative/40 bg-negative/10">
                <Text className="text-sm text-negative">{linkError}</Text>
              </View>
            ) : null}

            {notice ? (
              <View className="mt-4 p-3 rounded-xl bg-mint-50 dark:bg-mint-950 border border-mint-200 dark:border-mint-800">
                <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-mint-800 dark:text-mint-200">
                  {notice}
                </Text>
              </View>
            ) : null}

            <Button
              label={busy === 'finishing' ? 'Finishing sign-in…' : mode === 'sign-in' ? 'Sign in' : 'Create account'}
              onPress={submit}
              loading={busy === mode || busy === 'finishing'}
              disabled={busy === 'google'}
              className="mt-6"
            />
            {busy === 'sign-in' ? <Button label="Cancel sign-in" variant="secondary" onPress={cancelSignIn} className="mt-2" /> : null}

            {/* Native needs an in-app browser session and a deep link back,
                which is a dependency and a rebuild away; hidden rather than
                offered and broken. */}
            {Platform.OS === 'web' ? (
              <>
                <View className="my-5 flex-row items-center gap-3">
                  <View className="h-px flex-1 bg-ink-200 dark:bg-ink-800" />
                  <Text className="text-xs text-ink-400 dark:text-ink-500">or</Text>
                  <View className="h-px flex-1 bg-ink-200 dark:bg-ink-800" />
                </View>

                <Button
                  label={statusCopy?.googleLabel ?? 'Continue with Google'}
                  variant="secondary"
                  loading={busy === 'google'}
                  disabled={Boolean(busy && busy !== 'google')}
                  onPress={async () => {
                    if (current.current) return;
                    const submitted: Submission = { kind: 'google' };
                    current.current = submitted;
                    setError(null);
                    setNotice(null);
                    setPassword('');
                    setBusy('google');
                    try {
                      // Resolves by navigating away, so `busy` is only ever
                      // cleared on failure.
                      await signInWithGoogle();
                    } catch (caught) {
                      if (current.current !== submitted) return;
                      setError(
                        caught instanceof Error
                          ? caught.message
                          : 'Could not reach Google',
                      );
                      current.current = null;
                      setBusy(null);
                    }
                  }}
                />
              </>
            ) : null}

            {mode === 'sign-in' ? (
              <Pressable
                onPress={openPasswordRecovery}
                disabled={busy === 'google' || busy === 'finishing'}
                accessibilityRole="link"
                className="mt-4 self-center py-1"
              >
                <Text className="text-sm text-ink-500 dark:text-ink-400">
                  Forgot your password?
                </Text>
              </Pressable>
            ) : null}

            {Platform.OS !== 'web' ? (
              <View className="mt-4 gap-2">
                <Text className="text-center text-sm leading-5 text-ink-700 dark:text-ink-200">
                  Used Google on the web? Use the same email to keep your existing Mintea account and history.
                  Open the reset link on this device.
                </Text>
                <Button
                  label="Set a Mintea password"
                  variant="secondary"
                  onPress={openPasswordRecovery}
                  disabled={Boolean(busy && busy !== 'sign-in')}
                  className="!h-auto min-h-12 py-2"
                />
              </View>
            ) : null}

            <Pressable
              onPress={switchMode}
              disabled={Boolean(busy && busy !== 'sign-in')}
              className="mt-5 self-center py-1"
              accessibilityRole="button"
            >
              <Text className="text-sm text-ink-500 dark:text-ink-400">
                {mode === 'sign-in'
                  ? "Don't have an account? "
                  : 'Already have an account? '}
                <Text className="font-semibold text-mint-600 dark:text-mint-400">
                  {mode === 'sign-in' ? 'Sign up' : 'Sign in'}
                </Text>
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
