import { Redirect, useRouter } from 'expo-router';

import { AuthButton, AuthFrame, AuthNotice } from '../../../components/auth/AuthFrame';
import { FinishSignIn } from '../../../components/auth/FinishSignIn';
import { Loading } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';

export default function AuthCallback() {
  const router = useRouter();
  const { session, isLoading, isRecoveringPassword, mfaStatus, authReturn, linkError, resumeInvite, clearLinkError } = useAuth();

  if (isLoading || mfaStatus === 'checking') return <Loading label="Finishing sign in…" />;
  if (session && mfaStatus !== 'ready') return <Redirect href="/(auth)/verify-mfa" />;
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (authReturn?.outcome === 'success' && session) {
    return <FinishSignIn invite={authReturn.invite} />;
  }

  const isSignup = authReturn?.flow === 'signup';
  const googleIncomplete = authReturn?.flow === 'oauth' && authReturn.outcome === 'failed';
  const title = googleIncomplete ? 'Google sign-in didn’t finish'
    : isSignup ? (linkError ? 'Confirmation link unavailable' : 'Confirm your email') : 'Continue to Mintea';
  const description = googleIncomplete ? undefined
    : isSignup && linkError ? 'Sign in to request another confirmation email.' : 'Sign in to open your account.';
  return (
    <AuthFrame
      title={title}
      description={description}
      glyph={isSignup ? 'mail-outline' : 'person-outline'}
    >
      {linkError ? <AuthNotice error={!googleIncomplete}>{linkError}</AuthNotice> : null}
      <AuthButton
        label="Go to sign in"
        onPress={() => {
          clearLinkError();
          resumeInvite(authReturn?.invite ?? null);
          router.replace({
            pathname: '/(auth)/sign-in',
            ...(authReturn?.invite ? { params: { resume: 'family' } } : {}),
          });
        }}
      />
    </AuthFrame>
  );
}
