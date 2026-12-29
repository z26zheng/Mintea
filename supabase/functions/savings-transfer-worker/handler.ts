import { HttpError, handler, json, readJson } from '../_shared/http.ts';
import { workerRelease } from '../_shared/release.ts';
import { hasSeparateServiceAuthorization } from '../_shared/serviceAuthorization.ts';
import { createDwollaSandboxProcessor } from './dwollaSandbox.ts';
import type { ProcessorObservation, SourceAvailability, TransferProcessor } from './processor.ts';
import { runSavingsWorker, type SavingsWorkerStore, type TransferWork } from './run.ts';

type Environment = (name: string) => string | undefined;
type Dependencies = {
  env: Environment;
  createRpc: () => (name: string, args: Record<string, unknown>) => Promise<unknown>;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  externalTransfersOpen?: boolean;
};

function localSimulatorAllowed(env: Environment): boolean {
  if (workerRelease !== 'local' || env('MINTEA_SAVINGS_SIMULATOR_ENABLED') !== 'true') return false;
  const url = new URL(env('SUPABASE_URL') ?? 'http://invalid');
  // The Supabase CLI's internal gateway is http://kong:8000, or local
  // commands provide a loopback endpoint. The build marker is also required.
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', 'kong'].includes(url.hostname);
}

export function createSavingsWorkerHandler({ env, createRpc, request: fetchDwolla = fetch, externalTransfersOpen = false }: Dependencies) {
  return handler(async (request) => {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST for the savings scheduler');
    if (!hasSeparateServiceAuthorization(request.headers, env('SUPABASE_SERVICE_ROLE_KEY'),
      'x-mintea-savings-worker-secret', env('MINTEA_SAVINGS_WORKER_SECRET'))) {
      throw new HttpError(401, 'Savings scheduler authorization required');
    }
    const body = await readJson<{ provider?: string; mode?: string } | null>(request);
    const { mode = 'run', provider: requestedProvider } = body ?? {};
    const checkOnly = mode === 'check';
    if ((mode !== 'run' && !checkOnly) || (checkOnly && requestedProvider !== undefined)) {
      throw new HttpError(400, 'Choose a supported savings scheduler mode');
    }
    // A check request omits provider so older deployments reject it before staging.
    const provider = checkOnly ? 'dwolla-sandbox' : requestedProvider;
    if (provider !== 'simulator' && provider !== 'dwolla-sandbox') {
      throw new HttpError(400, 'Choose a supported savings scheduler provider');
    }

    const allowSubmission = provider === 'simulator' || externalTransfersOpen;
    if (checkOnly && !allowSubmission) throw new HttpError(409, 'New Dwolla Sandbox transfers are paused');
    let externalProcessor: TransferProcessor | undefined;
    if (provider === 'simulator') {
      if (!localSimulatorAllowed(env)) throw new HttpError(409, 'The local savings simulator is disabled');
    } else {
      const key = env('MINTEA_DWOLLA_SANDBOX_KEY');
      const secret = env('MINTEA_DWOLLA_SANDBOX_SECRET');
      if (env('MINTEA_DWOLLA_SANDBOX_ENABLED') !== 'true' || !key || !secret) {
        throw new HttpError(409, 'Dwolla Sandbox access is disabled');
      }
      const processor = createDwollaSandboxProcessor({ key, secret, request: fetchDwolla });
      const pin = env('MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID');
      if (allowSubmission) {
        const access = await processor.verifyAccess(pin);
        // Staging refreshes the database heartbeat even when the queue is empty.
        if (access.status !== 'verified') return json({ error: access.error }, 503);
        if (checkOnly) return json({ environment: access.environment, status: access.status });
        externalProcessor = processor;
      } else {
        let access: ReturnType<typeof processor.verifyAccess> | undefined;
        externalProcessor = {
          readAvailability: async () => null,
          submit: async () => { throw new Error('New Dwolla Sandbox transfers are paused'); },
          lookup: async (...args) => {
            // Reconciliation is the only reason to contact Dwolla during the hold.
            // A queue of scheduled work must never authenticate with the provider.
            if ((await (access ??= processor.verifyAccess(pin))).status !== 'verified') {
              throw new Error('Could not verify Dwolla Sandbox access');
            }
            return processor.lookup(...args);
          },
        };
      }
    }

    const invoke = createRpc();
    async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
      return await invoke(name, args) as T;
    }

    const store: SavingsWorkerStore = {
      stage: (chosenProvider) => rpc<number>('stage_automated_savings', { p_provider: chosenProvider }),
      claim: (chosenProvider) => rpc<TransferWork | null>('claim_automated_savings', { p_provider: chosenProvider }),
      authorize: (work, availability) => rpc<string | null>('authorize_automated_savings_submission', {
        p_id: work.intent.id, p_lease: work.leaseToken,
        p_available_cents: availability?.availableCents ?? null, p_observed_at: availability?.observedAt ?? null,
      }),
      observe: (work, observation) => rpc<boolean>('record_automated_savings_observation', {
        p_id: work.intent.id, p_lease: work.leaseToken,
        p_status: observation.state, p_transfer_id: observation.transferId,
        p_requires_review: observation.requiresReview === true,
        p_linked_credit_seen: observation.linkedCreditSeen === true,
      }),
    };

    const results = await runSavingsWorker(store, provider, (work) => {
      if (externalProcessor) return externalProcessor;
      const claim = { p_id: work.intent.id, p_lease: work.leaseToken };
      return {
        readAvailability: () => rpc<SourceAvailability | null>('read_automated_savings_simulator_balance', claim),
        submit: () => rpc<ProcessorObservation>('run_automated_savings_simulator', { ...claim, p_submit: true }),
        lookup: () => rpc<ProcessorObservation>('run_automated_savings_simulator', { ...claim, p_submit: false }),
      };
    }, { allowSubmission });
    return json(results);
  });
}
