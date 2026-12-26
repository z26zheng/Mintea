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

/** Retire a pending browser export even if focus returns before its next check. */
export function watchBrowserFileHandoff(controller: AbortController) {
  if (typeof window === 'undefined' || typeof document === 'undefined' || controller.signal.aborted) return;
  const abort = () => controller.abort();
  const visibility = () => {
    if (document.visibilityState !== 'visible') abort();
  };
  const stop = () => {
    window.removeEventListener('blur', abort);
    document.removeEventListener('visibilitychange', visibility);
    controller.signal.removeEventListener('abort', stop);
  };
  window.addEventListener('blur', abort);
  document.addEventListener('visibilitychange', visibility);
  controller.signal.addEventListener('abort', stop, { once: true });
  visibility();
  return stop;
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
