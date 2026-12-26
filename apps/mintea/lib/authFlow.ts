import type { MinteaClient } from '@mintea/core';

export type SignInStatus = 'signed-out' | 'switch-account';

export type SignInStatusCopy = {
  googleLabel: string;
  notice: string;
  subtitle: string;
};

export function normalizeSignInStatus(
  value: string | string[] | undefined,
): SignInStatus | null {
  const status = Array.isArray(value) ? value[0] : value;

  if (status === 'signed-out' || status === 'switch-account') return status;
  return null;
}

export function signInStatusCopy(
  status: SignInStatus | null,
  googleAvailable = true,
): SignInStatusCopy | null {
  if (status === 'switch-account') {
    return {
      googleLabel: 'Choose a Google account',
      notice: 'You’re signed out. Choose another account to continue.',
      subtitle: googleAvailable
        ? 'Use a different Google account or enter another email.'
        : 'Sign in with another Mintea email and password.',
    };
  }

  if (status === 'signed-out') {
    return {
      googleLabel: 'Continue with Google',
      notice: 'You’re signed out of Mintea on this device.',
      subtitle: 'Sign in whenever you’re ready.',
    };
  }

  return null;
}

/** Revoke the departing server session without changing local credentials. */
export async function revokeCurrentDeviceSession(client: MinteaClient, accessToken: string): Promise<void> {
  try {
    await client.auth.admin.signOut(accessToken, 'local');
  } catch {
    // Local sign-out has already committed. Remote revocation is best effort.
  }
}
