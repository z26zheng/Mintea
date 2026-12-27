import { HttpError, json } from '../_shared/http.ts';
import { hasSeparateServiceAuthorization } from '../_shared/serviceAuthorization.ts';

export const creditCleanupSecretHeader = 'x-mintea-credit-cleanup-secret';
export const spinwheelCheckQuery = '?check=spinwheel';

// Validate and reconstruct the response on both sides of the operator API.
// Neither a raw database result nor an unexpected worker response is loggable.
export function creditSandboxChecks(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { enabled, vendorKeyConfigured, phoneConfigured, testerConfigured, pdfKeyConfigured,
    enrolled, eligibleHousehold, verifiedFactor } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean' || typeof vendorKeyConfigured !== 'boolean' ||
    typeof phoneConfigured !== 'boolean' || typeof testerConfigured !== 'boolean' ||
    typeof pdfKeyConfigured !== 'boolean' || typeof enrolled !== 'boolean' ||
    typeof eligibleHousehold !== 'boolean' || typeof verifiedFactor !== 'boolean' ||
    (enrolled && !testerConfigured) || (eligibleHousehold && !enrolled) ||
    (verifiedFactor && !eligibleHousehold)) return null;
  return { enabled, vendorKeyConfigured, phoneConfigured, testerConfigured, pdfKeyConfigured,
    enrolled, eligibleHousehold, verifiedFactor };
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function creditCleanupCounts(value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { open, awaitingProviderEvidence, retryScheduled } = value as Record<string, unknown>;
  if (!isCount(open) || !isCount(awaitingProviderEvidence) || !isCount(retryScheduled) ||
      awaitingProviderEvidence > open || retryScheduled > open) return null;
  return { open, awaitingProviderEvidence, retryScheduled };
}

export async function handleCreditCleanup(
  req: Request,
  { serviceKey, secret }: { serviceKey?: string; secret?: string },
  { readSummary, readSpinwheel, runPass }: {
    readSummary: () => Promise<{ data: unknown; error: unknown }>;
    readSpinwheel?: () => Promise<unknown>;
    runPass: () => Promise<Response>;
  },
) {
  if (!hasSeparateServiceAuthorization(req.headers, serviceKey, creditCleanupSecretHeader, secret)) {
    throw new HttpError(401, 'Service authorization required.');
  }
  const query = new URL(req.url).search;
  if (query && (query !== spinwheelCheckQuery || req.method !== 'GET')) {
    throw new HttpError(400, 'Unsupported cleanup request.');
  }
  if (req.method === 'POST') return await runPass();
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET to check cleanup or POST to run a pass.');

  // The GET path reads only the stable aggregate RPC. A worker that predates
  // this path rejects GET before it can run a cleanup pass.
  const { data, error } = await readSummary();
  const recovery = error ? null : creditCleanupCounts(data);
  if (!recovery) throw new HttpError(503, 'Could not verify cleanup counts.');
  if (query === spinwheelCheckQuery) {
    const spinwheel = creditSandboxChecks(await readSpinwheel?.());
    if (!spinwheel) throw new HttpError(503, 'Could not verify the test configuration.');
    return json({ recovery, spinwheel });
  }
  return json({ recovery });
}
