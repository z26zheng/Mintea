import { createHash } from 'node:crypto';
import { createTellerSandboxAccountCheck } from './teller-sandbox.ts';

type AccountCheckOptions = Parameters<typeof createTellerSandboxAccountCheck>[0];
type VerifiedReview = Readonly<{
  ownerId: string;
  sessionId: string;
  reviewId: string;
  accountId: string;
  institutionId: string;
  environment: 'sandbox';
  expiresAt: number;
}>;
type AuthorizationRequest = Pick<Request, 'headers' | 'signal'>;
type RouteOptions = AccountCheckOptions & {
  endpoint: string;
  // Recheck the live owner session, workspace eligibility and account review
  // on each call. Return null or the current approval and earliest expiry.
  // Issue a distinct review ID for each approval, including after revocation.
  resolveReview: (request: AuthorizationRequest) => Promise<VerifiedReview | null>;
  decodeSignatures: (wire: readonly unknown[]) => readonly Uint8Array[];
};

const maximumBodyBytes = 32_768;
const bodyTimeoutMs = 5_000;
const maximumSignatures = 16;
const nonceFormat = /^[A-Za-z0-9_-]{43}$/;
const providerId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const invalidId = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;

function response(status: number, body: { nonce: string } | { verified: boolean } | { error: string }) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  if (status === 405) headers.set('Allow', 'POST');
  return Response.json(body, { status, headers });
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validReview(review: VerifiedReview | null): review is VerifiedReview {
  return !!review && review.environment === 'sandbox' &&
    [review.ownerId, review.sessionId, review.reviewId].every((id) => typeof id === 'string' &&
      id.length > 0 && id.length <= 128 && id.trim() === id && !invalidId.test(id)) &&
    [review.accountId, review.institutionId].every((id) => typeof id === 'string' && providerId.test(id)) &&
    Number.isSafeInteger(review.expiresAt) && review.expiresAt > Date.now();
}

function challengeScope(review: VerifiedReview) {
  // The session binding includes the approval so that a new approval cannot
  // revive an unused challenge from an earlier review of the same account.
  const sessionId = createHash('sha256').update(JSON.stringify([
    'mintea-teller-sandbox-route', review.sessionId, review.reviewId, review.accountId, review.institutionId,
  ])).digest('hex');
  return { ownerId: review.ownerId, sessionId };
}

class OversizedBody extends Error {}

async function readJson(request: Request): Promise<unknown> {
  const declared = request.headers.get('content-length');
  if (declared !== null && !/^\d+$/.test(declared)) throw new Error('Invalid body.');
  if (declared !== null && Number(declared) > maximumBodyBytes) throw new OversizedBody();
  if (!request.body) throw new Error('Missing body.');

  const reader = request.body.getReader();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(bodyTimeoutMs)]);
  const stop = () => { void reader.cancel().catch(() => {}); };
  const bytes = new Uint8Array(maximumBodyBytes);
  let size = 0;
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      if (size + chunk.value.byteLength > bytes.length) throw new OversizedBody();
      bytes.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))) as unknown;
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    reader.releaseLock();
  }
}

/** Mount explicitly on the authenticated server. The browser POSTs JSON with
 * action "begin", then action "complete" with the returned nonce and Connect
 * callback. The host must exclude request bodies from logs and traces.
 */
export function createTellerSandboxRoute({ endpoint, signingKey, store, resolveReview, decodeSignatures }: RouteOptions) {
  const url = new URL(endpoint);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.href !== url.origin + url.pathname ||
      typeof store?.insert !== 'function' || typeof store?.consume !== 'function' ||
      typeof resolveReview !== 'function' || typeof decodeSignatures !== 'function') {
    throw new Error('Configure a trusted Teller Sandbox endpoint and adapters.');
  }
  // Validate the provisioned key when mounting the route.
  createTellerSandboxAccountCheck({ signingKey, store });

  return async function handle(request: Request): Promise<Response> {
    const fetchSite = request.headers.get('sec-fetch-site');
    if (request.url !== url.href || request.headers.get('origin') !== url.origin ||
        (fetchSite !== null && fetchSite !== 'same-origin')) {
      return response(403, { error: 'not_authorized' });
    }
    if (request.method !== 'POST') return response(405, { error: 'method_not_allowed' });
    const encoding = request.headers.get('content-encoding');
    if (!jsonType.test(request.headers.get('content-type') ?? '') || (encoding !== null && encoding.toLowerCase() !== 'identity')) {
      return response(415, { error: 'invalid_request' });
    }

    const authorization = { headers: request.headers, signal: request.signal };
    try {
      const resolved = await resolveReview(authorization);
      if (request.signal.aborted || !validReview(resolved)) return response(403, { error: 'not_authorized' });
      const reviewed = { ...resolved };
      const scope = challengeScope(reviewed);
      async function stillAuthorized() {
        if (request.signal.aborted || reviewed.expiresAt <= Date.now()) return false;
        const current = await resolveReview(authorization);
        return !request.signal.aborted && reviewed.expiresAt > Date.now() && validReview(current) &&
          current.ownerId === reviewed.ownerId && current.sessionId === reviewed.sessionId &&
          current.reviewId === reviewed.reviewId && current.accountId === reviewed.accountId &&
          current.institutionId === reviewed.institutionId;
      }

      let body: Record<string, unknown> | null;
      try {
        body = record(await readJson(request));
      } catch (error) {
        return response(error instanceof OversizedBody ? 413 : 400, { error: 'invalid_request' });
      }
      let challengeExpiresAt = 0;
      const accountCheck = createTellerSandboxAccountCheck({ signingKey, store: {
        insert: (challenge) => store.insert({ ...challenge, expiresAt: Math.min(challenge.expiresAt, reviewed.expiresAt) }),
        async consume(binding) {
          const challenge = await store.consume(binding);
          if (!challenge || challenge.accountId !== reviewed.accountId || challenge.institutionId !== reviewed.institutionId ||
              !await stillAuthorized()) return null;
          challengeExpiresAt = challenge.expiresAt;
          return challenge;
        },
      } });
      if (body?.action === 'begin' && Object.keys(body).length === 1) {
        if (!await stillAuthorized()) return response(403, { error: 'not_authorized' });
        const nonce = await accountCheck.begin(scope, reviewed);
        return await stillAuthorized() ? response(200, { nonce }) : response(403, { error: 'not_authorized' });
      }

      const callback = record(body?.callback);
      const nonce = body?.nonce;
      const wire = callback?.signatures;
      if (body?.action !== 'complete' || Object.keys(body).length !== 3 || !callback ||
          typeof nonce !== 'string' || !nonceFormat.test(nonce) ||
          !Array.isArray(wire) || wire.length < 1 || wire.length > maximumSignatures) {
        return response(400, { error: 'invalid_request' });
      }
      if (!await stillAuthorized()) return response(403, { verified: false });
      let signatures: readonly Uint8Array[];
      try {
        signatures = decodeSignatures(wire);
        if (!Array.isArray(signatures) || signatures.length < 1 || signatures.length > maximumSignatures ||
            !signatures.every((signature) => signature instanceof Uint8Array && signature.byteLength === 64)) {
          return response(400, { error: 'invalid_request' });
        }
      } catch {
        return response(400, { error: 'invalid_request' });
      }
      const verified = await accountCheck.complete(scope, nonce, callback, signatures);
      if (!verified || !await stillAuthorized() || challengeExpiresAt <= Date.now()) {
        return response(403, { verified: false });
      }
      return response(200, { verified: true });
    } catch {
      return response(503, { error: 'unavailable' });
    }
  };
}
