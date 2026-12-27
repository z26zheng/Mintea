/** One bounded cleanup pass. Only numeric, aggregate results leave this module. */
type Env = (name: string) => string | undefined;

function credential(env: Env, name: string) {
  const raw = env(name);
  if (!raw || /\s/.test(raw)) throw new Error('Missing server configuration.');
  return raw;
}

function aggregate(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Cleanup result is incomplete.');
  }
  return value;
}

export async function cleanupCreditReports(env: Env, send: typeof fetch = fetch) {
  const target = new URL(credential(env, 'SUPABASE_URL'));
  const local = target.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(target.hostname);
  const hosted = target.protocol === 'https:' && !target.port && /^[a-z0-9-]+\.supabase\.co$/.test(target.hostname);
  if (!(local || hosted) || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('Use the verified project origin.');
  }
  const service = credential(env, 'SUPABASE_SERVICE_ROLE_KEY');
  const secret = credential(env, 'MINTEA_CREDIT_CLEANUP_SECRET');
  if (service === secret) throw new Error('Use separate service credentials.');
  const response = await send(target.origin + '/functions/v1/credit-report', {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(55000),
    headers: {
      apikey: service, Authorization: 'Bearer ' + service,
      'x-mintea-credit-cleanup-secret': secret, 'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (!response.ok) throw new Error('The cleanup operation could not be confirmed.');
  const body = await response.json();
  return {
    completed: aggregate(body?.completed),
    pendingInBatch: aggregate(body?.pendingInBatch),
    open: aggregate(body?.recovery?.open),
    awaitingProviderEvidence: aggregate(body?.recovery?.awaitingProviderEvidence),
    retryScheduled: aggregate(body?.recovery?.retryScheduled),
    purged: aggregate(body?.retention?.purged),
    minimized: aggregate(body?.retention?.minimized),
  };
}

if (import.meta.main && typeof Deno !== 'undefined') {
  try {
    if (Deno.args.length) throw new Error('Use environment settings only.');
    const summary = await cleanupCreditReports((name) => Deno.env.get(name));
    console.log(JSON.stringify(summary));
    if (summary.awaitingProviderEvidence) Deno.exitCode = 2;
  } catch {
    console.error('Could not verify report cleanup. Check the service configuration and retry.');
    Deno.exitCode = 1;
  }
}
