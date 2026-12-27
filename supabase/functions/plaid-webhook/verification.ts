import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'npm:jose@5.10.0';
import { json } from '../_shared/http.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import type { PlaidKeyLookup } from './verificationKeys.ts';

const MAX_AGE_SECONDS = 5 * 60;

export async function sha256Hex(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type VerificationResult = 'verified' | 'invalid' | 'unavailable';

export type PlaidWebhookVerifier = (
  token: string,
  rawBody: ArrayBuffer,
  environment: PlaidEnvironment,
) => Promise<VerificationResult>;

export function verificationFailure(result: VerificationResult): Response | null {
  if (result === 'verified') return null;
  if (result === 'unavailable') {
    const response = json({ error: 'Webhook verification temporarily unavailable' }, 503);
    response.headers.set('Retry-After', '5');
    return response;
  }
  return json({ error: 'Invalid signature' }, 401);
}

export function createPlaidWebhookVerifier(
  verificationKey: PlaidKeyLookup,
  now = Date.now,
): PlaidWebhookVerifier {
  const fresh = (issuedAt: unknown) =>
    typeof issuedAt === 'number' && Number.isSafeInteger(issuedAt) &&
    Math.abs(Math.floor(now() / 1000) - issuedAt) <= MAX_AGE_SECONDS;
  return async (token, rawBody, environment) => {
    try {
      if (token.length > 8192) return 'invalid';
      const header = decodeProtectedHeader(token);
      if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !/^[!-~]{1,256}$/.test(header.kid)) {
        return 'invalid';
      }
      const signature = token.split('.')[2];
      if (!signature || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return 'invalid';

      // Unverified claims can only reject a candidate. Check them before an
      // unknown key ID can trigger a provider lookup. jwtVerify authenticates
      // the exact same token before any webhook action is taken.
      const payload = decodeJwt(token);
      if (!fresh(payload.iat)) {
        return 'invalid';
      }
      const expected = payload.request_body_sha256;
      if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return 'invalid';

      const actual = await sha256Hex(rawBody);
      let mismatch = 0;
      for (let index = 0; index < actual.length; index += 1) {
        mismatch |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
      }
      if (mismatch !== 0) return 'invalid';

      let key;
      try {
        key = await verificationKey(header.kid, environment);
      } catch {
        return 'unavailable';
      }
      if (key === null) return 'invalid';
      const verified = await jwtVerify(token, key, { algorithms: ['ES256'] });
      // A slow provider lookup may have crossed the five-minute boundary.
      return fresh(verified.payload.iat) ? 'verified' : 'invalid';
    } catch {
      return 'invalid';
    }
  };
}
