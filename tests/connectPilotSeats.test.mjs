import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { home, otherHome, owner, outsider, rows, scenario } from './support/household.mjs';

const fingerprint = digit => digit.repeat(64);
const paused = { phase: 'paused', claim_id: null };

test('Connect keeps no additional removal records for a household outside the pilot', () =>
  scenario(async db => {
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    const disconnect = async id => {
      const [item] = await rows(db, `insert into public.plaid_items (household_id,owner_user_id,plaid_item_id,plaid_environment)
        values ($1,$2,$3,'production') returning id`, [home, owner, id]);
      await db.query("insert into public.plaid_item_secrets (item_id,access_token) values ($1,'fictional-grant')", [item.id]);
      const [removal] = await rows(db, "select * from begin_plaid_disconnect($1,$2,$3,'keep')", [item.id, home, owner]);
      const args = [item.id, home, owner, removal.attempt_id];
      await db.query('select record_plaid_disconnect_provider($1,$2,$3,$4)', args);
      await db.query('select finish_plaid_disconnect($1,$2,$3,$4)', args);
    };
    await disconnect('fixture-before-pilot');
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [otherHome]);
    await disconnect('fixture-outside-pilot');
    assert.deepEqual(await rows(db, 'select * from mintea_connect.retirements'), []);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await disconnect('fixture-paused-pilot');
    assert.deepEqual(await rows(db, 'select household_id from mintea_connect.retirements where confirmed'),
      [{ household_id: home }], 'only participating households keep removal evidence, including while paused');
  }));

test('Connect seats are an opt-in cap on fresh admissions while the pilot and escrow rules still apply', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    const link = async () => (await rows(db, "select admitted from claim_plaid_pilot_link_v2($1,$2,$3,'aal1')", [owner, home, session]))[0].admitted;
    const exchange = async (digit, name = 'claim_plaid_pilot_exchange_v2') => (await rows(db,
      `select phase, claim_id from ${name}($1,$2,$3,'production',$4,'aal1')`, [owner, home, fingerprint(digit), session]))[0];
    const spent = async () => (await rows(db, 'select spent from mintea_plaid_pilot.policy'))[0].spent;
    const charges = async () => (await rows(db, 'select exchanges from mintea_connect.provider_windows where household_id = $1', [home]))[0].exchanges;

    assert.deepEqual(await rows(db, 'select * from mintea_connect.policy'), []);
    assert.equal(await link(), false);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 12, household_lifetime_limit = 12`, [owner, home]);
    assert.equal(await link(), true);
    assert.equal(await spent(), 1);

    await assert.rejects(db.query('insert into mintea_connect.policy values ($1, true)', [home]), { code: '23514' });
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    assert.equal(await link(), false);
    assert.deepEqual(await exchange('a'), paused);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    assert.equal(await link(), false);

    await db.query(`insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
      values ($1,$2,'fixture-carried-login','production')`, [home, owner]);
    const addWindow = carry => db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', $2)`, [home, carry]);
    await assert.rejects(addWindow(0), { code: '23514', message: /recorded carry/ });
    assert.equal(await spent(), 1);
    await addWindow(1);
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 2, household_lifetime_limit = 2');
    assert.equal(await link(), false, 'one provider unit cannot fund new Link headroom');
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 12, household_lifetime_limit = 12');

    assert.equal((await rows(db, "select claim_plaid_pilot_link($1,$2,$3,'aal1') as allowed", [owner, home, session]))[0].allowed, false);
    assert.deepEqual(await exchange('a', 'claim_plaid_pilot_exchange'), paused);
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        alter table mintea_connect.provider_windows alter column exchanges drop not null;
        update mintea_connect.provider_windows set exchanges = null`);
      assert.equal(await link(), false);
      assert.deepEqual(await exchange('9'), paused);
      assert.equal(await spent(), 1, 'a corrupted window spends no provider units');
    } finally {
      await db.exec('rollback');
    }
    assert.equal(await link(), true, 'one carried login leaves a seat for new Link');
    assert.equal(await charges(), 0, 'Link spends only a provider unit');
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        update mintea_connect.provider_windows set starts_at = clock_timestamp() - interval '30 days',
          ends_at = clock_timestamp() + interval '20 seconds'`);
      assert.deepEqual(await exchange('8'), paused);
      assert.equal(await link(), false);
      assert.equal(await spent(), 2, 'no fresh reservation during the provider timeout margin');
    } finally {
      await db.exec('rollback');
    }
    assert.deepEqual(await exchange('a', 'begin_plaid_exchange'), { phase: 'fresh', claim_id: null });
    const grant = await exchange('a');
    assert.equal(grant.phase, 'exchange');
    assert.equal(await charges(), 1);
    assert.equal(await spent(), 3);
    assert.equal(await link(), false);
    assert.deepEqual(await exchange('b'), paused);
    assert.deepEqual(await exchange('a'), { phase: 'busy', claim_id: null });
    await db.query(`update public.plaid_exchange_requests set lease_expires_at = clock_timestamp()
      where owner_user_id = $1 and token_fingerprint = $2`, [owner, fingerprint('a')]);
    assert.deepEqual(await exchange('a'), { phase: 'review', claim_id: null });

    // A committed lease can still stage and attach. Neither the pause nor
    // recovery allocates a second provider unit or Connect seat.
    await db.query('update mintea_connect.policy set enabled = false where household_id = $1', [home]);
    await db.exec('update mintea_plaid_pilot.policy set enabled = false');
    assert.equal((await rows(db, `select stage_plaid_exchange($1,$2,$3,'fixture-second-login','fictional-grant') as staged`,
      [owner, fingerprint('a'), grant.claim_id]))[0].staged, true);
    assert.deepEqual(await exchange('a', 'begin_plaid_exchange'), { phase: 'resume', claim_id: grant.claim_id });
    const [attached] = await rows(db, `select * from attach_plaid_exchange($1,$2,'production',$3,'aal1',$4,$5,null)`,
      [owner, home, session, fingerprint('a'), grant.claim_id]);
    assert.equal(attached.phase, 'saved');
    const [removal] = await rows(db, "select * from begin_plaid_disconnect($1,$2,$3,'keep')", [attached.saved_item_id, home, owner]);
    await db.query('select record_plaid_disconnect_provider($1,$2,$3,$4)', [attached.saved_item_id, home, owner, removal.attempt_id]);
    const [beforeFinalization] = await rows(db, `select
      mintea_connect.inventory_slots($1, now() - interval '1 day') as current_window,
      mintea_connect.inventory_slots($1, clock_timestamp() + interval '1 second') as next_window`, [home]);
    assert.deepEqual(beforeFinalization, { current_window: 2, next_window: 1 },
      'trusted removal releases carry after the cutoff even before local finalization');
    await db.query('select finish_plaid_disconnect($1,$2,$3,$4)', [attached.saved_item_id, home, owner, removal.attempt_id]);
    const [afterFinalization] = await rows(db, `select
      mintea_connect.inventory_slots($1, now() - interval '1 day') as current_window,
      mintea_connect.inventory_slots($1, clock_timestamp() + interval '1 second') as next_window`, [home]);
    assert.deepEqual(afterFinalization, beforeFinalization);
    await db.exec('update mintea_plaid_pilot.policy set enabled = true');
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    assert.deepEqual(await exchange('b'), paused, 'confirmed removal does not reopen the current billed window');
    assert.equal(await charges(), 1);
    assert.equal(await spent(), 3);

    for (const sql of [
      'delete from mintea_connect.policy', 'truncate mintea_connect.policy cascade',
      'delete from mintea_connect.provider_windows', 'truncate mintea_connect.provider_windows',
      'update mintea_connect.provider_windows set exchanges = 0',
      'update mintea_connect.provider_windows set carried_slots = 0',
      `update mintea_connect.provider_windows set starts_at = starts_at - interval '1 second'`,
      `insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
       select household_id, ends_at - interval '1 day', ends_at + interval '29 days', 0 from mintea_connect.provider_windows`,
    ]) await assert.rejects(db.exec(sql), { code: '23514' });

    for (const role of ['anon', 'authenticated', 'service_role']) {
      await db.exec(`set role ${role}`);
      try {
        await assert.rejects(db.exec('select * from mintea_connect.provider_windows'), { code: '42501' });
      } finally {
        await db.exec('reset role');
      }
    }
  }));

test('fresh exchanges respect both the provider cutoff and the recovery lease, even outside Connect', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 12, household_lifetime_limit = 12`, [owner, home]);
    const claim = async digit => (await rows(db,
      "select * from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint(digit), session]))[0];
    const ordinary = await claim('a');
    assert.equal(ordinary.phase, 'exchange');
    assert.ok(ordinary.dispatch_budget_ms > 0 && ordinary.dispatch_budget_ms <= 60_000);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, clock_timestamp() - interval '29 days', clock_timestamp() + interval '45 seconds', 1)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const closeToCutoff = await claim('b');
    assert.equal(closeToCutoff.phase, 'exchange');
    assert.ok(closeToCutoff.dispatch_budget_ms > 0 && closeToCutoff.dispatch_budget_ms <= 15_000);
    assert.deepEqual(await claim('b'), { phase: 'busy', claim_id: null, dispatch_budget_ms: null });
  }));

test('a post-cutoff removal cannot erase unreviewed carry before the successor window opens', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 12, household_lifetime_limit = 12`, [owner, home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    const successor = carry => db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      select household_id, ends_at, ends_at + interval '30 days', $2 from mintea_connect.provider_windows where household_id = $1`, [home, carry]);
    await db.exec('begin');
    try {
      await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
        values ($1, now() - interval '29 days', now() + interval '1 day', 0)`, [home]);
      await assert.rejects(successor(0), { code: '23514', message: /after its verified cutoff/ });
    } finally {
      await db.exec('rollback');
    }
    await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      values ($1, now() - interval '31 days', now() - interval '1 day', 0)`, [home]);

    const [item] = await rows(db, `insert into public.plaid_items (household_id,owner_user_id,plaid_item_id,plaid_environment)
      values ($1,$2,'fixture-arrived-after-review','production') returning id`, [home, owner]);
    await db.query("insert into public.plaid_item_secrets (item_id,access_token) values ($1,'fictional-grant')", [item.id]);
    const [removal] = await rows(db, "select * from begin_plaid_disconnect($1,$2,$3,'keep')", [item.id, home, owner]);
    await db.query('select record_plaid_disconnect_provider($1,$2,$3,$4)', [item.id, home, owner, removal.attempt_id]);
    await db.query('select finish_plaid_disconnect($1,$2,$3,$4)', [item.id, home, owner, removal.attempt_id]);

    await assert.rejects(successor(0), { code: '23514', message: /recorded carry/ });
    await successor(1);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const claim = async digit => (await rows(db,
      "select phase from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')", [owner, home, fingerprint(digit), session]))[0].phase;
    const [granted] = await rows(db, "select * from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint('1'), session]);
    assert.equal(granted.phase, 'exchange');
    assert.ok(granted.dispatch_budget_ms > 0 && granted.dispatch_budget_ms <= 60_000,
      'leave time to exchange and stage before an operator can close an expired lease');
    assert.equal((await rows(db, `select close_plaid_exchange_without_grant($1,$2,$3,'not_dispatched') as closed`,
      [owner, fingerprint('1'), granted.claim_id]))[0].closed, true);
    assert.equal(await claim('1'), 'review', 'exact retry cannot issue a second dispatch lease');
    assert.equal(await claim('2'), 'paused', 'a closed dispatch window does not return the seat');
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 1 }]);
  }));

test('a closed provider window needs a reviewed successor and carries unsettled exchanges', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [session, outsider]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [otherHome]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 12, household_lifetime_limit = 12`, [outsider, otherHome]);
    const claim = async digit => (await rows(db, `select phase, claim_id from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')`,
      [outsider, otherHome, fingerprint(digit), session]))[0];
    const legacy = await claim('c');
    assert.equal(legacy.phase, 'exchange');
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [otherHome]);
    await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, now() - interval '31 days', now() - interval '1 day', 1)`, [otherHome]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [otherHome]);
    assert.deepEqual(await claim('d'), paused);
    const successor = carry => db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      select household_id, ends_at, ends_at + interval '30 days', $2 from mintea_connect.provider_windows where household_id = $1`, [otherHome, carry]);
    await assert.rejects(successor(0), { code: '23514', message: /recorded carry/ });
    await successor(1);
    assert.equal((await claim('d')).phase, 'exchange');
    assert.deepEqual(await claim('e'), paused);
  }));

const concurrencyFixture = `
  create table public.qa_connect_gate (paused boolean not null);
  insert into public.qa_connect_gate values (true);

  create function public.qa_connect_seed(p_reader uuid, p_home uuid) returns void
  language sql security definer set search_path = '' as $$
    update public.households set plaid_environment = 'production' where id = p_home;
    update mintea_plaid_pilot.policy set enabled = true, reader_id = p_reader, household_id = p_home,
      lifetime_limit = 12, household_lifetime_limit = 12;
    insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
      values (p_home, p_reader, 'fixture-carried-login', 'production');
    insert into mintea_connect.policy (household_id) values (p_home);
    insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values (p_home, now() - interval '1 day', now() + interval '29 days', 1);
    update mintea_connect.policy set enabled = true where household_id = p_home;
  $$;

  create function public.qa_pause_connect_exchange() returns trigger language plpgsql security definer set search_path = '' as $$
  begin
    if (select paused from public.qa_connect_gate) then
      perform pg_advisory_xact_lock(72195);
      while (select paused from public.qa_connect_gate) loop perform pg_sleep(0.025); end loop;
    end if;
    return new;
  end;
  $$;
  create trigger qa_pause_connect_exchange after insert on public.plaid_exchange_requests
    for each row execute function public.qa_pause_connect_exchange();

  create function public.qa_connect_exchange_held() returns boolean language sql stable set search_path = '' as $$
    select exists (select from pg_catalog.pg_locks where locktype = 'advisory' and classid = 0 and objid = 72195 and granted);
  $$;

  create function public.qa_connect_usage() returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('exchanges', (select exchanges from mintea_connect.provider_windows),
      'provider_units', (select spent from mintea_plaid_pilot.policy),
      'leases', (select count(*) from public.plaid_exchange_requests));
  $$;

  revoke all on public.qa_connect_gate from public, anon, authenticated;
  revoke all on function public.qa_connect_seed(uuid, uuid), public.qa_pause_connect_exchange(),
    public.qa_connect_exchange_held(), public.qa_connect_usage() from public, anon, authenticated, service_role;
  grant execute on function public.qa_connect_seed(uuid, uuid), public.qa_connect_exchange_held(), public.qa_connect_usage() to service_role;
`;

test('competing PostgREST requests cannot reserve the same Connect seat', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 60000,
}, async ({ signal }) => {
  const { withLedgerFixture } = await import('../scripts/local-ledger-fixture.mjs');
  await withLedgerFixture(async ({ client, readers, service }) => {
    const reader = readers.owner;
    const data = result => {
      assert.ifError(result.error);
      return result.data;
    };
    const { household_id: householdId } = data(await client(reader).from('profiles').select('household_id').eq('id', reader.id).single());
    data(await service.rpc('qa_connect_seed', { p_reader: reader.id, p_home: householdId }));
    const claim = digit => service.rpc('claim_plaid_pilot_exchange_v2', {
      p_owner_id: reader.id, p_household_id: householdId, p_environment: 'production',
      p_session_id: reader.session, p_aal: 'aal1', p_fingerprint: fingerprint(digit),
    }).abortSignal(signal).single();

    const first = claim('1').then(result => result);
    try {
      const stopAt = Date.now() + 2500;
      while (!data(await service.rpc('qa_connect_exchange_held'))) {
        assert.ok(Date.now() < stopAt, 'first exchange did not hold its uncommitted lease');
        await delay(25, undefined, { signal });
      }
      // An independent connection cannot pass the NOWAIT profile scope
      // check while this reader holds the first transaction open.
      assert.equal((await claim('2')).error?.code, '42501');
      assert.deepEqual(data(await service.rpc('qa_connect_usage')), { exchanges: 0, provider_units: 0, leases: 0 });
    } finally {
      data(await service.from('qa_connect_gate').update({ paused: false }).eq('paused', true));
    }

    assert.equal(data(await first).phase, 'exchange');
    assert.deepEqual(data(await claim('2')), { ...paused, dispatch_budget_ms: null });
    assert.deepEqual(data(await service.rpc('qa_connect_usage')), { exchanges: 1, provider_units: 1, leases: 1 });
  }, signal, { fixtureSql: concurrencyFixture, serviceAccess: true });
});
