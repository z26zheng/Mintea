import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export const plaidRefreshFixtureSql = `
  create function public.qa_expire_manual_plaid_refresh(p_item_id uuid) returns void
  language sql security definer set search_path = '' as $$
    update mintea_plaid_refresh.requests set expires_at = clock_timestamp() - interval '1 second'
      where item_id = p_item_id;
  $$;
  revoke all on function public.qa_expire_manual_plaid_refresh(uuid) from public, anon, authenticated, service_role;
  grant execute on function public.qa_expire_manual_plaid_refresh(uuid) to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkManualPlaidRefresh({ service, client, readers, signal }) {
  const owner = readers.owner.id;
  const { household_id: household } = data(await service.from('profiles').select('household_id')
    .eq('id', owner).single().abortSignal(signal));
  const makeItem = async () => data(await service.from('plaid_items').insert({
    household_id: household, owner_user_id: owner, plaid_item_id: `manual-refresh-fixture-${randomUUID()}`,
    plaid_environment: 'production',
  }).select('id').single().abortSignal(signal)).id;
  const [item, otherItem] = [await makeItem(), await makeItem()];
  const scope = (p_item_id, p_lease_id, p_reconnect = false) =>
    ({ p_item_id, p_household_id: household, p_owner_id: owner, p_lease_id, p_reconnect });
  const claim = async (...args) => data(await service.rpc('claim_manual_plaid_refresh', scope(...args))
    .single().abortSignal(signal));
  const finish = async (p_item_id, p_lease_id, p_succeeded) =>
    data(await service.rpc('finish_manual_plaid_refresh', { p_item_id, p_lease_id, p_succeeded }).abortSignal(signal));
  const expire = async (p_item_id) =>
    data(await service.rpc('qa_expire_manual_plaid_refresh', { p_item_id }).abortSignal(signal));

  const [first, second] = [randomUUID(), randomUUID()];
  const ownerApi = client(readers.owner);
  const denied = await ownerApi.rpc('claim_manual_plaid_refresh', scope(item, first)).abortSignal(signal);
  assert.ok(['42501', 'PGRST202'].includes(denied.error?.code));
  const wrongOwner = data(await service.rpc('claim_manual_plaid_refresh',
    { ...scope(item, first), p_owner_id: readers.member.id }).single().abortSignal(signal));
  assert.deepEqual(wrongOwner, { outcome: 'unavailable', retry_after_seconds: null });

  const attempts = await Promise.all([claim(item, first), claim(item, second)]);
  assert.deepEqual(attempts.map(({ outcome }) => outcome).sort(), ['granted', 'in_progress']);
  const [active, competing] = attempts[0].outcome === 'granted' ? [first, second] : [second, first];
  assert.equal((await claim(item, competing, true)).outcome, 'in_progress');
  assert.equal((await claim(otherItem, competing)).outcome, 'granted');

  assert.equal(await finish(item, active, false), true);
  const blocked = await claim(item, competing);
  assert.equal(blocked.outcome, 'retry_later');
  assert.ok(blocked.retry_after_seconds > 0 && blocked.retry_after_seconds <= 10);
  assert.equal((await claim(item, competing, true)).outcome, 'granted');
  assert.equal(await finish(item, competing, false), true);
  assert.equal((await claim(item, active, true)).outcome, 'retry_later');
  await expire(item);

  assert.equal((await claim(item, active)).outcome, 'granted');
  await expire(item);
  assert.equal((await claim(item, competing)).outcome, 'granted');
  assert.equal(await finish(item, active, true), false);
  assert.equal((await claim(item, active)).outcome, 'in_progress');
  assert.equal(await finish(item, competing, true), true);
  const recent = await claim(item, randomUUID());
  assert.equal(recent.outcome, 'recent');
  assert.ok(recent.retry_after_seconds > 0 && recent.retry_after_seconds <= 60);
  assert.equal(await finish(otherItem, competing, true), true);
  data(await service.from('plaid_items').delete().in('id', [item, otherItem]).abortSignal(signal));
  console.log('Passed manual Plaid refresh scopes, concurrent claims, immediate repair, cooldown, and expired lease fencing.');
}
