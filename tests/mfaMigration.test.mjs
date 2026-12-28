import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const user = '66000000-0000-4000-8000-000000000001';
const otherUser = '66000000-0000-4000-8000-000000000002';
const session = '66000000-0000-4000-8000-000000000003';

async function asSession(db, claims, callback) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: user, ...claims })]);
  await db.exec('set role authenticated');
  try {
    await callback();
  } finally {
    await db.exec('reset role; reset request.jwt.claims');
  }
}

test('verified factors enforce MFA across direct RLS, the PostgREST RPC hook, and the Edge database gate', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role authenticator;
      create role service_role;
      create schema auth;
      grant usage on schema auth to authenticated;
      create table auth.users (
        id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      let sql = await readFile(new URL(file, migrations), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql
          .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    const { rows: [hook] } = await db.query(`
      select array_to_string(configuration.setconfig, ',') as setting
      from pg_db_role_setting configuration join pg_roles role on role.oid = configuration.setrole
      where role.rolname = 'authenticator'
    `);
    assert.match(hook.setting, /pgrst\.db_pre_request=public\.enforce_financial_mfa/);
    const ungatedTables = await db.query(`
      select relation.relname from pg_class relation
      join pg_namespace namespace on namespace.oid = relation.relnamespace
      where namespace.nspname = 'public' and relation.relrowsecurity and relation.relkind in ('r', 'p')
        and not exists (
          select 1 from pg_policy policy
          where policy.polrelid = relation.oid and policy.polname = 'financial_mfa_gate' and not policy.polpermissive
        )
    `);
    assert.deepEqual(ungatedTables.rows, []);

    // The restrictive policy should never grant data access on its own.
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const resource of ['ecb_reference_rate_sets', 'ledger_bulk_undos', 'manual_transaction_removal_undos',
        'family_exit_receipts', 'subscription_rate_review_requests', 'subscription_rate_reviews']) {
        const { rows: [privileges] } = await db.query(
          "select has_table_privilege($1::name, $2::text, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') as direct",
          [role, 'public.' + resource],
        );
        assert.equal(privileges.direct, false, role + ' direct access to ' + resource);
      }
    }
    for (const role of ['anon', 'authenticated']) {
      const { rows: [privileges] } = await db.query(`select
        has_column_privilege($1, 'public.manual_transaction_requests', 'pending_move_review', 'SELECT, INSERT, UPDATE') as review,
        has_column_privilege($1, 'public.manual_transaction_requests', 'pending_move_expires_at', 'SELECT, INSERT, UPDATE') as expiry`, [role]);
      assert.deepEqual(privileges, { review: false, expiry: false });
    }

    await db.exec(fictionalEnrollment);
    await db.query("insert into auth.users (id, email) values ($1, 'mfa@example.test'), ($2, 'other@example.test')", [user, otherUser]);
    await db.query("insert into auth.mfa_factors values ($1, 'unverified')", [user]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [session, user]);

    async function expectWorkspace(allowed) {
      const { rows } = await db.query('select id from profiles');
      assert.equal(rows.length, allowed ? 1 : 0);
      if (allowed) {
        await db.query('select enforce_financial_mfa()');
        assert.equal((await db.query('select * from get_family_members()')).rows.length, 1);
      } else {
        // This is the same function PostgREST invokes before a definer RPC.
        await assert.rejects(db.query('select enforce_financial_mfa()'), /Verify your authenticator/);
      }
    }

    await asSession(db, { aal: 'aal1' }, () => expectWorkspace(true));
    await db.query("update auth.mfa_factors set status = 'verified' where user_id = $1", [user]);

    await asSession(db, { aal: 'aal1' }, async () => {
      await expectWorkspace(false);
      await assert.rejects(db.query('insert into tags (household_id, name) values ($1, $2)', [user, 'Fixture']), /row-level security/);
      await assert.rejects(
        db.query('select financial_mfa_authorized_for_session($1, $2, $3)', [user, session, 'aal2']),
        /permission denied/,
      );
    });
    await asSession(db, { aal: 'aal2' }, () => expectWorkspace(false));
    await asSession(db, { aal: 'aal2', session_id: session }, () => expectWorkspace(true));

    await db.exec('set role service_role');
    try {
      await db.query('select enforce_financial_mfa()');
      const verdict = (uid, sid, aal) => db.query(
        'select financial_mfa_authorized_for_session($1, $2, $3) as allowed', [uid, sid, aal],
      );
      assert.equal((await verdict(user, session, 'aal2')).rows[0].allowed, true);
      assert.equal((await verdict(user, session, 'aal1')).rows[0].allowed, false);
      assert.equal((await verdict(otherUser, null, 'aal1')).rows[0].allowed, true);
    } finally {
      await db.exec('reset role');
    }

    await db.query("update auth.sessions set aal = 'aal1' where id = $1", [session]);
    await asSession(db, { aal: 'aal2', session_id: session }, () => expectWorkspace(false));
  } finally {
    await db.close();
  }
});
