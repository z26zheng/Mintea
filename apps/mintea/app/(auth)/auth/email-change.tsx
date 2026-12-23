import { useEffect, useState } from 'react';
import { addEventListener } from 'expo-linking';
import { useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from '../../../components/auth/AuthFrame';
import { useAuth } from '../../../lib/auth';
import { isNativeEmailChangePath, type SignInEmailStatus } from '../../../lib/signInEmailChange';

export default function EmailChangeReturn() {
  const { session, sessionScope, canChangeSignInEmail, checkSignInEmail } = useAuth();
  const router = useRouter();
  const [checked, setChecked] = useState<{ scope: object; status: SignInEmailStatus | null } | null>(null);

  useEffect(() => {
    if (!canChangeSignInEmail) return;
    let active = true;
    let latest = 0;
    const check = () => {
      if (!active) return;
      const request = ++latest;
      setChecked(null);
      const finish = (status: SignInEmailStatus | null) => {
        if (active && request === latest) setChecked({ scope: sessionScope, status });
      };
      void checkSignInEmail().then(finish, () => finish(null));
    };
    // Both inbox links open the same native route. A warm return can keep
    // this screen mounted. Use the URL only to identify the return path.
    const links = Platform.OS === 'web' ? null : addEventListener('url', ({ url }) => {
      if (isNativeEmailChangePath(url)) check();
    });
    check();
    return () => {
      active = false;
      links?.remove();
    };
  }, [canChangeSignInEmail, checkSignInEmail, sessionScope]);

  const result = canChangeSignInEmail && checked?.scope === sessionScope ? checked : null;
  return (
    <AuthFrame title="Check your sign-in email" glyph="mail-outline"
      description="Confirm the change from both email addresses. After both are confirmed, use the new address the next time you sign in.">
      {result ? !result.status ? (
        <AuthNotice error>Couldn’t check this account. Try Check email status in Settings.</AuthNotice>
      ) : (
        <AuthNotice>{result.status.pendingEmail ? 'This account still has a pending email change.'
          : `This account currently signs in with ${result.status.email}.`}</AuthNotice>
      ) : null}
      <AuthButton label={session ? 'Review sign-in email' : 'Continue to sign-in'} onPress={() => {
        router.replace(session ? { pathname: '/(tabs)/settings', params: { section: 'access', task: 'email' } } : '/(auth)/sign-in');
      }} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}
