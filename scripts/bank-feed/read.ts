// Each provider owns its allowed routes, credentials and wire format.
// All reads in one operation share one byte budget and deadline.
const maximumBytes = 1_048_576;

export type FeedTransport = (url: URL, init: RequestInit) => Promise<Response>;
export type ReadJson = (url: URL) => Promise<unknown>;

type Fail = (code: 'invalid_request' | 'access_denied' | 'rate_limited' | 'unavailable' | 'invalid_response' |
  'too_large' | 'timeout' | 'cancelled') => never;

export function maskFeedDescription(input: string) {
  return input.replace(/\p{Cf}/gu, '').trim()
    .replace(/(?:\p{Nd}[./\p{Zs}\p{Dash}]*){6,}\p{Nd}/gu, '••••');
}

async function readJson(transport: FeedTransport, url: URL, signal: AbortSignal, takeBytes: (count: number) => void,
  fail: Fail, parse: (text: string) => unknown, knownError: (error: unknown) => boolean, onNotFound?: () => never): Promise<unknown> {
  signal.throwIfAborted();
  const requestedUrl = url.href;
  let response: Response;
  try {
    response = await transport(url, { method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
      referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, signal });
  } catch {
    signal.throwIfAborted();
    return fail('unavailable');
  }
  const unexpectedUrl = response.redirected || (response.url !== '' && response.url !== requestedUrl);
  if (signal.aborted || response.status !== 200 || unexpectedUrl) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (unexpectedUrl || (response.status >= 300 && response.status < 400)) fail('invalid_response');
    if (response.status === 401 || response.status === 403) fail('access_denied');
    if (response.status === 404 && onNotFound) onNotFound();
    if (response.status === 429) fail('rate_limited');
    fail('unavailable');
  }
  if (!response.body) fail('invalid_response');
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const pieces: string[] = [];
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const chunk = await reader.read().catch(() => fail('invalid_response'));
      signal.throwIfAborted();
      if (chunk.done) break;
      takeBytes(chunk.value.byteLength);
      pieces.push(decoder.decode(chunk.value, { stream: true }));
    }
    return parse(pieces.join('') + decoder.decode());
  } catch (error) {
    signal.throwIfAborted();
    if (knownError(error)) throw error;
    return fail('invalid_response');
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    reader.releaseLock();
  }
}

export async function withFeedReader<T>({ transport, signal, timeoutMs = 15_000, fail, knownError, parse = JSON.parse, onNotFound }: {
  transport: FeedTransport; signal?: AbortSignal | undefined; timeoutMs?: number | undefined; fail: Fail;
  knownError: (error: unknown) => boolean; parse?: (text: string) => unknown; onNotFound?: () => never;
}, work: (read: ReadJson) => Promise<T>): Promise<T> {
  if (typeof transport !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) fail('invalid_request');
  if (signal?.aborted) fail('cancelled');
  const deadline = new AbortController();
  const scope = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  let bytes = 0;
  const read: ReadJson = (url) => readJson(transport, url, scope, (count) => {
    bytes += count;
    if (bytes > maximumBytes) fail('too_large');
  }, fail, parse, knownError, onNotFound);
  let stop!: () => void;
  const interrupted = new Promise<never>((_, reject) => { stop = () => reject(scope.reason); });
  scope.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    return await Promise.race([interrupted, work(read)]);
  } catch (error) {
    if (signal?.aborted) fail('cancelled');
    if (deadline.signal.aborted) fail('timeout');
    if (knownError(error)) throw error;
    return fail('unavailable');
  } finally {
    clearTimeout(timer);
    scope.removeEventListener('abort', stop);
  }
}
