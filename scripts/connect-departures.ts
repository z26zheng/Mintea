/** Inspect or acknowledge billing departures, or process one bounded Stripe pass. */
import project from './production-supabase.json' with { type: 'json' };
import { stripeClosureAdapter, type StripeClosureAdapter } from '../supabase/functions/connect-billing/stripeClosure.ts';
import { isUuid, record } from '../supabase/functions/connect-billing/verified.ts';

type Operation = 'check' | 'acknowledge' | 'claim' | 'confirmed' | 'review';
type Work = (action: Operation, lease: string | null) => Promise<unknown>;
type DepartureCounts = { confirmed: number; ready: number; working: number; review: number; unsettled: number };
const failed = () => new Error('Billing reconciliation needs review.');
function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw failed();
  return value;
}

async function departureCounts(work: Work, action: 'check' | 'acknowledge', confirmed = 0): Promise<DepartureCounts> {
  const result = record(await work(action, null));
  return {
    confirmed, ready: count(result?.ready), working: count(result?.working),
    review: count(result?.review), unsettled: count(result?.unsettled),
  };
}

function hasOutstandingWork(counts: DepartureCounts) {
  return counts.ready > 0 || counts.working > 0 || counts.review > 0 || counts.unsettled > 0;
}

export async function reconcileDepartures(work: Work, stripe?: StripeClosureAdapter) {
  let confirmed = 0;
  if (stripe) {
    for (let batch = 0; batch < 10; batch++) {
      const task = record(await work('claim', null));
      if (task?.claimed === false) break;
      if (task?.claimed !== true || !isUuid(task.lease) || !isUuid(task.subject) || !isUuid(task.checkoutId) ||
          (task.cadence !== 'monthly' && task.cadence !== 'annual') ||
          (task.sessionId !== null && typeof task.sessionId !== 'string') ||
          (task.subscriptionId !== null && typeof task.subscriptionId !== 'string') ||
          (!task.sessionId && !task.subscriptionId)) throw failed();
      const proof = await stripe.close({
        subject: task.subject, checkoutId: task.checkoutId, cadence: task.cadence,
        sessionId: task.sessionId, subscriptionId: task.subscriptionId,
      }).catch(() => null);
      const verified = proof?.kind === 'confirmed' &&
        (proof.target === 'subscription' || (proof.target === 'checkout' && task.subscriptionId === null));
      const saved = record(await work(verified ? 'confirmed' : 'review', task.lease));
      if (saved?.recorded !== true) throw failed();
      if (verified) confirmed++;
    }
  }
  return departureCounts(work, stripe ? 'acknowledge' : 'check', confirmed);
}

export async function departureCommand(args: string[], get: (name: string) => string | undefined,
  transport: typeof fetch = fetch) {
  const mode = args[0];
  if (args.length !== 1 || !['--check', '--acknowledge', '--process'].includes(mode)) throw failed();
  const url = get('SUPABASE_URL');
  const service = get('SUPABASE_SERVICE_ROLE_KEY');
  if (url !== 'https://' + project.projectRef + '.supabase.co' || !service || /\s/.test(service)) throw failed();
  const adapter = mode === '--process' ? stripeClosureAdapter(get) : undefined;
  if (adapter === null || (adapter && service === get('MINTEA_STRIPE_SECRET_KEY'))) throw failed();
  const work: Work = async (p_action, p_lease) => {
    const result = await transport(url + '/rest/v1/rpc/connect_closure_work', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { apikey: service, Authorization: 'Bearer ' + service, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_action, p_lease }),
    });
    if (!result.ok) { await result.body?.cancel(); throw failed(); }
    return result.json();
  };
  if (mode === '--acknowledge') {
    // Report the acknowledgment's counts too, in case work arrived after this check.
    const counts = await departureCounts(work, 'check');
    return hasOutstandingWork(counts) ? counts : departureCounts(work, 'acknowledge');
  }
  return reconcileDepartures(work, adapter);
}

if (import.meta.main) {
  try {
    const counts = await departureCommand(Deno.args, key => Deno.env.get(key));
    console.log(JSON.stringify(counts));
    if (hasOutstandingWork(counts)) Deno.exitCode = 2;
  } catch {
    console.error('Could not confirm billing cleanup. Check access and pending claims before retrying.');
    Deno.exitCode = 1;
  }
}
