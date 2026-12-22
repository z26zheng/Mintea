/** A setup belongs to one focused route visit within one sign-in session. */
export function createAuthenticatorSetup(discard: (factorId: string) => Promise<void>) {
  let open = true;
  let pending: string | null = null;
  let verifying = false;

  function discardPending() {
    if (!pending || verifying) return;
    const factorId = pending;
    pending = null;
    void discard(factorId).catch(() => {
      // Unfinished factors can still be discarded in authenticator settings.
    });
  }

  return {
    track(factorId: string) {
      pending = factorId;
      if (!open) discardPending();
      return open;
    },
    close() {
      open = false;
      discardPending();
    },
    async cancel() {
      if (!open || !pending) return false;
      const factorId = pending;
      pending = null;
      try {
        await discard(factorId);
        return true;
      } catch (error) {
        if (open) pending = factorId;
        throw error;
      }
    },
    async verify(action: (factorId: string) => Promise<void>) {
      if (!open || !pending) return false;
      verifying = true;
      try {
        await action(pending);
        pending = null;
        return true;
      } finally {
        verifying = false;
        if (!open) discardPending();
      }
    },
  };
}

/** Cleanup may run after sign-out. Use the original credentials and only an unverified factor. */
export async function discardAuthenticatorSetup(
  userId: string, accessToken: string, factorId: string,
  url = process.env.EXPO_PUBLIC_SUPABASE_URL, apikey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
) {
  const failure = 'Could not discard your authenticator setup.';
  if (!url || !apikey) throw new Error(failure);
  const origin = `${url.replace(/\/$/, '')}/auth/v1`;
  const headers = { apikey, Authorization: `Bearer ${accessToken}`, 'X-Supabase-Api-Version': '2024-01-01' };
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 15_000);
  try {
    const options = { headers, signal: abort.signal, redirect: 'error', credentials: 'omit', cache: 'no-store' } as const;
    const response = await fetch(`${origin}/user`, options);
    if (!response.ok) throw new Error(failure);
    const user: { id?: unknown; factors?: { id?: unknown; status?: unknown; factor_type?: unknown }[] } | null = await response.json();
    if (user?.id !== userId) throw new Error(failure);
    const factor = Array.isArray(user.factors) && user.factors.find((item) => item?.id === factorId);
    if (!factor || factor.status === 'verified') return;
    if (factor.factor_type !== 'totp' || factor.status !== 'unverified') throw new Error(failure);
    const removed = await fetch(`${origin}/factors/${encodeURIComponent(factorId)}`, { ...options, method: 'DELETE' });
    if (!removed.ok) throw new Error(failure);
  } catch {
    throw new Error(failure);
  } finally {
    clearTimeout(timeout);
  }
}
