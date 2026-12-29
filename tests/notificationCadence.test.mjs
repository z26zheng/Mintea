import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { asUser, home, member, owner, rows, scenario } from './support/household.mjs';
import { mailReviewId, notificationMailCapacitySql, notificationMailConsentFixtureSql, notificationMailReviewSql } from './support/notificationMailCapacity.mjs';

const digest = n => n.toString(16).padStart(64, '0');
const addresses = { [owner]: 'owner@example.test', [member]: 'member@example.test' };
const migration = '20261228063000';

const mailScenario = run => scenario(async db => {
  await db.exec(notificationMailCapacitySql + notificationMailReviewSql() + notificationMailConsentFixtureSql);
  await run(db);
});

async function optIn(db) {
  await db.query(`insert into public.notification_preferences (user_id, notification_kind, email_enabled)
    select u, topic, true from unnest(array[$1,$2]::uuid[]) u
      cross join unnest(array['family-membership','budget','weekly-review','connection-health']) topic`, [owner, member]);
}

async function prepare(db, recipient = owner, age = 0) {
  const [{ id }] = await rows(db, `insert into public.notifications
    (household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href,occurred_at)
    values ($1,$2,$3,'event','family-membership','info','people','Fixture','Fixture','Open','/family',
      clock_timestamp() - $4 * interval '1 hour') returning id`, [home, recipient, randomUUID(), age]);
  return (await rows(db, `update public.notification_deliveries set status = 'sending', attempts = 1
    where notification_id = $1 returning id`, [id]))[0].id;
}

async function asWorker(db, operation) {
  await db.exec('set role service_role');
  try { return await operation(); } finally { await db.exec('reset role'); }
}

// Inspect the private decision independently of the public queue's claim
// and terminal state changes. The real worker is exercised via PostgREST.
const reserve = async (db, id, token, user = owner, attempt = 1, email = addresses[user], payload = digest(99)) =>
  (await rows(db, 'select mintea_mail.reserve($1,$2,$3,1,$4,$5,$6,$7) as status',
    [id, user, home, attempt, email, token, payload]))[0].status;
const unsubscribe = async (db, token) =>
  (await rows(db, 'select public.unsubscribe_notification_email($1) as ok', [token]))[0].ok;
const stop = (db, token) => asWorker(db, () => unsubscribe(db, token));

test('quiet hours require a current login and preserve an earlier unsubscribe even when a draft was already open', () =>
  mailScenario(async db => {
    const session = randomUUID();
    const setLogin = (id, aal = 'aal1') => db.query("select set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ session_id: id, aal })]);
    const save = (start, end, expected = {}) => asUser(db, owner, () => db.query(
      "select public.set_alert_quiet_hours($1, $2, 'Etc/GMT+12', $3, $4, $5::jsonb)",
      [owner, home, start, end, JSON.stringify(expected)]));
    await setLogin(session);
    await assert.rejects(save('22:00', '07:00'), { code: '42501' });
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("update auth.users set banned_until = now() + interval '1 hour' where id = $1", [owner]);
    await assert.rejects(save('22:00', '07:00'), { code: '42501' });
    await db.query('update auth.users set banned_until = null, deleted_at = now() where id = $1', [owner]);
    await assert.rejects(save('22:00', '07:00'), { code: '42501' });
    await db.query('update auth.users set deleted_at = null where id = $1', [owner]);
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1,'verified')", [owner]);
    await assert.rejects(save('22:00', '07:00'), { code: '42501' });
    assert.deepEqual(await rows(db, 'select * from public.notification_preferences'), []);
    await setLogin(session, 'aal2');
    await db.query("update auth.sessions set aal = 'aal2' where id = $1", [session]);
    await optIn(db);
    assert.equal(await reserve(db, await prepare(db), digest(1)), 'ready');
    assert.equal(await stop(db, digest(1)), true);
    // A stale preference view must not re-enable any email while saving a schedule.
    await save('22:00', '07:00');
    const settings = () => rows(db, `select distinct email_enabled, email_consent_id, quiet_hours_start,
      quiet_hours_end, timezone from public.notification_preferences where user_id = $1`, [owner]);
    const saved = [{ email_enabled: false, email_consent_id: null, quiet_hours_start: '22:00:00',
      quiet_hours_end: '07:00:00', timezone: 'Etc/GMT+12' }];
    assert.deepEqual(await settings(), saved);
    await assert.rejects(save(null, null), { code: '40001' });
    const expected = Object.fromEntries(['budget','connection-health','family-membership','weekly-review']
      .map(kind => [kind, ['22:00:00','07:00:00','Etc/GMT+12']]));
    // Old installations may have no expiry column. A time-boxed Auth
    // session must stop working even if its row has not been cleaned up.
    await db.exec('alter table auth.sessions add column not_after timestamptz');
    await db.query("update auth.sessions set not_after = now() - interval '1 minute' where id = $1", [session]);
    await assert.rejects(save(null, null, expected), { code: '42501' });
    assert.deepEqual(await settings(), saved);
    await db.query("update auth.sessions set not_after = now() + interval '1 hour' where id = $1", [session]);
    await save('22:00', '07:00', expected);
    await db.query('delete from auth.sessions where id = $1', [session]);
    await assert.rejects(save(null, null, expected), { code: '42501' });
    assert.deepEqual(await settings(), saved);
  }));

test('email and phone quiet hours stay continuous through repeated, missing and half-hour transitions', () =>
  mailScenario(async db => {
    await db.query(`insert into public.notification_preferences(user_id, notification_kind, email_enabled)
      values ($1,'family-membership',true)`, [owner]);
    const delivery = await prepare(db);
    const [{ notification_id: notice }] = await rows(db, 'select notification_id from public.notification_deliveries where id = $1', [delivery]);
    const windows = [
      // 01:30 opens on the first pass. A return to 01:00 never wakes the reader.
      ['America/New_York', '01:30', '07:00', '2026-11-01', [
        ['05:29',false], ['05:30',true], ['06:00',true], ['06:29',true], ['06:30',true], ['11:59',true], ['12:00',false],
      ]],
      // An ambiguous end uses the last occurrence, including for a short window.
      ['America/New_York', '22:00', '01:30', '2026-11-01', [
        ['05:30',true], ['05:59',true], ['06:00',true], ['06:29',true], ['06:30',false],
      ]],
      ['America/New_York', '01:15', '01:30', '2026-11-01', [
        ['05:14',false], ['05:15',true], ['05:55',true], ['06:01',true], ['06:29',true], ['06:30',false],
      ]],
      ['America/New_York', '02:30', '07:00', '2026-03-08', [
        ['06:59',false], ['07:00',true], ['10:59',true], ['11:00',false],
      ]],
      ['America/New_York', '22:00', '02:30', '2026-03-08', [
        ['06:59',true], ['07:00',false],
      ]],
      ['Australia/Lord_Howe', '01:45', '02:30', '2026-04-04', [
        ['14:44',false], ['14:45',true], ['15:00',true], ['15:14',true], ['15:59',true], ['16:00',false],
      ]],
    ];
    for (const [zone, start, end, day, instants] of windows) {
      await db.query(`update public.notification_preferences set timezone = $1, quiet_hours_start = $2,
        quiet_hours_end = $3 where user_id = $4`, [zone, start, end, owner]);
      const checks = await rows(db, `select
        mintea_mail.push_source_at($1,1,$2,$3,true,moment) as phone,
        mintea_mail.alert_source_at($1,1,$2,$3,true,moment,true) as mail,
        mintea_mail.push_source_at($1,1,$2,$3,false,moment) as opened
        from unnest($4::timestamptz[]) with ordinality as instants(moment, position) order by position`,
      [notice, owner, home, instants.map(([time]) => day + 'T' + time + ':00Z')]);
      assert.deepEqual(checks, instants.map(([, quiet]) => ({
        phone: quiet ? 'quiet' : 'ready', mail: quiet ? 'quiet' : 'ready', opened: 'ready',
      })), zone + ' ' + day + ' ' + start + '–' + end);
    }
  }));

test('the mail health report detects rolling breaches without exporting readers, links or errors', () =>
  scenario(async db => {
    const sql = readFileSync(new URL('../scripts/notification-email-health.sql', import.meta.url), 'utf8');
    const report = async () => {
      const output = (await db.exec(sql)).flatMap(result => result.rows);
      assert.equal(output.length, 1);
      assert.deepEqual(Object.keys(output[0]), ['notification_email_health']);
      const totals = output[0].notification_email_health;
      assert.ok(Object.values(totals).every(value => value === null || Number.isSafeInteger(value)));
      return totals;
    };
    assert.match(sql, /begin read only;/);
    assert.match(sql, /set local row_security = off;/);
    for (const role of ['authenticated', 'anon', 'service_role']) {
      await db.exec('set role ' + role);
      try { await assert.rejects(report(), { code: '42501' }); }
      finally { await db.exec('rollback; reset role'); }
    }
    const empty = await report();
    assert.equal(empty.oldest_open_access_minutes, null);
    assert.ok(Object.values(empty).every(value => value === null || value === 0));
    await optIn(db);
    const inactive = await report();
    assert.equal(inactive.optional_people_opted_in, 2, 'Four topics per reader count once');
    assert.equal(inactive.optional_first_handoff_ceiling_24h, null);
    assert.equal(inactive.optional_first_handoff_ceiling_31d, null);
    await db.exec('update mintea_registration.policy set activated = true, lifetime_limit = 5, used = 3');
    assert.equal((await report()).optional_first_handoff_ceiling_24h, null, 'Disabled signup trigger');
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    const bounded = await report();
    assert.equal(bounded.optional_first_handoff_ceiling_24h, 5, 'Three existing readers and two open slots');
    assert.equal(bounded.optional_first_handoff_ceiling_31d, 75);
    await db.query('insert into auth.users (id, email, email_confirmed_at) values ($1,$2,null)',
      [randomUUID(), 'pending@example.test']);
    assert.deepEqual(await report(), bounded, 'An unconfirmed signup consumes one previously counted slot');
    await db.exec('update mintea_registration.policy set lifetime_limit = 0');
    await db.exec(notificationMailCapacitySql);
    const first = await prepare(db);
    assert.equal(await reserve(db, first, digest(1)), 'ready');
    await db.query("update public.notification_deliveries set attempts = 2 where id = $1", [first]);
    assert.equal(await reserve(db, first, digest(1), owner, 2), 'ready');
    const shift = async hours => db.query(`update mintea_mail.handoffs set
      first_at = first_at - $1 * interval '1 hour', last_at = last_at - $1 * interval '1 hour'
      where recipient_id = $2`, [hours, owner]);
    for (const [hours, number] of [[24, 2], [24, 3], [120, 4]]) {
      await shift(hours);
      assert.equal(await reserve(db, await prepare(db), digest(number)), 'ready');
    }
    const other = await prepare(db, member);
    assert.equal(await reserve(db, other, digest(5), member), 'ready');
    assert.equal(await stop(db, digest(5)), true);
    assert.deepEqual(await rows(db, 'select status from public.notification_deliveries where id = $1', [other]),
      [{ status: 'suppressed' }]);
    await db.query(`update mintea_mail.handoffs set bounced_at = now(), complained_at = now()
      where delivery_id = $1`, [first]);
    for (const reason of ['Shared alert email limit reached', 'Sensitive free text']) {
      const suppressed = await prepare(db);
      await db.query("update public.notification_deliveries set status = 'suppressed', last_error = $2 where id = $1",
        [suppressed, reason]);
    }
    await db.query(`select mintea_mail.queue_access($1,$2,membership_token,'role','Private event')
      from public.household_members where user_id = $2`, [home, member]);
    const [job] = await rows(db, 'select id from mintea_mail.access_outbox');
    await db.query("select public.begin_access_notice_handoff($1,$2,$3,'role',1,$4,$5)",
      [job.id, member, home, addresses[member], digest(20)]);
    const before = await report();
    assert.deepEqual(before, {
      capacity_approved: 1, capacity_expired: 0, provider_pause_seconds: 0, product_ceiling_per_second: 100,
      product_attempts_24h: 7, product_attempts_31d: 7, optional_attempts_24h: 6, optional_attempts_31d: 6,
      product_remaining_24h: 9993, product_remaining_31d: 49993,
      optional_remaining_24h: 8994, optional_remaining_31d: 48994,
      optional_people_opted_in: 1, optional_first_handoff_ceiling_24h: 4,
      optional_first_handoff_ceiling_31d: 60,
      optional_first_handoffs_24h: 2, optional_first_handoffs_168h: 4, access_first_handoffs_168h: 1,
      optional_24h_violations_in_168h: 0, optional_168h_violations_in_168h: 0,
      optional_links_used_from_168h: 1, unconfirmed_over_15m_in_168h: 2,
      hard_bounces_168h: 1, complaints_168h: 1, access_held: 0, access_open: 1,
      access_hard_bounces_168h: 0, access_complaints_168h: 0,
      provider_delivered_168h: 0, provider_failed_168h: 0, provider_suppressed_168h: 0,
      optional_delivery_pending_over_15m_in_168h: 0, access_delivery_pending_over_15m_in_168h: 0,
      access_delivery_failed_or_suppressed_168h: 0,
      oldest_open_access_minutes: 0, optional_failed_rows_168h: 0, optional_limited_rows_168h: 1,
      optional_other_suppressed_rows_168h: 2,
    });
    // Move one retry inside both boundaries without changing the first attempt.
    // Its message is still counted once, even if its outbox row has disappeared.
    await db.query("update mintea_mail.handoffs set last_at = last_at + interval '1 hour' where delivery_id = $1", [first]);
    await db.query('delete from public.notification_deliveries where id = $1', [first]);
    const after = await report();
    assert.deepEqual(after, { ...before, optional_24h_violations_in_168h: 1,
      optional_168h_violations_in_168h: 1, unconfirmed_over_15m_in_168h: 3 });

    // Exercise the service boundary. Neither request acceptance nor a
    // delay is a confirmed delivery. These counts cannot identify a reader.
    const accessId = randomUUID(), optionalId = randomUUID();
    await asWorker(db, async () => {
      await db.query('select public.finish_access_notice_handoff($1,$2,1,$3)', [job.id, member, accessId]);
      await db.query('select public.accept_notification_email_handoff($1,$2,1,1,$3)', [other, member, optionalId]);
    });
    await db.query(`update mintea_mail.handoffs set first_at = now() - interval '16 minutes',
      last_at = now() - interval '16 minutes' where provider_id in ($1,$2)`, [accessId, optionalId]);
    const next = await report();
    assert.equal(next.access_open, 0);
    assert.equal(next.access_delivery_pending_over_15m_in_168h, 1);
    assert.equal(next.optional_delivery_pending_over_15m_in_168h, 1);
    const record = (id, outcome) => asWorker(db, () => db.query(
      "select public.record_notification_email_outcome($1,$2,$3,clock_timestamp(),null)",
      [id, addresses[member], outcome]));
    await record(accessId, 'delayed');
    await record(optionalId, 'delivered');
    assert.deepEqual(await report(), { ...next, optional_delivery_pending_over_15m_in_168h: 0, provider_delivered_168h: 1 });
    await record(accessId, 'failed');
    await record(accessId, 'delayed');
    const failed = { ...next, optional_delivery_pending_over_15m_in_168h: 0, provider_delivered_168h: 1,
      access_delivery_pending_over_15m_in_168h: 0, provider_failed_168h: 1, access_delivery_failed_or_suppressed_168h: 1 };
    assert.deepEqual(await report(), failed);
    await record(accessId, 'suppressed');
    const suppressed = { ...failed, provider_failed_168h: 0, provider_suppressed_168h: 1 };
    assert.deepEqual(await report(), suppressed);
    await db.query('update mintea_mail.handoffs set bounced_at = now(), complained_at = now() where provider_id = $1', [accessId]);
    assert.deepEqual(await report(), { ...suppressed, hard_bounces_168h: 2, complaints_168h: 2,
      access_hard_bounces_168h: 1, access_complaints_168h: 1 });
  }));

test('all alert topics share rolling ceilings per person, never per household or replaceable outbox row', () =>
  mailScenario(async db => {
    await optIn(db);
    const first = await prepare(db);
    assert.equal(await reserve(db, first, digest(1), member), 'suppressed');
    assert.equal(await reserve(db, first, 'invalid'), 'suppressed');
    assert.equal(await reserve(db, first, digest(1), owner, 1, 'previous@example.test'), 'lookup');
    assert.equal(await reserve(db, await prepare(db, owner, 25), digest(0)), 'expired');
    assert.equal(await reserve(db, first, digest(1)), 'ready');
    assert.equal(await reserve(db, first, digest(1)), 'suppressed');
    for (let index = 2; index <= 25; index++) {
      assert.equal(await reserve(db, await prepare(db), digest(index)), 'limited');
    }
    assert.equal(await reserve(db, await prepare(db, member), digest(26), member), 'ready');
    await db.query('delete from public.notification_deliveries where id = $1', [first]);
    const next = await prepare(db);
    assert.equal(await reserve(db, next, digest(27)), 'limited');
    const advance = hours => db.query(`update mintea_mail.handoffs set first_at = first_at - $2 * interval '1 hour',
      last_at = last_at - $2 * interval '1 hour' where recipient_id = $1`, [owner, hours]);
    await advance(23);
    assert.equal(await reserve(db, next, digest(27)), 'limited');
    await advance(1);
    assert.equal(await reserve(db, next, digest(27)), 'ready');
    await advance(24);
    assert.equal(await reserve(db, await prepare(db), digest(28)), 'ready');
    await advance(119);
    const fourth = await prepare(db);
    assert.equal(await reserve(db, fourth, digest(29)), 'limited');
    await advance(1);
    assert.equal(await reserve(db, fourth, digest(29)), 'ready');
    // Weekly reminder generation uses the household's local Monday window.
    await db.query(`update public.households set timezone = case
      when extract(isodow from now() at time zone 'UTC') = 1 and (now() at time zone 'UTC')::time < '09:00'
      then 'Pacific/Kiritimati' else 'UTC' end where id = $1`, [home]);
    await db.query('select public.refresh_weekly_review_notification($1,$2)', [home, owner]);
    const [weekly] = await rows(db, `update public.notification_deliveries d set status = 'sending', attempts = 1
      from public.notifications n where d.notification_id = n.id and n.notification_kind = 'weekly-review' returning d.id`);
    assert.equal(await reserve(db, weekly.id, digest(30)), 'limited');
  }));

test('quiet hours, handling, version, address, provider suppression and bounded retries precede email delivery', () =>
  mailScenario(async db => {
    await optIn(db);
    const id = await prepare(db);
    await db.query(`update public.notification_preferences set timezone = 'UTC',
      quiet_hours_start = ((now() at time zone 'UTC') - interval '1 hour')::time,
      quiet_hours_end = ((now() at time zone 'UTC') + interval '1 hour')::time where user_id = $1`, [owner]);
    assert.equal(await reserve(db, id, digest(1)), 'quiet');
    assert.deepEqual(await rows(db, 'select * from mintea_mail.handoffs'), []);
    await db.exec('update public.notification_preferences set quiet_hours_start = null, quiet_hours_end = null');
    await db.query('insert into public.notification_email_suppressions (email,reason) values ($1,$2)', [addresses[owner], 'test']);
    assert.equal(await reserve(db, id, digest(1)), 'suppressed');
    await db.exec('delete from public.notification_email_suppressions');
    await db.query(`insert into public.notification_states (user_id, household_id, notification_key, read_at)
      select n.recipient_user_id, n.household_id, n.notification_key, now() from public.notifications n
      join public.notification_deliveries d on d.notification_id = n.id where d.id = $1`, [id]);
    assert.equal(await reserve(db, id, digest(1)), 'suppressed');
    await db.exec('delete from public.notification_states');
    assert.equal(await reserve(db, id, digest(1)), 'ready');
    await db.query('update public.notification_deliveries set attempts = 2 where id = $1', [id]);
    assert.equal(await reserve(db, id, digest(1)), 'suppressed');
    assert.equal(await reserve(db, id, digest(2), owner, 2), 'suppressed');
    assert.equal(await reserve(db, id, digest(1), owner, 2, addresses[owner], digest(100)), 'suppressed');
    assert.equal(await reserve(db, id, digest(1), owner, 2), 'ready');
    assert.equal(await reserve(db, id, digest(1), owner, 2), 'suppressed');
    assert.deepEqual(await rows(db, 'select attempt from mintea_mail.handoffs'), [{ attempt: 2 }]);
    await db.query('update public.notification_deliveries set attempts = 3 where id = $1', [id]);
    await db.exec("update mintea_mail.handoffs set first_at = clock_timestamp() - interval '23 hours'");
    assert.equal(await reserve(db, id, digest(1), owner, 3), 'suppressed');
    await db.exec('begin isolation level repeatable read');
    try {
      assert.equal(await reserve(db, await prepare(db, member), digest(3), member), 'suppressed');
    } finally { await db.exec('rollback'); }
  }));

test('one-click unsubscribe is private, bound to the address, preserves later choices and cancels pending alerts', () =>
  mailScenario(async db => {
    await optIn(db);
    const first = await prepare(db);
    for (const role of ['anon','authenticated','service_role']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(rows(db, 'select * from mintea_mail.handoffs'), { code: '42501' });
        await assert.rejects(reserve(db, first, digest(1)), { code: '42501' });
        await assert.rejects(rows(db, 'select public.begin_weekly_review_email_handoff(null,null,1,1,null)'), { code: '42501' });
        if (role !== 'service_role') {
          await assert.rejects(rows(db, 'select public.begin_notification_email_handoff(null,null,null,1,1,null,null,null,null)'), { code: '42501' });
          await assert.rejects(rows(db, 'select public.accept_notification_email_handoff(null,null,1,1,null)'), { code: '42501' });
          await assert.rejects(rows(db, 'select public.notification_email_page(null,null)'), { code: '42501' });
          await assert.rejects(unsubscribe(db, digest(1)), { code: '42501' });
        }
      } finally { await db.exec('reset role'); }
    }
    assert.equal(await reserve(db, first, digest(1)), 'ready');
    const pending = await prepare(db);
    assert.equal(await stop(db, digest(2)), false);
    await db.query("update auth.users set email = 'new@example.test' where id = $1", [owner]);
    assert.equal(await stop(db, digest(1)), false);
    await db.query('update auth.users set email = $2 where id = $1', [owner, addresses[owner]]);
    const session = randomUUID();
    await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({session_id: session, aal: 'aal1'})]);
    await asUser(db, owner, async () => {
      await db.query(`update public.notification_preferences set in_app_enabled = false,
        email_consent_id = gen_random_uuid() where user_id = $1 and notification_kind = 'family-membership'`, [owner]);
      await db.query(`update public.notification_preferences set email_enabled = false,
        email_consent_id = null where user_id = $1 and notification_kind = 'budget'`, [owner]);
      const [{ version }] = await rows(db, `select email_choice_version as version from public.notification_preferences
        where user_id = $1 and notification_kind = 'budget'`, [owner]);
      await db.query("select public.set_alert_email_preference($1,$2,'budget',true,$3)", [owner, home, version]);
    });
    assert.equal(await stop(db, digest(1)), true);
    const enabled = user => rows(db, 'select notification_kind from public.notification_preferences where user_id = $1 and email_enabled', [user]);
    assert.deepEqual(await enabled(owner), [{ notification_kind: 'budget' }]);
    assert.equal((await enabled(member)).length, 4);
    assert.deepEqual(await rows(db, 'select status from public.notification_deliveries where id = $1', [pending]), [{ status: 'suppressed' }]);
    assert.deepEqual(await rows(db, `select in_app_enabled from public.notification_preferences
      where user_id = $1 and notification_kind = 'family-membership'`, [owner]), [{ in_app_enabled: false }]);
    await db.query('update public.notification_preferences set email_enabled = true where user_id = $1', [owner]);
    assert.equal(await stop(db, digest(1)), false);
    assert.equal((await enabled(owner)).length, 4);
    assert.equal(await reserve(db, await prepare(db), digest(3)), 'limited');
    assert.equal(await reserve(db, await prepare(db, member), digest(4), member), 'ready');
    await db.exec("update mintea_mail.handoffs set first_at = now() - interval '76 days', last_at = now() - interval '76 days'");
    assert.equal(await stop(db, digest(4)), false);
    assert.equal(await reserve(db, await prepare(db), digest(5)), 'ready');
    assert.equal((await rows(db, 'select * from mintea_mail.handoffs')).length, 1);
  }));

test('the mail upgrade counts pre-existing uncertain attempts and never reuses them with the new payload', () =>
  scenario(async (db, install) => {
    await optIn(db);
    const old = await prepare(db);
    await install();
    await db.exec(notificationMailCapacitySql);
    assert.equal(await reserve(db, old, digest(1)), 'suppressed');
    assert.equal(await reserve(db, await prepare(db), digest(2)), 'limited');
    assert.equal(await reserve(db, await prepare(db, member), digest(3), member), 'ready');
    assert.equal(await stop(db, digest(3)), true);
  }, { deferFrom: migration }));

test('a newly eligible weekly review gets priority over a Family job selected before Monday at nine', () =>
  mailScenario(async db => {
    await optIn(db);
    const family = await prepare(db);
    await db.query("update public.notification_deliveries set status = 'pending', attempts = 0 where id = $1", [family]);
    // Pick a zone where this week's opening is already past, including when
    // this check runs during the first nine hours of a UTC Monday.
    const [{ opening }] = await rows(db, `update public.households set timezone = case
        when extract(isodow from now() at time zone 'UTC') = 1 and (now() at time zone 'UTC')::time < '09:00'
        then 'Pacific/Kiritimati' else 'UTC' end where id = $1
      returning (date_trunc('week', now() at time zone timezone) + interval '9 hours') at time zone timezone as opening`, [home]);
    assert.deepEqual(await rows(db, `select public.refresh_weekly_review_notification($1,$2,
      $3::timestamptz - interval '1 second') as created`, [home, owner, opening]), [{ created: 0 }]);
    const page = () => asWorker(db, async () =>
      (await rows(db, 'select public.notification_email_page($1,$2) as jobs', [owner, home]))[0].jobs);
    const claim = id => asWorker(db, async () =>
      (await rows(db, 'select public.begin_notification_email_handoff($1,$2,$3,1,1,$4,$5,$6,$7) as decision',
        [id, owner, home, addresses[owner], digest(1), digest(2), mailReviewId]))[0].decision);
    assert.equal((await page())[0].id, family);
    assert.equal(await claim(family), 'skipped');
    assert.deepEqual(await rows(db, 'select attempts, status from public.notification_deliveries where id = $1', [family]),
      [{ attempts: 0, status: 'pending' }]);
    assert.deepEqual(await rows(db, 'select * from mintea_mail.send_counts'), []);
    const jobs = await page();
    assert.deepEqual(jobs.map(job => job.notification_kind), ['weekly-review','family-membership']);
    assert.equal(await claim(jobs[0].id), 'ready');
    assert.equal(await claim(family), 'suppressed');
    assert.deepEqual(await rows(db, 'select delivery_id from mintea_mail.handoffs'), [{ delivery_id: jobs[0].id }]);
  }));

test('a transaction that began before quiet hours waits without spending an attempt or a slot', () =>
  mailScenario(async db => {
    // Keep this the only pending topic. Weekly takes precedence when enabled.
    await db.query(`insert into public.notification_preferences(user_id, notification_kind, email_enabled)
      values ($1,'family-membership',true)`, [owner]);
    const id = await prepare(db);
    await db.query("update public.notification_deliveries set status = 'pending', attempts = 0 where id = $1", [id]);
    await db.exec('begin');
    try {
      // Keep the original transaction time outside the interval while the
      // wall clock advances into quiet hours, as it can during a lock wait.
      await db.query(`update public.notification_preferences set timezone = 'UTC',
        quiet_hours_start = ((now() at time zone 'UTC') + interval '25 milliseconds')::time,
        quiet_hours_end = ((now() at time zone 'UTC') + interval '1 hour')::time where user_id = $1`, [owner]);
      await new Promise(resolve => setTimeout(resolve, 60));
      const result = await asWorker(db, () => rows(db,
        'select public.begin_notification_email_handoff($1,$2,$3,1,1,$4,$5,$6,$7) as status',
        [id, owner, home, addresses[owner], digest(1), digest(2), mailReviewId]));
      assert.deepEqual(result, [{ status: 'skipped' }]);
      assert.deepEqual(await rows(db, 'select attempts, status, last_error from public.notification_deliveries where id = $1', [id]),
        [{ attempts: 0, status: 'pending', last_error: 'Held for quiet hours' }]);
      assert.deepEqual(await rows(db, 'select * from mintea_mail.handoffs'), []);
    } finally { await db.exec('rollback'); }
  }));

test('a delayed provider reply for an old version cannot mark the new connection as sent or lose a complaint', () =>
  mailScenario(async db => {
    await optIn(db);
    await db.query(`insert into public.plaid_items
      (household_id,owner_user_id,plaid_item_id,status,plaid_environment)
      select id,$2,'test-item','login_required',plaid_environment from public.households where id = $1`, [home, owner]);
    const [notice] = await rows(db, `insert into public.notifications
      (household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href)
      values ($1,$2,'condition:connection-reconnect','condition','connection-health','critical','link','Fixture','Fixture','Open','/settings')
      returning id`, [home, owner]);
    const [delivery] = await rows(db, 'select id from public.notification_deliveries where notification_id = $1', [notice.id]);
    const providerId = randomUUID();
    const call = async (sql, params) => (await asWorker(db, () => rows(db, sql, params)))[0].value;
    assert.equal(await call('select public.begin_notification_email_handoff($1,$2,$3,1,1,$4,$5,$6,$7) as value',
      [delivery.id, owner, home, addresses[owner], digest(1), digest(2), mailReviewId]), 'ready');
    await db.query('update public.notifications set resolved_at = now() where id = $1', [notice.id]);
    await db.query('update public.notifications set resolved_at = null where id = $1', [notice.id]);
    const accept = provider => call('select public.accept_notification_email_handoff($1,$2,1,1,$3) as value',
      [delivery.id, owner, provider]);
    assert.equal(await accept(providerId), true);
    assert.equal(await accept(providerId), true);
    assert.equal(await accept(randomUUID()), false);
    assert.deepEqual(await rows(db, `select notification_version, status, provider_id from public.notification_deliveries
      where id = $1`, [delivery.id]), [{ notification_version: 2, status: 'pending', provider_id: null }]);
    assert.equal(await call("select public.record_notification_email_feedback($1,$2,'complaint') as value",
      [providerId, addresses[owner]]), 'acknowledged');
    assert.deepEqual(await rows(db, 'select email from public.notification_email_suppressions'), [{ email: addresses[owner] }]);
  }));

test('feedback requests a retry when the provider ID has not been published yet', () =>
  mailScenario(async db => {
    await optIn(db);
    const delivery = await prepare(db);
    const provider = randomUUID();
    assert.equal(await reserve(db, delivery, digest(1)), 'ready');
    await db.query(`select set_config('fixture.feedback_delivery', $1, false),
      set_config('fixture.feedback_provider', $2, false)`, [delivery, provider]);
    // The old function ran a zero-row UPDATE and then checked whether the
    // provider ID existed. Publish the receipt in that exact gap.
    // The callback UPDATE fires this statement trigger even with zero rows.
    // Clear the settings before publishing to avoid a recursive trigger call.
    await db.exec(`create function public.fixture_publish_feedback_receipt()
      returns trigger language plpgsql as $$
      declare provider uuid := nullif(current_setting('fixture.feedback_provider', true), '')::uuid;
      begin
        if provider is not null then
          perform set_config('fixture.feedback_provider', '', false);
          update mintea_mail.handoffs set provider_id = provider
            where delivery_id = current_setting('fixture.feedback_delivery')::uuid and provider_id is null;
        end if;
        return null;
      end
      $$;
      create trigger fixture_publish_feedback after update on mintea_mail.handoffs
        for each statement execute function public.fixture_publish_feedback_receipt();`);

    const feedback = () => asWorker(db, () => rows(db,
      "select public.record_notification_email_feedback($1,$2,'complaint') as status", [provider, addresses[owner]]));
    assert.deepEqual(await feedback(), [{ status: 'retry' }]);
    assert.deepEqual(await rows(db, 'select * from public.notification_email_suppressions'), []);
    await db.exec('drop trigger fixture_publish_feedback on mintea_mail.handoffs');
    assert.deepEqual(await asWorker(db, () => rows(db,
      'select public.accept_notification_email_handoff($1,$2,1,1,$3) as accepted', [delivery, owner, provider])), [{ accepted: true }]);
    assert.deepEqual(await feedback(), [{ status: 'acknowledged' }]);
    assert.deepEqual(await rows(db, 'select email,reason from public.notification_email_suppressions'),
      [{ email: addresses[owner], reason: 'complaint' }]);
  }));

test('unsubscribe evidence expires while sent versions and recent deleted deliveries retain feedback evidence', () =>
  mailScenario(async db => {
    await optIn(db);
    const accept = (deliveryId, recipient, provider) => asWorker(db, () => rows(db,
      'select public.accept_notification_email_handoff($1,$2,1,1,$3) as accepted', [deliveryId, recipient, provider]));
    async function send(recipient, token) {
      const id = await prepare(db, recipient);
      const provider = randomUUID();
      assert.equal(await reserve(db, id, token, recipient), 'ready');
      assert.deepEqual(await accept(id, recipient, provider), [{ accepted: true }]);
      return { id, provider };
    }
    const age = (id, days) => db.query(`update mintea_mail.handoffs
      set first_at = clock_timestamp() - $2 * interval '1 day', last_at = clock_timestamp() - $2 * interval '1 day'
      where delivery_id = $1`, [id, days]);
    const sent = await send(owner, digest(1));
    const deleted = await send(member, digest(2));
    await age(sent.id, 100);
    await age(deleted.id, 89);
    await db.query('delete from public.notification_deliveries where id = $1', [deleted.id]);
    assert.equal(await reserve(db, await prepare(db), digest(3)), 'ready');

    for (const item of [sent, deleted]) {
      assert.deepEqual(await rows(db, `select provider_id, token_digest, consents, payload_digest,
        address_binding is not null as destination_bound from mintea_mail.handoffs where delivery_id = $1`, [item.id]),
      [{ provider_id: item.provider, token_digest: null, consents: null, payload_digest: null, destination_bound: true }]);
    }
    assert.equal(await stop(db, digest(1)), false);
    assert.equal(await stop(db, digest(2)), false);
    assert.deepEqual(await accept(sent.id, owner, sent.provider), [{ accepted: true }]);
    const feedback = (provider, recipient) => asWorker(db, () => rows(db,
      "select public.record_notification_email_feedback($1,$2,'complaint') as status", [provider, addresses[recipient]]));
    assert.deepEqual(await feedback(sent.provider, owner), [{ status: 'acknowledged' }]);
    assert.deepEqual(await feedback(deleted.provider, member), [{ status: 'acknowledged' }]);
    assert.deepEqual(await rows(db, 'select email from public.notification_email_suppressions order by email'),
      [{ email: addresses[member] }, { email: addresses[owner] }]);

    await db.query('delete from public.notification_email_suppressions where email = $1', [addresses[member]]);
    await age(deleted.id, 91);
    assert.equal(await reserve(db, await prepare(db, member), digest(4), member), 'ready');
    assert.deepEqual(await rows(db, 'select delivery_id from mintea_mail.handoffs where delivery_id in ($1,$2)',
      [sent.id, deleted.id]), [{ delivery_id: sent.id }]);
  }));

test('the final reservation refuses a lost verification, deleted account or active suspension after address lookup', () =>
  mailScenario(async db => {
    await optIn(db);
    const delivery = await prepare(db);
    for (const change of ['email_confirmed_at = null', 'deleted_at = now()', "banned_until = now() + interval '1 hour'"]) {
      await db.query(`update auth.users set ${change} where id = $1`, [owner]);
      assert.equal(await reserve(db, delivery, digest(1)), 'suppressed');
      await db.query("update auth.users set email_confirmed_at = now(), deleted_at = null, banned_until = now() - interval '1 hour' where id = $1", [owner]);
    }
    assert.equal(await reserve(db, delivery, digest(1)), 'ready');
  }));

// These checks deliberately separate a provider POST from an Auth lookup.
// A late success can only confirm a POST admitted with the original payload.
test('late positive receipts survive a recovered lease without accepting lookup failures or overriding an earlier receipt', () =>
  mailScenario(async db => {
    await optIn(db);
    const id = await prepare(db);
    const provider = randomUUID();
    const call = async (sql, params) => (await asWorker(db, () => rows(db, sql, params)))[0].value;
    const accept = (attempt, receipt = provider) => call(
      'select public.accept_notification_email_handoff($1,$2,1,$3,$4) as value', [id, owner, attempt, receipt]);
    assert.equal(await reserve(db, id, digest(1)), 'ready');
    // The second claim reported an unavailable address. No send was admitted.
    await db.query('update public.notification_deliveries set attempts = 3 where id = $1', [id]);
    assert.equal(await reserve(db, id, digest(1), owner, 3), 'ready');
    assert.equal(await accept(2), false);
    assert.equal(await accept(4), false);
    assert.equal(await accept(1), true);
    assert.equal(await accept(3), true);
    assert.equal(await accept(3, randomUUID()), false);
    assert.deepEqual(await rows(db, 'select status, attempts, provider_id from public.notification_deliveries where id = $1', [id]),
      [{ status: 'sent', attempts: 3, provider_id: provider }]);

    await asUser(db, owner, () => rows(db, "select * from public.update_family_member_role($1,'owner')", [member]));
    const [{ id: access }] = await rows(db, 'select id from mintea_mail.access_outbox');
    const claim = (attempt, email) => call(
      "select public.begin_access_notice_handoff($1,$2,$3,'role',$4,$5,$6) as value",
      [access, member, home, attempt, email, email && digest(5)]);
    const finish = (attempt, receipt) => call(
      'select public.finish_access_notice_handoff($1,$2,$3,$4) as value', [access, member, attempt, receipt]);
    const release = () => db.query('update mintea_mail.access_outbox set available_at = now() where id = $1', [access]);
    const accepted = randomUUID();
    assert.equal(await claim(1, addresses[member]), 'ready');
    await release();
    assert.equal(await claim(2, null), 'failed');
    await release();
    assert.equal(await claim(3, addresses[member]), 'ready');
    assert.equal(await finish(1, null), false);
    assert.equal(await finish(2, accepted), false);
    assert.equal(await finish(1, accepted), true);
    assert.equal(await finish(3, null), false);
    assert.equal(await finish(3, randomUUID()), false);
    assert.equal(await finish(3, accepted), true);
    assert.deepEqual(await rows(db, 'select state, attempts from mintea_mail.access_outbox'),
      [{ state: 'sent', attempts: 3 }]);
  }));

test('the scheduler can purge bounded batches while all senders are off, leaving current work and inbox history intact', () =>
  mailScenario(async db => {
    await optIn(db);
    const prune = () => rows(db, 'select public.prune_notification_email_history() as maintenance');
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(prune(), { code: '42501' });
        await assert.rejects(rows(db, 'select public.record_tagged_notification_email_feedback(null,null,null,null)'), { code: '42501' });
      } finally { await db.exec('reset role'); }
    }
    await db.query(`select mintea_mail.queue_access($1,$2,m.membership_token,'role','Fixture')
      from public.household_members m cross join generate_series(1,101)
      where m.household_id = $1 and m.user_id = $2`, [home, member]);
    await db.exec("update mintea_mail.access_outbox set created_at = now() - interval '46 days'");
    await asUser(db, owner, () => rows(db, "select * from public.update_family_member_role($1,'owner')", [member]));
    const delivery = await prepare(db);
    assert.equal(await reserve(db, delivery, digest(3)), 'ready');
    await db.exec("update mintea_mail.handoffs set first_at = now() - interval '76 days', last_at = now() - interval '76 days'");
    const run = () => asWorker(db, prune).then(([row]) => row.maintenance);
    assert.deepEqual(await run(), { jobs_removed: 100, receipts_changed: 1 });
    assert.deepEqual(await run(), { jobs_removed: 1, receipts_changed: 0 });
    assert.deepEqual(await run(), { jobs_removed: 0, receipts_changed: 0 });
    assert.deepEqual(await rows(db, 'select state, attempts from mintea_mail.access_outbox'), [{ state: 'pending', attempts: 0 }]);
    assert.deepEqual(await rows(db, 'select * from mintea_mail.handoffs'), []);
    assert.equal((await rows(db, "select id from public.notifications where notification_kind = 'family-access'")).length, 102);
  }));
