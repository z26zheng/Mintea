import { workerRelease } from './release.ts';

/** Probe deployment revision without loading credentials, reading a body or starting work. */
export function withServicePreflight(run: (request: Request) => Promise<Response>) {
  return (request: Request): Promise<Response> => {
    if (request.method !== 'OPTIONS') return run(request);
    // Scheduler and webhook routes are server-only. Do not enable browser access.
    return Promise.resolve(new Response(null, {
      status: 204,
      headers: { 'Cache-Control': 'no-store', 'X-Mintea-Release': workerRelease },
    }));
  };
}
