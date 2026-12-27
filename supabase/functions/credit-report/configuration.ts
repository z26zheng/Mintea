import { creditReviewKey, identifier } from './spinwheel.ts';

type Env = (name: string) => string | undefined;

// The provider and the operator check must agree. Never forward a Supabase
// credential or recovery secret to the vendor, including during revocation.
export function spinwheelConfiguration(env: Env) {
  const key = env('MINTEA_SPINWHEEL_SANDBOX_KEY');
  const review = env('MINTEA_CREDIT_REVIEW_SECRET');
  const otherKeys = [env('SUPABASE_SERVICE_ROLE_KEY'), env('SUPABASE_ANON_KEY'), env('MINTEA_CREDIT_CLEANUP_SECRET')];
  const phone = env('MINTEA_SPINWHEEL_TEST_PHONE');
  const tester = env('MINTEA_SPINWHEEL_TESTER_ID');
  return {
    enabled: env('MINTEA_SPINWHEEL_SANDBOX_ENABLED') === 'true',
    apiKey: key && !/\s/.test(key) && key !== review && !otherKeys.includes(key) ? key : undefined,
    tester: identifier(tester) && tester === tester.toLowerCase() ? tester : undefined,
    phone: phone && /^\+1[2-9]\d{9}$/.test(phone) ? phone : undefined,
    reviewKey: creditReviewKey(review, key, ...otherKeys),
  };
}

type ReadEnrollment = (tester: string | null) => Promise<{ data: unknown; error: unknown }>;

// No provider call, credential, phone, user identifier or session detail leaves
// this check. Only the actual authenticated request may authorize a report.
export async function inspectSpinwheel(env: Env, readEnrollment: ReadEnrollment) {
  const config = spinwheelConfiguration(env);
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
