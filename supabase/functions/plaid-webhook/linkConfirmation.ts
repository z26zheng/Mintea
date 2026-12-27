import { json } from '../_shared/http.ts';
import { type PlaidWebhookVerifier, sha256Hex, verificationFailure } from './verification.ts';

export type LinkWebhookFields = {
  webhook_type?: unknown;
  webhook_code?: unknown;
  status?: unknown;
  environment?: unknown;
  link_session_id?: unknown;
  link_token?: unknown;
  public_tokens?: unknown;
};

type LinkFingerprints = { p_link_fingerprint: string; p_public_fingerprint: string };

export async function handlePlaidLinkWebhook(
  body: LinkWebhookFields,
  rawBody: ArrayBuffer,
  signature: string,
  verify: PlaidWebhookVerifier,
  confirm: (fingerprints: LinkFingerprints) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<Response> {
  if (
    body.webhook_type !== 'LINK' || body.webhook_code !== 'SESSION_FINISHED' ||
    body.status !== 'success' || body.environment !== 'production'
  ) {
    return json({ ignored: true });
  }

  const { link_session_id: sessionId, link_token: linkToken, public_tokens: publicTokens } = body;
  if (
    typeof sessionId !== 'string' || sessionId.length > 256 || !sessionId.trim() ||
    typeof linkToken !== 'string' || !/^link-production-[A-Za-z0-9_-]{1,256}$/.test(linkToken) ||
    !Array.isArray(publicTokens) || publicTokens.length !== 1 ||
    typeof publicTokens[0] !== 'string' || !/^public-production-[A-Za-z0-9_-]{1,256}$/.test(publicTokens[0])
  ) {
    return json({ ignored: true });
  }

  const rejected = verificationFailure(await verify(signature, rawBody, 'production'));
  if (rejected) return rejected;

  const [linkFingerprint, publicFingerprint] = await Promise.all([sha256Hex(linkToken), sha256Hex(publicTokens[0])]);
  try {
    const { data, error } = await confirm({
      p_link_fingerprint: linkFingerprint,
      p_public_fingerprint: publicFingerprint,
    });
    if (!error && typeof data === 'boolean') return json({ received: true });
  } catch {
    // Database errors can contain information about the request.
  }
  return json({ error: 'Link confirmation temporarily unavailable' }, 503);
}
