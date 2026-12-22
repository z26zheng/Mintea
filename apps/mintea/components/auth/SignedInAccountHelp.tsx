import { useRouter } from 'expo-router';

import { profileIdentityHref } from '../../lib/appDestinations';
import { useAuth } from '../../lib/auth';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from './AuthFrame';

// An expired link may open while another account is signed in. Let the
// reader choose a verified Settings destination without disclosing the
// active address or initiating any operation for it.
export function SignedInAccountHelp({ password = false, linkError }: {
  password?: boolean;
  linkError?: string | null;
}) {
  const { clearLinkError } = useAuth();
  const router = useRouter();

  return (
    <AuthFrame title="You’re already signed in" glyph={password ? 'key-outline' : 'person-outline'}
      description={password
        ? 'Manage this account’s password in Settings. For another account, switch from Profile and choose “Forgot your password?”'
        : 'Continue with the current account, or open Profile to switch before trying the link again.'}>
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
