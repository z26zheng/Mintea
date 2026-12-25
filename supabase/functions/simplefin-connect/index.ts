import { handler, HttpError, json } from '../_shared/http.ts';
import { SimplefinBridgeError } from '../_shared/simplefinBridge.ts';
import { type Caller, requireCaller } from '../_shared/supabase.ts';
import { execute, inputBody, parseInput, type Store } from './run.ts';
import { connectionKey } from './vault.ts';

function store(caller: Caller, sessionId: string, assurance: string): Store {
  return async (operation) => {
    const { data, error } = await caller.admin.rpc('simplefin_connection_action', {
      p_action: operation.action,
      p_owner: caller.userId,
      p_household: caller.householdId,
      p_session: sessionId,
      p_aal: assurance,
      p_connection: 'connectionId' in operation ? operation.connectionId : null,
      p_envelope: operation.action === 'finish' ? operation.envelope : null,
      p_calendar: operation.action === 'verify' ? operation.calendar : null,
    });
    if (error?.code === '54000') throw new SimplefinBridgeError('rate_limited');
    if (error?.code === '42501') throw new HttpError(403, 'Verify the signed-in account.');
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      throw new HttpError(409, 'Recheck the connection before continuing.');
    }
    return data;
  };
}

const route = handler(async (request) => {
  if (request.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const caller = await requireCaller(request);
  const token = request.headers.get('Authorization')!.slice(7);
  const { data, error } = await caller.admin.auth.getClaims(token);
  const claims = data?.claims;
  if (error || claims?.sub !== caller.userId || !claims.session_id || !claims.aal) {
    throw new HttpError(401, 'Verify your sign-in.');
  }
  const scope = { ownerId: caller.userId, householdId: caller.householdId };
  try {
    const input = parseInput(await inputBody(request), scope);
    const pilot = Deno.env.get('MINTEA_SIMPLEFIN_TESTER_ID');
    const enabled = Deno.env.get('MINTEA_SIMPLEFIN_ENABLED') === 'true' &&
      (pilot === undefined || pilot === caller.userId);
    const key = enabled ? await connectionKey(Deno.env.get('MINTEA_SIMPLEFIN_ENCRYPTION_KEY')) : null;
    return json(await execute(scope, input, store(caller, claims.session_id, claims.aal), key, { signal: request.signal }));
  } catch (error) {
    if (!(error instanceof SimplefinBridgeError)) throw error;
    const status = error.code === 'rate_limited' ? 429 : error.code === 'invalid_setup_token' ? 400 : 502;
    return json({ code: error.code, error: error.message }, status);
  }
});

Deno.serve(async (request) => {
  const response = await route(request);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
});
