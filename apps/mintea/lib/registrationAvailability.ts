import { withRequestDeadline } from './requestDeadline';

export type SignupMarket = 'US' | 'CA-excluding-QC';
const accountNotice = 'manual-account-2026-12-28';

// Separate from the signed-in data client. A failed request, an old server,
// or a malformed response can never authorize collecting signup credentials.
async function registrationRequest(
  rpc: 'mintea_signup_open' | 'begin_mintea_signup', body: object, controller: AbortController,
): Promise<unknown> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  try {
    return await withRequestDeadline(async (signal) => {
      const endpoint = new URL(`rest/v1/rpc/${rpc}`, `${url.replace(/\/$/, '')}/`);
      const response = await fetch(endpoint.href, {
        method: 'POST',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
      });
      if (!response.ok) return null;
      return response.json();
    }, 'Could not check signup availability.', 4_000, controller);
  } catch {
    return null;
  }
}

export async function readRegistrationAvailability(controller: AbortController): Promise<boolean | null> {
  const result = await registrationRequest('mintea_signup_open', {}, controller);
  return typeof result === 'boolean' ? result : null;
}

export async function beginRegistration(market: SignupMarket, adult: boolean, controller: AbortController) {
  if (adult !== true || (market !== 'US' && market !== 'CA-excluding-QC')) return null;
  const ticket = await registrationRequest('begin_mintea_signup', {
    p_market: market, p_adult: true, p_notice: accountNotice,
  }, controller);
  return typeof ticket === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ticket)
    ? ticket : null;
}
