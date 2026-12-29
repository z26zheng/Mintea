import { useEffect, useRef, useState } from 'react';
import { addEventListener } from 'expo-linking';
import { useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { AccessibilityInfo, Platform, Text } from 'react-native';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from '../../../components/auth/AuthFrame';
import { profileIdentityHref } from '../../../lib/appDestinations';
import { useAuth } from '../../../lib/auth';
import { isNativeEmailChangePath } from '../../../lib/signInEmailChange';

type EmailCheck = { scope: object; status: 'checking' | 'pending' | 'clear' | 'error' };
const checkMessages: Record<EmailCheck['status'], string> = {
  checking: 'Checking this account…',
  pending: 'This signed-in account still has a pending email change.',
  clear: 'This signed-in account has no pending email change. Check the current address in Profile.',
  error: 'Couldn’t check this account. Try again or check your sign-in email in Settings.',
};

export default function EmailChangeReturn() {
  const { session, isLoading, sessionScope, canChangeSignInEmail, checkSignInEmail } = useAuth();
  const { status } = useLocalSearchParams<{ status?: string | string[] }>();
  const router = useRouter();
  const focused = useIsFocused();
  const [checked, setChecked] = useState<EmailCheck | null>(null);
  const request = useRef<object | null>(null);
  const unavailable = status === 'unavailable';
  const canCheck = focused && !isLoading && !unavailable && canChangeSignInEmail;

  useEffect(() => {
    let active = true;
    const clear = () => {
      if (!active) return;
      request.current = null;
      setChecked(null);
    };
    // Both inbox links open the same native route. A warm return can keep
    // this screen mounted. Clear any earlier account check on a new return.
    clear();
    const links = Platform.OS === 'web' ? null : addEventListener('url', ({ url }) => {
      if (isNativeEmailChangePath(url)) clear();
    });
    return () => {
      active = false;
      request.current = null;
      links?.remove();
    };
  }, [canCheck, sessionScope]);

  async function check() {
    if (!canCheck || request.current) return;
    const current = {};
    request.current = current;
    setChecked({ scope: sessionScope, status: 'checking' });
    const answer = await checkSignInEmail().catch(() => null);
    if (request.current !== current) return;
    request.current = null;
    setChecked({ scope: sessionScope, status: !answer ? 'error' : answer.pendingEmail ? 'pending' : 'clear' });
  }

  const result = canCheck && checked?.scope === sessionScope ? checked : null;
  const message = result ? checkMessages[result.status] : '';
  useEffect(() => {
    if (Platform.OS === 'ios' && result && result.status !== 'checking') {
      AccessibilityInfo.announceForAccessibility(checkMessages[result.status]);
    }
  }, [result]);

  return (
    <AuthFrame title={unavailable ? 'This email change link is unavailable' : 'Check your sign-in email'} glyph="mail-outline"
      description={unavailable
        ? 'This link may have expired or already been used. For the intended account, open Settings → Access → Sign-in email and choose Check email status before requesting new links.'
        : 'Confirm the change from both inboxes. After both are confirmed, use the new address the next time you sign in.'}>
      {canCheck ? <>
        <AuthNotice>Check this sign-in only if it’s the account whose email you’re changing. Use Profile to switch accounts.</AuthNotice>
        {/* The status shows progress while the check button keeps its focus. */}
        <AuthButton label="Check this account" onPress={() => { void check(); }} />
        <Text accessibilityLiveRegion={Platform.OS === 'android' ? 'polite' : undefined}
          aria-live={Platform.OS === 'web' ? 'polite' : undefined}
          aria-atomic={Platform.OS === 'web' ? true : undefined}
          className={message ? `rounded-xl border p-3 text-sm leading-5 web:[overflow-wrap:anywhere] ${result?.status === 'error'
            ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200'
            : 'border-mint-200 bg-mint-50 text-mint-900 dark:border-mint-900 dark:bg-mint-950 dark:text-mint-200'}`
            : 'absolute h-px w-px overflow-hidden'}>
          {message}
        </Text>
      </> : null}
      <AuthButton label={session ? 'Open Profile' : 'Continue to sign in'} secondary={canCheck} disabled={isLoading} onPress={() => {
        request.current = null;
        setChecked(null);
        router.replace(session ? profileIdentityHref : '/(auth)/sign-in');
      }} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}
