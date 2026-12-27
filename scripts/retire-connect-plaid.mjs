#!/usr/bin/env -S deno run --allow-env --allow-net

const id = /^[0-9a-f-]{36}$/i;

function requireArgs(args, count, flag) {
  if (args.length !== count || (flag && args.at(-1) !== flag)) throw new Error(usage);
}

const usage = [
  'Connect Plaid retirement:',
  '  sweep',
  '  approve ITEM_UUID --verified-store-ended',
  '  remove ITEM_UUID --confirm',
  '  reconcile ITEM_UUID ATTEMPT_UUID --verified-plaid-detached',
  '  retain ITEM_UUID ATTEMPT_UUID --verified-plaid-connected',
  '  confirm-monitor SWEPT_AT --reviewed',
].join('\n');

export async function retireConnectPlaid(argv, { admin, removeProvider }) {
  const [command, ...args] = argv;
  const rpc = async (name, params, single = false) => {
    let request = admin.rpc(name, params).abortSignal(AbortSignal.timeout(15_000));
    if (single) request = request.maybeSingle();
    const { data, error } = await request;
    if (error) throw new Error('Could not verify the Connect retirement operation.');
    return data;
  };
  if (command === 'sweep') {
    requireArgs(args, 0);
    const sweptAt = await rpc('sweep_connect_plaid_retirement', {});
    return { sweptAt, jobs: await rpc('list_connect_plaid_retirement', {}) };
  }
  if (command === 'confirm-monitor') {
    requireArgs(args, 2, '--reviewed');
    if (!Number.isFinite(Date.parse(args[0]))) throw new Error(usage);
    return { reviewed: await rpc('confirm_connect_plaid_retirement_monitor', { p_swept_at: args[0] }) };
  }

  const [item, attempt] = args;
  if (!id.test(item ?? '')) throw new Error(usage);
  const params = { p_item_id: item };
  if (command === 'approve') {
    requireArgs(args, 2, '--verified-store-ended');
    return { approved: await rpc('approve_connect_plaid_retirement', params) };
  }
  if (command === 'reconcile' || command === 'retain') {
    requireArgs(args, 3, command === 'reconcile' ? '--verified-plaid-detached' : '--verified-plaid-connected');
    if (!id.test(attempt ?? '')) throw new Error(usage);
    const scope = { ...params, p_attempt_id: attempt };
    if (command === 'retain') return { retained: await rpc('retain_connect_plaid_after_review', scope) };
    return { state: await rpc('finish_connect_plaid_retirement', { ...scope, p_provider_confirmed: true }) };
  }
  if (command !== 'remove') throw new Error(usage);
  requireArgs(args, 2, '--confirm');
  const startedAt = performance.now();
  const grant = await rpc('claim_connect_plaid_retirement', params, true);
  if (!grant) return { state: 'unavailable' };
  const window = grant.dispatch_window_ms;
  let confirmed = false;
  if (id.test(grant.attempt_id ?? '') && typeof grant.access_token === 'string' && grant.access_token &&
    Number.isInteger(window) && window > 0 && window <= 15_000 && performance.now() < startedAt + window) {
    try {
      await removeProvider(grant.access_token, startedAt + window);
      confirmed = true;
    } catch {
      // A provider error may conceal a removal. Leave its exact receipt for
      // reconciliation instead of retrying or reporting a definite refusal.
    }
  }
  try {
    const state = await rpc('finish_connect_plaid_retirement', {
      ...params, p_attempt_id: grant.attempt_id, p_provider_confirmed: confirmed,
    });
    return { state, ...(state === 'completed' ? {} : { attemptId: grant.attempt_id }) };
  } catch {
    return { state: 'uncertain', attemptId: grant.attempt_id };
  }
}

if (import.meta.main) {
  try {
    const { serviceClient } = await import('../supabase/functions/_shared/supabase.ts');
    const { preparePlaidRequest, removePlaidAuthorization } = await import('../supabase/functions/_shared/plaid.ts');
    const result = await retireConnectPlaid(Deno.args, {
      admin: serviceClient(),
      removeProvider: (accessToken, dispatchBefore) => {
        const dispatch = preparePlaidRequest('/item/remove', { access_token: accessToken }, 'production');
        return removePlaidAuthorization(accessToken, 'production', undefined, (_path, _body, _env, signal) =>
          dispatch(signal, dispatchBefore));
      },
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.state === 'uncertain' || result.state === 'unavailable' ||
      result.approved === false || result.retained === false || result.reviewed === false) Deno.exitCode = 1;
  } catch {
    console.error(usage);
    Deno.exitCode = 2;
  }
}
