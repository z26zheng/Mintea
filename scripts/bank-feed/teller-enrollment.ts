import { createHash, randomBytes, verify, type KeyObject } from 'node:crypto';
import { verifyTellerAccount } from './teller.ts';

type ReaderOptions = Parameters<typeof verifyTellerAccount>[0];
type AccountReview = Pick<ReaderOptions, 'accountId' | 'institutionId'>;
type SessionScope = { ownerId: string; sessionId: string };
type Challenge = Readonly<SessionScope & AccountReview & { nonce: string; expiresAt: number }>;

export type TellerSandboxChallengeStore = {
  // Insert a new challenge without replacing an existing nonce.
  insert(challenge: Challenge): Promise<void>;
  // Check the owner, session and expiration and remove the challenge in one
  // atomic operation across server processes. Return null when none is consumed.
  consume(scope: SessionScope & { nonce: string }): Promise<Challenge | null>;
};

const environment = 'sandbox';
const challengeLifetimeMs = 5 * 60 * 1000;
const providerId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const nonceFormat = /^[A-Za-z0-9_-]{43}$/;
const invalidToken = /[\p{Cc}\p{Cf}\p{Cs}]/u;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validProviderId(value: unknown): value is string {
  return typeof value === 'string' && providerId.test(value);
}

function validScopeId(value: string) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value && !invalidToken.test(value);
}

// The server supplies the authenticated owner/session, reviewed account, and
// Sandbox transport. The transport owns credential handling and must redact diagnostics.
export function createTellerSandboxEnrollment({ signingKey, store, transportForToken }: {
  signingKey: KeyObject;
  store: TellerSandboxChallengeStore;
  transportForToken: (verifiedToken: string) => ReaderOptions['transport'];
}) {
  if (signingKey?.type !== 'public' || signingKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('A trusted Teller signing key is required.');
  }

  return {
    async begin({ ownerId, sessionId }: SessionScope, { accountId, institutionId }: AccountReview): Promise<string> {
      if (!validScopeId(ownerId) || !validScopeId(sessionId) || !validProviderId(accountId) || !validProviderId(institutionId)) {
        throw new Error('Check the current Teller enrollment session and account.');
      }
      try {
        const nonce = randomBytes(32).toString('base64url');
        await store.insert({ nonce, ownerId, sessionId, accountId, institutionId, expiresAt: Date.now() + challengeLifetimeMs });
        return nonce;
      } catch {
        throw new Error('Could not start Teller enrollment.');
      }
    },

    // The caller decodes the callback signatures into raw Ed25519 signature
    // bytes. This boundary does not assume a provider wire encoding.
    async complete({ ownerId, sessionId }: SessionScope, nonce: string, callback: unknown,
      signatures: readonly Uint8Array[]): Promise<boolean> {
      try {
        if (!validScopeId(ownerId) || !validScopeId(sessionId) || typeof nonce !== 'string' || !nonceFormat.test(nonce) ||
            !Array.isArray(signatures) || signatures.length < 1 || signatures.length > 16) return false;

        const payload = record(callback);
        const token = payload?.accessToken;
        const userId = record(payload?.user)?.id;
        const enrollmentId = record(payload?.enrollment)?.id;
        if (!payload || (Object.hasOwn(payload, 'environment') && payload.environment !== environment) ||
            !validProviderId(userId) || !validProviderId(enrollmentId) ||
            typeof token !== 'string' || !token.length || token.length > 4096 || token.trim() !== token || invalidToken.test(token)) return false;

        const digest = createHash('sha256').update([nonce, token, userId, enrollmentId, environment].join('.'), 'utf8').digest();
        const signed = signatures.some((signature) => signature instanceof Uint8Array && signature.byteLength === 64 &&
          verify(null, digest, signingKey, signature));
        if (!signed) return false;

        const challenge = await store.consume({ ownerId, sessionId, nonce });
        if (!challenge || challenge.nonce !== nonce || challenge.ownerId !== ownerId || challenge.sessionId !== sessionId ||
            !Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt <= Date.now()) return false;

        // Account identity comes from the reviewed target and the independent
        // reader. The callback institution and names are never used.
        await verifyTellerAccount({
          accountId: challenge.accountId, institutionId: challenge.institutionId, enrollmentId,
          transport: transportForToken(token),
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}
