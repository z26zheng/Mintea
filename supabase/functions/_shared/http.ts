import { workerRelease } from './release.ts';

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'HttpError';
  }
}

// The web build runs in a browser, so every function needs preflight support.
export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

/**
 * Wraps a handler with preflight support and uniform error shaping, so a
 * thrown `HttpError` becomes a proper status and everything else becomes a 500
 * without leaking internals to the client.
 */
export function handler(
  fn: (req: Request) => Promise<Response>,
  preflightHeaders: Readonly<Record<string, string>> = {},
): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method === 'OPTIONS') {
      return new Response('ok', {
        headers: {
          ...preflightHeaders,
          ...corsHeaders,
          'X-Mintea-Release': workerRelease,
          'Cache-Control': 'no-store',
        },
      });
    }

    try {
      return await fn(req);
    } catch (error) {
      if (error instanceof HttpError) {
        return json({ error: error.message }, error.status);
      }

      // Provider and database exceptions can contain request details, addresses,
      // or financial values. Only explicit HttpError messages are public.
      console.error('Unexpected request failure');
      return json({ error: 'Unexpected server error. Please try again.' }, 500);
    }
  };
}

export async function readJson<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'Expected a JSON body');
  }
}
