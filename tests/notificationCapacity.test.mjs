import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { home, member, owner, rows, scenario } from './support/household.mjs';
import { mailReviewId, notificationMailCapacitySql, notificationMailConsentFixtureSql, notificationMailReviewSql } from './support/notificationMailCapacity.mjs';

const reportSql = readFileSync(new URL('../scripts/notification-email-health.sql', import.meta.url), 'utf8');
const health = async db => (await db.exec(reportSql)).flatMap(r => r.rows)[0].notification_email_health;
const digest = 'c'.repeat(64);
const scalar = async (db, sql, params) => (await rows(db, 'select ' + sql + ' as result', params))[0].result;
const delay = (operation, expected) => assert.rejects(operation, error => {
  assert.equal(error.code, 'PT429');
  assert.equal(error.message, 'Email admission deferred');
  assert.match(error.hint, /^[1-9]\d{0,4}$/);
  assert.ok(Number(error.hint) <= 86400);
  if (expected) assert.equal(Number(error.hint), expected);
  return true;
});

async function pair(db) {
  const [{ migrated }] = await rows(db, "select to_regprocedure('mintea_mail.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text)') is not null as migrated");
  if (migrated) await db.exec(notificationMailReviewSql() + notificationMailConsentFixtureSql);
  await db.query(`insert into public.notification_preferences (user_id, notification_kind, email_enabled)
    values ($1, 'family-membership', true)`, [owner]);
  await db.query(`insert into public.notifications(household_id,recipient_user_id,notification_key,notification_class,
    notification_kind,severity,icon,title,message,action_label,href)
    values ($1,$2,$3,'event','family-membership','info','people','Private','Fixture','Open','/family')`,
    [home, owner, randomUUID()]);
  await db.query(`select mintea_mail.queue_access($1,$2,membership_token,'role','Private event')
    from public.household_members where user_id = $2`, [home, member]);
  const [{ id: optional }] = await rows(db, 'select id from public.notification_deliveries where recipient_user_id = $1', [owner]);
  const [{ id: access }] = await rows(db, 'select id from mintea_mail.access_outbox where recipient_id = $1', [member]);
  return {
    optional, access,
    optionalPage: () => scalar(db, 'public.notification_email_page($1,$2)', [owner, home]),
    accessPage: () => scalar(db, 'public.access_notice_page()'),
    alert: (attempt = 1, email = 'owner@example.test') => scalar(db,
      migrated ? 'public.begin_notification_email_handoff($1,$2,$3,1,$4,$5,$6,$7,$8)'
        : 'public.begin_notification_email_handoff($1,$2,$3,1,$4,$5,$6,$7)',
      [optional, owner, home, attempt, email, email && digest, email && digest, ...(migrated ? [mailReviewId] : [])]),
    security: (attempt = 1, email = 'member@example.test') => scalar(db,
      "public.begin_access_notice_handoff($1,$2,$3,'role',$4,$5,$6)",
      [access, member, home, attempt, email, email && digest]),
    states: () => rows(db, `select 'alert' as kind, status, attempts from public.notification_deliveries where id = $1
      union all select 'security',state,attempts from mintea_mail.access_outbox where id = $2 order by kind`, [optional, access]),
    retry: async () => db.exec(`update public.notification_deliveries set status = 'failed', available_at = now();
      update mintea_mail.access_outbox set state = 'pending', available_at = now();`),
  };
}

const untouched = [
  { kind: 'alert', status: 'pending', attempts: 0 },
  { kind: 'security', status: 'pending', attempts: 0 },
];

test('product email starts closed and rejects a stale approval, a missing policy and client-side overrides', () =>
  scenario(async db => {
    const queue = await pair(db);
    const pause = seconds => scalar(db, 'public.pause_notification_email_provider($1)', [seconds]);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await db.exec('set role ' + role);
      try {
        for (const query of ['select * from mintea_mail.send_capacity', 'delete from mintea_mail.send_counts',
          "update mintea_mail.send_capacity set approved_until = now() + interval '1 day'",
          'select mintea_mail.check_capacity(true,true)']) await assert.rejects(db.query(query), { code: '42501' });
        if (role === 'service_role') {
          for (const value of [null, -1, 0, 86401]) assert.equal(await pause(value), false);
          await delay(queue.optionalPage(), 3600);
          await delay(queue.accessPage(), 3600);
          await delay(queue.alert(), 3600);
          await delay(queue.security(), 3600);
        } else await assert.rejects(pause(60), { code: '42501' });
      } finally { await db.exec('reset role'); }
    }
    await db.exec(notificationMailCapacitySql);
    for (const invalid of ['optional_24h = product_24h', 'optional_31d = product_31d', 'product_per_second = 101',
      'product_per_second = -1', 'optional_24h = -1', 'product_31d = 0', "approved_until = 'infinity'",
      "paused_until = 'infinity'", 'recent = array_fill(now(),array[101])']) {
      await assert.rejects(db.exec('update mintea_mail.send_capacity set ' + invalid), { code: '23514' });
    }
    assert.equal((await queue.accessPage()).length, 1);
    assert.equal((await queue.optionalPage()).length, 1);
    // Losing an approval after page selection still blocks the actual claim.
    await db.exec("update mintea_mail.send_capacity set approved_until = clock_timestamp() - interval '1 second'");
    await delay(queue.alert(), 3600);
    await delay(queue.security(), 3600);
    const expired = await health(db);
    assert.equal(expired.capacity_approved, 0);
    assert.equal(expired.capacity_expired, 1);
    assert.equal(expired.product_remaining_31d, 0);
    await db.exec('delete from mintea_mail.send_capacity');
    await delay(queue.alert(), 3600);
    await delay(queue.security(), 3600);
    assert.equal(await pause(30), false);
    assert.equal((await health(db)).capacity_approved, 0);
    assert.deepEqual(await queue.states(), untouched);
    assert.deepEqual(await rows(db, 'select * from mintea_mail.handoffs'), []);
    assert.deepEqual(await rows(db, 'select * from mintea_mail.send_counts'), []);
  }));

test('lookup failures spend no capacity, retries spend one each and a deferred retry rolls back with the original key', () =>
  scenario(async db => {
    await db.exec(notificationMailCapacitySql);
    const queue = await pair(db);
    assert.equal(await queue.alert(1, null), 'failed');
    assert.equal(await queue.security(1, null), 'failed');
    assert.equal((await health(db)).product_attempts_31d, 0);
    await queue.retry();
    await db.exec(`update mintea_mail.send_capacity set product_24h = 3, optional_24h = 1`);
    assert.equal(await queue.alert(2), 'ready');
    await queue.retry();
    await delay(queue.alert(3));
    // Optional exhaustion still permits the two Family attempts.
    assert.equal(await queue.security(2), 'ready');
    await queue.retry();
    assert.equal(await queue.security(3), 'ready');
    await queue.retry();
    await delay(queue.security(4));
    assert.deepEqual(await queue.states(), [
      { kind: 'alert', status: 'failed', attempts: 2 },
      { kind: 'security', status: 'pending', attempts: 3 },
    ]);
    const snapshot = () => rows(db, 'select access_notice, admitted_attempts from mintea_mail.handoffs order by access_notice');
    assert.deepEqual(await snapshot(), [
      { access_notice: false, admitted_attempts: [2] }, { access_notice: true, admitted_attempts: [2, 3] },
    ]);
    const full = await health(db);
    assert.equal(full.product_attempts_24h, 3);
    assert.equal(full.optional_attempts_24h, 1);
    assert.equal(full.optional_remaining_24h, 0);
    assert.equal(full.product_remaining_24h, 0);
    await db.exec(notificationMailCapacitySql);
    assert.equal(await queue.alert(3), 'ready');
    const provider = randomUUID();
    assert.equal(await scalar(db, 'public.accept_notification_email_handoff($1,$2,1,3,$3)', [queue.optional, owner, provider]), true);
    assert.equal(await scalar(db, "public.record_notification_email_outcome($1,'owner@example.test','delivered',now(),null)",
      [provider]), 'acknowledged');
    assert.equal(await scalar(db, 'public.unsubscribe_notification_email($1)', [digest]), true);
    assert.equal((await health(db)).product_attempts_31d, 4);
    assert.deepEqual(await snapshot(), [
      { access_notice: false, admitted_attempts: [2, 3] }, { access_notice: true, admitted_attempts: [2, 3] },
    ]);
  }));

test('hourly totals include both oldest partial hours, expire conservatively and are pruned even with the queue paused', () =>
  scenario(async db => {
    const queue = await pair(db);
    await db.exec(notificationMailCapacitySql);
    await db.exec(`update mintea_mail.send_capacity set product_24h = 3, product_31d = 5, optional_24h = 2, optional_31d = 3;
      insert into mintea_mail.send_counts(bucket,product,optional)
      select date_bin('1 hour', now(), timestamptz 'epoch') - age * interval '1 hour', n, m
        from (values (24,3,2),(744,2,1),(745,9,9)) sample(age,n,m);`);
    const full = await health(db);
    assert.equal(full.product_attempts_24h, 3);
    assert.equal(full.product_attempts_31d, 5);
    assert.equal(full.optional_attempts_31d, 3);
    await delay(queue.alert());
    await delay(queue.security());
    await db.exec("update mintea_mail.send_counts set bucket = bucket - interval '1 hour' where product = 3");
    assert.equal((await health(db)).product_remaining_24h, 3);
    await delay(queue.alert());
    await delay(queue.security());
    await db.exec(`update mintea_mail.send_capacity set product_per_second = 1, recent = array[clock_timestamp() - interval '20 seconds'];
      update mintea_mail.send_counts set bucket = bucket - interval '2 hours' where product = 2;`);
    const pause = seconds => scalar(db, 'public.pause_notification_email_provider($1)', [seconds]);
    assert.equal(await pause(3600), true);
    assert.equal(await pause(60), true);
    const paused = await health(db);
    assert.ok(paused.provider_pause_seconds > 3500);
    assert.equal(paused.product_remaining_24h, 0);
    await delay(queue.alert());
    await delay(queue.security());
    await db.exec('set role service_role; select public.prune_notification_email_history(); reset role');
    assert.deepEqual(await rows(db, 'select product::int,optional::int from mintea_mail.send_counts'), [{ product: 3, optional: 2 }]);
    assert.equal(await scalar(db, '(select cardinality(recent) from mintea_mail.send_capacity)'), 0);
    assert.deepEqual(await queue.states(), untouched);
    await db.exec("update mintea_mail.send_capacity set paused_until = 'epoch', recent = array[clock_timestamp() + interval '1 second']");
    await delay(queue.alert(), 1);
    await delay(queue.security(), 1);
    await db.exec("update mintea_mail.send_capacity set recent = array[clock_timestamp() - interval '2 seconds']");
    assert.equal(await queue.alert(), 'ready');
    assert.equal((await health(db)).optional_remaining_31d, 0);
    assert.equal(await scalar(db, '(select cardinality(recent) from mintea_mail.send_capacity)'), 1);
  }));

test('capacity cutover preserves exact prior attempts and conservative historical attempts without enabling sends', () =>
  scenario(async (db, install) => {
    const queue = await pair(db);
    assert.equal(await queue.alert(), 'ready');
    assert.equal(await queue.security(), 'ready');
    await queue.retry();
    assert.equal(await queue.alert(2, null), 'failed');
    assert.equal(await queue.security(2), 'ready');
    // Pre-consent-history outboxes had no exact attempt list.
    await db.query(`insert into mintea_mail.handoffs(recipient_id,delivery_id,version,attempt,first_at,last_at)
      values ($1,gen_random_uuid(),1,4,now(),now()),
        ($1,gen_random_uuid(),1,5,now() - interval '32 days',now() - interval '32 days')`, [owner]);
    await install();
    const counts = await health(db);
    assert.equal(counts.product_attempts_31d, 7);
    assert.equal(counts.optional_attempts_31d, 5);
    assert.equal(counts.capacity_approved, 0);
    assert.equal(counts.product_remaining_24h, 0);
    await queue.retry();
    await delay(queue.security(3), 3600);
    assert.equal((await health(db)).product_attempts_31d, 7);
  }, { deferFrom: '20261228081000' }));
