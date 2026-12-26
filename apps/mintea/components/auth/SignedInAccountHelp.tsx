import { useRouter } from 'expo-router';

import { profileIdentityHref } from '../../lib/appDestinations';
import { useAuth } from '../../lib/auth';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from './AuthFrame';

// An expired link may open while another account is signed in. Let the
// reader choose a verified Settings destination without disclosing the
// active address or initiating any operation for it.
export function SignedInAccountHelp({ password = false, signup = false, linkError }: {
  password?: boolean;
  signup?: boolean;
  linkError?: string | null;
}) {
  const { clearLinkError } = useAuth();
  const router = useRouter();
  const description = password
    ? 'Manage this account’s password in Settings. For another account, switch from Profile and choose “Forgot your password?”'
    : signup ? 'To use the account you signed up for, switch from Profile and try signing in with that email. If it still needs confirmation, choose “Resend confirmation” on the sign-in screen.'
      : 'Continue with the current account, or switch from Profile and start a new sign-in.';

  return (
    <AuthFrame title="You’re already signed in" glyph={password ? 'key-outline' : 'person-outline'}
      description={description}>
      {linkError ? <AuthNotice error>{linkError}</AuthNotice> : null}
      <AuthButton label={password ? 'Open password settings' : 'Continue to Mintea'}
        onPress={() => {
          clearLinkError();
          if (password) router.replace({ pathname: '/(tabs)/settings', params: { section: 'access', task: 'password' } });
          else router.replace('/(tabs)/dashboard');
        }} />
      <AuthButton secondary label="Open Profile to switch" onPress={() => {
        clearLinkError();
        router.replace(profileIdentityHref);
      }} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}
