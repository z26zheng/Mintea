import { decodeJwt, decodeProtectedHeader, importJWK, type JWK, jwtVerify } from 'npm:jose@5.10.0';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';

const MAX_AGE_SECONDS = 5 * 60;

export async function sha256Hex(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type PlaidWebhookVerifier = (
  token: string,
  rawBody: ArrayBuffer,
  environment: PlaidEnvironment,
) => Promise<boolean>;

export function createPlaidWebhookVerifier(
  verificationKey: (keyId: string, environment: PlaidEnvironment) => Promise<JWK>,
): PlaidWebhookVerifier {
  return async (token, rawBody, environment) => {
    try {
      if (token.length > 8192) return false;
      const header = decodeProtectedHeader(token);
      if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !/^[!-~]{1,256}$/.test(header.kid)) {
        return false;
      }
      const signature = token.split('.')[2];
      if (!signature || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;

      // Unverified claims can only reject a candidate. Check them before an
      // unknown key ID can trigger a provider lookup. jwtVerify authenticates
      // the exact same token before any webhook action is taken.
      const payload = decodeJwt(token);
      if (typeof payload.iat !== 'number' || Math.abs(Math.floor(Date.now() / 1000) - payload.iat) > MAX_AGE_SECONDS) {
        return false;
      }
      const expected = payload.request_body_sha256;
      if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) return false;

      const actual = await sha256Hex(rawBody);
      let mismatch = 0;
      for (let index = 0; index < actual.length; index += 1) {
        mismatch |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
      }
      if (mismatch !== 0) return false;

      const key = await importJWK(await verificationKey(header.kid, environment), 'ES256');
      await jwtVerify(token, key, { algorithms: ['ES256'] });
      return true;
    } catch {
      console.warn('Webhook verification failed');
      return false;
    }
  };
}
