import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const failedSignupId = '69ad4000-0000-4000-8000-000000000001';

export const registrationBudgetFixtureSql = `
  create trigger qa_pause_registration after update of used on mintea_registration.policy
    for each row when (old.used is distinct from new.used)
    execute function public.qa_pause_capture_visibility_change();

  create function public.qa_reject_registration_profile() returns trigger
  language plpgsql set search_path = '' as $$
  begin
    raise exception 'Fixture rejected the registration profile' using errcode = '23514';
  end;
  $$;
  create trigger qa_reject_registration_profile before insert on public.profiles
    for each row when (new.id = '${failedSignupId}'::uuid)
    execute function public.qa_reject_registration_profile();

  create function public.qa_registration_limit(p_limit bigint) returns void
  language sql security definer set search_path = '' as $$
    update mintea_registration.policy set activated = true, lifetime_limit = p_limit where singleton;
  $$;

  create function public.qa_registration_create(p_user uuid, p_session uuid) returns uuid
  language plpgsql security definer set search_path = '' as $$
  declare
    home uuid;
  begin
    insert into auth.users (id, email) values (p_user, p_user::text || '@example.test');
    insert into auth.sessions (id, user_id, aal) values (p_session, p_user, 'aal1');
    select household_id into strict home from public.profiles where id = p_user;
    update public.households set plaid_environment = 'sandbox' where id = home;
    return home;
  end;
  $$;

  create function public.qa_registration_state(p_user uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'used', (select used from mintea_registration.policy where singleton),
      'households', (select count(*) from public.households),
      'userExists', exists (select 1 from auth.users where id = p_user),
      'profileExists', exists (select 1 from public.profiles where id = p_user),
      'membershipExists', exists (select 1 from public.household_members where user_id = p_user));
  $$;

  create function public.qa_registration_delete_auth(p_user uuid) returns void
  language sql security definer set search_path = '' as $$
    delete from auth.sessions where user_id = p_user;
    delete from auth.users where id = p_user;
  $$;

  create function public.qa_replace_registration_policy(p_truncate boolean) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    if p_truncate then
      truncate mintea_registration.policy;
    else
      delete from mintea_registration.policy;
    end if;
    insert into mintea_registration.policy default values;
  end;
  $$;

  revoke all on function public.qa_reject_registration_profile(), public.qa_registration_limit(bigint),
    public.qa_registration_create(uuid, uuid), public.qa_registration_state(uuid), public.qa_registration_delete_auth(uuid),
    public.qa_replace_registration_policy(boolean)
    from public, anon, authenticated, service_role;
  grant execute on function public.qa_registration_limit(bigint), public.qa_registration_create(uuid, uuid),
    public.qa_registration_state(uuid), public.qa_registration_delete_auth(uuid),
    public.qa_replace_registration_policy(boolean) to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkRegistrationBudget({ client, service, readers, householdId, signal, setGate, waitForLock }) {
  const rpc = (name, args) => service.rpc(name, args).abortSignal(signal);
  const create = (id, session = randomUUID()) => rpc('qa_registration_create', { p_user: id, p_session: session });
  const state = (id) => rpc('qa_registration_state', { p_user: id }).then(data);
  const setLimit = (limit) => rpc('qa_registration_limit', { p_limit: limit }).then(data);
  const available = (reader = null) => client(reader).rpc('mintea_signup_open').abortSignal(signal).then(data);
  const candidate = randomUUID();
  const first = { id: candidate, session: randomUUID(), email: `${candidate}@example.test` };
  const loser = randomUUID();
  const initial = await state(loser);
  assert.equal(initial.used, 0);
  assert.equal(await available(), true);
  assert.equal(data(await client(null).rpc('mintea_registration_available')), false);

  await setLimit(1);
  const rejected = await create(failedSignupId);
  assert.equal(rejected.error?.code, '23514');
  assert.match(rejected.error?.message ?? '', /Fixture rejected the registration profile/);
  assert.deepEqual(await state(failedSignupId), initial);
  assert.equal(await available(), true);

  await setGate(true);
  // Await Supabase's thenable before waiting on the independent second client.
  const firstAttempt = create(first.id, first.session).then((reply) => reply);
  let competing;
  try {
    await waitForLock('held', 'The first registration did not hold its uncommitted debit');
    competing = create(loser).then((reply) => reply);
    await waitForLock('rowBlocked', 'The second registration did not wait for the last unit');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  const originalHome = data(await firstAttempt);
  assert.ok(originalHome);
  assert.equal((await competing).error?.code, 'P0001');
  const atCap = { ...initial, used: 1, households: initial.households + 1 };
  assert.deepEqual(await state(loser), atCap);
  assert.deepEqual(await state(first.id), { ...atCap, userExists: true, profileExists: true, membershipExists: true });
  assert.equal(await available(), false);
  assert.equal(await available(first), false);
  assert.equal((await service.rpc('mintea_registration_available')).error?.code, '42501');

  // Lowering the cap below spend closes signup without limiting Family actions.
  await setLimit(0);
  const reader = client(first);
  const { display_name: updatedName } = data(await reader.from('profiles')
    .update({ display_name: 'Fictional participant' }).eq('id', first.id).select('display_name').single().abortSignal(signal));
  assert.equal(updatedName, 'Fictional participant');
  const [{ token }] = data(await client(readers.owner).rpc('create_family_invitation', { p_email: first.email }).abortSignal(signal));
  assert.equal(data(await reader.rpc('accept_family_invitation', { p_token: token }).single().abortSignal(signal)).household_id, householdId);
  const { status, revision } = data(await reader.rpc('preview_family_exit', { p_household_id: householdId }).single().abortSignal(signal));
  assert.equal(status, 'ready');
  const { household_id: personalHome } = data(await reader.rpc('commit_family_exit', {
    p_household_id: householdId, p_revision: revision,
  }).single().abortSignal(signal));
  assert.notEqual(personalHome, originalHome);
  assert.notEqual(personalHome, householdId);
  assert.deepEqual(await state(first.id), { ...atCap, userExists: true, profileExists: true, membershipExists: true });

  const deletion = { p_user_id: first.id };
  const review = data(await rpc('review_account_deletion', deletion));
  assert.equal(review.outcome, 'household-deleted');
  assert.deepEqual(data(await rpc('prepare_reviewed_account_deletion', { ...deletion, p_review_revision: review.reviewRevision })),
    { blockedReason: null, itemIds: [] });
  assert.deepEqual(data(await rpc('finish_account_deletion', deletion)), { outcome: 'household-deleted', connectionsRemoved: 0 });
  data(await rpc('qa_registration_delete_auth', { p_user: first.id }));
  assert.deepEqual(await state(first.id), { ...initial, used: 1 });
  await setLimit(1);
  assert.equal(await available(), false);
  for (const truncate of [false, true]) {
    const replacement = await rpc('qa_replace_registration_policy', { p_truncate: truncate });
    assert.equal(replacement.error?.code, '23514');
    assert.match(replacement.error?.message ?? '', /allowance policy cannot be removed/);
    assert.equal(await available(), false);
  }
  assert.equal((await create(loser)).error?.code, 'P0001');
  assert.deepEqual(await state(loser), { ...initial, used: 1 });
  console.log('Passed registration rollback, last-slot contention, existing profile and Family changes, and rejection of policy replacement after deletion.');
}
