export type MfaStatus = 'signed-out' | 'checking' | 'required' | 'ready' | 'unavailable';

type AssuranceResponse = {
  data: { currentLevel: string | null; nextLevel: string | null } | null;
  error: unknown;
};

export async function readMfaStatus(
  readAssurance: () => Promise<AssuranceResponse>,
): Promise<'required' | 'ready' | 'unavailable'> {
  try {
    const { data, error } = await readAssurance();
    if (error || !data?.currentLevel || !data.nextLevel) return 'unavailable';
    if (data.currentLevel === 'aal2') return 'ready';
    if (data.currentLevel === 'aal1' && data.nextLevel === 'aal2') return 'required';
    if (data.currentLevel === 'aal1' && data.nextLevel === 'aal1') return 'ready';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export function isAuthenticatorCode(value: string): boolean {
  return /^\d{6}$/.test(value);
}

export function authenticatorErrorMessage(code?: string): string {
  if (code === 'mfa_verification_failed' || code === 'mfa_challenge_expired' || code === 'validation_failed') {
    return 'That code could not be verified. Enter a fresh code from your authenticator app.';
  }
  if (code === 'mfa_totp_enroll_disabled' || code === 'mfa_totp_verify_disabled') {
    return 'The authenticator service is unavailable. Try again later.';
  }
  if (code === 'mfa_factor_name_conflict') return 'Choose a different name for this authenticator.';
  if (code === 'mfa_factor_not_found') return 'That authenticator is no longer available. Refresh your authenticators.';
  if (code === 'insufficient_aal') return 'Verify an existing authenticator before changing your authenticators.';
  if (code?.startsWith('over_')) return 'Too many attempts. Wait a minute and try again.';
  return 'Could not complete the authenticator request. Try again.';
}
