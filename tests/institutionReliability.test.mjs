import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const query = readFileSync(new URL('../scripts/institution-reliability.sql', import.meta.url), 'utf8');

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create type public.plaid_item_status as enum ('good', 'login_required', 'pending_expiration', 'error', 'revoked');
    create table public.plaid_items (
      plaid_institution_id text,
      owner_user_id uuid not null,
      household_id uuid not null,
      plaid_environment text not null default 'production',
      disconnect_requested_at timestamptz,
      setup_pending boolean not null default false,
      last_synced_at timestamptz,
      consent_expires_at timestamptz,
      status public.plaid_item_status not null default 'good',
      error_code text,
      realtime_balance_error_code text,
      cached_balance_error_code text,
      error_message text not null default 'Private provider message',
      institution_name text not null default 'Private institution label'
    );
    alter table public.plaid_items enable row level security;
  `);
  return db;
}

async function snapshot(db) {
  const results = await db.exec(query);
  const rows = results.flatMap(({ rows }) => rows);
  assert.equal(rows.length, 1);
  return JSON.parse(rows[0].institution_reliability);
}

test('operator report bands saved production health, reconnect eligibility, freshness and metadata coverage', async (t) => {
  const db = await fixture(t);
  await db.exec(`
    insert into public.plaid_items (
      plaid_institution_id, owner_user_id, household_id, status, error_code,
      consent_expires_at, setup_pending, last_synced_at
    )
    select 'ins_101', md5('owner-' || n)::uuid, md5('household-' || n)::uuid,
      (case when n <= 10 then 'error' when n <= 20 then 'login_required' else 'good' end)::public.plaid_item_status,
      case when n <= 5 then 'ITEM_NOT_SUPPORTED' when n <= 10 then 'INSTITUTION_NO_LONGER_SUPPORTED'
        when n <= 20 then 'ITEM_LOGIN_REQUIRED' end,
      case when n between 21 and 30 then now() + interval '7 days' end,
      n between 11 and 20,
      case when n <= 10 then now() - interval '120 hours' when n <= 15 then now() + interval '1 hour'
        when n > 20 then now() - interval '1 hour' end
    from generate_series(1, 40) n;

    -- Many retries or accounts belonging to one owner must contribute only once.
    insert into public.plaid_items (
      plaid_institution_id, owner_user_id, household_id, status, error_code, last_synced_at
    )
    select 'ins_101', md5('owner-1')::uuid, md5('household-1')::uuid, 'error', 'ITEM_NOT_SUPPORTED', now() - interval '8 days'
    from generate_series(1, 60);

    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id)
    select case when n % 2 = 0 then 'reader@example.com' end, md5('owner-' || n)::uuid, md5('household-' || n)::uuid
    from generate_series(41, 53) n;

    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id, plaid_environment, disconnect_requested_at, status)
    select 'ins_101', md5('owner-' || n)::uuid, md5('household-' || n)::uuid,
      case when n % 2 = 0 then 'sandbox' else 'production' end, case when n % 2 = 1 then now() end, 'revoked'
    from generate_series(54, 120) n;
  `);

  const report = await snapshot(db);
  assert.match(report.snapshot_utc, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(report.coverage, 'institution cohorts available');
  assert.equal(report.owners_with_an_unmapped_item, '0-24%');
  assert.deepEqual(report.institutions, [{
    plaid_institution_id: 'ins_101',
    connected_owner_cohort: '20-49',
    prevalence: {
      recorded_failure: '50-74%', unsupported: '25-49%', revoked_or_expired: null,
      sign_in_required: '25-49%', other_item_error: null, consent_expiring: '25-49%',
      reconnect_suggested: '50-74%', setup_pending: '25-49%', no_observed_transaction_sync: '25-49%',
      stale_transaction_sync: '25-49%', recent_transaction_sync: '50-74%',
    },
  }]);
  assert.doesNotMatch(JSON.stringify(report), /reader@example\.com|Private |ITEM_NOT_SUPPORTED|INSTITUTION_NO_LONGER_SUPPORTED|ITEM_LOGIN_REQUIRED/);
});

test('Production coverage in the operator report reflects cached denials even after fresh transactions', async (t) => {
  const db = await fixture(t);
  await db.exec(`
    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id,
      realtime_balance_error_code, cached_balance_error_code, last_synced_at)
    select 'ins_312', md5('owner-' || n)::uuid, md5('home-' || n)::uuid,
      case when n <= 12 then 'ITEM_NOT_SUPPORTED' end,
      case when n > 12 then 'INSTITUTION_NO_LONGER_SUPPORTED' end, now()
    from generate_series(1, 24) n;
  `);
  const report = await snapshot(db);
  assert.equal(report.institutions[0].prevalence.unsupported, '50-74%');
  assert.equal(report.institutions[0].prevalence.recorded_failure, '50-74%');
  assert.doesNotMatch(JSON.stringify(report), /ITEM_NOT_SUPPORTED|INSTITUTION_NO_LONGER_SUPPORTED/);
});

test('expired consent keeps its renewal prompt and pending setup denials count as unsupported', async (t) => {
  const db = await fixture(t);
  await db.exec(`
    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id, status, setup_pending, error_code,
      cached_balance_error_code, consent_expires_at)
    select 'ins_413', md5('owner-' || n)::uuid, md5('home-' || n)::uuid,
      (case when n <= 12 then 'error' else 'good' end)::public.plaid_item_status, n <= 12,
      case when n <= 12 then 'SETUP_ACCOUNTS_UNSUPPORTED' end,
      case when n > 12 then 'ITEM_NOT_SUPPORTED' end,
      case when n > 12 then now() - interval '2 hours' end
    from generate_series(1, 24) n;
  `);
  const metrics = (await snapshot(db)).institutions[0].prevalence;
  for (const field of ['unsupported', 'revoked_or_expired', 'reconnect_suggested', 'setup_pending']) {
    assert.equal(metrics[field], '50-74%', field);
  }
});

test('account setup waits for refresh unless consent needs renewal', async (t) => {
  const db = await fixture(t);
  await db.exec(`
    insert into public.plaid_items (
      plaid_institution_id, owner_user_id, household_id, status, setup_pending, error_code, consent_expires_at
    )
    select scenario.institution, md5('owner-' || n)::uuid, md5('home-' || n)::uuid,
      (case when n <= 12 then scenario.status else 'good' end)::public.plaid_item_status, n <= 12,
      case when n <= 12 then scenario.error_code end,
      case when n <= 12 then now() + scenario.consent_remaining::interval end
    from (values
      ('ins_501', 'error', 'INITIAL_SETUP_PENDING', null),
      ('ins_502', 'error', 'INITIAL_SETUP_PENDING', '337 hours'),
      ('ins_503', 'error', 'INITIAL_SETUP_PENDING', '336 hours'),
      ('ins_504', 'error', 'INITIAL_SETUP_PENDING', '-1 hour'),
      ('ins_505', 'error', 'SETUP_ACCOUNTS_UNSUPPORTED', '-1 hour'),
      ('ins_506', 'login_required', 'ITEM_LOGIN_REQUIRED', null),
      ('ins_507', 'revoked', 'USER_PERMISSION_REVOKED', null),
      ('ins_508', 'revoked', 'INITIAL_SETUP_PENDING', null)
    ) as scenario(institution, status, error_code, consent_remaining)
    cross join generate_series(1, 24) n;
  `);

  const report = await snapshot(db);
  const metrics = new Map(report.institutions.map(({ plaid_institution_id, prevalence }) => [plaid_institution_id, prevalence]));
  for (const [institution, reconnect, issue] of [
    ['ins_501', false, null],
    ['ins_502', false, null],
    ['ins_503', true, 'consent_expiring'],
    ['ins_504', true, 'revoked_or_expired'],
    ['ins_505', false, 'unsupported'],
    ['ins_506', true, 'sign_in_required'],
    ['ins_507', true, 'revoked_or_expired'],
    ['ins_508', true, 'revoked_or_expired'],
  ]) {
    const prevalence = metrics.get(institution);
    assert.equal(prevalence.setup_pending, '50-74%', institution);
    assert.equal(prevalence.reconnect_suggested, reconnect ? '50-74%' : null, institution);
    assert.equal(prevalence.recorded_failure, issue && issue !== 'consent_expiring' ? '50-74%' : null, institution);
    for (const metric of ['consent_expiring', 'revoked_or_expired', 'sign_in_required', 'unsupported', 'other_item_error']) {
      assert.equal(prevalence[metric], metric === issue ? '50-74%' : null, institution + ' ' + metric);
    }
  }
});

test('operator report suppresses small cohorts and small cells on either side of a measure', async (t) => {
  const db = await fixture(t);
  const empty = await snapshot(db);
  assert.deepEqual(empty.institutions, []);
  assert.equal(empty.owners_with_an_unmapped_item, null);
  assert.match(empty.coverage, /no institution cohort/);

  await db.exec(`
    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id)
    select institution, md5('owner-' || owner)::uuid, md5('household-' || household)::uuid
    from (
      select 'ins_201', n, n from generate_series(1, 19) n
      union all select 'ins_202', n, 1 from generate_series(1, 25) n
      union all select 'ins_203', 1, n from generate_series(1, 25) n
    ) as cohorts(institution, owner, household);
  `);
  assert.deepEqual(await snapshot(db), empty);

  await db.exec(`
    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id, status, error_code, consent_expires_at)
    select 'ins_204', md5('owner-' || n)::uuid, md5('household-' || n)::uuid,
      (case when n <= 9 or n between 23 and 32 then 'error' when n <= 11 then 'revoked' else 'good' end)::public.plaid_item_status,
      case when n <= 9 then 'ITEM_NOT_SUPPORTED' when n between 23 and 32 then 'PRIVATE-UNRECOGNIZED-PROVIDER-CODE' end,
      case when n between 12 and 22 then now() - interval '1 day' end
    from generate_series(1, 42) n;

    insert into public.plaid_items (plaid_institution_id, owner_user_id, household_id, status, error_code)
    select 'ins_205', md5('owner-' || n)::uuid, md5('household-' || case when n <= 12 then 1 else n end)::uuid,
      (case when n <= 12 then 'error' else 'good' end)::public.plaid_item_status,
      case when n <= 12 then 'ITEM_NOT_SUPPORTED' end
    from generate_series(1, 35) n;
  `);
  const report = await snapshot(db);
  assert.deepEqual(report.institutions.map(({ plaid_institution_id }) => plaid_institution_id), ['ins_204', 'ins_205']);
  const [sparseFailure, concentratedHousehold] = report.institutions.map(({ prevalence }) => prevalence);
  assert.equal(sparseFailure.recorded_failure, '75-100%');
  assert.equal(sparseFailure.unsupported, null); // Nine owners.
  assert.equal(sparseFailure.revoked_or_expired, '25-49%');
  assert.equal(sparseFailure.other_item_error, '0-24%');
  assert.equal(sparseFailure.reconnect_suggested, '50-74%');
  assert.equal(sparseFailure.no_observed_transaction_sync, null); // No unaffected owners.
  assert.equal(concentratedHousehold.recorded_failure, null); // Twelve owners in one affected household.
  assert.equal(concentratedHousehold.unsupported, null);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE-UNRECOGNIZED/);
});

test('operator report fails closed with a role subject to Item row filtering', async (t) => {
  const db = await fixture(t);
  await db.exec(`
    create role scoped_reader;
    grant select on public.plaid_items to scoped_reader;
    create policy scoped_items on public.plaid_items for select to scoped_reader using (false);
    set role scoped_reader;
  `);
  await assert.rejects(snapshot(db), /query would be affected by row-level security policy/);
  await db.exec('rollback; reset role;');
});
