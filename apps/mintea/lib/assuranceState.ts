import type { MfaStatus } from '@mintea/core';

type CheckResult = Exclude<MfaStatus, 'checking' | 'signed-out'>;

export type Assurance = {
  userId: string;
  token: string;
  status: CheckResult | 'refreshing';
};

type SessionRef = { access_token: string; user: { id: string } } | null;

/**
 * Only a refresh of an already verified reader can carry the screen state
 * forward. Its new credential must still pass a fresh assurance check.
 */
export function transitionAssurance(
  previous: Assurance | null, event: string, session: SessionRef,
): Assurance | null {
  if (!session?.access_token || !previous || previous.userId !== session.user.id ||
      event === 'PASSWORD_RECOVERY' || event === 'SIGNED_OUT') return null;
  if (session.access_token === previous.token) return previous;
  if (event !== 'TOKEN_REFRESHED' ||
      (previous.status !== 'ready' && previous.status !== 'refreshing')) return null;
  return { userId: previous.userId, token: session.access_token, status: 'refreshing' };
}

export function sessionAccess(session: SessionRef, assurance: Assurance | null, recovering: boolean): {
  mfaStatus: MfaStatus;
  retainingSession: boolean;
  queryViewer: string | null;
} {
  const validated = session?.access_token && assurance?.token === session.access_token
    && assurance.userId === session.user.id ? assurance : null;
  const mfaStatus = !session?.access_token ? 'signed-out'
    : !validated || validated.status === 'refreshing' ? 'checking' : validated.status;
  const retainingSession = !recovering && validated?.status === 'refreshing';
  return {
    mfaStatus,
    retainingSession,
    queryViewer: !recovering && (mfaStatus === 'ready' || retainingSession)
      ? session?.user.id ?? null : null,
  };
}
