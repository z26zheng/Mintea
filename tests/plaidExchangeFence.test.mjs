import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const source = (name) => readFile(new URL(name, migrations), 'utf8');
const base = await source('20261221003300_resumable_plaid_setup.sql');
const migration = await source('20261225081000_fence_plaid_exchange_cleanup.sql');
const pilotBudget = await source('20261227080000_limit_live_plaid_connections.sql');
const pilotAdmission = await source('20261227120000_require_plaid_link_headroom.sql');
// The full-history lifecycle tests cover the preview functions and their own
// schema dependencies. This small fixture applies the escrow and removal DDL.
const fencing = migration.replace(/-- Deletion and Family previews[\s\S]*?(?=create function mintea_plaid_escrow\.bump_review_id)/, '');
const id = (n) => `5cac1000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, member, household, anotherHome, login, anotherLogin, unrelatedLogin, disconnectItem, deletingItem, cascadeItem, disconnectAttempt] =
  Array.from({ length: 11 }, (_, index) => id(index + 1));
const scope = [owner, household, 'sandbox', login, 'aal2'];
const rows = async (db, sql, values) => (await db.query(sql, values)).rows;
const start = (db, fingerprint, [reader, home, environment, session, aal] = scope) => rows(db,
  'select * from begin_plaid_exchange($1,$2,$3,$4,$5,$6)', [reader, home, fingerprint, environment, session, aal]);
const status = (db, as = scope) => rows(db, 'select read_plaid_exchange_status($1,$2,$3,$4,$5) as outcome', as);
const stage = (db, fingerprint, claim, item, token) => rows(db,
  'select stage_plaid_exchange($1,$2,$3,$4,$5) as staged', [owner, fingerprint, claim, item, token]);
const attach = (db, fingerprint, claim, as = scope) => rows(db,
  'select * from attach_plaid_exchange($1,$2,$3,$4,$5,$6,$7,null)', [...as, fingerprint, claim]);
const operatorReview = (db, reader = owner) => rows(db, 'select * from mintea_plaid_escrow.review_exchange($1)', [reader]);
const reserve = (db, review, item, environment = 'sandbox') => rows(db,
  'select * from mintea_plaid_escrow.claim_reviewed_cleanup($1,$2,$3,$4)', [review, environment, item, 'fixture-removal-review']);
const resolve = (db, review, outcome, item = null, environment = 'sandbox') => rows(db,
  'select mintea_plaid_escrow.resolve_reviewed_exchange($1,$2,$3,$4,$5) as settled',
  [review, outcome, environment, item, 'fixture-resolution']);
const finish = (db, claim, item, environment = 'sandbox') => rows(db,
  'select mintea_plaid_escrow.finish_reviewed_cleanup($1,$2,$3,$4) as settled', [claim, environment, item, 'provider-confirmation']);
const receipt = (db, fingerprint) => rows(db, `select provider_access_token, local_item_id, closed_at is not null as closed,
  reconciliation_required, cleanup_reserved_at is not null as reserved, cleanup_claim_id, terminal_reason
  from plaid_exchange_requests where token_fingerprint = $1`, [fingerprint]);
const hasOpen = (db, reader, home, all = false) => rows(db,
  'select mintea_plaid_escrow.has_open_exchange($1,$2,$3) as open', [reader, home, all]);
const expire = (db, fingerprint) => rows(db,
  "update plaid_exchange_requests set lease_expires_at = now() - interval '2 days' where token_fingerprint = $1", [fingerprint]);
const review = [{ phase: 'review', saved_item_id: null }];

async function scenario(run, beforeFencing) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key);
      create table auth.sessions(id uuid primary key, user_id uuid, aal text, not_after timestamptz);
      create table auth.mfa_factors(user_id uuid, status text);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create table public.households(id uuid primary key, plaid_environment text);
      create table public.profiles(id uuid primary key, household_id uuid not null);
      create table public.household_members(user_id uuid, household_id uuid, role text not null default 'member',
        membership_token uuid not null default gen_random_uuid(), primary key(user_id, household_id));
      create table public.account_deletion_requests(user_id uuid, household_id uuid, outcome text, database_completed_at timestamptz,
        disconnected_item_ids uuid[] not null default '{}');
      create table public.plaid_items (
        id uuid primary key default gen_random_uuid(), household_id uuid not null references public.households(id) on delete cascade,
        owner_user_id uuid not null references auth.users(id) on delete cascade,
        plaid_item_id text not null unique, plaid_phone_number text, plaid_environment text not null,
        status text not null, error_code text, disconnect_requested_at timestamptz
      );
      create table public.plaid_item_secrets(item_id uuid primary key, access_token text not null);
      create function public.account_deletion_scope(p_user_id uuid) returns table(item_ids uuid[])
        language sql as $$ select coalesce(array_agg(id), '{}') from public.plaid_items where owner_user_id = p_user_id $$;
      create function public.record_account_deletion_disconnect(uuid,uuid) returns void language sql as $$ select $$;
      revoke all on function public.record_account_deletion_disconnect(uuid,uuid) from public;
      grant execute on function public.record_account_deletion_disconnect(uuid,uuid) to service_role;
      create schema mintea_deploy;
      create table mintea_deploy.backend(singleton boolean primary key, contract text, revision text);
      insert into mintea_deploy.backend values (true,'20261225080000',null);
    `);
    await db.exec(await source('20261221002900_financial_mfa_gate.sql'));
    await db.exec(base.split('create function public.finish_plaid_setup(')[0]);
    const disconnect = await source('20261221003000_atomic_plaid_balances_and_disconnect.sql');
    await db.exec('create table public.plaid_disconnect_receipts (' + disconnect.split('create table public.plaid_disconnect_receipts (')[1]
      .split('create function public.begin_plaid_disconnect(')[0]);
    await db.exec(`create function public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid) returns boolean language sql as $$ select false $$;
      revoke all on function public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid) from public;
      grant execute on function public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid) to service_role;`);
    await rows(db, 'insert into auth.users values ($1),($2)', [owner, member]);
    await rows(db, "insert into auth.sessions values ($1,$4,'aal2',null),($2,$4,'aal2',null),($3,$5,'aal1',null)",
      [login, anotherLogin, unrelatedLogin, owner, member]);
    await rows(db, "insert into auth.mfa_factors values ($1,'verified')", [owner]);
    await rows(db, "insert into households values ($1,'sandbox'),($2,'production')", [household, anotherHome]);
    await rows(db, 'insert into profiles values ($1,$3),($2,$3)', [owner, member, household]);
    await rows(db, 'insert into household_members values ($1,$3),($2,$3)', [owner, member, household]);
    const legacy = { fingerprint: 'f'.repeat(64), item: 'legacy-item', token: 'legacy-access' };
    await rows(db, `insert into plaid_exchange_requests (owner_user_id, token_fingerprint, household_id, environment,
      attempt_id, lease_expires_at, provider_item_id, provider_access_token)
      values ($1,$2,$3,'sandbox',gen_random_uuid(),now() - interval '1 day',$4,$5)`,
    [member, legacy.fingerprint, household, legacy.item, legacy.token]);
    const historical = id(99);
    await rows(db, `insert into plaid_exchange_requests (owner_user_id, token_fingerprint, household_id, environment,
      attempt_id, lease_expires_at, provider_item_id, local_item_id)
      values ($1,$2,$3,'sandbox',gen_random_uuid(),now() - interval '1 day','historical-removed',$4)`,
    [member, '9'.repeat(64), household, historical]);
    await rows(db, `insert into plaid_disconnect_receipts (item_id,household_id,owner_user_id,mode,provider_removed_at,completed_at)
      values ($1,$2,$3,'keep',now(),now())`, [historical, household, member]);
    await beforeFencing?.(db);
    await db.exec(fencing);
    await run(db, legacy);
  } finally {
    await db.close();
  }
}

const insertItem = (db, itemId, providerItem, reader = owner, home = household) => rows(db, `insert into plaid_items
  (id, household_id, owner_user_id, plaid_environment, plaid_item_id, status) values ($1,$2,$3,'sandbox',$4,'good')`,
[itemId, home, reader, providerItem]);
const tombstone = (db, providerItem) => rows(db, `select provider_confirmed from mintea_plaid_escrow.removed_items
  where item_digest = sha256(convert_to($1,'UTF8'))`, [providerItem]);

test('an ambiguous legacy closure stays held after its lease expires until an operator resolves it', () => {
  const [unknown, removed, attached] = ['1', '2', '3'].map(digit => digit.repeat(64));
  const oldClose = '2026-01-01T00:00:00.000Z';
  return scenario(async (db) => {
    const [held] = await operatorReview(db);
    assert.equal(held.state, 'held');
    assert.equal(held.provider_item_known, false);
    assert.equal((await operatorReview(db)).length, 1);
    assert.equal((await receipt(db, removed))[0].closed, true);
    assert.ok((await receipt(db, attached))[0].local_item_id);
    assert.deepEqual(await status(db), [{ outcome: 'uncertain' }]);
    assert.deepEqual(await hasOpen(db, owner, household), [{ open: true }]);
    assert.deepEqual(await start(db, unknown), [{ phase: 'review', claim_id: null }]);
    await assert.rejects(rows(db, "insert into account_deletion_requests values ($1,$2,'left-household',null)", [owner, household]), /still being set up/);
    await assert.rejects(rows(db, 'delete from auth.users where id = $1', [owner]), /still requires review/);
    assert.deepEqual(await resolve(db, held.review_id, 'operator_no_grant'), [{ settled: true }]);
    const [settled] = await rows(db, 'select closed_at, legacy_closed_at, terminal_reason from plaid_exchange_requests where token_fingerprint = $1', [unknown]);
    assert.equal(settled.legacy_closed_at.toISOString(), oldClose);
    assert.ok(settled.closed_at > settled.legacy_closed_at);
    assert.equal(settled.terminal_reason, 'operator_no_grant');
    assert.deepEqual(await status(db), [{ outcome: 'none' }]);
    assert.deepEqual(await hasOpen(db, owner, household), [{ open: false }]);
    await rows(db, "insert into account_deletion_requests values ($1,$2,'left-household',null)", [owner, household]);
    await rows(db, 'delete from auth.users where id = $1', [owner]);
  }, async (db) => {
    const beginLegacy = async (fingerprint) => {
      const [issued] = await rows(db, "select * from begin_plaid_exchange($1,$2,$3,'sandbox')", [owner, household, fingerprint]);
      assert.equal(issued.phase, 'exchange');
      return issued.claim_id;
    };
    const unknownClaim = await beginLegacy(unknown);
    await rows(db, 'select close_plaid_exchange($1,$2,$3,false)', [owner, unknown, unknownClaim]);
    await rows(db, 'update plaid_exchange_requests set closed_at = $2 where token_fingerprint = $1 and closed_at is not null',
      [unknown, oldClose]);
    await expire(db, unknown);

    const removedClaim = await beginLegacy(removed);
    assert.deepEqual(await stage(db, removed, removedClaim, 'legacy-removed-item', 'legacy-removed-token'), [{ staged: true }]);
    await rows(db, 'select close_plaid_exchange($1,$2,$3,true)', [owner, removed, removedClaim]);
    // Only a separate provider acknowledgement proves the reason for this closure.
    await insertItem(db, disconnectItem, 'legacy-removed-item');
    await rows(db, `insert into plaid_disconnect_receipts (item_id, household_id, owner_user_id, mode, provider_removed_at)
      values ($1,$2,$3,'keep',now())`, [disconnectItem, household, owner]);

    const attachedClaim = await beginLegacy(attached);
    assert.deepEqual(await stage(db, attached, attachedClaim, 'legacy-attached-item', 'legacy-attached-token'), [{ staged: true }]);
    const [saved] = await rows(db, 'select * from attach_plaid_exchange($1,$2,$3,$4,null)', [owner, household, attached, attachedClaim]);
    assert.equal(saved.phase, 'saved');
  });
});

test('a legacy attachment conflict keeps its Item evidence and holds deletion until confirmed removal', () => {
  const fingerprint = '4'.repeat(64);
  const providerItem = 'legacy-attachment-conflict';
  const stamp = '2026-01-01T00:00:00.000Z';
  return scenario(async (db) => {
    const [held] = await operatorReview(db);
    assert.equal(held?.state, 'held');
    assert.equal(held.provider_item_known, true);
    assert.equal(held.item_protected, true);
    const [history] = await rows(db, `select closed_at, legacy_closed_at, provider_access_token, provider_item_id
      from plaid_exchange_requests where token_fingerprint = $1`, [fingerprint]);
    assert.equal(history.closed_at, null);
    assert.equal(history.legacy_closed_at.toISOString(), stamp);
    assert.equal(history.provider_access_token, null);
    assert.equal(history.provider_item_id, providerItem);
    assert.deepEqual(await status(db), [{ outcome: 'pending' }]);
    assert.deepEqual(await hasOpen(db, owner, household), [{ open: true }]);
    await assert.rejects(rows(db, 'delete from auth.users where id = $1', [owner]), /still requires review/);
    assert.deepEqual(await reserve(db, held.review_id, providerItem), []);
    assert.deepEqual(await resolve(db, held.review_id, 'operator_no_grant'), [{ settled: false }]);
    assert.deepEqual(await resolve(db, held.review_id, 'existing_item', providerItem), [{ settled: false }]);
    assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', providerItem), [{ settled: false }]);
    assert.deepEqual(await tombstone(db, providerItem), []);
    await rows(db, "insert into plaid_disconnect_receipts (item_id,household_id,owner_user_id,mode,attempt_id) values ($1,$2,$3,'keep',$4)",
      [disconnectItem, household, member, disconnectAttempt]);
    assert.deepEqual(await rows(db, 'select record_plaid_disconnect_provider($1,$2,$3,$4) as recorded',
      [disconnectItem, household, member, disconnectAttempt]), [{ recorded: true }]);
    const [confirmed] = await operatorReview(db);
    assert.equal(confirmed.state, 'provider_removed');
    assert.deepEqual(await resolve(db, confirmed.review_id, 'provider_removed', providerItem), [{ settled: true }]);
    assert.deepEqual(await hasOpen(db, owner, household), [{ open: false }]);
    await rows(db, 'delete from auth.users where id = $1', [owner]);
  }, async (db) => {
    await insertItem(db, disconnectItem, providerItem, member);
    const [issued] = await rows(db, "select * from begin_plaid_exchange($1,$2,$3,'sandbox')", [owner, household, fingerprint]);
    assert.deepEqual(await stage(db, fingerprint, issued.claim_id, providerItem, 'legacy-conflict-access'), [{ staged: true }]);
    const [conflict] = await rows(db, 'select * from attach_plaid_exchange($1,$2,$3,$4,null)', [owner, household, fingerprint, issued.claim_id]);
    assert.equal(conflict.phase, 'conflict');
    await rows(db, 'update plaid_exchange_requests set closed_at = $2 where token_fingerprint = $1 and closed_at is not null',
      [fingerprint, stamp]);
    await expire(db, fingerprint);
  });
});

test('explicit cleanup claims fence attach, rotate after timeout, and protect late responses after account deletion', () => scenario(async (db, legacy) => {
  const [held] = await operatorReview(db, member);
  assert.deepEqual(Object.keys(held).sort(), ['environment','item_protected','lease_expires_at','provider_item_known','review_id','state']);
  assert.equal(held.state, 'held');
  assert.equal(held.provider_item_known, true);
  assert.deepEqual(await reserve(db, held.review_id, 'unrelated-item'), []);
  assert.deepEqual(await reserve(db, held.review_id, legacy.item, 'production'), []);
  const [first] = await reserve(db, held.review_id, legacy.item);
  assert.equal(first.access_token, legacy.token);
  assert.deepEqual(await reserve(db, held.review_id, legacy.item), []);
  await assert.rejects(insertItem(db, disconnectItem, legacy.item), /requires reconciliation/);
  assert.deepEqual(await tombstone(db, legacy.item), []);

  await rows(db, "update plaid_exchange_requests set cleanup_lease_expires_at = now() - interval '1 second' where token_fingerprint = $1", [legacy.fingerprint]);
  const [pending] = await operatorReview(db, member);
  assert.equal(pending.state, 'cleanup_reserved');
  const [second] = await reserve(db, pending.review_id, legacy.item);
  assert.notEqual(first.claim_id, second.claim_id);
  assert.equal(second.access_token, legacy.token);
  assert.deepEqual(await finish(db, first.claim_id, legacy.item), [{ settled: false }]);
  assert.deepEqual(await finish(db, second.claim_id, 'unrelated-item'), [{ settled: false }]);
  assert.equal((await receipt(db, legacy.fingerprint))[0].provider_access_token, legacy.token);
  assert.deepEqual(await finish(db, second.claim_id, legacy.item), [{ settled: true }]);
  assert.equal((await receipt(db, legacy.fingerprint))[0].terminal_reason, 'provider_removed');
  assert.deepEqual(await tombstone(db, legacy.item), [{ provider_confirmed: true }]);
  await rows(db, 'delete from auth.users where id = $1', [member]);
  assert.deepEqual(await receipt(db, legacy.fingerprint), []);
  await assert.rejects(insertItem(db, deletingItem, legacy.item), /requires reconciliation/);
}));

test('eligible staged or already attached Items never authorize operator cleanup', () => scenario(async (db) => {
  const fingerprint = 'b'.repeat(64);
  const [issued] = await start(db, fingerprint);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, 'attached-item', 'attached-token'), [{ staged: true }]);
  await expire(db, fingerprint);
  await rows(db, "update plaid_exchange_requests set staged_at = now() - interval '25 hours' where token_fingerprint = $1", [fingerprint]);
  const [eligible] = await operatorReview(db);
  assert.equal(eligible.state, 'staged');
  await rows(db, "update auth.sessions set aal = 'aal1' where id = $1", [login]);
  assert.deepEqual(await reserve(db, eligible.review_id, 'attached-item'), []);
  await rows(db, "update auth.sessions set aal = 'aal2' where id = $1", [login]);
  assert.deepEqual(await reserve(db, eligible.review_id, 'attached-item'), []);
  const attached = await attach(db, fingerprint, issued.claim_id);
  assert.equal(attached[0].phase, 'saved');
  assert.ok(attached[0].saved_item_id);
  assert.deepEqual(await start(db, fingerprint), [{ phase: 'resume', claim_id: issued.claim_id }]);
  assert.deepEqual(await attach(db, fingerprint, issued.claim_id), attached);
  assert.deepEqual(await reserve(db, eligible.review_id, 'attached-item'), []);

  const competing = 'c'.repeat(64);
  const [later] = await start(db, competing);
  await rows(db, 'update plaid_items set disconnect_requested_at = now() where id = $1', [attached[0].saved_item_id]);
  assert.deepEqual(await stage(db, competing, later.claim_id, 'attached-item', 'possibly-rotated-token'), [{ staged: true }]);
  await rows(db, 'update plaid_exchange_requests set reconciliation_required = true where token_fingerprint = $1', [competing]);
  await expire(db, competing);
  const [held] = await operatorReview(db);
  assert.equal(held.item_protected, true);
  assert.deepEqual(await reserve(db, held.review_id, 'attached-item'), []);
  assert.deepEqual(await resolve(db, held.review_id, 'existing_item', 'attached-item'), [{ settled: false }]);
  assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', 'attached-item'), [{ settled: false }]);
  assert.equal((await receipt(db, competing))[0].provider_access_token, 'possibly-rotated-token');
  assert.deepEqual(await attach(db, competing, later.claim_id), review);
  assert.deepEqual(await attach(db, fingerprint, issued.claim_id), review);
}));

test('operator cleanup can reserve staged grants after they lose their original scope', async (t) => {
  const scopeChanges = {
    'deleted session': db => rows(db, 'delete from auth.sessions where id = $1', [login]),
    'expired session': db => rows(db, "update auth.sessions set not_after = now() - interval '1 minute' where id = $1", [login]),
    'replaced membership': async (db) => {
      await rows(db, 'delete from household_members where user_id = $1 and household_id = $2', [owner, household]);
      await rows(db, "insert into household_members (user_id, household_id, role) values ($1,$2,'member')", [owner, household]);
    },
    'viewer downgrade': db => rows(db, "update household_members set role = 'viewer' where user_id = $1 and household_id = $2",
      [owner, household]),
  };
  for (const [name, loseScope] of Object.entries(scopeChanges)) {
    await t.test(name, () => scenario(async (db) => {
      const fingerprint = 'b'.repeat(64);
      const providerItem = 'scope-lost-item';
      const claim = await stageForRecovery(db, fingerprint, providerItem);
      await expire(db, fingerprint);
      const [staged] = await operatorReview(db);
      assert.deepEqual(await reserve(db, staged.review_id, providerItem), []);
      await loseScope(db);
      const [reserved] = await reserve(db, staged.review_id, providerItem);
      assert.equal(reserved?.access_token, 'recovery-grant');
      assert.ok(reserved.claim_id);

      // Restoring a writable role or a usable session cannot undo a reservation.
      await rows(db, "update household_members set role = 'member' where user_id = $1 and household_id = $2", [owner, household]);
      await rows(db, "insert into auth.sessions values ($1,$2,'aal2',null) on conflict (id) do update set not_after = null",
        [login, owner]);
      assert.deepEqual(await attach(db, fingerprint, claim), review);
      await assert.rejects(insertItem(db, disconnectItem, providerItem), /requires reconciliation/);
      assert.deepEqual(await finish(db, reserved.claim_id, providerItem), [{ settled: true }]);
    }));
  }
});

test('unknown grants require scoped evidence and stale reviews cannot clear a later staged credential', () => scenario(async (db) => {
  const fingerprint = 'd'.repeat(64);
  const [issued] = await start(db, fingerprint);
  assert.deepEqual(await hasOpen(db, owner, household), [{ open: true }]);
  assert.deepEqual(await hasOpen(db, owner, anotherHome), [{ open: false }]);
  assert.deepEqual(await hasOpen(db, null, household, true), [{ open: true }]);
  assert.deepEqual(await hasOpen(db, null, null, true), [{ open: false }]);
  await expire(db, fingerprint);
  const [unknown] = await operatorReview(db);
  assert.equal(unknown.state, 'unknown');
  assert.deepEqual(await start(db, fingerprint), [{ phase: 'review', claim_id: null }]);
  await assert.rejects(rows(db, "insert into account_deletion_requests values ($1,$2,'left-household',null)", [owner, household]), /still being set up/);
  await assert.rejects(rows(db, 'delete from auth.users where id = $1', [owner]), /still requires review/);
  await assert.rejects(rows(db, 'delete from households where id = $1', [household]), /still requires review/);
  assert.deepEqual(await resolve(db, unknown.review_id, 'operator_no_grant', null, 'production'), [{ settled: false }]);

  await rows(db, 'update profiles set household_id = $2 where id = $1', [owner, anotherHome]);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, 'drift-item', 'drift-token'), [{ staged: true }]);
  await assert.rejects(attach(db, fingerprint, issued.claim_id), /verify the bank connection scope/);
  assert.deepEqual(await resolve(db, unknown.review_id, 'operator_no_grant'), [{ settled: false }]);
  assert.equal((await receipt(db, fingerprint))[0].provider_access_token, 'drift-token');
  const [staged] = await operatorReview(db);
  assert.deepEqual(await resolve(db, staged.review_id, 'operator_no_grant'), [{ settled: false }]);
  const [cleanup] = await reserve(db, staged.review_id, 'drift-item');
  assert.equal(cleanup.access_token, 'drift-token');
  await rows(db, 'update profiles set household_id = $2 where id = $1', [owner, household]);
  assert.deepEqual(await attach(db, fingerprint, issued.claim_id), review);
  assert.deepEqual(await finish(db, cleanup.claim_id, 'drift-item'), [{ settled: true }]);
}));

test('definitive failure unblocks deletion, and user retries still require the original live session and MFA', () => scenario(async (db) => {
  const fingerprint = 'a'.repeat(64);
  const [issued] = await start(db, fingerprint);
  const close = (attempt, reason) => rows(db, 'select close_plaid_exchange_without_grant($1,$2,$3,$4) as settled',
    [owner, fingerprint, attempt, reason]);
  assert.deepEqual(await close(id(99), 'provider_rejected'), [{ settled: false }]);
  await assert.rejects(close(issued.claim_id, 'timeout'), /Invalid exchange evidence/);
  assert.deepEqual(await hasOpen(db, owner, null), [{ open: true }]);
  assert.deepEqual(await close(issued.claim_id, 'not_dispatched'), [{ settled: true }]);
  assert.deepEqual(await hasOpen(db, owner, null), [{ open: false }]);
  await rows(db, "insert into account_deletion_requests values ($1,$2,'left-household',null)", [owner, household]);
  await assert.rejects(start(db, '0'.repeat(64)), /verify the bank connection scope/);
  await rows(db, 'delete from account_deletion_requests where user_id = $1', [owner]);

  const saved = 'e'.repeat(64);
  const [attempt] = await start(db, saved);
  assert.deepEqual(await stage(db, saved, attempt.claim_id, 'session-item', 'session-grant'), [{ staged: true }]);
  assert.deepEqual(await rows(db, 'select close_plaid_exchange_without_grant($1,$2,$3,$4) as settled',
    [owner, saved, attempt.claim_id, 'provider_rejected']), [{ settled: false }]);
  assert.deepEqual(await attach(db, saved, attempt.claim_id, [owner, household, 'sandbox', anotherLogin, 'aal2']), review);
  await assert.rejects(attach(db, saved, attempt.claim_id, [owner, household, 'sandbox', login, 'aal1']), /verify the bank connection scope/);
  await assert.rejects(attach(db, saved, attempt.claim_id, [owner, household, 'production', login, 'aal2']), /verify the bank connection scope/);
  assert.equal((await attach(db, saved, attempt.claim_id))[0].phase, 'saved');
  await rows(db, 'delete from auth.sessions where id = $1', [login]);
  await assert.rejects(attach(db, saved, attempt.claim_id), /verify the bank connection scope/);
}));

test('operator resolution preserves conflicting tokens and closes only the exact reviewed evidence', () => scenario(async (db, legacy) => {
  const fingerprint = 'a'.repeat(64);
  const [issued] = await start(db, fingerprint);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, legacy.item, 'second-token'), [{ staged: true }]);
  await expire(db, fingerprint);
  const [held] = await operatorReview(db);
  assert.equal(held.state, 'held');
  assert.deepEqual(await reserve(db, held.review_id, legacy.item), []);
  assert.deepEqual(await attach(db, fingerprint, issued.claim_id), review);
  assert.equal((await receipt(db, fingerprint))[0].provider_access_token, 'second-token');
  assert.equal((await receipt(db, legacy.fingerprint))[0].provider_access_token, legacy.token);
  assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', 'other-provider-item'), [{ settled: false }]);
  assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', legacy.item), [{ settled: true }]);
  assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', legacy.item), [{ settled: false }]);
  const unstaged = '0'.repeat(64);
  await start(db, unstaged);
  await expire(db, unstaged);
  const [unknown] = await operatorReview(db);
  assert.deepEqual(await resolve(db, unknown.review_id, 'operator_no_grant'), [{ settled: true }]);
  assert.deepEqual(await hasOpen(db, owner, null), [{ open: false }]);

  await db.exec('set role service_role');
  await assert.rejects(rows(db, 'select provider_access_token from plaid_exchange_requests'), /permission denied/);
  await assert.rejects(rows(db, 'delete from plaid_exchange_requests'), /permission denied/);
  await assert.rejects(rows(db, 'select lease_expires_at from plaid_exchange_requests'), /permission denied/);
  assert.deepEqual(await status(db), [{ outcome: 'none' }]);
  await assert.rejects(operatorReview(db), /permission denied/);
  await assert.rejects(hasOpen(db, owner, null), /permission denied/);
  await db.exec('reset role; set role authenticated');
  await assert.rejects(start(db, fingerprint), /permission denied/);
  await assert.rejects(status(db), /permission denied/);
  await assert.rejects(rows(db, 'select provider_item_id from plaid_exchange_requests'), /permission denied/);
}));

test('attached disconnect, account deletion, and local cascades write durable fences without asserting unconfirmed removal', () => scenario(async (db) => {
  assert.deepEqual(await tombstone(db, 'historical-removed'), [{ provider_confirmed: true }]);
  await insertItem(db, disconnectItem, 'confirmed-disconnect');
  await rows(db, "insert into plaid_disconnect_receipts (item_id,household_id,owner_user_id,mode,attempt_id) values ($1,$2,$3,'keep',$4)",
    [disconnectItem, household, owner, disconnectAttempt]);
  assert.deepEqual(await rows(db, 'select record_plaid_disconnect_provider($1,$2,$3,$4) as recorded',
    [disconnectItem, household, owner, id(99)]), [{ recorded: false }]);
  assert.deepEqual(await tombstone(db, 'confirmed-disconnect'), []);
  assert.deepEqual(await rows(db, 'select record_plaid_disconnect_provider($1,$2,$3,$4) as recorded',
    [disconnectItem, household, owner, disconnectAttempt]), [{ recorded: true }]);
  assert.deepEqual(await tombstone(db, 'confirmed-disconnect'), [{ provider_confirmed: true }]);
  await rows(db, 'delete from plaid_items where id = $1', [disconnectItem]);
  await assert.rejects(insertItem(db, disconnectItem, 'confirmed-disconnect'), /requires reconciliation/);

  await insertItem(db, deletingItem, 'confirmed-deletion');
  await rows(db, "insert into account_deletion_requests values ($1,$2,'left-household',null)", [owner, household]);
  await rows(db, 'select record_account_deletion_disconnect($1,$2)', [member, deletingItem]);
  assert.deepEqual(await tombstone(db, 'confirmed-deletion'), []);
  await rows(db, 'select record_account_deletion_disconnect($1,$2)', [owner, deletingItem]);
  assert.deepEqual(await tombstone(db, 'confirmed-deletion'), [{ provider_confirmed: true }]);
  await insertItem(db, cascadeItem, 'local-cascade', owner, anotherHome);
  await rows(db, 'delete from households where id = $1', [anotherHome]);
  assert.deepEqual(await tombstone(db, 'local-cascade'), [{ provider_confirmed: false }]);
  await rows(db, 'delete from auth.users where id = $1', [owner]);
  assert.deepEqual(await tombstone(db, 'confirmed-deletion'), [{ provider_confirmed: true }]);
  await assert.rejects(insertItem(db, deletingItem, 'confirmed-deletion', member), /requires reconciliation/);
}));

test('writing requires the original writable membership and the first stage stamps server time', () => scenario(async (db) => {
  const fingerprint = 'a'.repeat(64);
  const [issued] = await start(db, fingerprint);
  const provenance = () => rows(db, `select r.membership_token, m.membership_token as live_membership, r.staged_at::text
    from plaid_exchange_requests r join household_members m on m.user_id = r.owner_user_id and m.household_id = r.household_id
    where r.token_fingerprint = $1`, [fingerprint]);
  const [started] = await provenance();
  assert.equal(started.membership_token, started.live_membership);
  assert.ok(started.membership_token);
  assert.equal(started.staged_at, null);

  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, 'membership-item', 'fixture-access'), [{ staged: true }]);
  const [firstStage] = await provenance();
  assert.ok(Date.parse(firstStage.staged_at) > 0);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, 'membership-item', 'fixture-access'), [{ staged: true }]);
  assert.deepEqual(await provenance(), [firstStage]);

  await rows(db, "update household_members set role = 'viewer' where user_id = $1 and household_id = $2", [owner, household]);
  await assert.rejects(start(db, fingerprint), /verify the bank connection scope/);
  await assert.rejects(start(db, 'b'.repeat(64)), /verify the bank connection scope/);
  await assert.rejects(attach(db, fingerprint, issued.claim_id), /verify the bank connection scope/);
  assert.deepEqual(await status(db), [{ outcome: 'pending' }]);

  await rows(db, 'delete from household_members where user_id = $1 and household_id = $2', [owner, household]);
  await rows(db, "insert into household_members (user_id, household_id, role) values ($1,$2,'owner')", [owner, household]);
  const [rejoined] = await provenance();
  assert.notEqual(rejoined.live_membership, firstStage.membership_token);
  assert.equal(rejoined.membership_token, firstStage.membership_token);
  assert.deepEqual(await start(db, fingerprint), [{ phase: 'review', claim_id: null }]);
  assert.deepEqual(await attach(db, fingerprint, issued.claim_id), review);
  assert.equal((await receipt(db, fingerprint))[0].provider_access_token, 'fixture-access');
  assert.deepEqual(await status(db), [{ outcome: 'pending' }]);
  assert.equal((await start(db, 'b'.repeat(64)))[0].phase, 'exchange');
}));

test('status derives one session-scoped outcome across unknown, staged, saved, and legacy-held grants', () => scenario(async (db) => {
  const fingerprint = 'a'.repeat(64);
  assert.deepEqual(await status(db), [{ outcome: 'none' }]);
  assert.deepEqual(await status(db, [member, household, 'sandbox', unrelatedLogin, 'aal1']), [{ outcome: 'pending' }]);
  await assert.rejects(status(db, [owner, household, 'sandbox', unrelatedLogin, 'aal2']), /verify the bank connection scope/);
  await assert.rejects(status(db, [owner, household, 'sandbox', login, 'aal1']), /verify the bank connection scope/);
  await assert.rejects(status(db, [owner, anotherHome, 'sandbox', login, 'aal2']), /verify the bank connection scope/);

  const [issued] = await start(db, fingerprint);
  assert.deepEqual(await status(db), [{ outcome: 'pending' }]);
  await expire(db, fingerprint);
  assert.deepEqual(await status(db), [{ outcome: 'uncertain' }]);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, 'status-item', 'fixture-access'), [{ staged: true }]);
  assert.deepEqual(await status(db), [{ outcome: 'pending' }]);

  await rows(db, "update households set plaid_environment = 'production' where id = $1", [household]);
  await assert.rejects(status(db), /verify the bank connection scope/);
  assert.deepEqual(await status(db, [owner, household, 'production', login, 'aal2']), [{ outcome: 'none' }]);
  await rows(db, "update households set plaid_environment = 'sandbox' where id = $1", [household]);
  assert.equal((await attach(db, fingerprint, issued.claim_id))[0].phase, 'saved');
  assert.deepEqual(await status(db), [{ outcome: 'none' }]);

  const ended = 'b'.repeat(64);
  const [terminal] = await start(db, ended);
  assert.deepEqual(await rows(db, 'select close_plaid_exchange_without_grant($1,$2,$3,$4) as settled',
    [owner, ended, terminal.claim_id, 'provider_rejected']), [{ settled: true }]);
  assert.deepEqual(await status(db), [{ outcome: 'none' }]);
  await rows(db, 'delete from auth.sessions where id = $1', [unrelatedLogin]);
  await assert.rejects(status(db, [member, household, 'sandbox', unrelatedLogin, 'aal1']), /verify the bank connection scope/);
}));

const reviewSaved = (db, as = scope) => rows(db, 'select * from review_saved_plaid_exchange($1,$2,$3,$4,$5)', as);
const confirmSaved = (db, selector, as = scope, phone = null) => rows(db,
  'select * from finish_saved_plaid_exchange($1,$2,$3,$4,$5,$6,$7)', [...as, selector, phone]);

async function stageForRecovery(db, fingerprint, providerItem, token = 'recovery-grant') {
  const [issued] = await start(db, fingerprint);
  assert.deepEqual(await stage(db, fingerprint, issued.claim_id, providerItem, token), [{ staged: true }]);
  return issued.claim_id;
}

test('saved authorization review and confirmation are service-only and attach exactly once', () => scenario(async (db) => {
  const fingerprint = 'c'.repeat(64);
  await stageForRecovery(db, fingerprint, 'recovery-item');
  assert.deepEqual(await reviewSaved(db), []);
  await expire(db, fingerprint);
  const [operator] = await operatorReview(db);

  await db.exec('set role authenticated');
  await assert.rejects(reviewSaved(db), /permission denied/);
  await assert.rejects(confirmSaved(db, '0'.repeat(64)), /permission denied/);
  await db.exec('reset role; set role anon');
  await assert.rejects(reviewSaved(db), /permission denied/);
  await assert.rejects(confirmSaved(db, '0'.repeat(64)), /permission denied/);
  await db.exec('reset role; set role service_role');
  await assert.rejects(rows(db, 'select * from mintea_plaid_escrow.saved_exchange_confirmations'), /permission denied/);
  const [selected] = await reviewSaved(db);
  assert.deepEqual(Object.keys(selected).sort(), ['expires_at', 'selector', 'staged_at']);
  assert.match(selected.selector, /^[a-f0-9]{64}$/);
  assert.notEqual(selected.selector, operator.review_id);
  assert.ok(Date.parse(selected.expires_at) > Date.now());
  assert.ok(Date.parse(selected.expires_at) - Date.now() <= 10 * 60_000);
  assert.deepEqual(await reviewSaved(db, [owner, household, 'sandbox', anotherLogin, 'aal2']), []);
  assert.deepEqual(await confirmSaved(db, selected.selector, [owner, household, 'sandbox', anotherLogin, 'aal2']), review);
  assert.deepEqual(await confirmSaved(db, selected.selector, [owner, household, 'sandbox', login, 'aal1']), review);
  assert.deepEqual(await confirmSaved(db, selected.selector, scope, 'not E.164'), review);
  const [saved] = await confirmSaved(db, selected.selector, scope, '+15550100000');
  assert.equal(saved.phase, 'saved');
  assert.ok(saved.saved_item_id);
  assert.deepEqual(await confirmSaved(db, selected.selector, scope, '+15550100001'), [saved]);
  assert.deepEqual(await reviewSaved(db), []);
  await db.exec('reset role');

  assert.deepEqual(await rows(db, `select provider_access_token, local_item_id from plaid_exchange_requests where token_fingerprint = $1`,
    [fingerprint]), [{ provider_access_token: null, local_item_id: saved.saved_item_id }]);
  assert.deepEqual(await rows(db, `select i.id, i.setup_pending, i.plaid_phone_number, s.access_token from plaid_items i
    join plaid_item_secrets s on s.item_id = i.id where i.plaid_item_id = 'recovery-item'`), [
    { id: saved.saved_item_id, setup_pending: true, plaid_phone_number: '+15550100000', access_token: 'recovery-grant' },
  ]);
  await rows(db, "update plaid_item_secrets set access_token = 'changed-credential' where item_id = $1", [saved.saved_item_id]);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  await rows(db, "update plaid_item_secrets set access_token = 'recovery-grant' where item_id = $1", [saved.saved_item_id]);
  await rows(db, "update mintea_plaid_escrow.saved_exchange_confirmations set expires_at = now() - interval '1 second' where saved_item_id = $1",
    [saved.saved_item_id]);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  await rows(db, 'update mintea_plaid_escrow.saved_exchange_confirmations set expires_at = $2 where saved_item_id = $1',
    [saved.saved_item_id, selected.expires_at]);
  await rows(db, 'update plaid_items set disconnect_requested_at = now() where id = $1', [saved.saved_item_id]);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  await rows(db, 'delete from plaid_items where id = $1', [saved.saved_item_id]);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  assert.deepEqual(await rows(db, 'select id from plaid_items'), []);
}));

test('an ambiguous or stale review cannot promote a replacement authorization', () => scenario(async (db) => {
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  await stageForRecovery(db, first, 'earlier-item');
  await expire(db, first);
  const [initial] = await reviewSaved(db);
  const [unknown] = await start(db, second);
  assert.deepEqual(await reviewSaved(db), []);
  assert.deepEqual(await confirmSaved(db, initial.selector), review);
  assert.deepEqual(await rows(db, 'select close_plaid_exchange_without_grant($1,$2,$3,$4) as settled',
    [owner, second, unknown.claim_id, 'provider_rejected']), [{ settled: true }]);
  const [held] = await operatorReview(db);
  assert.deepEqual(await resolve(db, held.review_id, 'provider_removed', 'earlier-item'), [{ settled: true }]);
  const replacement = 'c'.repeat(64);
  await stageForRecovery(db, replacement, 'replacement-item');
  await expire(db, replacement);
  const [fresh] = await reviewSaved(db);
  assert.notEqual(initial.selector, fresh.selector);
  assert.deepEqual(await confirmSaved(db, initial.selector), review);
  assert.equal((await receipt(db, replacement))[0].provider_access_token, 'recovery-grant');

  await rows(db, 'delete from household_members where user_id = $1 and household_id = $2', [owner, household]);
  await rows(db, "insert into household_members (user_id,household_id,role) values ($1,$2,'member')", [owner, household]);
  assert.deepEqual(await reviewSaved(db), []);
  assert.deepEqual(await confirmSaved(db, fresh.selector), review);
  assert.deepEqual(await rows(db, 'select id from plaid_items'), []);
}));

test('elapsed reviews, unknown receipts, and legacy holds cannot attach', () => scenario(async (db) => {
  const memberScope = [member, household, 'sandbox', unrelatedLogin, 'aal1'];
  assert.deepEqual(await reviewSaved(db, memberScope), []);
  const expired = 'a'.repeat(64);
  await stageForRecovery(db, expired, 'expired-item');
  await expire(db, expired);
  await rows(db, "update plaid_exchange_requests set staged_at = now() - interval '25 hours' where token_fingerprint = $1", [expired]);
  assert.deepEqual(await reviewSaved(db), []);
  const [expiredReview] = await operatorReview(db);
  await resolve(db, expiredReview.review_id, 'provider_removed', 'expired-item');

  const staged = 'b'.repeat(64);
  await start(db, staged);
  await expire(db, staged);
  assert.deepEqual(await reviewSaved(db), []);
  const [unknownReview] = await operatorReview(db);
  await resolve(db, unknownReview.review_id, 'operator_no_grant');
  const fresh = 'c'.repeat(64);
  await stageForRecovery(db, fresh, 'bucket-item');
  await rows(db, `update plaid_exchange_requests
    set staged_at = now() - interval '20 minutes', lease_expires_at = now() - interval '20 minutes' where token_fingerprint = $1`, [fresh]);
  const [old] = await rows(db, `select mintea_plaid_escrow.saved_exchange_selector(review_id,
    date_bin(interval '5 minutes', clock_timestamp(), '2000-01-01 00:00:00+00'::timestamptz) - interval '10 minutes') as selector
    from plaid_exchange_requests where token_fingerprint = $1`, [fresh]);
  assert.deepEqual(await confirmSaved(db, old.selector), review);
  const [carry] = await rows(db, `select recovered.* from plaid_exchange_requests
    cross join lateral finish_saved_plaid_exchange($1,$2,$3,$4,$5,mintea_plaid_escrow.saved_exchange_selector(review_id,
      date_bin(interval '5 minutes', statement_timestamp(), '2000-01-01 00:00:00+00'::timestamptz) - interval '5 minutes'),null) recovered
    where token_fingerprint = $6`, [...scope, fresh]);
  assert.equal(carry.phase, 'saved');
}));

test('new attached Items and cleanup reservations invalidate a previously eligible review', () => scenario(async (db) => {
  const fingerprint = 'a'.repeat(64);
  await stageForRecovery(db, fingerprint, 'unattached-item');
  await expire(db, fingerprint);
  const [selected] = await reviewSaved(db);
  await insertItem(db, disconnectItem, 'unattached-item');
  assert.deepEqual(await reviewSaved(db), []);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  assert.deepEqual(await rows(db, 'select item_id from plaid_item_secrets'), []);
  await rows(db, 'delete from plaid_items where id = $1', [disconnectItem]);
  assert.deepEqual(await confirmSaved(db, selected.selector), review);
  const [previous] = await operatorReview(db);
  assert.deepEqual(await resolve(db, previous.review_id, 'provider_removed', 'unattached-item'), [{ settled: true }]);

  const next = 'b'.repeat(64);
  await stageForRecovery(db, next, 'reserved-item');
  await expire(db, next);
  const [priorReview] = await reviewSaved(db);
  await rows(db, 'update profiles set household_id = $2 where id = $1', [owner, anotherHome]);
  const [operator] = await operatorReview(db);
  const [reservation] = await reserve(db, operator.review_id, 'reserved-item');
  assert.ok(reservation.claim_id);
  await rows(db, 'update profiles set household_id = $2 where id = $1', [owner, household]);
  await rows(db, "update plaid_exchange_requests set cleanup_lease_expires_at = now() - interval '1 second' where token_fingerprint = $1", [next]);
  assert.deepEqual(await reviewSaved(db), []);
  assert.deepEqual(await confirmSaved(db, priorReview.selector), review);
  assert.equal((await receipt(db, next))[0].provider_access_token, 'recovery-grant');
  assert.deepEqual(await rows(db, 'select id from plaid_items'), []);
}));

const live = [owner, household, 'production', login, 'aal2'];
const claimPilotLink = async (db, [reader, home, , session, aal] = live) => (await rows(db,
  'select claim_plaid_pilot_link($1,$2,$3,$4) as reserved', [reader, home, session, aal]))[0].reserved;
const claimPilotExchange = async (db, fingerprint, [reader, home, environment, session, aal] = live) => (await rows(db,
  'select * from claim_plaid_pilot_exchange($1,$2,$3,$4,$5,$6)', [reader, home, fingerprint, environment, session, aal]))[0];
const setPilotPolicy = (db, lifetime, householdLimit, [reader, home] = live) => rows(db, `update mintea_plaid_pilot.policy
  set enabled = true, reader_id = $1, household_id = $2, lifetime_limit = $3, household_lifetime_limit = $4`,
[reader, home, lifetime, householdLimit]);
const spent = async (db) => (await rows(db, 'select spent from mintea_plaid_pilot.policy'))[0].spent;

async function applyPilotBudget(db) {
  await db.exec("update mintea_deploy.backend set contract = '20261227070000'");
  await db.exec(pilotBudget);
  await rows(db, "update households set plaid_environment = 'production' where id = $1", [household]);
}

async function applyPilotAdmission(db) {
  await db.exec("update mintea_deploy.backend set contract = '20261227110000', revision = 'previous-revision'");
  await db.exec(pilotAdmission);
}

test('pilot migrations require their predecessors and keep policy and receipts private', () => scenario(async (db) => {
  await assert.rejects(db.exec('begin;\n' + pilotBudget + '\ncommit;'), /previous Mintea backend contract/);
  await db.exec('rollback');
  assert.deepEqual(await rows(db, "select to_regnamespace('mintea_plaid_pilot') as schema"), [{ schema: null }]);
  await applyPilotBudget(db);
  assert.deepEqual(await rows(db, 'select contract from mintea_deploy.backend'), [{ contract: '20261227080000' }]);
  assert.equal(await claimPilotLink(db), false);
  assert.equal((await claimPilotExchange(db, 'a'.repeat(64))).phase, 'paused');
  assert.equal(await spent(db), 0);

  await setPilotPolicy(db, 3, 3);
  assert.equal(await claimPilotLink(db), true);
  await assert.rejects(db.exec('begin;\n' + pilotAdmission + '\ncommit;'), /previous Mintea backend contract/);
  await db.exec('rollback');
  await applyPilotAdmission(db);
  assert.deepEqual(await rows(db, 'select contract, revision from mintea_deploy.backend'),
    [{ contract: '20261227120000', revision: null }]);
  assert.equal(await spent(db), 1);
  assert.equal(await claimPilotLink(db), true);
  assert.equal(await claimPilotLink(db), false);
  assert.equal(await spent(db), 2);
  assert.equal((await claimPilotExchange(db, 'a'.repeat(64))).phase, 'exchange');
  assert.equal(await spent(db), 3);
  assert.deepEqual(await rows(db, 'select action from mintea_plaid_pilot.receipts order by id'),
    [{ action: 'link' }, { action: 'link' }, { action: 'exchange' }]);

  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.deepEqual(await rows(db, `select
      has_schema_privilege($1, 'mintea_plaid_pilot', 'USAGE, CREATE') as private_schema,
      has_table_privilege($1, 'mintea_plaid_pilot.receipts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') as receipts,
      has_table_privilege($1, 'mintea_plaid_pilot.policy', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') as policy,
      has_function_privilege($1, 'mintea_plaid_pilot.reserve(uuid,uuid,text)', 'EXECUTE') as direct_reserve,
      has_function_privilege($1, 'public.claim_plaid_pilot_link(uuid,uuid,uuid,text)', 'EXECUTE') as link,
      has_function_privilege($1, 'public.claim_plaid_pilot_exchange(uuid,uuid,text,text,uuid,text)', 'EXECUTE') as exchange`, [role]),
    [{ private_schema: false, receipts: false, policy: false, direct_reserve: false,
      link: role === 'service_role', exchange: role === 'service_role' }]);
  }
}));

test('only exchange can use the last household or pilot unit and rotating pilots preserves spend', () => scenario(async (db) => {
  await applyPilotBudget(db);
  await applyPilotAdmission(db);
  await setPilotPolicy(db, 2, 2);
  const fingerprint = 'a'.repeat(64);
  const otherReader = [member, household, 'production', unrelatedLogin, 'aal1'];
  assert.equal(await claimPilotLink(db, otherReader), false);
  assert.equal(await claimPilotLink(db, [owner, household, 'production', unrelatedLogin, 'aal2']), false);
  assert.equal(await claimPilotLink(db, [owner, anotherHome, 'production', login, 'aal2']), false);
  assert.equal((await claimPilotExchange(db, fingerprint, otherReader)).phase, 'paused');
  assert.deepEqual(await start(db, fingerprint, live), [{ phase: 'fresh', claim_id: null }]);
  assert.deepEqual(await receipt(db, fingerprint), []);

  await setPilotPolicy(db, 2, 1);
  assert.equal(await claimPilotLink(db), false);
  assert.equal(await spent(db), 0);
  assert.equal((await claimPilotExchange(db, fingerprint)).phase, 'exchange');
  assert.equal(await spent(db), 1);
  assert.equal(await claimPilotLink(db), false);
  assert.equal((await claimPilotExchange(db, 'b'.repeat(64))).phase, 'paused');
  await db.exec('update mintea_plaid_pilot.policy set enabled = false');
  await setPilotPolicy(db, 2, 1);
  assert.equal(await claimPilotLink(db), false);

  await rows(db, 'update profiles set household_id = $2 where id = $1', [member, anotherHome]);
  await rows(db, 'insert into household_members (user_id, household_id) values ($1,$2)', [member, anotherHome]);
  const moved = [member, anotherHome, 'production', unrelatedLogin, 'aal1'];
  await setPilotPolicy(db, 2, 2, moved);
  assert.equal(await claimPilotLink(db, moved), false);
  assert.equal(await spent(db), 1);
  assert.equal((await claimPilotExchange(db, 'c'.repeat(64), moved)).phase, 'exchange');
  assert.equal(await claimPilotLink(db, moved), false);
  assert.equal(await spent(db), 2);
  assert.deepEqual(await rows(db, 'select household_id from mintea_plaid_pilot.receipts order by id'),
    [{ household_id: household }, { household_id: anotherHome }]);
}));

test('ambiguous exchanges keep their debit and saved recovery, removal, and Sandbox work at the cap', () => scenario(async (db) => {
  await applyPilotBudget(db);
  await applyPilotAdmission(db);
  await setPilotPolicy(db, 2, 2);
  const uncertain = 'a'.repeat(64);
  const saved = 'b'.repeat(64);
  const insertRejected = 'd'.repeat(64);
  await db.exec(`alter table plaid_exchange_requests add constraint fixture_reject_insert
    check (token_fingerprint <> '${insertRejected}')`);
  await assert.rejects(claimPilotExchange(db, insertRejected), /fixture_reject_insert/);
  assert.equal(await spent(db), 0);
  await db.exec('set role service_role');
  assert.equal((await claimPilotExchange(db, uncertain)).phase, 'exchange');
  await db.exec('reset role');
  // A committed claim reply may be lost. Neither a same-token retry nor the
  // lease expiry grants another dispatch or returns the budget unit.
  assert.equal((await claimPilotExchange(db, uncertain)).phase, 'busy');
  await expire(db, uncertain);
  assert.equal((await claimPilotExchange(db, uncertain)).phase, 'review');
  assert.equal(await spent(db), 1);
  const admitted = await claimPilotExchange(db, saved);
  assert.equal(admitted.phase, 'exchange');
  assert.deepEqual(await stage(db, saved, admitted.claim_id, 'budgeted-fixture-item', 'synthetic-provider-grant'), [{ staged: true }]);
  assert.equal(await claimPilotLink(db), false);
  await db.exec('update mintea_plaid_pilot.policy set enabled = false');
  assert.deepEqual(await start(db, saved, live), [{ phase: 'resume', claim_id: admitted.claim_id }]);
  assert.deepEqual(await claimPilotExchange(db, saved), { phase: 'resume', claim_id: admitted.claim_id });
  const [item] = await attach(db, saved, admitted.claim_id, live);
  assert.equal(item.phase, 'saved');
  await rows(db, 'delete from plaid_items where id = $1', [item.saved_item_id]);
  await setPilotPolicy(db, 2, 2);
  assert.equal(await claimPilotLink(db), false);
  assert.equal(await spent(db), 2);

  await rows(db, "update households set plaid_environment = 'sandbox' where id = $1", [household]);
  const sandbox = 'c'.repeat(64);
  assert.equal(await claimPilotExchange(db, sandbox, scope), undefined);
  assert.equal((await start(db, sandbox))[0].phase, 'exchange');
  assert.equal(await spent(db), 2);
}));
