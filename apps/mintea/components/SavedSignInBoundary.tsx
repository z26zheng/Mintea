import { useRef, useState, type PropsWithChildren } from 'react';
import { Text } from 'react-native';

import { useAuth } from '../lib/auth';
import { AuthButton, AuthFrame, AuthNotice } from './auth/AuthFrame';

export function SavedSignInBoundary({ children }: PropsWithChildren) {
  const { signInRestore } = useAuth();
  return signInRestore ? <SavedSignInPrompt restore={signInRestore} /> : children;
}

function SavedSignInPrompt({ restore }: { restore: NonNullable<ReturnType<typeof useAuth>['signInRestore']> }) {
  const retrying = useRef(false);
  const forgetting = useRef(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function retry() {
    if (retrying.current || forgetting.current) return;
    retrying.current = true;
    setRetryBusy(true);
    setError(null);
    try {
      await restore.retry();
    } catch {
      if (!forgetting.current) setError('Check your connection and try again.');
    } finally {
      retrying.current = false;
      setRetryBusy(false);
    }
  }

  async function forget() {
    if (!restore.canForget || forgetting.current) return;
    forgetting.current = true;
    setForgetBusy(true);
    setError(null);
    try {
      await restore.forget();
    } catch {
      setError('Couldn’t forget this sign-in. Try again.');
    } finally {
      forgetting.current = false;
      setForgetBusy(false);
    }
  }

  return (
    <AuthFrame title="Couldn’t restore your sign-in" glyph="lock-closed-outline"
      description="Try again, or forget this sign-in on this device.">
      {!restore.canForget ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Sign-in storage is unavailable. Unlock your device or check your browser’s site data settings, then try again.
      </Text> : null}
      {error ? <AuthNotice error>{error}</AuthNotice> : null}
      <AuthButton label="Try again" loading={retryBusy} disabled={forgetBusy} onPress={() => { void retry(); }} />
      <AuthButton label="Forget this sign-in" secondary loading={forgetBusy} disabled={!restore.canForget} onPress={() => { void forget(); }} />
    </AuthFrame>
  );
}
