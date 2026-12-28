export const REQUEST_TIMEOUT_MS = 4_000;

// Wait only for this operation. A late database reply must never resume
// the worker after its decision to skip a send.
export async function requestWithin<T>(start: () => PromiseLike<T>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([start(), new Promise<null>(resolve => {
      timer = setTimeout(resolve, timeoutMs, null);
    })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
