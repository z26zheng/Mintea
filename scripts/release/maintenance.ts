// A short-lived replacement for the old Edge handlers. Keep the gateway's
// normal JWT policy. A webhook must receive a retryable failure, never an
// acknowledgement for an event that was not processed.
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Cache-Control': 'no-store',
  'X-Mintea-Release': 'updating-20261222161000',
};

Deno.serve((request) => request.method === 'OPTIONS'
  ? new Response(null, { status: 204, headers })
  : Response.json({ error: 'Mintea is updating. Please try again in a few minutes.' }, {
    status: 503, headers: { ...headers, 'Retry-After': '60' },
  }));
