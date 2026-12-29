import { withRequestDeadline } from './requestDeadline';

/** Advisory only. Signup remains available when this anonymous read cannot be verified. */
export async function readRegistrationAvailability(controller: AbortController): Promise<boolean | null> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  try {
    return await withRequestDeadline(async (signal) => {
      const endpoint = new URL('rest/v1/rpc/mintea_registration_available', `${url.replace(/\/$/, '')}/`);
      const response = await fetch(endpoint.href, {
        method: 'POST',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
        body: '{}', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
      });
      if (!response.ok) return null;
      const available: unknown = await response.json();
      return typeof available === 'boolean' ? available : null;
    }, 'Could not check signup availability.', 4_000, controller);
  } catch {
    return null;
  }
}
