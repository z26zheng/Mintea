/** Inspect aggregate recovery or Sandbox settings, or run one bounded cleanup pass. */
import {
  creditCleanupCounts, creditCleanupSecretHeader, creditSandboxChecks, spinwheelCheckQuery,
} from '../supabase/functions/credit-report/cleanup.ts';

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

async function requestCleanup(env: Env, action: 'check' | 'check-spinwheel' | 'run', send: typeof fetch) {
  const method = action === 'run' ? 'POST' : 'GET';
  const query = action === 'check-spinwheel' ? spinwheelCheckQuery : '';
  const target = new URL(credential(env, 'SUPABASE_URL'));
  const local = target.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(target.hostname);
  const hosted = target.protocol === 'https:' && !target.port && /^[a-z0-9-]+\.supabase\.co$/.test(target.hostname);
  if (!(local || hosted) || target.username || target.password || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('Use the verified project origin.');
  }
  const service = credential(env, 'SUPABASE_SERVICE_ROLE_KEY');
  const secret = credential(env, 'MINTEA_CREDIT_CLEANUP_SECRET');
  if (service === secret) throw new Error('Use separate service credentials.');
  const response = await send(target.origin + '/functions/v1/credit-report' + query, {
    method, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(method === 'GET' ? 15_000 : 55_000),
    headers: {
      apikey: service, Authorization: 'Bearer ' + service,
      [creditCleanupSecretHeader]: secret,
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  if (!response.ok) throw new Error('The cleanup operation could not be confirmed.');
  const body = await response.json();
  const counts = creditCleanupCounts(body?.recovery);
  if (!counts) throw new Error('Cleanup result is incomplete.');
  return { body, counts };
}

export async function cleanupCreditReports(env: Env, send: typeof fetch = fetch) {
  const { body, counts } = await requestCleanup(env, 'run', send);
  return {
    completed: aggregate(body?.completed),
    pendingInBatch: aggregate(body?.pendingInBatch),
    ...counts,
    purged: aggregate(body?.retention?.purged),
    minimized: aggregate(body?.retention?.minimized),
  };
}

export async function runCreditCleanupCommand(args: readonly string[], env: Env, send: typeof fetch = fetch) {
  if (!args.length) {
    const summary = await cleanupCreditReports(env, send);
    return { summary, exitCode: summary.awaitingProviderEvidence ? 2 : 0 };
  }
  if (args.length !== 1 || !['--check', '--check-spinwheel'].includes(args[0])) {
    throw new Error('Expected --check, --check-spinwheel or no arguments.');
  }
  const inspect = args[0] === '--check-spinwheel';
  const { body, counts } = await requestCleanup(env, inspect ? 'check-spinwheel' : 'check', send);
  const queueExit = counts.awaitingProviderEvidence ? 2 : counts.open ? 3 : 0;
  if (!inspect) return { summary: counts, exitCode: queueExit };
  const spinwheel = creditSandboxChecks(body?.spinwheel);
  if (!spinwheel) throw new Error('Sandbox check is incomplete.');
  // A missing PDF key disables file export only. Summary checks still work.
  const configured = spinwheel.enabled && spinwheel.vendorKeyConfigured && spinwheel.phoneConfigured &&
    spinwheel.testerConfigured && spinwheel.enrolled && spinwheel.eligibleHousehold && spinwheel.verifiedFactor;
  return { summary: { ...counts, spinwheel }, exitCode: queueExit || (configured ? 0 : 4) };
}

if (import.meta.main && typeof Deno !== 'undefined') {
  try {
    const { summary, exitCode } = await runCreditCleanupCommand(Deno.args, (name) => Deno.env.get(name));
    console.log(JSON.stringify(summary));
    Deno.exitCode = exitCode;
  } catch {
    console.error('Could not verify report cleanup. Check the service configuration and retry.');
    Deno.exitCode = 1;
  }
}
