import { Redirect, useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { AuthButton, AuthFrame, AuthNotice, AuthResourceLinks } from '../../../components/auth/AuthFrame';
import { SignedInAccountHelp } from '../../../components/auth/SignedInAccountHelp';
import { RequestConfirmationLink } from '../../../components/auth/RequestConfirmationLink';
import { FinishSignIn } from '../../../components/auth/FinishSignIn';
import { useEmailCooldown } from '../../../components/auth/useEmailCooldown';
import { Loading } from '../../../components/ui';
import { useAuth } from '../../../lib/auth';
import { PendingVerification } from '../../../components/auth/VerificationExit';
import { familySwitchDestination, googlePasswordSetupLabel } from '../../../lib/authFlow';

export default function AuthCallback() {
  const router = useRouter();
  const { session, isLoading, isRecoveringPassword, mfaStatus, authReturn, linkError, resumeInvite, clearLinkError,
    resendConfirmation, providers } = useAuth();
  const cooldown = useEmailCooldown();

  if (isLoading) return <Loading label="Finishing sign in…" />;
  if (mfaStatus === 'checking') return <PendingVerification label="Finishing sign in…" reviewFamily={authReturn?.reviewFamily} />;
  if (session && mfaStatus !== 'ready') return <Redirect href={authReturn?.reviewFamily
    ? familySwitchDestination('/(auth)/verify-mfa') : '/(auth)/verify-mfa'} />;
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  if (authReturn?.outcome === 'success' && session) {
    return <FinishSignIn invite={authReturn.invite} reviewFamily={authReturn.reviewFamily} />;
  }

  const isSignup = authReturn?.flow === 'signup';
  if (session) return <SignedInAccountHelp signup={isSignup} linkError={linkError} />;
  const invite = authReturn?.invite ?? null;
  function goToSignIn() {
    clearLinkError();
    resumeInvite(invite);
    router.replace(authReturn?.reviewFamily ? familySwitchDestination('/(auth)/sign-in') : {
      pathname: '/(auth)/sign-in',
      ...(invite || authReturn?.retryAccountSwitch ? { params: {
        ...(invite ? { resume: 'family' } : {}),
        ...(authReturn?.retryAccountSwitch ? { status: 'switch-account' } : {}),
      } } : {}),
    });
  }

  if (isSignup && authReturn.outcome === 'failed' && linkError) {
    return (
      <RequestConfirmationLink
        linkError={linkError}
        cooldown={cooldown}
        onSend={(email, signal) => resendConfirmation(email, invite, signal)}
        goToSignIn={goToSignIn}
      />
    );
  }

  const googleIncomplete = authReturn?.flow === 'oauth' && authReturn.outcome === 'failed';
  const title = googleIncomplete ? 'Google sign-in didn’t finish'
    : isSignup ? 'Confirm your email' : 'Continue to Mintea';
  let description = 'Sign in to open your account.';
  if (googleIncomplete) {
    if (providers.includes('google')) {
      const googleLabel = authReturn.retryAccountSwitch || authReturn.reviewFamily ? 'Choose a Google account' : 'Continue with Google';
      description = `On the sign-in screen, select “${googleLabel}” to try again, or sign in with email.`;
    } else {
      description = `On the sign-in screen, choose “${googlePasswordSetupLabel(Platform.OS)}” to set a password for your existing Mintea account. If you already have a Mintea password, sign in with it.`;
    }
  }
  return (
    <AuthFrame
      title={title}
      description={description}
      glyph={isSignup ? 'mail-outline' : 'person-outline'}
    >
      {linkError && !googleIncomplete ? <AuthNotice error>{linkError}</AuthNotice> : null}
      <AuthButton label="Go to sign in" onPress={goToSignIn} />
      <AuthResourceLinks />
    </AuthFrame>
  );
}
