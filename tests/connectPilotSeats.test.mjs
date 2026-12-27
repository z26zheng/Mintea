import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { asUser, home, member, otherHome, owner, outsider, rows, scenario } from './support/household.mjs';

const fingerprint = digit => digit.repeat(64);
const paused = { phase: 'paused', claim_id: null };
const pending = { phase: 'pending', claim_id: null };

const requestLink = async (db, session, user = owner, household = home) =>
  (await rows(db, "select * from claim_plaid_pilot_link_v2($1,$2,$3,'aal1')", [user, household, session]))[0];

const previewLink = async (db, session, user = owner, household = home, aal = 'aal1') =>
  (await rows(db, 'select * from public.read_plaid_pilot_availability_v1($1,$2,$3,$4)',
    [user, household, session, aal]))[0];

const unavailable = { availability: 'unavailable', period_ends_at: null };

const confirmLink = async (db, link, token) =>
  (await rows(db, 'select confirm_plaid_pilot_link($1,$2) as ok', [fingerprint(link), fingerprint(token)]))[0].ok;

async function bindLink(db, session, reservation, link, token, user = owner, household = home) {
  assert.ok(reservation);
  assert.equal((await rows(db, "select register_plaid_pilot_link($1,$2,clock_timestamp() + interval '4 hours',$3,$4,$5,'aal1') as ok",
    [reservation, fingerprint(link), user, household, session]))[0].ok, true);
  if (token) assert.equal(await confirmLink(db, link, token), true);
}

// Move the fictional provider clock only in isolated scenarios. The installed
// trigger intentionally rejects edits to an issued token's deadline.
async function expireLink(db, reservation) {
  await db.exec('alter table mintea_connect.link_starts disable trigger connect_keep_start');
  try {
    await db.query(`update mintea_connect.link_starts set expires_at = clock_timestamp() - interval '32 minutes'
      where reservation_id = $1`, [reservation]);
  } finally {
    await db.exec('alter table mintea_connect.link_starts enable trigger connect_keep_start');
  }
}

const settleLink = async (db, id, outcome = 'no_item', evidence = 'qa-absence-1') =>
  (await rows(db, 'select mintea_connect.settle_incomplete_link($1,$2,$3) as settled', [id, outcome, evidence]))[0].settled;

async function prepareLink(db, user = owner, household = home) {
  const session = randomUUID();
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, user]);
  await db.query("update households set plaid_environment = 'production' where id = $1", [household]);
  await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
    lifetime_limit = 10, household_lifetime_limit = 10`, [user, household]);
  await db.query('insert into mintea_connect.policy (household_id) values ($1)', [household]);
  await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
    values ($1, now() - interval '28 days', now() + interval '1 day', 0)`, [household]);
  await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [household]);
  const { reservation_id: id } = await requestLink(db, session, user, household);
  const status = async (reader = user, current = session) =>
    (await rows(db, "select read_plaid_exchange_status($1,$2,'production',$3,'aal1') as phase", [reader, household, current]))[0].phase;
  const claim = async digit => (await rows(db, `select * from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')`,
    [user, household, fingerprint(digit), session]))[0];
  return { id, session, status, claim };
}

test('Link release rechecks the original reader, membership and session after the provider call', () =>
  scenario(async db => {
    const { id, session, status } = await prepareLink(db);
    const otherSession = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [otherSession, owner]);
    const register = async current => (await rows(db, `select register_plaid_pilot_link($1,$2,
      clock_timestamp() + interval '1 hour',$3,$4,$5,'aal1') as ok`, [id, fingerprint('4'), owner, home, current]))[0].ok;
    assert.equal(await status(), 'none', 'an unregistered token has never reached the reader');
    assert.equal(await register(otherSession), false, 'a parallel login cannot release the token');
    await db.exec('begin');
    try {
      await db.query('update public.household_members set membership_token = gen_random_uuid() where user_id = $1', [owner]);
      assert.equal(await register(session), false);
    } finally {
      await db.exec('rollback');
    }
    await db.query('delete from auth.sessions where id = $1', [session]);
    assert.equal(await register(session), false);
    await assert.rejects(status(), { code: '42501' });
    assert.equal(await status(owner, otherSession), 'none');
    assert.equal(await confirmLink(db, '4', 'b'), false);
    assert.deepEqual(await rows(db, 'select starts,exchanges from mintea_connect.provider_windows'), [{ starts: 1, exchanges: 0 }]);
  }));

test('unexchanged Link protects its owner and household, with independent review after expiration', () =>
  scenario(async db => {
    const { id, session, status, claim } = await prepareLink(db, member);
    const siblingSession = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [siblingSession, owner]);
    const held = async (reader, household, whole = false) => (await rows(db,
      'select mintea_plaid_escrow.has_open_exchange($1,$2,$3) as held', [reader, household, whole]))[0].held;
    const exitBlockers = async () => asUser(db, member, async () =>
      (await rows(db, 'select blockers from public.preview_family_exit($1)', [home]))[0].blockers);
    const deletion = async () => (await rows(db, 'select public.preview_account_deletion($1) as result', [member]))[0].result;
    assert.equal(await held(member, null), false);
    assert.ok(!(await exitBlockers()).includes('banks'));
    await bindLink(db, session, id, '6', undefined, member);
    assert.equal(await status(), 'pending');
    assert.equal(await status(owner, siblingSession), 'none');
    assert.equal(await held(owner, home), false);
    assert.equal(await held(member, null), true);
    assert.equal(await held(member, otherHome), false);
    assert.equal(await held(null, home, true), true);
    assert.equal(await held(null, otherHome, true), false);
    assert.ok((await exitBlockers()).includes('banks'));
    assert.equal((await deletion()).blockedReason, 'bank-review');
    await assert.rejects(db.query('delete from auth.users where id = $1', [member]), { code: '55000' });
    await assert.rejects(db.query('delete from public.households where id = $1', [home]), { code: '55000' });
    assert.equal(await confirmLink(db, '6', 'b'), true);
    assert.equal(await settleLink(db, id), false, 'live authorization cannot be released early');
    assert.equal(await status(), 'pending');
    await assert.rejects(db.exec("update mintea_connect.link_starts set expires_at = now()"), { code: '23514' });
    await expireLink(db, id);
    assert.equal(await status(), 'uncertain');
    assert.equal((await claim('b')).phase, 'paused');
    assert.equal(await held(member, null), true, 'expiry by itself is not proof of removal');
    await assert.rejects(settleLink(db, id, 'closed'), { code: '22023' });
    await assert.rejects(settleLink(db, id, 'no_item', 'bad'), { code: '22023' });
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(settleLink(db, id), { code: '42501' });
      } finally {
        await db.exec('reset role');
      }
    }
    assert.equal(await settleLink(db, id, 'provider_removed'), true);
    assert.equal(await settleLink(db, id, 'provider_removed'), true, 'exact replay is harmless');
    assert.equal(await settleLink(db, id, 'no_item'), false);
    assert.equal(await settleLink(db, id, 'provider_removed', 'different-case'), false);
    await assert.rejects(db.exec('update mintea_connect.link_starts set settlement_digest = null'), { code: '23514' });
    assert.equal(await confirmLink(db, '6', 'b'), false);
    assert.equal((await claim('b')).phase, 'paused');
    assert.equal(await status(), 'none');
    assert.equal(await held(member, null), false);
    assert.equal(await held(null, home, true), false);
    assert.ok(!(await exitBlockers()).includes('banks'));
    assert.equal((await deletion()).blockedReason, null);
    assert.deepEqual(await rows(db, 'select starts,exchanges from mintea_connect.provider_windows'), [{ starts: 1, exchanges: 0 }]);
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 1 }]);
  }));

test('an automatic no-grant closure leaves possible Link authorization for separate review', () =>
  scenario(async db => {
    const { id, session, status, claim } = await prepareLink(db);
    await bindLink(db, session, id, '2', 'a');
    const grant = await claim('a');
    assert.equal(grant.phase, 'exchange');
    await expireLink(db, id);
    assert.equal(await settleLink(db, id), false, 'never resolve an open lease via Link review');
    assert.equal(await status(), 'pending');
    assert.equal((await rows(db, "select close_plaid_exchange_without_grant($1,$2,$3,'not_dispatched') as ok",
      [owner, fingerprint('a'), grant.claim_id]))[0].ok, true);
    assert.equal(await status(), 'uncertain');
    assert.equal(await settleLink(db, id), true);
    assert.equal(await status(), 'none');
    assert.deepEqual(await rows(db, 'select starts,exchanges from mintea_connect.provider_windows'), [{ starts: 1, exchanges: 1 }]);
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 2 }]);
  }));

test('closing an uncertain exchange with no grant still requires a separate check for the Link Item', () =>
  scenario(async db => {
    const { id, session, status, claim } = await prepareLink(db);
    await bindLink(db, session, id, '4', 'b');
    assert.equal((await claim('b')).phase, 'exchange');
    await expireLink(db, id);
    const [{ review_id: review }] = await rows(db, `update public.plaid_exchange_requests
      set lease_expires_at = clock_timestamp() - interval '1 minute' returning review_id`);
    assert.equal(await status(), 'uncertain');
    assert.equal(await settleLink(db, id), false);
    const [result] = await rows(db, `select mintea_plaid_escrow.resolve_reviewed_exchange(
      $1,'operator_no_grant','production',null,'qa-exchange-only') as resolved`, [review]);
    assert.equal(result.resolved, true);
    assert.equal(await status(), 'uncertain', 'the exchange review cannot resolve the Link');
    await assert.rejects(db.query('delete from auth.users where id = $1', [owner]), { code: '55000' });
    assert.equal(await settleLink(db, id, 'no_item', 'qa-link-separately-reviewed'), true);
    assert.equal(await status(), 'none');
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 2 }]);
  }));

test('a paused opt-in with no window can be retired after the empty household is deleted', () =>
  scenario(async db => {
    const disposable = randomUUID();
    await db.query("insert into public.households (id,name) values ($1, 'Disposable')", [disposable]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [disposable]);
    const dispose = () => db.query('delete from mintea_connect.policy where household_id = $1', [disposable]);
    await assert.rejects(dispose(), { code: '23514' });
    await db.query('delete from public.households where id = $1', [disposable]);
    await dispose();
    assert.deepEqual(await rows(db, 'select * from mintea_connect.policy'), []);
  }));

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

test('the Link availability preview is read-only and scoped to the approved current reader', () =>
  scenario(async db => {
    const { session } = await prepareLink(db);
    const [{ ends_at: cutoff }] = await rows(db, 'select ends_at from mintea_connect.provider_windows');
    const ready = { availability: 'available', period_ends_at: cutoff };
    const memberSession = randomUUID();
    const outsideSession = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$2,'aal1'),($3,$4,'aal1')",
      [memberSession, member, outsideSession, outsider]);
    await db.exec("begin read only; set local role service_role");
    try {
      assert.deepEqual(await previewLink(db, session), ready);
      assert.deepEqual(await previewLink(db, session), ready);
      assert.deepEqual(await previewLink(db, memberSession, member), unavailable);
      assert.deepEqual(await previewLink(db, outsideSession, outsider, otherHome), unavailable);
      assert.deepEqual(await previewLink(db, memberSession), unavailable);
      assert.deepEqual(await previewLink(db, session, owner, otherHome), unavailable);
      assert.deepEqual(await previewLink(db, session, owner, home, 'aal2'), unavailable);
      assert.deepEqual(await previewLink(db, null), unavailable);
    } finally {
      await db.exec('rollback');
    }
    assert.deepEqual(await rows(db, 'select starts,exchanges from mintea_connect.provider_windows'), [{ starts: 1, exchanges: 0 }]);
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 1 }]);
    assert.deepEqual(await rows(db, 'select action from mintea_plaid_pilot.receipts'), [{ action: 'link' }]);
    assert.deepEqual(await rows(db, 'select claimed from mintea_connect.link_starts'), [{ claimed: false }]);

    await db.exec('set role anon');
    try {
      await assert.rejects(previewLink(db, session), { code: '42501' });
    } finally {
      await db.exec('reset role');
    }
    await asUser(db, owner, () => assert.rejects(previewLink(db, session), { code: '42501' }));
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
    assert.deepEqual(await previewLink(db, session), unavailable);
    await db.query("update auth.sessions set aal = 'aal2' where id = $1", [session]);
    assert.deepEqual(await previewLink(db, session, owner, home, 'aal2'), ready);

    await db.query("insert into public.account_deletion_requests (user_id,household_id,outcome) values ($1,$2,'left-household')",
      [owner, home]);
    assert.deepEqual(await previewLink(db, session, owner, home, 'aal2'), unavailable);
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
    assert.deepEqual(await previewLink(db, session), unavailable);
    assert.equal(await link(), false);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 12, household_lifetime_limit = 12`, [owner, home]);
    assert.deepEqual(await previewLink(db, session), { availability: 'available', period_ends_at: null });
    assert.equal(await link(), true);
    assert.equal(await spent(), 1);

    await assert.rejects(db.query('insert into mintea_connect.policy values ($1, true)', [home]), { code: '23514' });
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    assert.deepEqual(await previewLink(db, session), unavailable);
    assert.equal(await link(), false);
    assert.deepEqual(await exchange('a'), paused);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    assert.equal(await link(), false);

    await db.query(`insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
      values ($1,$2,'fixture-carried-login','production')`, [home, owner]);
    const addWindow = carry => db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, clock_timestamp() - interval '28 days', clock_timestamp() + interval '1 day', $2)`, [home, carry]);
    await assert.rejects(addWindow(0), { code: '23514', message: /recorded carry/ });
    assert.equal(await spent(), 1);
    await addWindow(1);
    const [{ ends_at: cutoff }] = await rows(db, 'select ends_at from mintea_connect.provider_windows');
    const full = { availability: 'unavailable', period_ends_at: cutoff };
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 2, household_lifetime_limit = 2');
    assert.deepEqual(await previewLink(db, session), full);
    assert.equal(await link(), false, 'one provider unit cannot fund new Link headroom');
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 12, household_lifetime_limit = 12');
    await db.exec('begin');
    try {
      await db.exec('alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window');
      const [{ ends_at: imminent }] = await rows(db, `update mintea_connect.provider_windows
        set ends_at = clock_timestamp() + interval '4 hours' returning ends_at`);
      assert.deepEqual(await previewLink(db, session), { availability: 'unavailable', period_ends_at: imminent });
      assert.equal(await link(), false);
    } finally {
      await db.exec('rollback');
    }
    assert.deepEqual(await previewLink(db, session), { availability: 'available', period_ends_at: cutoff });

    assert.equal((await rows(db, "select claim_plaid_pilot_link($1,$2,$3,'aal1') as allowed", [owner, home, session]))[0].allowed, false);
    assert.deepEqual(await exchange('a', 'claim_plaid_pilot_exchange'), paused);
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        alter table mintea_connect.provider_windows alter column exchanges drop not null;
        update mintea_connect.provider_windows set exchanges = null`);
      assert.deepEqual(await previewLink(db, session), { availability: 'unknown', period_ends_at: null });
      assert.equal(await link(), false);
      assert.deepEqual(await exchange('9'), paused);
      assert.equal(await spent(), 1, 'a corrupted window spends no provider units');
    } finally {
      await db.exec('rollback');
    }
    const opened = await requestLink(db, session);
    assert.equal(opened.admitted, true, 'one carried login leaves a seat for new Link');
    assert.ok(opened.dispatch_budget_ms > 0 && opened.reservation_id);
    assert.deepEqual(await exchange('8'), paused, 'an unregistered start cannot authorize a token');
    await bindLink(db, session, opened.reservation_id, '7');
    assert.deepEqual(await exchange('8'), pending, 'the worker can wait for a signed provider result');
    assert.equal(await confirmLink(db, '7', 'a'), true);
    assert.equal(await confirmLink(db, '7', 'a'), true, 'exact confirmation is idempotent');
    assert.equal(await confirmLink(db, '7', '8'), false, 'one Link never changes tokens');
    assert.deepEqual(await exchange('8'), paused, 'another public token cannot take the reserved login');
    assert.equal(await charges(), 0, 'opening Link does not claim the exchange twice');
    assert.deepEqual(await previewLink(db, session), full);
    assert.equal(await link(), false, 'one carried login leaves room for only one new Link');
    assert.equal(await spent(), 2, 'the withheld Link cannot spend the remaining exchange budget');
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        update mintea_connect.provider_windows set ends_at = clock_timestamp() + interval '20 seconds'`);
      assert.deepEqual(await exchange('a'), paused);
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
      'delete from mintea_connect.link_starts', 'truncate mintea_connect.link_starts',
      'update mintea_connect.link_starts set claimed = false',
      'update mintea_connect.provider_windows set reviewed_carry = 1',
      'delete from mintea_connect.provider_windows', 'truncate mintea_connect.provider_windows cascade',
      'update mintea_connect.provider_windows set exchanges = 0',
      'update mintea_connect.provider_windows set starts = 0',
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

test('Connect reserves room for each pending Link and cannot offer a third start', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 4, household_lifetime_limit = 3`, [owner, home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      values ($1, now() - interval '1 day', now() + interval '29 days', 0)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const link = async () => (await rows(db, "select * from claim_plaid_pilot_link_v2($1,$2,$3,'aal1')",
      [owner, home, session]))[0].admitted;
    const exchange = async digit => (await rows(db,
      "select phase from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint(digit), session]))[0].phase;
    const usage = async () => (await rows(db, `select starts, exchanges, spent from mintea_connect.provider_windows
      cross join mintea_plaid_pilot.policy`))[0];
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        update mintea_connect.provider_windows set starts_at = clock_timestamp() - interval '29 days',
          ends_at = clock_timestamp() + interval '4 hours'`);
      assert.equal(await link(), false, 'a normal four-hour token could outlive the provider window');
    } finally {
      await db.exec('rollback');
    }
    const first = await requestLink(db, session);
    await bindLink(db, session, first.reservation_id, '4', 'a');
    assert.equal(await link(), false, 'three provider units cannot finance two complete logins');
    assert.deepEqual(await usage(), { starts: 1, exchanges: 0, spent: 1 });
    await db.exec('update mintea_plaid_pilot.policy set household_lifetime_limit = 4');
    const second = await requestLink(db, session);
    await bindLink(db, session, second.reservation_id, '5');
    assert.equal(await confirmLink(db, '5', 'a'), false, 'one public token cannot confirm two different starts');
    assert.equal(await confirmLink(db, '5', 'b'), true);
    assert.equal(await link(), false);
    assert.deepEqual(await usage(), { starts: 2, exchanges: 0, spent: 2 });
    assert.equal(await exchange('c'), 'paused', 'a public token needs its own confirmed Link');
    const otherSession = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [otherSession, owner]);
    assert.equal((await rows(db, "select phase from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint('a'), otherSession]))[0].phase, 'paused', 'the original session is required');
    assert.deepEqual(await usage(), { starts: 2, exchanges: 0, spent: 2 });
    assert.equal(await exchange('a'), 'exchange');
    assert.equal(await exchange('a'), 'busy');
    assert.equal(await exchange('b'), 'exchange');
    assert.equal(await exchange('c'), 'paused');
    assert.deepEqual(await usage(), { starts: 2, exchanges: 2, spent: 4 });
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 20, household_lifetime_limit = 20');
    assert.equal(await link(), false, 'increasing lifetime spend does not restore the two slots');
    assert.equal(await exchange('c'), 'paused');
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
      values ($1, clock_timestamp() - interval '28 days', clock_timestamp() + interval '1 day', 1)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const started = await requestLink(db, session);
    await bindLink(db, session, started.reservation_id, '4', 'b');
    // Simulate approaching the cutoff after the token and its result arrived.
    await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
      update mintea_connect.provider_windows set ends_at = clock_timestamp() + interval '45 seconds';
      alter table mintea_connect.provider_windows enable trigger connect_keep_provider_window`);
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

    await assert.rejects(successor(0), { code: '23514', message: /Reconcile/ });
    await assert.rejects(db.exec('update mintea_connect.provider_windows set reviewed_carry = 0'), { code: '23514' });
    await db.exec('update mintea_connect.provider_windows set reviewed_carry = 1');
    await assert.rejects(successor(0), { code: '23514', message: /carry/ });
    await successor(1);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const claim = async digit => (await rows(db,
      "select phase from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')", [owner, home, fingerprint(digit), session]))[0].phase;
    const started = await requestLink(db, session);
    await bindLink(db, session, started.reservation_id, '3', '1');
    const [granted] = await rows(db, "select * from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint('1'), session]);
    assert.equal(granted.phase, 'exchange');
    assert.ok(granted.dispatch_budget_ms > 0 && granted.dispatch_budget_ms <= 60_000,
      'leave time to exchange and stage before an operator can close an expired lease');
    assert.equal((await rows(db, `select close_plaid_exchange_without_grant($1,$2,$3,'not_dispatched') as closed`,
      [owner, fingerprint('1'), granted.claim_id]))[0].closed, true);
    assert.equal(await claim('1'), 'review', 'exact retry cannot issue a second dispatch lease');
    assert.equal(await claim('2'), 'paused', 'a closed dispatch window does not return the seat');
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 2 }]);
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
    await assert.rejects(successor(0), { code: '23514', message: /Reconcile/ });
    await assert.rejects(db.exec('update mintea_connect.provider_windows set reviewed_carry = 0'), { code: '23514' });
    await db.exec('update mintea_connect.provider_windows set reviewed_carry = 1');
    await assert.rejects(successor(0), { code: '23514', message: /carry/ });
    await successor(1);
    assert.deepEqual(await claim('d'), paused, 'a token from before opt-in cannot consume a new seat');
    const started = await requestLink(db, session, outsider, otherHome);
    await bindLink(db, session, started.reservation_id, '2', 'd', outsider, otherHome);
    assert.equal((await claim('d')).phase, 'exchange');
    assert.deepEqual(await claim('e'), paused);
  }));

test('registration, signed evidence and session eligibility must all agree on a Connect start', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 4, household_lifetime_limit = 4`, [owner, home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      values ($1, now() - interval '28 days', now() + interval '1 day', 0)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const first = await requestLink(db, session);
    const second = await requestLink(db, session);
    const register = async (key, reference, until) => (await rows(db, `select
      register_plaid_pilot_link($1,$2,clock_timestamp() + $3::interval,$4,$5,$6,'aal1') as ok`,
      [key, reference, until, owner, home, session]))[0].ok;
    const claim = async digit => (await rows(db,
      "select phase, claim_id from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')",
      [owner, home, fingerprint(digit), session]))[0];

    assert.equal(await confirmLink(db, '3', 'a'), false);
    for (const [key, reference, duration] of [
      [randomUUID(), fingerprint('3'), '3 hours'], [first.reservation_id, 'bad', '3 hours'],
      [first.reservation_id, fingerprint('3'), '0 seconds'], [first.reservation_id, fingerprint('3'), '5 hours'],
    ]) assert.equal(await register(key, reference, duration), false);
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        update mintea_connect.provider_windows set ends_at = clock_timestamp() + interval '4 hours 15 minutes'`);
      assert.equal(await register(first.reservation_id, fingerprint('3'), '4 hours'), false,
        'the public token also needs time before rollover');
    } finally {
      await db.exec('rollback');
    }
    assert.equal(await register(first.reservation_id, fingerprint('3'), '3 hours'), true);
    assert.equal(await register(first.reservation_id, fingerprint('3'), '3 hours'), true);
    assert.equal(await register(first.reservation_id, fingerprint('5'), '3 hours'), false);
    assert.equal(await register(second.reservation_id, fingerprint('3'), '3 hours'), false);
    assert.deepEqual(await claim('a'), pending);
    assert.equal(await confirmLink(db, '3', 'a'), true);
    assert.equal((await rows(db, "select confirm_plaid_pilot_link($1,null) as ok", [fingerprint('3')]))[0].ok, false);
    await db.exec('begin');
    try {
      await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
        update mintea_connect.provider_windows set starts = 1`);
      assert.deepEqual(await claim('a'), paused, 'a stale start counter cannot authorize fresh leases');
      assert.equal((await requestLink(db, session)).admitted, false);
    } finally {
      await db.exec('rollback');
    }
    await db.exec('begin');
    try {
      await db.query('update public.household_members set membership_token = gen_random_uuid() where user_id = $1', [owner]);
      assert.deepEqual(await claim('a'), paused, 'rejoining cannot reuse a previous membership');
    } finally {
      await db.exec('rollback');
    }
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(register(second.reservation_id, fingerprint('5'), '3 hours'), { code: '42501' });
        await assert.rejects(confirmLink(db, '3', 'a'), { code: '42501' });
        await assert.rejects(db.exec('select * from mintea_connect.link_starts'), { code: '42501' });
      } finally {
        await db.exec('reset role');
      }
    }
    assert.equal((await claim('a')).phase, 'exchange');
    assert.equal(await confirmLink(db, '3', 'a'), true, 'a webhook retry is harmless after consumption');
    assert.deepEqual(await claim('a'), { phase: 'busy', claim_id: null });
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 3 }]);
  }));

test('an unmatched Link cannot roll over without review, then its fingerprints are discarded', () =>
  scenario(async db => {
    const session = randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 10, household_lifetime_limit = 10`, [owner, home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      values ($1, now() - interval '28 days', now() + interval '1 day', 0)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const opened = await requestLink(db, session);
    await bindLink(db, session, opened.reservation_id, '4');
    await assert.rejects(db.exec('update mintea_connect.provider_windows set reviewed_carry = 0'), { code: '23514' });
    await db.exec(`alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window;
      update mintea_connect.provider_windows set ends_at = clock_timestamp() - interval '1 hour';
      alter table mintea_connect.provider_windows enable trigger connect_keep_provider_window`);
    const successor = carry => db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      select household_id, ends_at, ends_at + interval '30 days', $2 from mintea_connect.provider_windows where household_id = $1`, [home, carry]);
    assert.equal(await confirmLink(db, '4', 'a'), false);
    await assert.rejects(successor(0), { code: '23514', message: /Reconcile/ });
    assert.equal((await rows(db, 'select count(*) as count from mintea_connect.link_starts'))[0].count, 1);
    await assert.rejects(db.exec('update mintea_connect.provider_windows set reviewed_carry = 1'), { code: '23514' });
    // A billing review cannot resolve an authorization. Simulate time after
    // its Link and exchange windows before recording separate evidence.
    await expireLink(db, opened.reservation_id);
    assert.equal(await settleLink(db, opened.reservation_id), true);
    await db.exec('update mintea_connect.provider_windows set reviewed_carry = 1');
    assert.deepEqual(await rows(db, 'select * from mintea_connect.link_starts'), []);
    await assert.rejects(db.exec('update mintea_connect.provider_windows set reviewed_carry = 0'), { code: '23514' });
    await assert.rejects(successor(0), { code: '23514', message: /carry/ });
    await successor(1);
    assert.deepEqual(await rows(db, `select phase,claim_id from claim_plaid_pilot_exchange_v2($1,$2,$3,'production',$4,'aal1')`,
      [owner, home, fingerprint('a'), session]), [paused]);
    assert.equal((await requestLink(db, session)).admitted, true);
    assert.equal((await requestLink(db, session)).admitted, false);
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 2 }]);
  }));

test('only settled deleted households can discard Connect records without resetting lifetime spend', () =>
  scenario(async db => {
    const removed = randomUUID();
    await db.query("insert into public.households (id,name) values ($1, 'Disposable')", [removed]);
    await db.query("insert into mintea_connect.policy (household_id) values ($1),($2)", [removed, home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id,starts_at,ends_at,carried_slots)
      select household_id, now() - interval '31 days', now() - interval '1 day', 1 from mintea_connect.policy`);
    await db.query(`insert into mintea_plaid_pilot.receipts (household_id,action) values ($1,'link')`, [removed]);
    await db.query(`update mintea_plaid_pilot.policy set reader_id = $1, household_id = $2, enabled = true, spent = 1,
      lifetime_limit = 2, household_lifetime_limit = 2`, [owner, removed]);
    // A confirmed removal before the final cutoff is fully accounted for.
    await db.exec(`insert into mintea_plaid_escrow.removed_items (item_digest,provider_confirmed)
      values (sha256(convert_to('fixture-of-retirement','UTF8')),true)`);
    await db.query(`insert into mintea_connect.retirements (household_id,item_digest,confirmed,observed_at)
      values ($1,sha256(convert_to('fixture-of-retirement','UTF8')),true,now() - interval '2 days')`, [removed]);
    const dispose = id => db.query('delete from mintea_connect.policy where household_id = $1', [id]);
    await db.query('delete from public.households where id = $1', [removed]);
    await assert.rejects(dispose(removed), { code: '23514' });
    await assert.rejects(db.exec('delete from mintea_connect.retirements'), { code: '23514' });
    await db.exec('update mintea_connect.provider_windows set reviewed_carry = 0');
    await assert.rejects(dispose(removed), { code: '23514' });
    await db.exec('update mintea_plaid_pilot.policy set enabled = false');
    await assert.rejects(dispose(home), { code: '23514' });
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [removed]);
    await assert.rejects(dispose(removed), { code: '23514' });
    await db.exec('update mintea_connect.policy set enabled = false');
    await db.exec('set role service_role');
    try {
      await assert.rejects(dispose(removed), { code: '42501' });
    } finally {
      await db.exec('reset role');
    }
    await dispose(removed);
    assert.deepEqual(await rows(db, 'select household_id from mintea_connect.policy'), [{ household_id: home }]);
    assert.deepEqual(await rows(db, 'select household_id from mintea_connect.provider_windows'), [{ household_id: home }]);
    assert.deepEqual(await rows(db, 'select * from mintea_connect.retirements'), []);
    assert.deepEqual(await rows(db, 'select spent from mintea_plaid_pilot.policy'), [{ spent: 1 }]);
    assert.deepEqual(await rows(db, 'select household_id from mintea_plaid_pilot.receipts'), [{ household_id: removed }]);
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

    const scope = { p_owner_id: reader.id, p_household_id: householdId, p_session_id: reader.session, p_aal: 'aal1' };
    const link = () => service.rpc('claim_plaid_pilot_link_v2', scope).single();
    const preview = api => api.rpc('read_plaid_pilot_availability_v1', scope).single();
    assert.equal((await preview(client(reader))).error?.code, '42501');
    const ready = data(await preview(service));
    assert.equal(ready.availability, 'available');
    assert.ok(Date.parse(ready.period_ends_at) > Date.now());
    assert.deepEqual(data(await preview(service)), ready);
    assert.deepEqual(data(await service.rpc('qa_connect_usage')), { exchanges: 0, provider_units: 0, leases: 0 });
    const opened = data(await link());
    assert.equal(opened.admitted, true);
    assert.deepEqual(data(await preview(service)), { availability: 'unavailable', period_ends_at: ready.period_ends_at });
    assert.equal(data(await link()).admitted, false);
    assert.equal(data(await service.rpc('register_plaid_pilot_link', {
      p_owner_id: reader.id, p_household_id: householdId, p_session_id: reader.session, p_aal: 'aal1',
      p_reservation_id: opened.reservation_id, p_link_fingerprint: fingerprint('5'),
      p_expires_at: new Date(Date.now() + 3600000).toISOString(),
    })), true);
    assert.equal(data(await claim('1')).phase, 'pending');
    assert.equal(data(await service.rpc('confirm_plaid_pilot_link', {
      p_link_fingerprint: fingerprint('5'), p_public_fingerprint: fingerprint('1'),
    })), true);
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
      assert.deepEqual(data(await service.rpc('qa_connect_usage')), { exchanges: 0, provider_units: 1, leases: 0 });
    } finally {
      data(await service.from('qa_connect_gate').update({ paused: false }).eq('paused', true));
    }

    assert.equal(data(await first).phase, 'exchange');
    assert.deepEqual(data(await claim('2')), { ...paused, dispatch_budget_ms: null });
    assert.deepEqual(data(await service.rpc('qa_connect_usage')), { exchanges: 1, provider_units: 2, leases: 1 });
  }, signal, { fixtureSql: concurrencyFixture, serviceAccess: true });
});
