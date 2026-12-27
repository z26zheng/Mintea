import { useEffect, useRef, useState } from 'react';
import { addEventListener } from 'expo-linking';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from '../../../components/auth/AuthFrame';
import { profileIdentityHref } from '../../../lib/appDestinations';
import { useAuth } from '../../../lib/auth';
import { isNativeEmailChangePath } from '../../../lib/signInEmailChange';

type EmailCheck = { scope: object; status: 'checking' | 'pending' | 'clear' | 'error' };

export default function EmailChangeReturn() {
  const { session, isLoading, sessionScope, canChangeSignInEmail, checkSignInEmail } = useAuth();
  const { status } = useLocalSearchParams<{ status?: string | string[] }>();
  const router = useRouter();
  const [checked, setChecked] = useState<EmailCheck | null>(null);
  const request = useRef<object | null>(null);
  const unavailable = status === 'unavailable';
  const canCheck = !isLoading && !unavailable && canChangeSignInEmail;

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

  const result = canCheck && checked?.scope === sessionScope ? checked.status : null;
  return (
    <AuthFrame title={unavailable ? 'This email change link is unavailable' : 'Check your sign-in email'} glyph="mail-outline"
      description={unavailable
        ? 'This link may have expired or already been used. Check the sign-in email for the intended account in Settings before requesting a new change.'
        : 'Confirm the change from both inboxes. After both are confirmed, use the new address the next time you sign in.'}>
      {canCheck ? <>
        <AuthNotice>Check this sign-in only if it’s the account whose email you’re changing. Use Profile to switch accounts.</AuthNotice>
        {result === 'error' ? <AuthNotice error>Couldn’t check this account. Try again or check your sign-in email in Settings.</AuthNotice> : null}
        {result === 'pending' ? <AuthNotice>This signed-in account still has a pending email change.</AuthNotice> : null}
        {result === 'clear' ? <AuthNotice>This signed-in account has no pending email change. Check the current address in Profile.</AuthNotice> : null}
        <AuthButton label="Check this account" onPress={() => { void check(); }} loading={result === 'checking'} />
      </> : null}
      <AuthButton label={session ? 'Open Profile' : 'Continue to sign in'} secondary={canCheck} disabled={isLoading} onPress={() => {
        router.replace(session ? profileIdentityHref : '/(auth)/sign-in');
      }} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}
