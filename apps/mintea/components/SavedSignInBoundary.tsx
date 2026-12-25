import { useCallback, useRef, useState, type PropsWithChildren } from 'react';
import { useFocusEffect, usePathname } from 'expo-router';
import { BackHandler, Platform } from 'react-native';

import { useAuth } from '../lib/auth';
import { AuthButton, AuthFrame, AuthNotice, AuthResourceLink } from './auth/AuthFrame';

export function SavedSignInBoundary({ children }: PropsWithChildren) {
  const { signInRestore } = useAuth();
  const path = usePathname();
  const linkScreen = path === '/reset-password' || path === '/auth/callback' || path === '/forgot-password';
  return signInRestore && !(signInRestore.afterAuthLink && linkScreen)
    ? <SavedSignInPrompt restore={signInRestore} /> : children;
}

type Restore = NonNullable<ReturnType<typeof useAuth>['signInRestore']>;
type ForgetReview = { restore: Restore };

function SavedSignInPrompt({ restore }: { restore: Restore }) {
  const active = useRef<Restore | null>(null);
  const review = useRef<ForgetReview | null>(null);
  const retrying = useRef(false);
  const forgetting = useRef(false);
  const errorRevision = useRef(0);
  const [reviewed, setReviewed] = useState<ForgetReview | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [error, setError] = useState<{ restore: Restore; message: string } | null>(null);
  const confirming = restore.canForget && reviewed?.restore === restore;

  useFocusEffect(useCallback(() => {
    active.current = restore;
    return () => {
      active.current = null;
      review.current = null;
      errorRevision.current++;
      setReviewed(null);
    };
  }, [restore]));

  const cancel = useCallback(() => {
    if (forgetting.current) return;
    review.current = null;
    setReviewed(null);
    setError(null);
  }, []);

  useFocusEffect(useCallback(() => {
    if (!confirming) return;
    if (Platform.OS === 'web') {
      const escape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        cancel();
      };
      window.addEventListener('keydown', escape);
      return () => window.removeEventListener('keydown', escape);
    }
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel();
      return true;
    });
    return () => back.remove();
  }, [cancel, confirming]));

  function reviewForget() {
    if (active.current !== restore || !restore.canForget || forgetting.current) return;
    errorRevision.current++;
    setError(null);
    const decision = { restore };
    review.current = decision;
    setReviewed(decision);
  }

  async function retry() {
    if (active.current !== restore || retrying.current || forgetting.current || review.current) return;
    const revision = ++errorRevision.current;
    retrying.current = true;
    setRetryBusy(true);
    setError(null);
    try {
      await restore.retry();
    } catch {
      if (active.current === restore && errorRevision.current === revision) {
        setError({ restore, message: restore.startingUp ? 'Mintea is still waiting for this device. Unlock it and reopen Mintea if this continues.'
          : restore.canForget ? 'Check your connection and try again.' : 'Sign-in storage is still unavailable.' });
      }
    } finally {
      retrying.current = false;
      setRetryBusy(false);
    }
  }

  async function forget(decision: ForgetReview) {
    if (active.current !== restore || review.current !== decision || !restore.canForget || forgetting.current) return;
    forgetting.current = true;
    setForgetBusy(true);
    setError(null);
    try {
      await restore.forget();
      review.current = null;
    } catch {
      if (active.current === restore && review.current === decision) {
        setError({ restore, message: 'Couldn’t forget this sign-in. Try again.' });
      }
    } finally {
      forgetting.current = false;
      setForgetBusy(false);
    }
  }

  const notice = error?.restore === restore ? <AuthNotice error>{error.message}</AuthNotice> : null;
  if (confirming) return (
    <AuthFrame title="Forget saved sign-in?"
      description="This removes the saved sign-in from this device. You’ll need to sign in again. Your Mintea account and data stay intact.">
      {notice}
      <AuthButton label="Cancel" disabled={forgetBusy} onPress={cancel} />
      <AuthButton label="Forget saved sign-in" secondary loading={forgetBusy} onPress={() => { void forget(reviewed); }} />
    </AuthFrame>
  );

  return (
    <AuthFrame title={restore.startingUp ? 'Mintea is taking longer to open' : 'Couldn’t restore your sign-in'} glyph="lock-closed-outline"
      description={restore.startingUp ? 'Unlock your device, then try again.'
        : restore.canForget ? 'Try again, or remove the saved sign-in from this device.' : Platform.OS === 'web'
        ? 'Sign-in storage is unavailable. Allow Mintea to use browser site data, then try again.'
        : 'Sign-in storage is unavailable. Unlock your device, then try again.'}>
      {notice}
      <AuthButton label="Try again" loading={retryBusy} disabled={forgetBusy} onPress={() => { void retry(); }} />
      {restore.canForget ? <AuthButton label="Forget this sign-in" secondary disabled={forgetBusy} onPress={reviewForget} /> : null}
      <AuthResourceLink href={{ pathname: '/help', params: { topic: 'restore-sign-in' } }} label="Help with sign-in" />
    </AuthFrame>
  );
}
