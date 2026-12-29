import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  checkHostedBackend, cronInventorySql, publishedLaunchSql, recoveryCatalogSql, storageInventorySql, writerCatalogSql, writerLockInventorySql,
} from '../scripts/check-hosted-backend.mjs';
import { deployBackend } from '../scripts/deploy-backend.mjs';
import { canonicalVersions, checkMigrationHistory, historyCatalogSql, legacyBridgeCatalogSql, legacyFiles, pushMigrations } from '../scripts/release/migration-history.mjs';
import { completed, initial, mixed, preview, reconciled, standard } from './support/hostedHistory.mjs';
import project from '../scripts/production-supabase.json' with { type: 'json' };

const token = 'test-only';
const state = {
  populated: true, upgraded: false, exchange_fenced: false, postgres_17_or_later: true,
  activity_search_collation: true, compatible: true, protected: false,
};
const recoveryCatalog = {
  auth_present: true, buckets_present: true, objects_present: true, storage_readable: true,
  source_schema_usage: true, source_tables_readable: true, source_sequences_readable: true, standard_roles_present: true,
};
const emptyStorage = { storage_unfiltered: true, bucket_rows_present: false, object_rows_present: false };
const bucketOnly = { ...emptyStorage, bucket_rows_present: true };
const writerCatalog = { in_recovery: false, transaction_read_only: false, cron_installed: true, auth_unfiltered: true };
const writerLocks = { write_or_maintenance_locks: true };
const visibleCron = { cron_unfiltered: true, active_jobs_visible: true };

test('the owner can inspect a migration plan without holding writes, changing revisions or deploying', async () => {
  const output = [], calls = [], timeouts = [];
  const request = async (url, options) => {
    assert.equal(url, `https://api.supabase.com/v1/projects/${project.projectRef}/database/backups`);
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.equal(options.redirect, 'error');
    assert.equal(options.method ?? 'GET', 'GET');
    return Response.json({ backups: [
      { status: 'COMPLETED', inserted_at: '2026-11-01T07:00:00Z', download_url: 'private' },
      { status: 'FAILED', inserted_at: '2026-11-11T06:00:00Z' },
      { status: 'COMPLETED', inserted_at: '2026-10-04T14:00:00Z' },
    ] });
  };
  await checkHostedBackend({
    token, request, log: row => output.push(row),
    run: (args, timeout) => {
      calls.push(args);
      timeouts.push(timeout);
      if (args.at(-1) === recoveryCatalogSql) return JSON.stringify([{ ...recoveryCatalog, details: 'private' }]);
      if (args.at(-1) === storageInventorySql) {
        return JSON.stringify({ rows: [{ ...bucketOnly, object_rows_present: true, details: 'private' }] });
      }
      if (args.at(-1) === writerCatalogSql) return JSON.stringify([{ ...writerCatalog, details: 'private' }]);
      if (args.at(-1) === writerLockInventorySql) return JSON.stringify([{ ...writerLocks, details: 'private' }]);
      if (args.at(-1) === cronInventorySql) return JSON.stringify({ rows: [{ ...visibleCron, details: 'private' }] });
      return JSON.stringify([args.at(-1) === historyCatalogSql ? standard :
        args.at(-1).includes('json_agg') ? { versions: initial } : state]);
    },
  });
  assert.equal(calls.length, 10);
  assert.deepEqual(calls[0], ['link', '--project-ref', project.projectRef, '--yes']);
  assert.deepEqual(calls[3], ['db', 'push', '--linked', '--dry-run', '--yes']);
  for (const index of [1, 2, 4, 5, 6, 7, 8, 9]) {
    assert.deepEqual(calls[index].slice(0, -1), ['db', 'query', '--linked', '--output', 'json', '--agent', 'no']);
    assert.doesNotMatch(calls[index].at(-1), /\b(insert|update|delete|create|drop|alter|grant|revoke|truncate)\b/i);
  }
  assert.equal(calls[1].at(-1), historyCatalogSql);
  assert.match(calls[2].at(-1), /from supabase_migrations.schema_migrations/);
  assert.match(calls[4].at(-1), /pg_catalog\.pg_c_utf8/);
  assert.equal(calls[5].at(-1), recoveryCatalogSql);
  assert.doesNotMatch(recoveryCatalogSql, /\b(?:from|join)\s+(?:auth|public|storage)\./i);
  assert.equal(calls[6].at(-1), storageInventorySql);
  assert.match(storageInventorySql, /exists \(select from storage\.buckets\) as bucket_rows_present/);
  assert.match(storageInventorySql, /exists \(select from storage\.objects\) as object_rows_present/);
  assert.doesNotMatch(storageInventorySql, /count\(|select [*]|select (?:id|name)/i);
  assert.deepEqual(calls.slice(7).map(args => args.at(-1)), [writerCatalogSql, writerLockInventorySql, cronInventorySql]);
  assert.deepEqual(timeouts, [...Array(7).fill(90_000), 10_000, 10_000, 10_000]);
  assert.doesNotMatch(calls.slice(7).map(args => args.at(-1)).join(' '), /\b(pg_stat_activity|command|usename|query|rolname)\b/i);
  assert.match(output.join(' '), /2026-11-01.*initial worker drain/);
  assert.match(output.join(' '), /Storage catalogs contain entries.*backing objects separately/);
  assert.match(output.join(' '), /unfiltered SELECT access.*grants and RLS on the restored database/);
  assert.match(output.join(' '), /has USAGE on the checked source schemas.*has SELECT access to the checked source sequences/);
  assert.ok(output.includes('Concurrent write or maintenance lock evidence yes'));
  assert.ok(output.includes('Active entries in the local pg_cron catalog yes'));
  assert.ok(output.includes('Unfiltered reads of both Auth identity tables yes'));
  assert.doesNotMatch(output.join(' '), /private|test-only|2026-11-11/);
});

test('hosted preflight executes the real child process adapter with numeric timeouts', {
  skip: process.platform === 'win32',
}, t => {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-preflight-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Only this fictional executable is on the child's PATH. No hosted CLI,
  // credentials or outbound requests are used in this regression.
  const replies = [null, standard, { versions: initial }, null, state, recoveryCatalog,
    emptyStorage, writerCatalog, writerLocks, visibleCron];
  const fake = [
    '#!/bin/sh', 'set -eu', 'step=0', 'if [ -f "$PATH/step" ]; then read -r step < "$PATH/step"; fi',
    'echo "$((step+1))" > "$PATH/step"', 'case "$step" in',
    ...replies.map((row, i) => i === 0 ? '0) test "$1" = link ;;' : i === 3
      ? '3) test "$*" = "db push --linked --dry-run --yes" ;;'
      : `${i}) test "$1 $2" = "db query"; echo '${JSON.stringify([row])}' ;;`),
    '*) exit 1 ;;', 'esac', '',
  ].join('\n');
  writeFileSync(join(directory, 'supabase'), fake, { mode: 0o700, flag: 'wx' });
  const script = `
    import { checkHostedBackend } from ${JSON.stringify(new URL('../scripts/check-hosted-backend.mjs', import.meta.url).href)};
    await checkHostedBackend({ token: 'test-only', request: async () => Response.json({ backups: [] }) });
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { PATH: directory }, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(readFileSync(join(directory, 'step'), 'utf8').trim(), String(replies.length));
  assert.match(output, /Hosted PostgreSQL compatibility check passed/);
  assert.match(output, /Active entries in the local pg_cron catalog yes/);
});

test('recovery inventory checks schema usage, sequence reads and effective table RLS', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role export_reader;
      create schema bill_concierge;
      create table bill_concierge.events (id integer);
      create table bill_concierge.cases (id integer);
      create sequence bill_concierge.fixture_sequence;
      create schema mintea_fixture;
      grant usage on schema bill_concierge to export_reader;
      grant select on bill_concierge.cases to export_reader;
      grant usage on sequence bill_concierge.fixture_sequence to export_reader;
    `);
    async function coverage() {
      await db.exec('set role export_reader');
      try {
        const { rows: [catalog] } = await db.query(recoveryCatalogSql);
        return [catalog.source_schema_usage, catalog.source_tables_readable, catalog.source_sequences_readable];
      } finally {
        await db.exec('reset role');
      }
    }
    assert.deepEqual(await coverage(), [false, false, false]);
    await db.exec('grant select on bill_concierge.events to export_reader');
    assert.deepEqual(await coverage(), [false, true, false], 'sequence USAGE does not grant SELECT');
    await db.exec(`
      grant usage on schema mintea_fixture to export_reader;
      grant select on sequence bill_concierge.fixture_sequence to export_reader;
    `);
    assert.deepEqual(await coverage(), [true, true, true]);
    await db.exec('alter table bill_concierge.cases enable row level security');
    assert.deepEqual(await coverage(), [true, false, true], 'table grants do not guarantee unfiltered recovery');
  } finally {
    await db.close();
  }
});

test('Storage inventory distinguishes bucket settings from object rows and identifies active RLS', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role export_reader;
      create schema storage;
      create table storage.buckets (id text primary key);
      create table storage.objects (id text primary key, bucket_id text references storage.buckets(id));
      grant usage on schema storage to export_reader;
      grant select on storage.buckets, storage.objects to export_reader;
    `);
    const inventory = async () => (await db.query(storageInventorySql)).rows[0];
    assert.deepEqual(await inventory(), emptyStorage);
    await db.exec("insert into storage.buckets values ('fixture-bucket')");
    assert.deepEqual(await inventory(), bucketOnly);
    await db.exec("insert into storage.objects values ('fixture-object', 'fixture-bucket')");
    assert.deepEqual(await inventory(), { ...bucketOnly, object_rows_present: true });

    await db.exec('alter table storage.objects enable row level security; set role export_reader');
    assert.deepEqual(await inventory(), { ...bucketOnly, storage_unfiltered: false });
    await db.exec('reset role; alter table storage.objects disable row level security; alter table storage.buckets enable row level security; set role export_reader');
    assert.deepEqual(await inventory(), { ...emptyStorage, storage_unfiltered: false, object_rows_present: true });
  } finally {
    await db.close();
  }
});

test('history distinguishes remote versions, missing earlier files and known objects without printing unknown fields', () => {
  const output = [];
  const row = { versions: ['20260727000100', '20260809000300'], family_views: true, unrelated: 'private' };
  assert.throws(() => checkMigrationHistory(args => JSON.stringify({
    rows: [args.at(-1) === historyCatalogSql ? { ...standard, notification_states: false, notifications: false, family_views: true } : row],
  }), message => output.push(message)), /Unexpected migration history/);
  assert.equal(output[1], 'Hosted-only versions 20260809000300');
  assert.match(output[2], /^Gaps in hosted history 20260727000200/);
  assert.equal(output[3], 'Detected legacy objects family_views');
  assert.throws(() => checkMigrationHistory(() => JSON.stringify([{ versions: ['private'] }]), assert.fail), /Unexpected migration/);
});

test('preflight distinguishes missing backup access from a rejected credential and suppresses CLI output', async () => {
  const log = () => {};
  const rejected = async () => new Response(null, { status: 401 });
  await assert.rejects(checkHostedBackend({ token, request: rejected, run: assert.fail, log }), /rejected the deployment token/);
  await assert.rejects(checkHostedBackend({ token: '', request: assert.fail, run: assert.fail, log }), /access token is missing/);
  const request = async () => new Response(null, { status: 403 });
  const output = [];
  await assert.rejects(checkHostedBackend({
    token, request, log: row => output.push(row),
    run() { throw Object.assign(new Error('private'), { stderr: 'password authentication failed: private' }); },
  }), { message: 'Supabase failed the project link. Check database authentication.' });
  assert.deepEqual(output, ['Backup metadata was unavailable. Confirm a recovery point separately.']);
});

test('manual database checks cannot run deployment jobs or displace a pending main release', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(workflow, /workflow_dispatch:[\s\S]*backend_preflight:[\s\S]*type: boolean/);
  assert.match(workflow, /inputs.backend_preflight && format\('preflight-\{0\}', github.ref\) \|\| github.ref/);
  const check = workflow.split('  backend-preflight:\n')[1].split('  migrations:\n')[0];
  assert.match(check, /github\.event_name == 'workflow_dispatch' && inputs.backend_preflight/);
  assert.match(check, /github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/);
  const condition = check.split('    if: >-')[1].split('    runs-on:')[0];
  assert.match(condition, /github\.ref_type == 'branch' && github\.ref_protected && github\.ref == 'refs\/heads\/main'\s*$/);
  assert.doesNotMatch(condition, /\|\|/);
  assert.match(check, /run: node scripts\/check-hosted-backend\.mjs/);
  assert.doesNotMatch(check, /run: .*deploy-backend/);
  for (const job of ['deploy', 'deploy-functions']) {
    const section = workflow.split('\n  ' + job + ':\n')[1].split('    runs-on:')[0];
    assert.match(section, /if: inputs.backend_preflight != true && !inputs.staging_revision && github.ref == 'refs\/heads\/main'/);
  }
});

test('only protected main backend jobs select the dedicated GitHub environment and deployment credential', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const jobs = workflow.split('\njobs:\n')[1].split(/\n(?=  [a-z][a-z-]+:\n)/).filter(Boolean);
  const access = jobs.filter(job => job.includes('secrets.SUPABASE_ACCESS_TOKEN'));
  assert.deepEqual(access.map(job => job.trimStart().split(':')[0]), ['backend-preflight', 'deploy-functions']);
  assert.deepEqual(jobs.filter(job => job.includes('environment: mintea-backend')), access);
  for (const job of access) {
    assert.match(job, /^    environment: mintea-backend$/m);
    const condition = job.split('    if:')[1].split('    runs-on:')[0];
    assert.match(condition, /github\.ref_protected/);
    assert.match(condition, /github\.ref == 'refs\/heads\/main'/);
    assert.doesNotMatch(condition, /\|\|/);
    assert.match(job, /uses: actions\/checkout@[^\n]+\n        with:\n          persist-credentials: false/);
    assert.equal(job.match(/secrets\.SUPABASE_ACCESS_TOKEN/g)?.length, 1);
  }
});

test('only an owner dispatch on protected main can supply either recovery decision and permit web publication', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const deployment = workflow.split('\n  deploy-functions:\n')[1];
  assert.match(workflow, /backup_deferred_revision:\s+description: .*data loss.*without a verified backup\s+type: string\s+required: false/);
  assert.match(deployment, /needs: \[build, migrations, mobile\]/);
  assert.match(deployment, /MINTEA_BACKUP_DEFERRED_REVISION: >-\s+\$\{\{ github\.event_name == 'workflow_dispatch' && github\.ref_protected &&\s+github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner &&\s+inputs\.backup_deferred_revision \|\| '' \}\}/);
  assert.doesNotMatch(workflow.split('\n  deploy-functions:\n')[0], /MINTEA_(?:BACKUP_DEFERRED|RECOVERY)_REVISION/);
  assert.match(deployment, /deployed: \$\{\{ steps\.rollout\.outputs\.deployed \}\}/);
  for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY']) {
    assert.ok(deployment.includes(name + ': ${{ secrets.' + name + ' }}'));
  }
  assert.match(deployment, /id: rollout\s+env:\s+MINTEA_RECOVERY_REVISION: >-\s+\$\{\{ github\.event_name == 'workflow_dispatch' && github\.ref_protected &&\s+github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner &&\s+inputs\.recovery_revision \|\| '' \}\}/);
  assert.match(deployment, /if sh scripts\/check-current-main.sh --report-superseded-push; then\s+node scripts\/deploy-backend.mjs/);
  const web = workflow.split('\n  deploy:\n')[1].split('    runs-on:')[0];
  assert.match(web, /&& needs\.deploy-functions\.outputs\.deployed == 'true'/);
});

const bridgeReady = {
  routine_signatures: true, archive_relations: true, trigger_layout: true, policy_layout: true,
  migration_permissions: true, archive_permissions: true,
};

const deployedEnv = { GITHUB_SHA: 'a'.repeat(40) };
function inventoryFixture({ populated = true, catalog = recoveryCatalog, storage = emptyStorage, writer = writerCatalog,
  locks = writerLocks, cron = visibleCron, published, snapshot, env = deployedEnv,
  request = async () => new Response(null, { status: 403 }),
} = {}) {
  const calls = [], output = [];
  const check = () => checkHostedBackend({
    token, request, env, log: line => output.push(line),
    run: args => {
      const sql = args.at(-1);
      calls.push(sql);
      if (args[0] === 'link') return '';
      if (args[0] === 'db' && args[1] === 'push') {
        assert.ok(args.includes('--dry-run'));
        return '';
      }
      if (published !== undefined) {
        if (sql === historyCatalogSql) return JSON.stringify([standard]);
        if (sql.includes('json_agg(version')) return JSON.stringify([{ versions: canonicalVersions }]);
        if (sql.includes('postgres_17_or_later')) return JSON.stringify([{ ...state, upgraded: true, protected: true }]);
        if (sql.includes('as published') && !sql.includes('as published_hold')) return JSON.stringify([{ published }]);
      }
      if (sql === historyCatalogSql) return JSON.stringify([populated ? preview : { ...standard, ledger: false }]);
      if (sql === legacyBridgeCatalogSql) return JSON.stringify([bridgeReady]);
      if (sql.includes('json_agg(version')) return JSON.stringify([{ versions: mixed }]);
      if (sql.includes('postgres_17_or_later')) return JSON.stringify([{ ...state, populated }]);
      const results = new Map([
        [recoveryCatalogSql, catalog], [storageInventorySql, storage],
        [writerCatalogSql, writer], [writerLockInventorySql, locks], [cronInventorySql, cron],
        [publishedLaunchSql(deployedEnv), snapshot],
      ]);
      if (results.has(sql)) {
        const flags = results.get(sql);
        if (flags instanceof Error) throw flags;
        return typeof flags === 'string' ? flags : JSON.stringify([flags]);
      }
      assert.fail('Unexpected preflight command');
    },
  });
  return { check, calls, output };
}

test('hosted preflight rechecks the exact published revision and settings without releasing or editing anything', async () => {
  const sql = publishedLaunchSql(deployedEnv);
  assert.doesNotMatch(sql, /\b(insert|update|delete|create|drop|alter|grant|revoke|truncate)\b/i);
  for (const published of [undefined, false]) {
    const previous = inventoryFixture({ published });
    await previous.check();
    assert.ok(!previous.calls.includes(sql));
    assert.match(previous.output.join(' '), /Launch settings are unverified/);
  }
  const current = inventoryFixture({ published: true, snapshot: JSON.stringify({ rows: [{ published_hold: true, details: 'private-fixture' }] }) });
  await current.check();
  assert.equal(current.calls.filter(entry => entry === sql).length, 1);
  assert.match(current.output.join(' '), /revision and launch settings matched/);
  assert.doesNotMatch(current.output.join(' '), /private-fixture/);
  for (const snapshot of [
    { published_hold: false }, { published_hold: 'true' }, {}, '[]', 'private-fixture',
    new Error('private-fixture'), '[{"published_hold":true},{"published_hold":true}]',
  ]) {
    const unavailable = inventoryFixture({ published: true, snapshot });
    await assert.rejects(unavailable.check(), /^Error: Could not verify the published backend revision and launch settings\.$/);
    assert.doesNotMatch(unavailable.output.join(' '), /private-fixture|compatibility check passed/);
  }
  const invalid = inventoryFixture({ published: true, env: { GITHUB_SHA: 'private-fixture' } });
  await assert.rejects(invalid.check(), /Could not verify the published backend revision/);
  assert.ok(invalid.calls.every(entry => !entry.includes('private-fixture')));
});

test('writer preflight distinguishes visible evidence, a filtered negative and an absent local scheduler', async () => {
  for (const [cron, expected] of [
    [{ cron_unfiltered: true, active_jobs_visible: false }, 'no'],
    [{ cron_unfiltered: false, active_jobs_visible: false }, 'unknown'],
    [{ cron_unfiltered: false, active_jobs_visible: true }, 'yes'],
  ]) {
    const { check, output } = inventoryFixture({ cron });
    await check();
    assert.ok(output.includes(`Active entries in the local pg_cron catalog ${expected}`));
  }

  const standby = inventoryFixture({
    writer: { in_recovery: true, transaction_read_only: true, cron_installed: false, auth_unfiltered: false },
    locks: { write_or_maintenance_locks: false },
  });
  await standby.check();
  assert.ok(!standby.calls.includes(cronInventorySql));
  for (const line of [
    'Connected PostgreSQL server in recovery yes', 'Preflight transaction read-only yes',
    'Concurrent write or maintenance lock evidence no', 'Local pg_cron extension installed no',
    'Active entries in the local pg_cron catalog no', 'Unfiltered reads of both Auth identity tables no',
    'Writer inventory is a point-in-time observation. Verify a continuous writer pause separately.',
  ]) assert.ok(standby.output.includes(line), line);
});

test('optional writer probe failures stay unknown and never fail the preflight or expose transport details', async () => {
  const { check, output } = inventoryFixture({
    writer: '[{"in_recovery": false, "detail": "private-fixture"}]',
    locks: Object.assign(new Error('private-fixture lock read'), { stderr: 'private-fixture trace' }),
  });
  await check();
  for (const line of [
    'Connected PostgreSQL server in recovery unknown', 'Preflight transaction read-only unknown',
    'Concurrent write or maintenance lock evidence unknown', 'Local pg_cron extension installed unknown',
    'Active entries in the local pg_cron catalog unknown', 'Unfiltered reads of both Auth identity tables unknown',
    'Hosted PostgreSQL compatibility check passed.',
  ]) assert.ok(output.includes(line), line);
  assert.doesNotMatch(output.join(' '), /private-fixture/);

  const unreadableCron = inventoryFixture({ cron: new Error('private-fixture scheduler catalog') });
  await unreadableCron.check();
  assert.ok(unreadableCron.output.includes('Local pg_cron extension installed yes'));
  assert.ok(unreadableCron.output.includes('Active entries in the local pg_cron catalog unknown'));
  assert.ok(unreadableCron.output.includes('Concurrent write or maintenance lock evidence yes'));
  assert.doesNotMatch(unreadableCron.output.join(' '), /private-fixture/);
});

test('timed-out or malformed backup metadata leaves the read-only preflight available', async () => {
  for (const request of [
    async () => { throw new DOMException('private-fixture response', 'TimeoutError'); },
    async () => new Response('private-fixture body', { status: 200 }),
    async () => Response.json({ backups: 'private-fixture inventory' }),
  ]) {
    const { check, calls, output } = inventoryFixture({ request });
    await check();
    assert.equal(calls.includes(recoveryCatalogSql), true);
    assert.equal(calls.includes(storageInventorySql), true);
    assert.equal(output[0], 'Backup metadata was unavailable. Confirm a recovery point separately.');
    assert.match(output.join(' '), /Hosted PostgreSQL compatibility check passed/);
    assert.doesNotMatch(output.join(' '), /private-fixture|No completed backup was visible/);
  }
  const empty = inventoryFixture({ request: async () => Response.json({ backups: [] }) });
  await empty.check();
  assert.equal(empty.output[0], 'No completed backup was visible. Confirm a recovery point separately.');
});

test('recovery inventory distinguishes empty Storage, bucket settings, absent catalogs and incomplete source access', async () => {
  const populated = inventoryFixture({ catalog: { ...recoveryCatalog,
    source_schema_usage: false, source_tables_readable: false, source_sequences_readable: false, standard_roles_present: false } });
  await populated.check();
  assert.match(populated.output.join(' '), /Hosted history contains 22 migrations/);
  assert.match(populated.output.join(' '), /Storage catalogs appear empty.*Confirm external Storage coverage/);
  assert.match(populated.output.join(' '), /lacks unfiltered SELECT access.*roles are absent.*RLS on the restored database/);
  assert.match(populated.output.join(' '), /lacks USAGE on some checked source schemas.*lacks SELECT access to some checked source sequences/);

  const configured = inventoryFixture({ storage: { ...bucketOnly, details: 'private-fixture' } });
  await configured.check();
  assert.match(configured.output.join(' '), /Storage buckets are configured.*unfiltered object inventory is empty/);
  assert.doesNotMatch(configured.output.join(' '), /private-fixture|Storage catalogs appear empty|backing objects separately/);

  const fresh = inventoryFixture({ populated: false,
    catalog: { ...recoveryCatalog, buckets_present: false, objects_present: false, storage_readable: false } });
  await fresh.check();
  assert.equal(fresh.calls.includes(storageInventorySql), false);
  assert.match(fresh.output.join(' '), /Storage catalogs are absent.*initial account schema is absent/);
});

test('unreadable or ambiguous recovery inventories fail without reporting data or inferring empty Storage', async () => {
  for (const [options, expected, readsStorage] of [
    [{ catalog: 'invalid private-fixture SQL output' }, /hosted recovery inventory/, false],
    [{ catalog: { ...recoveryCatalog, source_schema_usage: undefined } }, /hosted recovery inventory/, false],
    [{ catalog: { ...recoveryCatalog, source_tables_readable: null } }, /hosted recovery inventory/, false],
    [{ catalog: { ...recoveryCatalog, source_sequences_readable: null } }, /hosted recovery inventory/, false],
    [{ catalog: { ...recoveryCatalog, auth_present: false } }, /hosted Auth recovery inventory/, false],
    [{ catalog: { ...recoveryCatalog, objects_present: false } }, /Storage inventory is incomplete/, false],
    [{ catalog: { ...recoveryCatalog, buckets_present: false } }, /Storage inventory is incomplete/, false],
    [{ catalog: { ...recoveryCatalog, storage_readable: false } }, /Storage inventory is incomplete/, false],
    [{ storage: { ...emptyStorage, storage_unfiltered: false } }, /Storage inventory is incomplete/, true],
    [{ storage: { ...emptyStorage, bucket_rows_present: null } }, /hosted recovery inventory/, true],
    [{ storage: { ...bucketOnly, object_rows_present: undefined } }, /hosted recovery inventory/, true],
    [{ storage: { ...emptyStorage, object_rows_present: true } }, /Storage inventory is incomplete/, true],
    [{ storage: Object.assign(new Error('private-fixture error'), { stderr: 'private-fixture trace' }) }, /hosted recovery inventory/, true],
  ]) {
    const { check, calls, output } = inventoryFixture(options);
    await assert.rejects(check(), expected);
    assert.equal(calls.includes(storageInventorySql), readsStorage);
    assert.doesNotMatch(output.join(' '), /private-fixture|appear empty|compatibility check passed/);
  }
});

function inspect(row, versions) {
  return checkMigrationHistory(args => {
    if (args.at(-1) === historyCatalogSql) return JSON.stringify([row]);
    if (args.at(-1) === legacyBridgeCatalogSql) return JSON.stringify([bridgeReady]);
    return JSON.stringify([{ versions }]);
  });
}

test('migration plans require a contiguous ledger and the matching phase of the Family upgrade', () => {
  assert.deepEqual(inspect({ ...standard, ledger: false }, []), { legacy: false, count: 0, latest: null, complete: false });
  assert.deepEqual(inspect(standard, initial), { legacy: false, count: initial.length, latest: initial.at(-1), complete: false });
  assert.deepEqual(inspect(standard, canonicalVersions), { legacy: false, count: canonicalVersions.length, latest: canonicalVersions.at(-1), complete: true });
  assert.deepEqual(inspect(preview, mixed), { legacy: true, count: 22, latest: mixed.at(-1), complete: false });
  assert.deepEqual(inspect(preview, completed.slice(0, 23)), { legacy: true, count: 23, latest: completed[22], complete: false });
  assert.deepEqual(inspect(reconciled, completed.slice(0, 24)), { legacy: true, count: 24, latest: completed[23], complete: false });
  assert.deepEqual(inspect(reconciled, completed), { legacy: true, count: completed.length, latest: completed.at(-1), complete: true });
  for (const [row, versions] of [
    [standard, ['private']], [standard, initial.slice(1)], [preview, mixed.slice(0, -1)],
    [preview, mixed.filter(v => v !== '20260809000400')], [preview, [...mixed, '20260809000601']],
    [preview, [...mixed, mixed.at(-1)]], [preview, initial], [standard, mixed], [reconciled, mixed],
    [preview, completed], [reconciled, canonicalVersions], [{ ...preview, definitions_match: false }, mixed],
    [{ ...preview, notifications: false }, mixed], [{ ...preview, owner_controls: false }, mixed],
    [{ ...reconciled, public_legacy: true }, completed], [{ ...reconciled, archive_private: false }, completed],
    [{ ...preview, can_install_erasure: false }, mixed], [{ ...reconciled, erasure_installed: false }, completed],
    [{ ...reconciled, archive_private: undefined }, completed], [{ ...standard, contributions: true }, initial],
  ]) assert.throws(() => inspect(row, versions), /Unexpected migration/);
});

test('a Family incompatibility stops the initial deployment before the migration dry run or maintenance', async () => {
  const output = [], calls = [];
  const run = args => {
    calls.push(args);
    if (args[0] === 'link') return '';
    if (args.at(-1) === historyCatalogSql) return JSON.stringify([preview]);
    if (args.at(-1) === legacyBridgeCatalogSql) {
      return JSON.stringify([{ ...bridgeReady, trigger_layout: false, policy_layout: false, details: 'private' }]);
    }
    if (args.at(-1).includes('json_agg')) return JSON.stringify([{ versions: mixed }]);
    assert.fail('The deployment reached a step after preflight.');
  };
  const error = { message: 'Unexpected migration catalog. Check Family preview trigger definitions, row policies.' };
  await assert.rejects(checkHostedBackend({
    token, request: async () => new Response(null, { status: 403 }),
    log: message => output.push(message), run,
  }), error);
  await assert.rejects(deployBackend({
    run, check: assert.fail, checkMain: assert.fail, wait: assert.fail, env: { GITHUB_SHA: 'a'.repeat(40) },
  }), error);
  assert.equal(calls.length, 8);
  assert.deepEqual(calls.slice(0, 4), calls.slice(4));
  assert.deepEqual(calls[3].slice(0, -1), ['db', 'query', '--linked', '--output', 'json', '--agent', 'no']);
  assert.doesNotMatch(calls[3].at(-1).replace(/'[^']*'/g, ''), /\b(insert|update|delete|create|alter|grant|revoke|truncate)\b/i);
  assert.doesNotMatch(output.join(' '), /private|test-only/);
});

test('the initial Family rollout rechecks history and main before holding writes, then checks main again before pushing', async () => {
  const revision = 'a'.repeat(40);
  const staleMain = 'The deployment checkout is no longer the current main revision.';
  for (const { failure, message, held } of [
    { failure: 'history changed', message: 'The migration history changed after the dry run. Recheck the deployment.', held: false },
    { failure: 'history unavailable', message: 'Fixture could not read the migration history.', held: false },
    { failure: 'main moved before hold', message: staleMain, held: false },
    { failure: 'main moved after hold', message: staleMain, held: true },
  ]) {
    const steps = [];
    let historyReads = 0;
    const run = (args) => {
      const sql = args.at(-1);
      if (args[0] === 'link') return '';
      if (sql === historyCatalogSql) return JSON.stringify([preview]);
      if (sql === legacyBridgeCatalogSql) return JSON.stringify([bridgeReady]);
      if (sql.includes('json_agg(version')) {
        if (++historyReads === 1) return JSON.stringify([{ versions: mixed }]);
        steps.push('recheck history');
        if (failure === 'history unavailable') throw new Error(message);
        const versions = failure === 'history changed' ? completed.slice(0, mixed.length + 1) : mixed;
        return JSON.stringify([{ versions }]);
      }
      if (sql.includes('postgres_17_or_later')) return JSON.stringify([state]);
      if (args[0] === 'db' && args[1] === 'push') {
        assert.ok(args.includes('--dry-run'), 'No migration push after a failed check');
        steps.push('dry run');
      } else if (args[0] === 'functions') {
        assert.ok(args.includes('plaid-webhook'), 'Only the legacy pause should deploy');
        steps.push('pause');
      } else if (args.includes('--file')) {
        assert.equal(sql, 'scripts/release/hold-writes.sql');
        steps.push('hold writes');
      } else assert.fail('Unexpected rollout command: ' + args.slice(0, 2).join(' '));
      return '';
    };
    const checkMain = () => {
      if ((failure === 'main moved before hold' && historyReads === 2) ||
          (failure === 'main moved after hold' && steps.includes('hold writes'))) throw new Error(staleMain);
    };
    await assert.rejects(deployBackend({
      run, checkMain, env: { GITHUB_SHA: revision, MINTEA_RECOVERY_REVISION: revision,
        EXPO_PUBLIC_SUPABASE_URL: 'https://' + project.projectRef + '.supabase.co',
        EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture' },
      request: async url => {
        assert.equal(url, 'https://' + project.projectRef + '.supabase.co/auth/v1/settings');
        return Response.json({ disable_signup: true, mailer_autoconfirm: false, external: { email: true, anonymous_users: false } });
      },
      check: async () => { steps.push('verify pause'); return true; },
      wait: async (ms) => { steps.push(ms); },
    }), { message });
    assert.deepEqual(steps, ['dry run', 'pause', 'verify pause', 420000, 'verify pause', 'recheck history',
      ...(held ? ['hold writes'] : [])], failure);
  }
});

test('the linked dry run and push see only guarded history markers and clean up on errors', () => {
  for (const dryRun of [true, false]) {
    const canonical = [];
    pushMigrations(args => canonical.push(args), inspect(standard, initial), dryRun);
    assert.deepEqual(canonical, [['db', 'push', '--linked', ...(dryRun ? ['--dry-run'] : []), '--yes']]);
    for (const failure of [null, 'link', 'push']) {
      let dir;
      const run = args => {
        assert.equal(args.at(-2), '--workdir');
        const root = args.at(-1);
        if (args[0] === 'link') {
          dir = root;
          assert.deepEqual(args.slice(0, 4), ['link', '--project-ref', project.projectRef, '--yes']);
          if (failure === 'link') throw new Error('link stopped');
          return;
        }
        assert.equal(dir, root);
        assert.deepEqual(args.slice(0, -2), canonical[0]);
        const base = join(dir, 'supabase');
        const migrations = join(base, 'migrations');
        assert.deepEqual(readdirSync(base).sort(), ['config.toml', 'migrations', 'templates']);
        assert.deepEqual(readdirSync(migrations).map(name => name.slice(0, 14)).sort(), completed);
        for (const name of legacyFiles) {
          const guard = readFileSync(join(migrations, name), 'utf8');
          assert.match(guard, /^do \$\$ begin raise exception 'Historical Family migrations cannot be replayed'; end \$\$;\n$/);
          assert.equal(existsSync(join('supabase', 'migrations', name)), false);
        }
        const bridge = '20260809000800_reconcile_legacy_family_schema.sql';
        assert.deepEqual(readFileSync(join(migrations, bridge)), readFileSync(join('supabase', 'migrations', bridge)));
        if (failure === 'push') throw new Error('push stopped');
      };
      const apply = () => pushMigrations(run, inspect(preview, mixed), dryRun);
      if (failure) assert.throws(apply, new RegExp(failure + ' stopped'));
      else apply();
      assert.ok(dir && !existsSync(dir));
    }
  }
});
