import type {
  ProcessorObservation,
  SavingsProcessor,
  SourceAvailability,
  TransferIntent,
  TransferProcessor,
} from './processor.ts';

export type TransferWork = {
  kind: 'evaluate' | 'reconcile';
  checkAvailability: boolean;
  leaseToken: string;
  providerTransferId: string | null;
  providerIdVerified?: boolean;
  intent: TransferIntent;
};

export type SavingsWorkerStore = {
  stage(provider: SavingsProcessor): Promise<number>;
  claim(provider: SavingsProcessor): Promise<TransferWork | null>;
  authorize(work: TransferWork, availability: SourceAvailability | null): Promise<string | null>;
  observe(work: TransferWork, observation: ProcessorObservation): Promise<boolean>;
};

const unknownObservation: ProcessorObservation = { state: 'unknown', transferId: null };
const observationStates: ReadonlySet<string> = new Set(['pending', 'settled', 'failed', 'returned', 'unknown']);

function readAvailability(value: SourceAvailability | null): SourceAvailability | null {
  if (value && Number.isSafeInteger(value.availableCents) && value.availableCents >= 0 &&
      value.availableCents <= 1_000_000_000_000 && typeof value.observedAt === 'string' &&
      Number.isFinite(Date.parse(value.observedAt))) {
    return value;
  }
  return null;
}

function readObservation(value: ProcessorObservation): ProcessorObservation {
  if (!value || !observationStates.has(value.state)) return unknownObservation;
  if (value.transferId !== null &&
      (typeof value.transferId !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(value.transferId))) {
    return unknownObservation;
  }
  return value;
}

export async function runSavingsWorker(
  store: SavingsWorkerStore,
  provider: SavingsProcessor,
  loadProcessor: (work: TransferWork) => TransferProcessor,
  { allowSubmission = true } = {},
) {
  const maxJobs = 8;
  const stopAt = Date.now() + 25_000;
  const counts = {
    staged: allowSubmission ? await store.stage(provider) : 0,
    submitted: 0, reconciled: 0, skipped: 0, uncertain: 0, unsuccessful: 0,
  };
  for (let index = 0; index < maxJobs && Date.now() < stopAt; index += 1) {
    const work = await store.claim(provider);
    if (!work) break;
    if (work.intent.provider !== provider) throw new Error('Savings processor routing did not match the claim.');
    if (!allowSubmission && work.kind !== 'reconcile') {
      // Missing balance evidence makes the ledger record a skip and release
      // the lease. Restored scheduled rows cannot crowd out reconciliation.
      if (await store.authorize(work, null) !== null) {
        throw new Error('A held savings occurrence unexpectedly became eligible.');
      }
      counts.skipped += 1;
      continue;
    }
    const processor = loadProcessor(work);
    let authorizeBy: string | undefined;
    let availability: SourceAvailability | null = null;
    if (work.kind === 'evaluate') {
      try {
        if (work.checkAvailability) availability = readAvailability(await processor.readAvailability(work.intent));
      } catch {
        // A provider outage cannot satisfy the balance reserve.
      }
      authorizeBy = (await store.authorize(work, availability)) ?? undefined;
      if (!authorizeBy) {
        counts.skipped += 1;
        continue;
      }
    } else {
      counts.reconciled += 1;
    }

    let observation = unknownObservation;
    try {
      if (work.kind === 'reconcile') {
        observation = readObservation(await processor.lookup(work.intent, work.providerTransferId, work.providerIdVerified));
      } else if (authorizeBy && Date.parse(authorizeBy) > Date.now()) {
        // Keep the legacy counter for callers. It counts adapter calls, which can stop before a transfer POST.
        counts.submitted += 1;
        observation = readObservation(await processor.submit(work.intent, authorizeBy, availability?.observedAt));
      } else {
        // No mutating call was attempted before this dispatch window expired.
        counts.skipped += 1;
        observation = { state: 'failed', transferId: null };
      }
    } catch {
      // Submissions that fail ambiguously are never initiated a second time.
    }
    const persisted = await store.observe(work, observation);
    if (!persisted || observation.state === 'unknown') counts.uncertain += 1;
    if (observation.state === 'failed' || observation.state === 'returned') counts.unsuccessful += 1;
  }
  return counts;
}
