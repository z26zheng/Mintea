import type { MinteaClient } from './client';
import { authenticatorErrorMessage, isAuthenticatorCode } from '../domain/mfa';

export async function listAuthenticators(client: MinteaClient) {
  const { data, error } = await client.auth.mfa.listFactors();
  if (error) throw new Error(authenticatorErrorMessage(error.code));
  return data.all.filter((factor) => factor.factor_type === 'totp');
}

export async function enrollAuthenticator(client: MinteaClient, name: string) {
  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'Mintea',
    friendlyName: name.trim(),
  });
  if (error) throw new Error(authenticatorErrorMessage(error.code));
  return data;
}

export async function verifyAuthenticator(client: MinteaClient, factorId: string, code: string) {
  if (!isAuthenticatorCode(code)) throw new Error('Enter the six-digit code from your authenticator app.');
  const { error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) throw new Error(authenticatorErrorMessage(error.code));
}

export async function removeAuthenticator(client: MinteaClient, factorId: string) {
  const { error } = await client.auth.mfa.unenroll({ factorId });
  if (error) throw new Error(authenticatorErrorMessage(error.code));
}
