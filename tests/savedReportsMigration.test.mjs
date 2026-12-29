import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const alice = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const bob = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const newcomer = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
const verifiedSession = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4';

async function asUser(db, user, run, claims = { aal: 'aal1' }) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set request.jwt.claims = '${JSON.stringify(claims)}'; set role authenticated;`);
  try {
    return await run();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub; reset request.jwt.claims;');
  }
}

test('personal reports stay private and reviewed Family copies enforce scope, audience, MFA and withdrawal', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (
        id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      const source = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? source
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : source);
    }

    await db.exec(fictionalEnrollment);
    await db.query(`insert into auth.users (id, email, raw_user_meta_data)
      values ($1, 'alice@example.com', '{"timezone":"Pacific/Kiritimati"}'),
             ($2, 'bob@example.com', '{"timezone":"Etc/GMT+12"}'),
             ($3, 'newcomer@example.com', '{}')`, [alice, bob, newcomer]);
    const { rows: profileRows } = await db.query('select id, household_id from profiles');
    const households = Object.fromEntries(profileRows.map((row) => [row.id, row.household_id]));
    const family = households[alice];
    const settings = {
      period: { preset: 'thisMonth' }, grouping: 'account', currency: 'USD',
      filters: { accountIds: [], categoryIds: [], merchantIds: [], tagIds: [] },
    };
    const { rows: [template] } = await asUser(db, bob, () => db.query(
      `insert into saved_reports (owner_user_id, household_id, name, settings)
       values ($1, $2, 'My report', $3) returning id`,
      [bob, households[bob], settings],
    ));
    const { rows: [invitation] } = await asUser(db, alice, () => db.query(
      `select token from create_family_invitation('bob@example.com')`,
    ));
    await asUser(db, bob, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));
    const { rows: [shared] } = await asUser(db, alice, () => db.query(
      `insert into accounts (household_id, name, type, visibility)
       values ($1, 'Shared checking', 'depository', 'family') returning id`, [family],
    ));

    const config = { ...settings, filters: { ...settings.filters, accountIds: [shared.id] } };

    const { rows: [privateAccount] } = await asUser(db, alice, () => db.query(
      "insert into accounts (household_id, name, visibility) values ($1, 'Private account', 'private') returning id", [family],
    ));
    const { rows: [familyCategory] } = await db.query('select id from categories where household_id = $1 order by id limit 1', [family]);
    const { rows: [foreignCategory] } = await db.query('select id from categories where household_id = $1 order by id limit 1', [households[newcomer]]);
    const { rows: [familyTag] } = await db.query("insert into tags (household_id, name) values ($1, 'Family tag') returning id", [family]);
    const { rows: [foreignTag] } = await db.query("insert into tags (household_id, name) values ($1, 'Foreign tag') returning id", [households[newcomer]]);
    const recipients = async () => (await db.query('select * from list_family_report_recipients($1)', [family])).rows;
    const [reviewedBob] = await asUser(db, alice, recipients);
    const [reviewedAlice] = await asUser(db, bob, recipients);
    assert.equal(reviewedBob.email, 'bob@example.com');
    assert.equal(reviewedAlice.email, 'alice@example.com');
    await asUser(db, newcomer, async () => assert.deepEqual(await recipients(), []));
    const publish = (accountIds = [shared.id], categoryIds = [familyCategory.id], tagIds = [familyTag.id], name = 'Family copy',
      period = { preset: 'thisMonth', extra: 'never persists' }, audience = [reviewedBob]) => db.query(
      "select publish_family_report_view($1, $2, $3, 'account', 'USD', $4, $5, $6, $7::jsonb) as id",
      [family, name, JSON.stringify(period), accountIds, categoryIds, tagIds, JSON.stringify(audience)],
    );
    const list = async (id = null) => (await db.query('select * from list_family_report_views($1, $2)', [family, id])).rows;
    const withdraw = async (id) => (await db.query('select withdraw_family_report_view($1, $2) as removed', [family, id])).rows[0].removed;
    // A real invite can move a member from the previous calendar day.
    // The household determines both the publishing cutoff and budget month.
    const { rows: [dates] } = await db.query(`
      select (now() at time zone timezone)::date::text as today,
        ((now() at time zone timezone)::date + 1)::text as tomorrow
      from households where id = $1`, [family]);
    await asUser(db, bob, async () => {
      const publishFor = (day) => publish([shared.id], [], [], 'Household day',
        { preset: 'custom', start: day, end: day }, [reviewedAlice]);
      const { rows: [sameDay] } = await publishFor(dates.today);
      assert.equal(await withdraw(sameDay.id), true);
      await assert.rejects(publishFor(dates.tomorrow), /valid report dates/);
    });

    // Freeze the month check across New Year in this isolated test database.
    const { rows: [{ definition }] } = await db.query(
      "select pg_get_functiondef('public.budget_review_current_month(uuid)'::regprocedure) as definition",
    );
    const fixed = definition.replace('now() at time zone', "timestamptz '2027-01-01 00:30:00+00' at time zone");
    assert.notEqual(fixed, definition);
    await db.exec(fixed);
    for (const user of [alice, bob]) {
      const { rows } = await asUser(db, user, () => db.query('select budget_review_current_month($1)::text as month', [family]));
      assert.deepEqual(rows, [{ month: '2027-01-01' }]);
    }
    await asUser(db, newcomer, () => assert.rejects(
      db.query('select budget_review_current_month($1)', [family]), /household access/));
    await db.exec(definition);

    await asUser(db, alice, async () => {
      await assert.rejects(publish([]), /account or filter/);
      await assert.rejects(publish([privateAccount.id]), /account or filter/);
      await assert.rejects(publish([shared.id, shared.id]), /account or filter/);
      await assert.rejects(publish([shared.id], [foreignCategory.id]), /account or filter/);
      await assert.rejects(publish([shared.id], [], [foreignTag.id]), /account or filter/);
      await assert.rejects(publish([shared.id], [], [], 'Invalid dates', { preset: 'custom', start: '2025-11-02', end: '2025-11-01' }), /valid report dates/);
      await assert.rejects(publish([shared.id], [], [], 'No recipients', undefined, []), /distinct Family recipients/);
      await assert.rejects(publish([shared.id], [], [], 'Duplicates', undefined, [reviewedBob, reviewedBob]), /distinct Family recipients/);
      await assert.rejects(publish([shared.id], [], [], 'Cross household', undefined, [{ ...reviewedBob, user_id: newcomer }]), /chosen Family member changed/);
      await assert.rejects(db.query("select publish_family_report_view($1, 'Legacy audience', $2, 'account', 'USD', $3, '{}', '{}')",
        [family, JSON.stringify({ preset: 'thisMonth' }), [shared.id]]), /permission denied/);
    });
    await asUser(db, newcomer, () => assert.rejects(publish(), /Family is unavailable/));
    const { rows: [published] } = await asUser(db, alice, () => publish());
    const familyConfig = { ...config, filters: { ...config.filters, categoryIds: [familyCategory.id], tagIds: [familyTag.id] } };
    await asUser(db, newcomer, async () => assert.deepEqual(await list(published.id), []));
    await asUser(db, bob, async () => {
      assert.deepEqual(await list(published.id), [{ id: published.id, name: 'Family copy', mine: false, settings: familyConfig }]);
      assert.equal(await withdraw(published.id), false);
      await assert.rejects(db.query('select account_ids from family_report_views'), /permission denied/);
      await assert.rejects(db.query('delete from family_report_readers'), /permission denied/);
    });
    await db.query('delete from tags where id = $1', [foreignTag.id]);
    const { rows: [laterInvitation] } = await asUser(db, alice, () => db.query("select token from create_family_invitation('newcomer@example.com')"));
    await asUser(db, newcomer, () => db.query('select * from accept_family_invitation($1)', [laterInvitation.token]));
    await asUser(db, newcomer, async () => assert.deepEqual(await list(published.id), []));
    const { rows: [afterJoin] } = await asUser(db, alice, () => publish([shared.id], [], [], 'Already reviewed'));
    await asUser(db, bob, async () => assert.equal((await list(afterJoin.id)).length, 1));
    await asUser(db, newcomer, async () => assert.deepEqual(await list(afterJoin.id), []));
    const reviewedNewcomer = (await asUser(db, alice, recipients)).find(({ user_id }) => user_id === newcomer);
    const { rows: [bothSelected] } = await asUser(db, alice, () =>
      publish([shared.id], [], [], 'Both reviewed', undefined, [reviewedBob, reviewedNewcomer]));
    await asUser(db, bob, async () => assert.equal((await list(bothSelected.id)).length, 1));
    await asUser(db, newcomer, async () => assert.equal((await list(bothSelected.id)).length, 1));

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [bob]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [verifiedSession, bob]);
    await asUser(db, bob, async () => assert.deepEqual(await list(published.id), []));
    await asUser(db, bob, async () => assert.deepEqual(await recipients(), []));
    await asUser(db, bob, async () => assert.deepEqual((await list(published.id))[0].settings, familyConfig), { aal: 'aal2', session_id: verifiedSession });
    await db.query('delete from auth.mfa_factors where user_id = $1', [bob]);

    const { rows: [newAccount] } = await asUser(db, alice, () => db.query(
      "insert into accounts (household_id, name, visibility) values ($1, 'Another Family account', 'family') returning id", [family],
    ));
    await asUser(db, bob, async () => assert.deepEqual((await list(published.id))[0].settings.filters.accountIds, [shared.id]));
    const { rows: [membershipCopy] } = await asUser(db, bob, () => publish([newAccount.id], [], [], 'Bob’s copy', undefined, [reviewedAlice]));
    const [joined] = (await db.query('select created_at from household_members where household_id = $1 and user_id = $2', [family, bob])).rows;
    await db.query('delete from household_members where household_id = $1 and user_id = $2', [family, bob]);
    await db.query("insert into household_members (household_id, user_id, role, created_at) values ($1, $2, 'member', $3)",
      [family, bob, joined.created_at]);
    await asUser(db, alice, async () => assert.deepEqual(await list(membershipCopy.id), []));
    await asUser(db, bob, async () => assert.deepEqual(await list(published.id), []));
    await asUser(db, alice, async () => {
      const currentNewcomer = (await recipients()).find(({ user_id }) => user_id === newcomer);
      await assert.rejects(publish([newAccount.id], [], [], 'Stale recipient', undefined, [reviewedBob, currentNewcomer]), /chosen Family member changed/);
      assert.equal((await list()).some(({ name }) => name === 'Stale recipient'), false);
    });
    const rejoined = (await asUser(db, alice, recipients)).find(({ user_id }) => user_id === bob);
    assert.notEqual(rejoined.membership_token, reviewedBob.membership_token);

    const { rows: [withTag] } = await asUser(db, alice, () => publish([newAccount.id], [], [familyTag.id], 'Second copy', undefined, [rejoined]));
    await db.query('delete from tags where id = $1', [familyTag.id]);
    await asUser(db, bob, async () => assert.deepEqual(await list(withTag.id), []));
    await asUser(db, alice, async () => assert.deepEqual(await list(withTag.id), [{ id: withTag.id, name: 'Second copy', mine: true, settings: null }]));
    await asUser(db, alice, async () => assert.equal(await withdraw(withTag.id), true));
    const { rows: [visibilityCopy] } = await asUser(db, alice, () => publish([shared.id], [], [], 'Visibility copy', undefined, [rejoined]));
    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select id, household_id from saved_reports')).rows, [{ id: template.id, household_id: family }]);
      assert.equal((await db.query('select id from accounts where id = $1', [shared.id])).rows.length, 1);
      const { rows: [updated] } = await db.query(
        'update saved_reports set settings = $1 where id = $2 returning settings', [config, template.id],
      );
      assert.deepEqual(updated.settings, config);
      await assert.rejects(db.query(
        `insert into saved_reports (owner_user_id, household_id, name, settings)
         values ($1, $2, 'Impersonation', $3)`, [alice, family, settings],
      ), /row-level security/);
      await assert.rejects(db.query(
        `insert into saved_reports (owner_user_id, household_id, name, settings)
         values ($1, $2, ' MY REPORT ', $3)`, [bob, family, settings],
      ), /duplicate key/);
    });

    await asUser(db, alice, async () => {
      assert.deepEqual((await db.query('select id from saved_reports')).rows, []);
      assert.deepEqual((await db.query('delete from saved_reports where id = $1 returning id', [template.id])).rows, []);
      await db.query(`update accounts set visibility = 'private' where id = $1`, [shared.id]);
      assert.deepEqual(await list(visibilityCopy.id), [{ id: visibilityCopy.id, name: 'Visibility copy', mine: true, settings: null }]);
    });

    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select id from accounts where id = $1', [shared.id])).rows, []);
      assert.deepEqual(await list(visibilityCopy.id), []);
      const { rows: [saved] } = await db.query('select settings from saved_reports where id = $1', [template.id]);
      assert.deepEqual(saved.settings, config);
      await db.query('delete from saved_reports where id = $1', [template.id]);
      assert.deepEqual((await db.query('select id from saved_reports')).rows, []);
    });
    await asUser(db, alice, async () => assert.equal(await withdraw(visibilityCopy.id), true));
    const { rows: [deletedAccountCopy] } = await asUser(db, alice, () => publish([newAccount.id], [], [], 'Account deletion copy', undefined, [rejoined]));
    await db.query('delete from accounts where id = $1', [newAccount.id]);
    await asUser(db, bob, async () => assert.deepEqual(await list(deletedAccountCopy.id), []));
    await asUser(db, alice, async () => {
      assert.deepEqual(await list(deletedAccountCopy.id), [{ id: deletedAccountCopy.id, name: 'Account deletion copy', mine: true, settings: null }]);
      assert.equal(await withdraw(deletedAccountCopy.id), true);
    });
  } finally {
    await db.close();
  }
});
