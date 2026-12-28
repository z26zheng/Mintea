import { HttpError } from './http.ts';

// Provider and market review is required before this release can send an address.
export const externalPropertyLookupsOpen: boolean = false;

export const propertyProviderEnabled = (value: string | undefined) => value === 'true';

export function privatePropertyResponse(route: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    const response = await route(request);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    return response;
  };
}

class PropertyBodyTooLarge extends Error {}

async function readBoundedJson(source: Request | Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  const body = source.body;
  if (!body) throw new Error();
  if (Number(source.headers.get('content-length')) > maxBytes) {
    void body.cancel().catch(() => {});
    throw new PropertyBodyTooLarge();
  }
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return JSON.parse(chunks.join('') + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new PropertyBodyTooLarge();
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

export async function readPropertyRequest(request: Request): Promise<Record<string, unknown>> {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  try {
    const body = await readBoundedJson(request, 4096, signal);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof PropertyBodyTooLarge) throw new HttpError(413, 'The property request is too large.');
    throw new HttpError(400, 'Send a valid property request.');
  }
}

export class PropertyProviderError extends Error {
  constructor(readonly status: number) {
    super('Property provider request failed.');
  }
}

export async function requestPropertyProviderJson(url: URL, options: {
  fetcher?: typeof fetch;
  headers?: Record<string, string>;
  signal: AbortSignal;
  timeoutMs: number;
  maxBytes: number;
}): Promise<unknown> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
  try {
    signal.throwIfAborted();
    const response = await (options.fetcher ?? fetch)(url, {
      headers: { Accept: 'application/json', ...options.headers },
      signal, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (signal.aborted || response.redirected || response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw new PropertyProviderError(signal.aborted || response.redirected ? 502 : response.status);
    }
    return await readBoundedJson(response, options.maxBytes, signal);
  } catch (error) {
    if (error instanceof PropertyProviderError) throw error;
    // Fetch and parse failures can include the upstream URL or response body.
    throw new PropertyProviderError(502);
  }
}
