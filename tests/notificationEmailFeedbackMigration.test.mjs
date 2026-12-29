import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const uuid = (value) => `9f1e0000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const [user, otherUser, home, bounced, complaint, unrelated, current, early] =
  Array.from({ length: 8 }, (_, index) => uuid(index + 1));
const address = 'owner+alerts@example.test';
const otherAddress = 'other@example.test';

async function initialize(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
  `);
  for (const name of (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()) {
    if (name === '20261228085600_hold_new_family_access.sql') await seedFamily(db);
    let sql = await readFile(new URL(name, migrations), 'utf8');
    if (name === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
}

async function seedFamily(db) {
  await db.exec('alter table auth.users disable trigger on_auth_user_created');
  await db.query('insert into auth.users (id, email) values ($1,$2), ($3,$4)', [user, address.toUpperCase(), otherUser, otherAddress]);
  await db.exec('alter table auth.users enable trigger on_auth_user_created');
  await db.query("insert into public.households (id, name, timezone) values ($1,'Fixture','UTC')", [home]);
  await db.query('insert into public.profiles (id, household_id) values ($1,$3),($2,$3)', [user, otherUser, home]);
  await db.query("insert into public.household_members (household_id, user_id, role) values ($1,$2,'owner'),($1,$3,'member')", [home, user, otherUser]);
  await db.query("insert into public.notification_preferences (user_id, notification_kind, email_enabled) values ($1,'family-membership',true),($2,'family-membership',true)", [user, otherUser]);
}

test('pre-upgrade product email feedback is private, correlated and replay-safe', async () => {
  const db = new PGlite();
  try {
    await initialize(db);
    // Legacy sends have no per-version address binding or consent ID.
    await db.exec('alter table public.notification_deliveries disable trigger notification_deliveries_bind_consent');
    const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
    async function asRole(role, action) {
      await db.exec(`set role ${role}`);
      try { return await action(); } finally { await db.exec('reset role'); }
    }
    async function delivery(recipient, event, providerId, status) {
      const [source] = await rows(`insert into public.notifications
        (household_id, recipient_user_id, notification_key, notification_class, notification_kind, severity, icon, title, message, action_label, href)
        values ($1,$2,$3,'event','family-membership','warning','alert','Synthetic','Synthetic','Open','/family')
        returning id`, [home, recipient, event]);
      const [record] = await rows(`update public.notification_deliveries set status = $2, attempts = 1, provider_id = $3,
        sent_at = case when $2 = 'sent' then now() end
        where notification_id = $1 returning id`, [source.id, status, providerId]);
      return record.id;
    }
    const mark = async (providerId, email, reason) => (await rows(
      'select public.record_notification_email_feedback($1,$2,$3) as state', [providerId, email, reason],
    ))[0].state;
    const signed = (...args) => asRole('service_role', () => mark(...args));
    const suppressions = () => rows('select email, reason, source from public.notification_email_suppressions order by email');
    const receipts = () => rows('select * from public.notification_email_feedback_receipts order by delivery_id');
    const deliveryId = await delivery(user, 'event:family-membership:sent', bounced, 'sent');

    for (const role of ['anon', 'authenticated']) {
      await asRole(role, async () => {
        await assert.rejects(mark(bounced, address, 'hard-bounce'), /permission denied/);
        await assert.rejects(receipts(), /permission denied/);
        await assert.rejects(suppressions(), /permission denied/);
      });
    }

    assert.equal(await signed(unrelated, address, 'hard-bounce'), 'acknowledged');
    assert.equal(await signed(bounced, otherAddress, 'complaint'), 'acknowledged');
    assert.equal(await signed(bounced, address, 'temporary'), 'acknowledged');
    assert.deepEqual(await suppressions(), []);
    assert.deepEqual(await receipts(), []);

    const sendingId = await delivery(user, 'event:family-membership:sending', null, 'sending');
    assert.equal(await signed(early, address, 'complaint'), 'retry');
    assert.deepEqual(await suppressions(), []);
    assert.deepEqual(await receipts(), []);
    const dispatchStatus = async () => (await rows(
      'select public.notification_dispatch_status($1,$2,1,1,$3) as status', [sendingId, user, address],
    ))[0].status;
    assert.equal(await dispatchStatus(), 'ready');

    assert.equal(await signed(bounced, address, 'hard-bounce'), 'acknowledged');
    assert.equal(await signed(bounced, address, 'hard-bounce'), 'acknowledged');
    assert.deepEqual(await suppressions(), [{ email: address, reason: 'hard-bounce', source: 'resend' }]);
    assert.deepEqual(await receipts(), [{ delivery_id: deliveryId, notification_version: 1, reason: 'hard-bounce' }]);
    assert.equal(await dispatchStatus(), 'suppressed');

    // A duplicate cannot recreate a manually cleared suppression.
    await db.query('delete from public.notification_email_suppressions where email = $1', [address]);
    assert.equal(await signed(bounced, address, 'hard-bounce'), 'acknowledged');
    assert.deepEqual(await suppressions(), []);

    // An early authentic callback can succeed after the dispatch ticket is saved.
    await db.query("update public.notification_deliveries set status = 'sent', provider_id = $1, sent_at = now() where id = $2",
      [early, sendingId]);
    assert.equal(await signed(early, address, 'complaint'), 'acknowledged');
    assert.deepEqual(await suppressions(), [{ email: address, reason: 'complaint', source: 'resend' }]);

    await db.query("update auth.users set email = 'new@example.test' where id = $1", [user]);
    assert.equal(await signed(bounced, address, 'complaint'), 'acknowledged');
    assert.equal((await receipts()).length, 2);

    const otherDelivery = await delivery(otherUser, 'event:family-membership:other', complaint, 'sent');
    await db.query("insert into public.notification_email_suppressions (email, reason, source) values ($1,'manual-review','operator')", [otherAddress]);
    assert.equal(await signed(complaint, otherAddress, 'complaint'), 'acknowledged');
    assert.equal((await receipts()).find((receipt) => receipt.delivery_id === otherDelivery).reason, 'complaint');
    assert.deepEqual(await suppressions(), [
      { email: otherAddress, reason: 'manual-review', source: 'operator' },
      { email: address, reason: 'complaint', source: 'resend' },
    ]);

    // A long-abandoned send stops requesting provider retries.
    const stale = await delivery(otherUser, 'event:family-membership:stale', null, 'sending');
    await db.exec('alter table public.notification_deliveries disable trigger notification_deliveries_updated_at');
    await db.query("update public.notification_deliveries set updated_at = now() - interval '3 minutes' where id = $1", [stale]);
    assert.equal(await signed(current, otherAddress, 'complaint'), 'acknowledged');
    assert.equal((await receipts()).length, 3);
  } finally {
    await db.close();
  }
});
