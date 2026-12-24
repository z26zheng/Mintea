import { withRequestDeadline } from './requestDeadline';

export type FileHandoff = {
  signal: AbortSignal;
  timeoutMs: number;
  onHandoff: () => void;
};

export type FileVerification = (signal: AbortSignal) => Promise<void>;

export class FileVerificationTimeout extends Error {
  constructor() {
    super('The final export check took too long. Try again.');
  }
}

/** Bound the cancellable part of export. The share sheet has its own lifetime. */
export async function prepareFileHandoff<T>(run: (signal: AbortSignal) => Promise<T>, handoff?: FileHandoff) {
  const controller = new AbortController();
  if (!handoff) return run(controller.signal);
  const cancel = () => controller.abort();
  if (handoff.signal.aborted) cancel();
  else handoff.signal.addEventListener('abort', cancel, { once: true });
  try {
    return await withRequestDeadline(run, 'The export check ended.', handoff.timeoutMs, controller);
  } catch (error) {
    if (controller.signal.aborted && !handoff.signal.aborted) throw new FileVerificationTimeout();
    throw error;
  } finally {
    handoff.signal.removeEventListener('abort', cancel);
    controller.abort();
  }
}
