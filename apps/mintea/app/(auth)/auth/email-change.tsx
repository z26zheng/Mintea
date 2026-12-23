import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from '../../../components/auth/AuthFrame';
import { useAuth } from '../../../lib/auth';
import type { SignInEmailStatus } from '../../../lib/signInEmailChange';

export default function EmailChangeReturn() {
  const { session, sessionScope, canChangeSignInEmail, checkSignInEmail } = useAuth();
  const router = useRouter();
  const [checked, setChecked] = useState<{ scope: object; status: SignInEmailStatus | null } | null>(null);

  useEffect(() => {
    if (!canChangeSignInEmail) return;
    let active = true;
    void checkSignInEmail().then((status) => {
      if (active) setChecked({ scope: sessionScope, status });
    }).catch(() => {
      if (active) setChecked({ scope: sessionScope, status: null });
    });
    return () => { active = false; };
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
