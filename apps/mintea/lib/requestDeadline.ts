export class RequestDeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestDeadlineError';
  }
}

/** Stop waiting even if a native transport ignores abort. A timed-out write
 * may have reached the server, so its caller must verify before retrying. */
export async function withRequestDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  message: string,
  milliseconds = 15_000,
  controller = new AbortController(),
): Promise<T> {
  const { signal } = controller;
  if (signal.aborted) throw new RequestDeadlineError(message);
  let stop: () => void;
  const expired = new Promise<never>((_, reject) => { stop = () => reject(new RequestDeadlineError(message)); });
  signal.addEventListener('abort', stop!, { once: true });
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try {
    const result = await Promise.race([expired, run(signal)]);
    if (signal.aborted) throw new RequestDeadlineError(message);
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop!);
  }
}

/** A query can be superseded by a write or a different reader. Cancel its
 * transport immediately, and release the observer even if it ignores abort. */
export async function withQueryDeadline<T>(
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
  message: string,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  try {
    return await withRequestDeadline(read, message, 15_000, controller);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
