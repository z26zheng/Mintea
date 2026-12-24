/** Stop waiting even if a native transport ignores abort. A timed-out write
 * may have reached the server, so its caller must verify before retrying. */
export async function withRequestDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  message: string,
  milliseconds = 15_000,
  controller = new AbortController(),
): Promise<T> {
  const { signal } = controller;
  if (signal.aborted) throw new Error(message);
  let stop: () => void;
  const expired = new Promise<never>((_, reject) => { stop = () => reject(new Error(message)); });
  signal.addEventListener('abort', stop!, { once: true });
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try {
    const result = await Promise.race([expired, run(signal)]);
    if (signal.aborted) throw new Error(message);
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop!);
  }
}
