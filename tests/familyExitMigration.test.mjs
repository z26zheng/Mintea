import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, cash, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const preview = (db, user = member, household = home) => asUser(db, user, async () =>
  (await rows(db, 'select * from public.preview_family_exit($1)', [household]))[0]);
const commit = (db, revision, user = member, household = home) => asUser(db, user, async () =>
  (await rows(db, 'select * from public.commit_family_exit($1,$2)', [household, revision]))[0].household_id);

test('populated upgrade preserves the remaining Family ledger, keeps settings, fences stale writers and retries once', () => scenario(async (db, upgrade) => {
  await db.query("update households set default_currency = 'CAD', plaid_environment = 'sandbox' where id = $1", [home]);
  const [{ id: entry }] = await rows(db, `
    insert into public.transactions (household_id,account_id,date,amount_cents,description,currency)
    values ($1,$2,'2026-12-01',-2211,'Synthetic shared activity','CAD') returning id
  `, [home, cash]);
  const [{ id: notice }] = await rows(db, `
    insert into public.notifications (
      household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href
    ) values ($1,$2,'test-departure-notice','event','family-membership','info','people-outline','Old notice','Old message','Family','/family') returning id
  `, [home, member]);
  await db.query(`
    insert into public.notification_deliveries (notification_id,recipient_user_id,channel,status,idempotency_key)
    values ($1,$2,'email','pending','test-departure-pending') on conflict (notification_id,channel) do update set status = 'pending'
  `, [notice, member]);
  await db.query(`
    insert into public.notification_states (household_id, user_id, notification_key, read_at)
    values ($1,$2,'condition:duplicate-accounts',now())
  `, [home, member]);
  const device = '72000000-0000-4000-8000-000000000099';
  await db.query(`
    insert into native_push_projects (id, enabled) values ($1, true);
  `, [device]);
  await db.query(`
    insert into native_push_devices (id, installation_id, project_id, user_id, household_id, session_id,
      revocation_hash, token, enabled_at, expires_at)
    values ($1,$1,$1,$2,$3,$1,decode('00','hex'),'synthetic-device-token',now(),now()+interval '1 day')
  `, [device, member, home]);
  await db.query(`
    insert into native_push_deliveries (device_id,installation_id,notification_id,notification_version,expires_at)
    values ($1,$1,$2,1,now()+interval '1 day')
  `, [device, notice]);
  await upgrade();
  assert.deepEqual(await rows(db, `
    select status, email_consent_id from public.notification_deliveries where notification_id = $1
  `, [notice]), [{ status: 'suppressed', email_consent_id: null }]);
  const [{ email_consent_id: consent }] = await rows(db, `
    insert into public.notification_preferences (user_id, notification_kind, email_enabled) values ($1, 'family-membership', true)
    on conflict (user_id, notification_kind) do update set email_enabled = true
    returning email_consent_id
  `, [member]);
  const [{ id: currentNotice }] = await rows(db, `
    insert into public.notifications (
      household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href
    ) values ($1,$2,'test-current-notice','event','family-membership','info','people-outline','Notice','Message','Family','/family') returning id
  `, [home, member]);
  assert.ok(consent);
  assert.deepEqual(await rows(db, `
    select status, email_consent_id from public.notification_deliveries where notification_id = $1
  `, [currentNotice]), [{ status: 'pending', email_consent_id: consent }]);

  const review = await preview(db);
  assert.equal(review.status, 'ready');
  assert.equal(review.pending_alerts, 2);
  assert.equal(review.device_registrations, 1);
  assert.equal(review.currency, 'CAD');
  assert.equal(review.timezone, 'Etc/GMT+12');

  await db.exec('begin read only');
  try { assert.deepEqual(await preview(db), review); }
  finally { await db.exec('rollback'); }

  const personal = await commit(db, review.revision);
  assert.notEqual(personal, home);
  assert.equal(await commit(db, review.revision), personal);
  assert.deepEqual(await rows(db, `
    select member.household_id, member.role, home.name, home.default_currency, home.timezone, home.plaid_environment
      from household_members member join households home on home.id = member.household_id where member.user_id = $1
  `, [member]), [{ household_id: personal, role: 'owner', name: 'My Household', default_currency: 'CAD', timezone: 'Etc/GMT+12', plaid_environment: 'sandbox' }]);
  assert.equal((await rows(db, 'select household_id from profiles where id=$1', [member]))[0].household_id, personal);
  assert.ok((await rows(db, 'select count(*)::int as count from categories where household_id = $1', [personal]))[0].count > 0);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from transactions where id=$1', [entry])), []);
  assert.deepEqual(await asUser(db, owner, () => rows(db, 'select id,amount_cents from transactions where id=$1', [entry])), [
    { id: entry, amount_cents: -2211 },
  ]);
  for (const id of [notice, currentNotice]) {
    assert.deepEqual(await rows(db, 'select status from notification_deliveries where notification_id = $1', [id]), [{ status: 'suppressed' }]);
  }
  assert.equal((await rows(db, 'select status from native_push_deliveries where notification_id=$1', [notice]))[0].status, 'suppressed');
  assert.deepEqual(await rows(db, 'select token, revoked_at is not null as revoked from native_push_devices where id=$1', [device]),
    [{ token: null, revoked: true }]);
  assert.equal((await rows(db, "select count(*)::int as count from notifications where recipient_user_id=$1 and notification_key like 'event:family-member-left:%'", [owner]))[0].count, 1);
  await assert.rejects(preview(db), /current Family access/);

  // A legacy definer that had resolved the old household cannot continue an
  // old-scope write after the new membership commits.
  await db.exec(`
    create function public.test_legacy_leave_write(p_household uuid, p_entry uuid)
    returns void language sql security definer set search_path = '' as $$
      update public.transactions set description = 'Late stale mutation'
      where id = p_entry and household_id = p_household
    $$;
    create function public.test_legacy_leave_delete(p_household uuid, p_entry uuid)
    returns void language sql security definer set search_path = '' as $$
      delete from public.transactions where id = p_entry and household_id = p_household
    $$;
  `);
  await assert.rejects(asUser(db, member, () => rows(db, 'select public.test_legacy_leave_write($1,$2)', [home, entry])),
    /Family access changed/);
  await assert.rejects(asUser(db, member, () => rows(db, 'select public.test_legacy_leave_delete($1,$2)', [home, entry])),
    /Family access changed/);
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await assert.rejects(rows(db, "update native_push_deliveries set status = 'handoff' where notification_id = $1", [notice]),
    /Family access changed/);
  await assert.rejects(rows(db, 'update public.notification_deliveries set status = $1 where notification_id = $2', ['sending', notice]),
    /Family access changed/);
  await assert.rejects(commit(db, review.revision, outsider), /Family changed/);
  assert.equal((await rows(db, 'select count(*)::int as count from public.family_exit_receipts')).at(0).count, 1);
  // Auth and scheduled cleanup run without an end-user JWT. Recipient
  // records in the old household must not prevent either cascade.
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.query('delete from auth.users where id = $1', [member]);
  for (const [table, field] of [
    ['notification_states', 'user_id'], ['notifications', 'recipient_user_id'],
    ['notification_deliveries', 'recipient_user_id'], ['native_push_devices', 'user_id'],
    ['family_exit_receipts', 'user_id'],
  ]) {
    assert.deepEqual(await rows(db, `select 1 from public.${table} where ${field} = $1`, [member]), []);
  }
  assert.deepEqual(await rows(db, 'select 1 from native_push_deliveries where device_id = $1', [device]), []);
  assert.deepEqual(await asUser(db, owner, () => rows(db, 'select id,amount_cents from transactions where id=$1', [entry])),
    [{ id: entry, amount_cents: -2211 }]);
}, { deferFrom: '20261221025000' }));

test('a stale review, personal records, and a delivery in flight block leaving without changing either Family', () => scenario(async (db) => {
  const review = await preview(db);
  assert.equal(review.status, 'ready');
  await db.query("update households set default_currency = 'CAD' where id = $1", [home]);
  await assert.rejects(commit(db, review.revision), /separation review changed/i);

  await db.query(`
    insert into public.saved_reports (owner_user_id,household_id,name,settings)
    values ($1,$2,'Private view','{"period":{"preset":"thisMonth"},"grouping":"category","currency":"CAD","filters":{"accountIds":[],"categoryIds":[],"merchantIds":[],"tagIds":[]}}')
  `, [member, home]);
  const [{ id }] = await rows(db, `
    insert into notifications (
      household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href
    ) values ($1,$2,'active-delivery','event','family-membership','info','people-outline','Notice','Message','Family','/family') returning id
  `, [home, member]);
  await db.query(`
    insert into notification_deliveries (notification_id,recipient_user_id,channel,status,idempotency_key)
    values ($1,$2,'email','sending','active-delivery') on conflict (notification_id,channel) do update set status = 'sending'
  `, [id, member]);
  const blocked = await preview(db);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.revision, null);
  assert.deepEqual(blocked.blockers, ['personal_records', 'delivery']);
  await assert.rejects(commit(db, review.revision), /separation review changed/i);
  assert.deepEqual(await rows(db, 'select household_id from profiles where id=$1', [member]), [{ household_id: home }]);
  assert.ok((await preview(db, owner)).blockers.includes('owner'));
  await assert.rejects(preview(db, outsider), /current Family access/);
  await assert.rejects(preview(db, member, otherHome), /current Family access/);

  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [member]);
  await assert.rejects(preview(db), /Verify your sign-in/);
  await assert.rejects(commit(db, review.revision), /Verify your sign-in/);
}));

test('leaving releases reusable alert keys and a former household can be deleted independently', () => scenario(async (db) => {
  const key = 'condition:connection-stale';
  const [{ id: notice }] = await rows(db, `
    insert into notifications (
      household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href
    ) values ($1,$2,$3,'condition','connection-health','info','time-outline','Old notice','Old status','Review','/accounts') returning id
  `, [home, member, key]);
  await db.query(`
    insert into notification_states (household_id, user_id, notification_key, notification_id, dismissed_until)
    values ($1,$2,$3,$4,now() + interval '1 day')
  `, [home, member, key, notice]);
  const personal = await commit(db, (await preview(db)).revision);
  const state = await asUser(db, member, () => rows(db, `
    insert into notification_states (household_id, user_id, notification_key, read_at)
    values ($1,$2,$3,now()) on conflict (user_id, notification_key) do update set read_at = now()
    returning household_id, dismissed_until
  `, [personal, member, key]));
  assert.deepEqual(state, [{ household_id: personal, dismissed_until: null }]);
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.query(`
    insert into notifications (
      household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href
    ) values ($1,$2,$3,'condition','connection-health','info','time-outline','New notice','Fresh status','Review','/accounts')
  `, [personal, member, key]);
  assert.deepEqual(await rows(db, 'select resolved_at is not null as closed from notifications where id = $1', [notice]), [{ closed: true }]);
  await assert.rejects(rows(db, "update notifications set resolved_at = null where id = $1", [notice]), /Family access changed/);
  await assert.rejects(rows(db, "update notifications set message = 'late change' where id = $1", [notice]), /Family access changed/);
  await db.query('delete from households where id = $1', [home]);
  assert.deepEqual(await rows(db, 'select household_id from household_members where user_id = $1', [member]), [{ household_id: personal }]);
  assert.deepEqual(await rows(db, 'select title from notifications where notification_key = $1', [key]), [{ title: 'New notice' }]);
  assert.deepEqual(await rows(db, 'select household_id from notification_states where user_id = $1', [member]), [{ household_id: personal }]);
}));

test('an earlier departure can be upgraded and pruned while active members keep their reminders', () => scenario(async (db, upgrade) => {
  for (const user of [owner, member]) {
    await db.query(`
      insert into notifications (
        household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href,weekly_review_week
      ) values ($1,$2,'weekly-review:' || $1::uuid::text || ':2026-12-14','condition','weekly-review','info','calendar-outline',
        'Weekly review','Review this week','Review','/review','2026-12-14')
    `, [home, user]);
    await db.query(`insert into notification_states (household_id,user_id,notification_key,read_at)
      values ($1,$2,'condition:duplicate-accounts',now())`, [home, user]);
  }
  const device = '72000000-0000-4000-8000-000000000088';
  await db.query('insert into native_push_projects (id,enabled) values ($1,true)', [device]);
  await db.query(`
    insert into native_push_devices (id,installation_id,project_id,user_id,household_id,session_id,revocation_hash,expires_at,revoked_at)
    values ($1,$1,$1,$2,$3,$1,decode('01','hex'),now() - interval '2 days',now() - interval '3 days')
  `, [device, member, home]);
  await commit(db, (await preview(db)).revision);
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await upgrade();
  assert.deepEqual(await rows(db, "select recipient_user_id, resolved_at is null as active from notifications where notification_kind = 'weekly-review' order by 1"),
    [{ recipient_user_id: owner, active: true }, { recipient_user_id: member, active: false }]);
  assert.deepEqual(await rows(db, 'select user_id from notification_states'), [{ user_id: owner }]);
  await db.exec('select public.prune_native_push()');
  assert.deepEqual(await rows(db, 'select id from native_push_devices where id = $1', [device]), []);
  await assert.rejects(asUser(db, member, () => rows(db, 'select public.retire_family_exit_alerts($1,$2)', [home, owner])),
    { code: '42501' });
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.query('select prepare_account_deletion($1)', [member]);
  await db.query('select finish_account_deletion($1)', [member]);
  await db.query('delete from auth.users where id = $1', [member]);
  assert.deepEqual(await rows(db, "select recipient_user_id from notifications where notification_kind = 'weekly-review'"), [{ recipient_user_id: owner }]);
}, { deferFrom: '20261221033000' }));

test('confirmation and writers share one advisory lock key per Family', async () => {
  // The separate PostgreSQL probe exercises contention. This check also
  // keeps the key namespace aligned when only PGlite is available.
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../supabase/migrations/20261221033000_retire_alerts_after_family_exit.sql', import.meta.url), 'utf8');
  assert.match(sql, /pg_try_advisory_xact_lock_shared\(hashtextextended\('family exit:' \|\| scope::text, 0\)\)/);
  assert.match(sql, /pg_try_advisory_xact_lock\(hashtextextended\('family exit:' \|\| p_household_id::text, 0\)\)/);
  assert.doesNotMatch(sql, /lock table/i);
});
