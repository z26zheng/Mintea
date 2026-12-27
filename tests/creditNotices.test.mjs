import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

import { derive, examples, notices } from '../scripts/financial-notices/credit.mjs';
import { executeCreditRequest, simulatedReport } from '../supabase/functions/credit-report/run.ts';

const opening = { phase: 'opening' };
const requested = { phase: 'requested' };
const available = { phase: 'available' };
const revoked = { phase: 'revoked' };
const removed = { phase: 'removed' };
const uncertain = { phase: 'uncertain' };
const frozen = { phase: 'requested', reportState: 'frozen' };
const pending = { phase: 'requested', reportState: 'pending' };
const base = [opening, { phase: 'verification' }, { phase: 'verified' }, requested];
const consent = { index: 0, kind: 'credit_consent_recorded' };

test('credit notice examples cover every template with fixed customer-safe copy', () => {
  const selected = examples.flatMap(derive);
  assert.deepEqual(new Set(selected.map(event => event.kind)), new Set(Object.keys(notices)));
  for (const [kind, copy] of Object.entries(notices)) {
    assert.match(kind, /^credit_[a-z_]+$/);
    assert.deepEqual(Object.keys(copy).sort(), ['action', 'body', 'preview', 'subject', 'timing']);
    assert.equal(copy.timing, 'at_event');
    for (const key of ['subject', 'preview', 'body', 'action']) {
      assert.equal(typeof copy[key], 'string');
      assert.ok(copy[key].trim());
      assert.doesNotMatch(copy[key], /https?:|[{}@]/i);
    }
    assert.doesNotMatch(copy.subject + copy.preview, /score|report|bureau|equifax|transunion|spinwheel|\d/i);
  }
});

test('status windows close when access closes, a result becomes stale, or the provider state changes', () => {
  for (const superseded of [pending, frozen, uncertain, revoked, { phase: 'close' }]) {
    const events = derive([...base, available, available, superseded]);
    assert.deepEqual(events[0], consent);
    assert.deepEqual(events[1], { index: 4, kind: 'credit_report_ready', untilIndex: 6 });
    assert.equal(events.filter(event => event.kind === 'credit_report_ready').length, 1);
  }
  assert.deepEqual(derive([...base, frozen, uncertain, frozen, available]), [
    consent,
    { index: 4, kind: 'credit_action_required', untilIndex: 5 },
    { index: 7, kind: 'credit_report_ready' },
  ]);
  assert.deepEqual(derive([...base, frozen, { phase: 'requested', reportState: 'unavailable' }, pending]), [
    consent,
    { index: 4, kind: 'credit_action_required', untilIndex: 6 },
  ]);
  assert.deepEqual(derive([...base, available, revoked, revoked, removed, removed]), [
    consent,
    { index: 4, kind: 'credit_report_ready', untilIndex: 5 },
    { index: 5, kind: 'credit_access_revoked' },
    { index: 7, kind: 'credit_cleanup_completed' },
  ]);
  assert.deepEqual(derive([...base, pending, { phase: 'close' }]), [consent]);
});

test('unsafe or impossible credit history fails without echoing any details', () => {
  const unsafe = [
    null, {}, [], [null], [{ phase: 'verification' }], [opening, available],
    [...base, available, revoked, available], [...base, revoked, removed, revoked],
    [...base, removed], [...base, { phase: 'requested', reportState: 'ready' }],
    [...base, { phase: 'available', reportState: 'pending' }],
    [...base, { phase: 'requested', reportState: null }],
    [...base, { phase: 'requested', reportState: { message: 'private' } }],
    [...base, { phase: 'available', userId: 'private' }],
    [...base, { phase: 'private' }],
    [...base, { get phase() { throw new Error('private'); } }],
  ];
  for (const history of unsafe) {
    assert.throws(() => derive(history), { message: 'Could not verify credit notice states.' });
  }
});

const migrations = new URL('../supabase/migrations/', import.meta.url);
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const household = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const login = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const bureau = 'Equifax';
const disclosure = '2026-12-22';
const mode = 'simulator';

async function createFixture(db) {
  // Only model the tables these migrations join. The claim, release, receipt
  // and cleanup state transitions run in the existing database functions.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema mintea_credit;
    create schema mintea_deploy;
    create table auth.users (id uuid primary key);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text not null);
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table public.profiles (id uuid primary key, household_id uuid not null);
    create table public.households (id uuid primary key, plaid_environment text not null);
    create table public.household_members (user_id uuid not null, household_id uuid not null);
    create table public.account_deletion_requests (user_id uuid not null);
    create table mintea_deploy.backend (singleton boolean primary key, contract text not null, revision text);
    insert into mintea_deploy.backend values (true,'20261228060000',null);
  `);
  for (const name of [
    '20261222120100_one_time_credit_reports.sql',
    '20261222120200_credit_report_recovery.sql',
    '20261228061000_bind_credit_consent_to_login.sql',
  ]) {
    await db.exec(await readFile(new URL(name, migrations), 'utf8'));
  }
  await db.query('insert into auth.users values ($1)', [owner]);
  await db.query('insert into public.profiles values ($1,$2)', [owner, household]);
  await db.query('insert into public.household_members values ($1,$2)', [owner, household]);
  await db.query("insert into public.households values ($1,'sandbox')", [household]);
  await db.query("insert into auth.sessions values ($1,$2,'aal2')", [login, owner]);
  await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
  await db.query("insert into mintea_credit.testers values ($1,'simulator',now()+interval '1 day')", [owner]);
}

function fixtureAccess(db) {
  const rpc = async (expression, values) => (await db.query('select ' + expression + ' as result', values)).rows[0].result;
  return {
    status: () => rpc('credit_report_status($1,$2)', [owner, login]),
    claim: (providerMode, action, id, providerBureau, version) =>
      rpc('claim_credit_report_action($1,$2,$3,$4,$5,$6,$7)',
        [owner, login, providerMode, action, id, providerBureau, version]),
    finish: (task, result) => rpc('finish_credit_report_action($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
      owner, login, task.id, task.claim, result !== null, result?.connection?.providerUser ?? null,
      result?.connection?.connectionId ?? null, result?.connection?.challengeUntil ?? null,
      result?.connectOutcome ?? null, result?.cleanupOutcome ?? null, !!result?.report,
    ]),
  };
}

test('fictional credit worker and database establish readiness, revoke it and finish cleanup', async () => {
  const db = new PGlite();
  try {
    await createFixture(db);
    const access = fixtureAccess(db);
    const history = [];
    const run = (request, provider = simulatedReport) =>
      executeCreditRequest(access, request, () => provider);
    const captureConsent = async () => {
      const { rows: [row] } = await db.query(`
        select phase, accepted_at is not null as accepted,
          revoked_at is not null as revoked, removed_at is not null as removed
        from mintea_credit.consents where user_id = $1
      `, [owner]);
      return row;
    };

    await run({ action: 'connect', reviewedMode: mode, bureau, disclosure }, async (...args) => {
      const receipt = await captureConsent();
      assert.deepEqual(receipt, { phase: 'opening', accepted: true, revoked: false, removed: false });
      history.push({ phase: receipt.phase });
      return simulatedReport(...args);
    });
    const status = await access.status();
    assert.equal(status.phase, 'verification');
    history.push({ phase: status.phase });
    const { id } = status;
    await run({ action: 'verify', id, code: '000000' });
    const verified = await access.status();
    assert.equal(verified.phase, 'verified');
    history.push({ phase: verified.phase });

    const pull = await run({ action: 'pull', id, bureau, disclosure }, async () => ({ reportState: 'frozen' }));
    const afterPull = await access.status();
    assert.equal(afterPull.phase, 'requested');
    history.push({ phase: afterPull.phase, reportState: pull.reportState });
    const report = await run({ action: 'read', id });
    assert.equal(report.report.bureau, bureau);
    const ready = await access.status();
    assert.equal(ready.phase, 'available');
    history.push({ phase: ready.phase });

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const readInFlight = run({ action: 'read', id }, async (...args) => {
      entered.resolve();
      await release.promise;
      return simulatedReport(...args);
    });
    const withheld = assert.rejects(readInFlight, /report could not be verified/i);
    await Promise.race([entered.promise, readInFlight]);
    try {
      assert.deepEqual(await run({ action: 'revoke', id }), { closing: true });
      assert.equal((await access.status()).phase, 'close');
      const withdrawal = await captureConsent();
      assert.equal(withdrawal.revoked, true);
      assert.equal(withdrawal.removed, false);
      history.push({ phase: 'revoked' });
    } finally {
      release.resolve();
    }
    await withheld;
    assert.deepEqual(await run({ action: 'revoke', id }), { done: true });
    const cleanup = await captureConsent();
    assert.equal(cleanup.phase, 'removed');
    assert.equal(cleanup.removed, true);
    history.push({ phase: cleanup.phase });

    assert.deepEqual(derive(history), [
      consent,
      { index: 3, kind: 'credit_action_required', untilIndex: 4 },
      { index: 4, kind: 'credit_report_ready', untilIndex: 5 },
      { index: 5, kind: 'credit_access_revoked' },
      { index: 6, kind: 'credit_cleanup_completed' },
    ]);
  } finally {
    await db.close();
  }
});
