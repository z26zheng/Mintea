type Claims = {
  sub: string;
  aal?: string;
  session_id?: string;
};

/** The subject comes from GoTrue's authenticated user response. The claim
 * reader must verify the same bearer token through the Supabase Auth SDK. */
export async function financialSessionAllowed(
  userId: string,
  readClaims: () => Promise<{ data: { claims: Claims } | null; error: unknown }>,
  checkSession: (sessionId: string | null, assurance: string | null) =>
    PromiseLike<{ data: unknown; error: unknown }>,
): Promise<boolean> {
  try {
    const { data, error } = await readClaims();
    if (error || data?.claims.sub !== userId) return false;
    const decision = await checkSession(data.claims.session_id ?? null, data.claims.aal ?? null);
    return !decision.error && decision.data === true;
  } catch {
    return false;
  }
}
