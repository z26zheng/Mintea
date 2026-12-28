import { HttpError, json } from '../_shared/http.ts';
import type { Caller } from '../_shared/supabase.ts';

const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);
const revision = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));
const disclosureVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^rentcast-monthly-us-[a-z0-9-]{1,45}$/.test(value);

export function monthlyConsentRequest(body: Record<string, unknown>) {
  const bad = () => new HttpError(400, 'Check the monthly estimate request.');
  const { action, accountId, version, expectedRevision, requestId, grantId } = body;
  if (!uuid(accountId)) throw bad();
  const allowed = (...keys: string[]) =>
    Object.keys(body).every(key => key === 'action' || key === 'accountId' || keys.includes(key));

  if (action === 'review-monthly-estimates' && allowed()) {
    return { decision: 'review', accountId } as const;
  }
  if (action === 'allow-monthly-estimates' && allowed('version', 'expectedRevision', 'requestId') &&
      disclosureVersion(version) && revision(expectedRevision) && uuid(requestId)) {
    return { decision: 'grant', accountId, version, expectedRevision, reference: requestId } as const;
  }
  if (action === 'stop-monthly-estimates' && allowed('grantId') && uuid(grantId)) {
    return { decision: 'withdraw', accountId, version: null, expectedRevision: null, reference: grantId } as const;
  }
  throw bad();
}

export async function respondToMonthlyConsent(
  { admin, userId, householdId }: Caller,
  session: { p_session_id: string; p_aal: string },
  body: Record<string, unknown>,
  signal: AbortSignal,
) {
  const input = monthlyConsentRequest(body);
  const scope = { p_owner_id: userId, p_household_id: householdId, ...session, p_account_id: input.accountId };
  const request = input.decision === 'review'
    ? admin.rpc('read_rentcast_monthly_consent', scope)
    : admin.rpc('change_rentcast_monthly_consent', {
      ...scope, p_decision: input.decision, p_disclosure_version: input.version,
      p_expected_updated_at: input.expectedRevision, p_reference: input.reference,
    });
  const { data, error } = await request.abortSignal(signal);
  if (error?.code === '42501' || data?.status === 'scope_changed') {
    throw new HttpError(409, 'Monthly estimate access changed. Reopen the property and review its current settings.');
  }
  if (error || !revision(data?.revision)) throw new HttpError(503, 'Could not confirm the monthly estimate settings.');

  if (input.decision === 'review') {
    const { disclosure, activeGrantId } = data;
    if (data.status !== 'current' || (activeGrantId !== null && !uuid(activeGrantId)) ||
        !disclosureVersion(disclosure?.version) || disclosure.purpose !== 'monthly-property-estimates' ||
        disclosure.provider !== 'RentCast' || disclosure.market !== 'US' || disclosure.channel !== 'property-value' ||
        typeof disclosure.text !== 'string' || !disclosure.text.trim()) {
      throw new HttpError(503, 'Could not confirm the monthly estimate settings.');
    }
    const { version, purpose, provider, market, channel, text } = disclosure;
    return json({ revision: data.revision, activeGrantId, disclosure: { version, purpose, provider, market, channel, text } });
  }
  if ((data.status !== 'withdrawn' && (input.decision !== 'grant' || data.status !== 'granted')) ||
      data.grantId !== input.reference) {
    throw new HttpError(503, 'Could not confirm the monthly estimate settings.');
  }
  return json({ status: data.status, grantId: data.grantId, revision: data.revision });
}
