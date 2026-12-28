import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

// A Family role edit takes this membership lock. The push handoff's delivery
// update must pass the Family write guard, which waits for the same row.
const fixtureSql = `
  alter table auth.sessions add column not_after timestamptz;
  create table public.fixture_push_handoff_release (done boolean primary key);
  revoke all on public.fixture_push_handoff_release from public, anon, authenticated;

  create function public.fixture_hold_push_membership(p_user_id uuid, p_household_id uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  declare
    deadline timestamptz := clock_timestamp() + interval '7 seconds';
  begin
    perform 1 from public.household_members
      where user_id = p_user_id and household_id = p_household_id for update;
    if not found then raise exception 'Missing fixture membership'; end if;
    perform pg_advisory_xact_lock(4111,805);
    while not exists (select 1 from public.fixture_push_handoff_release) loop
      if clock_timestamp() > deadline then raise exception 'Fixture deadline'; end if;
      perform pg_sleep(0.025);
    end loop;
  end;
  $$;

  create function public.fixture_push_handoff_stage()
  returns integer language sql volatile security definer set search_path = '' as $$
    select coalesce(max(case when exists (
      select 1 from pg_stat_activity waiting where l.pid = any(pg_blocking_pids(waiting.pid))
    ) then 2 else 1 end),0)
    from pg_locks l where locktype = 'advisory' and granted and classid = 4111 and objid = 805;
  $$;

  create function public.fixture_expire_push_session(p_session_id uuid)
  returns void language sql security definer set search_path = '' as $$
    update auth.sessions set not_after = clock_timestamp() where id = p_session_id;
  $$;

  revoke all on function public.fixture_hold_push_membership(uuid,uuid), public.fixture_push_handoff_stage(),
    public.fixture_expire_push_session(uuid) from public, anon, authenticated;
  grant execute on function public.fixture_hold_push_membership(uuid,uuid), public.fixture_push_handoff_stage(),
    public.fixture_expire_push_session(uuid) to service_role;
`;

const data = result => {
  assert.ifError(result.error);
  return result.data;
};

test('a native push claim stalled at its delivery write cannot hand off after the login expires', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ client, readers, service }) => {
    const { member } = readers;
    const api = client(member);
    const { household_id: household } = data(await service.from('profiles')
      .select('household_id').eq('id', member.id).single());
    const scope = { p_user_id: member.id, p_household_id: household };
    const project = randomUUID();
    const device = randomUUID();
    const fixtureToken = 'ExpoPushToken[FictionalHandoffFixture]';
    data(await service.from('native_push_projects').insert({ id: project, enabled: true }));
    assert.equal(data(await api.rpc('reserve_native_push_device', {
      p_id: device, p_installation_id: randomUUID(), p_project_id: project, p_proof: 'ab'.repeat(32),
    })), true);
    assert.equal(data(await api.rpc('activate_native_push_device', { p_id: device, p_token: fixtureToken })), true);
    assert.equal((await api.rpc('begin_native_push_handoff', scope)).error?.code, '42501');

    const seedNotice = async () => data(await service.from('notifications').insert({
      household_id: household, recipient_user_id: member.id,
      notification_key: 'event:fixture-family-membership:' + randomUUID(),
      notification_kind: 'family-membership', notification_class: 'event', severity: 'info',
      icon: 'people-outline', title: 'Fictional Family change', message: 'Review this fixture in Family.',
      action_label: 'Open', href: '/family',
    }).select('id').single()).id;

    await seedNotice();
    assert.equal(data(await service.rpc('enqueue_native_push_deliveries', scope)), 1);
    const [control] = data(await service.rpc('begin_native_push_handoff', scope));
    assert.equal(control?.token, fixtureToken, 'the current login can claim a push');
    assert.equal(control?.attempt, 1);

    const racedNotice = await seedNotice();
    assert.equal(data(await service.rpc('enqueue_native_push_deliveries', scope)), 1);
    async function waitForStage(stage) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (data(await service.rpc('fixture_push_handoff_stage')) === stage) return;
        await delay(20, undefined, { signal });
      }
      assert.fail('The native claim did not reach the expected transaction barrier');
    }

    const hold = service.rpc('fixture_hold_push_membership', scope).then(result => result);
    let claim;
    try {
      await waitForStage(1);
      claim = service.rpc('begin_native_push_handoff', scope).then(result => result);
      await waitForStage(2);
      data(await service.rpc('fixture_expire_push_session', { p_session_id: member.session }));
    } finally {
      data(await service.from('fixture_push_handoff_release').insert({ done: true }));
      data(await hold);
    }

    const result = data(await claim);
    assert.equal(result.length, 0, 'the expired login cannot release a device token');
    const row = data(await service.from('native_push_deliveries').select('status,attempts')
      .eq('notification_id', racedNotice).eq('device_id', device).single());
    assert.notEqual(row.status, 'handoff');
    assert.equal(row.attempts, 0);
  }, signal, { serviceAccess: true, fixtureSql });
});
