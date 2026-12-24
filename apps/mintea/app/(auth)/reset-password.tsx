import { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, ScrollView, Text, View } from 'react-native';
import { Redirect, useIsFocused, useRouter } from 'expo-router';

import { useAuth } from '../../lib/auth';
import { ProfileAccess } from '../../components/ProfileAccess';
import { Button, Field, IconBadge, Loading, Screen, Title } from '../../components/ui';

const MIN_PASSWORD_LENGTH = 8;

/**
 * Where the emailed reset link lands.
 *
 * Supabase establishes a real session from the recovery token, so the guard
 * here is `isRecoveringPassword` rather than the absence of a session —
 * otherwise the user would be bounced straight to the dashboard with their old
 * password still in place.
 */
export default function ResetPassword() {
  const { session, sessionVersion, signOutStatus, isLoading, isRecoveringPassword, linkError } = useAuth();
  const focused = useIsFocused();
  const [startedInRecovery] = useState(isRecoveringPassword);

  // Let the auth subscription restore a cold email link before redirecting.
  if (isLoading) return <Loading />;
  // Drop the whole form on navigation, including both password fields.
  if (!focused) return null;
  if (!isRecoveringPassword && !startedInRecovery && (linkError || (!signOutStatus && sessionVersion === 0))) {
    return <ResetHelp signedIn={Boolean(session)} />;
  }
  if (!session) {
    return <Redirect href={signOutStatus
      ? { pathname: '/(auth)/sign-in', params: { status: signOutStatus } }
      : '/(auth)/sign-in'} />;
  }
  if (!isRecoveringPassword) return <Redirect href="/(tabs)/dashboard" />;

  return <RecoveryForm key={sessionVersion} />;
}

function ResetHelp({ signedIn }: { signedIn: boolean }) {
  const { clearLinkError } = useAuth();
  const router = useRouter();
  return (
    <Screen>
      <ScrollView contentContainerClassName="flex-grow justify-center px-6 py-8">
        <View className="w-full max-w-sm self-center gap-4">
          <IconBadge name="key-outline" size={48} />
          <Title>Get a new reset link</Title>
          <Text className="text-base leading-6 text-ink-700 dark:text-ink-200">
            {signedIn
              ? 'This link can’t reset your password. Sign out or switch accounts, then choose “Forgot your password?” to request another link.'
              : 'This reset link is missing, expired or already used. Request a new one and open it on the same device and browser.'}
          </Text>
          {signedIn ? (
            <Button label="Open Profile" onPress={() => {
              clearLinkError();
              router.replace({ pathname: '/(tabs)/settings', params: { section: 'profile' } });
            }} />
          ) : (
            <Button label="Request a reset link" onPress={() => {
              clearLinkError();
              router.replace('/(auth)/forgot-password');
            }} />
          )}
          <Button label={signedIn ? 'Continue to Mintea' : 'Back to sign in'} variant="secondary" onPress={() => {
            clearLinkError();
            router.replace(signedIn ? '/(tabs)/dashboard' : '/(auth)/sign-in');
          }} />
        </View>
      </ScrollView>
    </Screen>
  );
}

function RecoveryForm() {
  const { isUpdatingPassword, updatePassword } = useAuth();
  const focused = useIsFocused();
  const scroll = useRef<ScrollView>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [reviewingExit, setReviewingExit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const clear = () => {
      setPassword('');
      setConfirm('');
      setError(null);
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) clear(); };
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', restore);
    };
  }, []);

  const submit = async () => {
    if (!focused || isUpdatingPassword || reviewingExit) return;
    setError(null);

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    if (password !== confirm) {
      setError('Those passwords do not match.');
      return;
    }

    try {
      await updatePassword(password);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong.');
    }
  };

  return (
    <Screen>
      <ScrollView
        ref={scroll}
        automaticallyAdjustKeyboardInsets
        contentContainerClassName="flex-grow justify-center px-5 py-6"
        keyboardShouldPersistTaps="handled"
      >
        <View className="w-full max-w-sm self-center">
          <Title>Choose a new password</Title>
          <ProfileAccess
            recovery
            fromDashboard={false}
            busy={isUpdatingPassword}
            onReviewChange={setReviewingExit}
            revealReview={() => {
              Keyboard.dismiss();
              scroll.current?.scrollTo({ y: 0, animated: false });
            }}
          />

          <Field
            label="New password"
            accessibilityLabel="New password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            editable={!isUpdatingPassword && !reviewingExit}
            placeholder="••••••••"
            className="mb-4 mt-5"
          />

          <Field
            label="Confirm new password"
            accessibilityLabel="Confirm new password"
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="new-password"
            textContentType="newPassword"
            editable={!isUpdatingPassword && !reviewingExit}
            placeholder="••••••••"
            onSubmitEditing={submit}
            returnKeyType="go"
            error={error ?? undefined}
          />

          <Text className="text-sm text-ink-600 dark:text-ink-300 mt-1.5">
            Use at least {MIN_PASSWORD_LENGTH} characters. You’ll be signed in after saving.
          </Text>

          <Button
            label="Save password"
            onPress={submit}
            disabled={reviewingExit}
            loading={isUpdatingPassword}
            className="mt-6"
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
