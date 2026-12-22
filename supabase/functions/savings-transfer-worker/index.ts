import { timingSafeEqual } from 'node:crypto';
import { HttpError, handler, json, readJson } from '../_shared/http.ts';
import { workerRelease } from '../_shared/release.ts';
import { serviceClient } from '../_shared/supabase.ts';
import { createDwollaSandboxProcessor } from './dwollaSandbox.ts';
import type { ProcessorObservation, SourceAvailability, TransferProcessor } from './processor.ts';
import { runSavingsWorker, type SavingsWorkerStore, type TransferWork } from './run.ts';

const encoder = new TextEncoder();

function matchesSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const actual = encoder.encode(provided);
  const secret = encoder.encode(expected);
  return actual.length === secret.length && timingSafeEqual(actual, secret);
}

function localSimulatorAllowed(): boolean {
  if (workerRelease !== 'local' || Deno.env.get('MINTEA_SAVINGS_SIMULATOR_ENABLED') !== 'true') return false;
  const url = new URL(Deno.env.get('SUPABASE_URL') ?? 'http://invalid');
  // The Supabase CLI's internal gateway is http://kong:8000, or local
  // commands provide a loopback endpoint. The build marker is also required.
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', 'kong'].includes(url.hostname);
}

Deno.serve(handler(async (request) => {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST for the savings scheduler');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!matchesSecret(request.headers.get('Authorization'), serviceKey && `Bearer ${serviceKey}`) ||
      !matchesSecret(request.headers.get('x-mintea-savings-worker-secret'), Deno.env.get('MINTEA_SAVINGS_WORKER_SECRET'))) {
    throw new HttpError(401, 'Savings scheduler authorization required');
  }
  const body = await readJson<{ provider?: string } | null>(request);
  const provider = body?.provider;
  if (provider !== 'simulator' && provider !== 'dwolla-sandbox') {
    throw new HttpError(400, 'Choose a supported savings scheduler provider');
  }

  let externalProcessor: TransferProcessor | undefined;
  if (provider === 'simulator') {
    if (!localSimulatorAllowed()) throw new HttpError(409, 'The local savings simulator is disabled');
  } else {
    const key = Deno.env.get('MINTEA_DWOLLA_SANDBOX_KEY')?.trim();
    const secret = Deno.env.get('MINTEA_DWOLLA_SANDBOX_SECRET')?.trim();
    if (Deno.env.get('MINTEA_DWOLLA_SANDBOX_ENABLED') !== 'true' || !key || !secret) {
      throw new HttpError(409, 'Dwolla Sandbox access is disabled');
    }
    externalProcessor = createDwollaSandboxProcessor({ key, secret });
  }

  const admin = serviceClient();
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw new Error('Savings worker database operation failed.');
    return data as T;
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
  });
  return json(results);
}));
