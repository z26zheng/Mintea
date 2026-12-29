import { creditReviewKey, identifier, spinwheelSandbox } from './spinwheel.ts';
import type { CreditAction } from './run.ts';

type Env = (name: string) => string | undefined;

// The provider and the operator check must agree. Never forward a Supabase
// credential or recovery secret to the vendor, including during revocation.
// Provider credentials remain available to revoke an existing case. New
// external access requires a reviewed release in addition to the old flags.
export function spinwheelConfiguration(env: Env, sandboxOpen = false) {
  const key = env('MINTEA_SPINWHEEL_SANDBOX_KEY');
  const review = env('MINTEA_CREDIT_REVIEW_SECRET');
  const otherKeys = [env('SUPABASE_SERVICE_ROLE_KEY'), env('SUPABASE_ANON_KEY'), env('MINTEA_CREDIT_CLEANUP_SECRET')];
  const phone = env('MINTEA_SPINWHEEL_TEST_PHONE');
  const tester = env('MINTEA_SPINWHEEL_TESTER_ID');
  return {
    enabled: sandboxOpen && env('MINTEA_SPINWHEEL_SANDBOX_ENABLED') === 'true',
    apiKey: key && !/\s/.test(key) && key !== review && !otherKeys.includes(key) ? key : undefined,
    tester: identifier(tester) && tester === tester.toLowerCase() ? tester : undefined,
    phone: phone && /^\+1[2-9]\d{9}$/.test(phone) ? phone : undefined,
    reviewKey: creditReviewKey(review, key, ...otherKeys),
  };
}

export function loadSpinwheelSandbox(env: Env, owner: string, action: CreditAction['action'], session: string | null) {
  const { enabled, apiKey, phone, tester, reviewKey } = spinwheelConfiguration(env);
  if (!apiKey) return null;
  if (action === 'revoke') return spinwheelSandbox({ apiKey });
  if (!enabled || tester !== owner || !phone) return null;
  return spinwheelSandbox({ apiKey, phone, reviewKey, reviewSession: session });
}

type ReadEnrollment = (tester: string | null) => Promise<{ data: unknown; error: unknown }>;

// No provider call, credential, phone, user identifier or session detail leaves
// this check. Only the actual authenticated request may authorize a report.
export async function inspectSpinwheel(env: Env, readEnrollment: ReadEnrollment, sandboxOpen = false) {
  const config = spinwheelConfiguration(env, sandboxOpen);
  const { data, error } = await readEnrollment(config.tester ?? null);
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
  const { enrolled, eligibleHousehold, verifiedFactor } = data as Record<string, unknown>;
  return {
    enabled: config.enabled,
    vendorKeyConfigured: !!config.apiKey,
    phoneConfigured: !!config.phone,
    testerConfigured: !!config.tester,
    pdfKeyConfigured: !!config.reviewKey,
    enrolled, eligibleHousehold, verifiedFactor,
  };
}
