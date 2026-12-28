#!/usr/bin/env node
// Manual CI preflight. Never print credentials, backup URLs or raw CLI output.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkBackendTarget } from './deploy-backend.mjs';
import { launchHoldSql } from './release/launch-scope.mjs';
import { release, releaseRevision } from './verify-production-readiness.mjs';
import project from './production-supabase.json' with { type: 'json' };

export const recoveryCatalogSql = `
  with source_schemas as (
    select oid, pg_catalog.has_schema_privilege(oid, 'USAGE') as usable
    from pg_catalog.pg_namespace
    where nspname in ('public', 'auth', 'storage', 'supabase_migrations', 'bill_concierge')
      or pg_catalog.starts_with(nspname::text, 'mintea_')
  ), source_tables as (
    select relation.oid,
      source.usable
        and pg_catalog.has_table_privilege(relation.oid, 'SELECT')
        and not pg_catalog.row_security_active(relation.oid::regclass) as readable
    from pg_catalog.pg_class relation
    join source_schemas source on source.oid = relation.relnamespace
    where relation.relkind in ('r', 'p')
  ), source_sequences as (
    select source.usable and pg_catalog.has_sequence_privilege(relation.oid, 'SELECT') as readable
    from pg_catalog.pg_class relation
    join source_schemas source on source.oid = relation.relnamespace
    where relation.relkind = 'S'
  )
  select pg_catalog.to_regclass('auth.users') is not null as auth_present,
    pg_catalog.to_regclass('storage.buckets') is not null as buckets_present,
    pg_catalog.to_regclass('storage.objects') is not null as objects_present,
    coalesce((select readable from source_tables where oid = pg_catalog.to_regclass('storage.buckets')), false)
      and coalesce((select readable from source_tables where oid = pg_catalog.to_regclass('storage.objects')), false)
      as storage_readable,
    not exists (select from source_schemas where not usable) as source_schema_usage,
    not exists (select from source_tables where not readable) as source_tables_readable,
    not exists (select from source_sequences where not readable) as source_sequences_readable,
    not exists (
      select from (values ('anon'), ('authenticated'), ('authenticator'), ('service_role'),
        ('supabase_auth_admin'), ('supabase_storage_admin')) as expected(name)
      where pg_catalog.to_regrole(expected.name) is null
    ) as standard_roles_present
`;

export const storageInventorySql = `
  select not pg_catalog.row_security_active('storage.buckets'::regclass)
      and not pg_catalog.row_security_active('storage.objects'::regclass) as storage_unfiltered,
    exists (select from storage.buckets) as bucket_rows_present,
    exists (select from storage.objects) as object_rows_present
`;

export const writerCatalogSql = `
  select pg_catalog.pg_is_in_recovery() as in_recovery,
    pg_catalog.current_setting('transaction_read_only') = 'on' as transaction_read_only,
    exists (select from pg_catalog.pg_extension where extname = 'pg_cron') as cron_installed,
    not exists (
      select from (values ('users'), ('identities')) as required(table_name)
      where not exists (
        select from pg_catalog.pg_class relation
        join pg_catalog.pg_namespace source on source.oid = relation.relnamespace
        where source.nspname = 'auth' and relation.relname = required.table_name
          and relation.relkind in ('r', 'p')
          and pg_catalog.has_schema_privilege(source.oid, 'USAGE')
          and pg_catalog.has_table_privilege(relation.oid, 'SELECT')
          and not pg_catalog.row_security_active(relation.oid::regclass)
      )
    ) as auth_unfiltered
`;

export const cronInventorySql = `
  select not pg_catalog.row_security_active('cron.job'::regclass) as cron_unfiltered,
    exists (select from cron.job where active) as active_jobs_visible
`;

export const writerLockInventorySql = `
  select exists (
    select from pg_catalog.pg_locks
    where database = (select oid from pg_catalog.pg_database where datname = pg_catalog.current_database())
      and pid is distinct from pg_catalog.pg_backend_pid()
      and locktype = 'relation'
      and mode in ('RowExclusiveLock', 'ShareUpdateExclusiveLock', 'ShareLock',
        'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')
  ) as write_or_maintenance_locks
`;

function runCli(args, timeout = 90_000) {
  return execFileSync('supabase', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout,
  });
}

function readInventoryFlags(run, sql, fields) {
  try {
    const result = JSON.parse(run(['db', 'query', '--linked', '--output', 'json', '--agent', 'no', sql]));
    const rows = Array.isArray(result) ? result : result?.rows;
    if (Array.isArray(rows) && rows.length === 1 && fields.every(key => typeof rows[0]?.[key] === 'boolean')) {
      return rows[0];
    }
  } catch {
    // Report the missing verification without SQL, values or server output.
  }
  throw new Error('Could not verify the hosted recovery inventory.');
}

function readOptionalInventoryFlags(run, sql, fields) {
  try {
    return readInventoryFlags(run, sql, fields);
  } catch {
    return {};
  }
}

function reportWriterInventory(run, log) {
  const catalog = readOptionalInventoryFlags(run, writerCatalogSql, [
    'in_recovery', 'transaction_read_only', 'cron_installed', 'auth_unfiltered',
  ]);
  const locks = readOptionalInventoryFlags(run, writerLockInventorySql, ['write_or_maintenance_locks']);
  let activeJobs = catalog.cron_installed === false ? false : undefined;
  if (catalog.cron_installed) {
    const cron = readOptionalInventoryFlags(run, cronInventorySql, ['cron_unfiltered', 'active_jobs_visible']);
    if (cron.active_jobs_visible || cron.cron_unfiltered) activeJobs = cron.active_jobs_visible;
  }

  const report = (label, observation) => {
    const value = observation === undefined ? 'unknown' : observation ? 'yes' : 'no';
    log(`${label} ${value}`);
  };
  log('Writer inventory is a point-in-time observation. Verify a continuous writer pause separately.');
  report('Connected PostgreSQL server in recovery', catalog.in_recovery);
  report('Preflight transaction read-only', catalog.transaction_read_only);
  report('Concurrent write or maintenance lock evidence', locks.write_or_maintenance_locks);
  report('Local pg_cron extension installed', catalog.cron_installed);
  report('Active entries in the local pg_cron catalog', activeJobs);
  report('Unfiltered reads of both Auth identity tables', catalog.auth_unfiltered);
}

function checkRecoveryInventory(run, log, populated) {
  const inventory = readInventoryFlags(run, recoveryCatalogSql, [
    'auth_present', 'buckets_present', 'objects_present', 'storage_readable',
    'source_schema_usage', 'source_tables_readable', 'source_sequences_readable', 'standard_roles_present',
  ]);
  if (populated && !inventory.auth_present) throw new Error('Could not verify the hosted Auth recovery inventory.');

  if (inventory.buckets_present || inventory.objects_present) {
    if (!inventory.buckets_present || !inventory.objects_present || !inventory.storage_readable) {
      throw new Error('The linked Storage inventory is incomplete or unreadable.');
    }
    const storage = readInventoryFlags(run, storageInventorySql, ['storage_unfiltered', 'bucket_rows_present', 'object_rows_present']);
    if (!storage.storage_unfiltered || (storage.object_rows_present && !storage.bucket_rows_present)) {
      throw new Error('The linked Storage inventory is incomplete or unreadable.');
    }
    if (storage.object_rows_present) {
      log('Storage catalogs contain entries. Verify bucket settings and the backing objects separately.');
    } else if (storage.bucket_rows_present) {
      log('Storage buckets are configured. The unfiltered object inventory is empty. Verify bucket settings and confirm external Storage coverage separately.');
    } else {
      log('Storage catalogs appear empty. Confirm external Storage coverage separately.');
    }
  } else {
    log('Storage catalogs are absent. Confirm external Storage coverage separately.');
  }

  log(inventory.source_schema_usage
    ? 'The linked role has USAGE on the checked source schemas.'
    : 'The linked role lacks USAGE on some checked source schemas. Verify export permissions separately.');
  log(inventory.source_tables_readable
    ? 'The linked role has unfiltered SELECT access to the checked source tables.'
    : 'The linked role lacks unfiltered SELECT access to some checked source tables. Verify export permissions separately.');
  log(inventory.source_sequences_readable
    ? 'The linked role has SELECT access to the checked source sequences.'
    : 'The linked role lacks SELECT access to some checked source sequences. Verify export permissions separately.');
  log(inventory.standard_roles_present
    ? 'The expected API and service roles are present. Verify their grants and RLS on the restored database.'
    : 'Some expected API or service roles are absent. Verify roles, grants, and RLS on the restored database.');
}

// The revision may still match when an operator has reopened a feature.
// Read that revision and the current settings in one statement. The only
// parameter is a validated full commit. No operator or customer rows leave SQL.
export function publishedLaunchSql(env) {
  const revision = releaseRevision(env);
  return `
    select (not pg_catalog.row_security_active('mintea_deploy.backend'::regclass)
      and (select count(*) = 1 and bool_and(singleton and contract = '${release}'
        and revision is not distinct from '${revision}') from mintea_deploy.backend)
      and (${launchHoldSql})) is true as published_hold
  `;
}

function checkPublishedLaunch(run, state, env, log) {
  if (!state.published || !state.plan.complete || state.plan.latest !== release) {
    log('Launch settings are unverified. This database has no publication on the complete candidate schema.');
    return;
  }
  try {
    const flags = readInventoryFlags(run, publishedLaunchSql(env), ['published_hold']);
    if (flags.published_hold) {
      log('The published backend revision and launch settings matched at this check. Verify public Auth and schedules separately.');
      return;
    }
  } catch {
    // Do not expose SQL, operator settings, credential details or remote errors.
  }
  throw new Error('Could not verify the published backend revision and launch settings.');
}

export async function checkHostedBackend({ token, request = fetch, run = runCli, log = console.log, env = process.env }) {
  if (!token) throw new Error('The Supabase access token is missing.');
  let response;
  let metadata;
  try {
    response = await request(`https://api.supabase.com/v1/projects/${project.projectRef}/database/backups`, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) metadata = await response.json();
  } catch {
    // Backup metadata is optional. Keep transport and response details private.
  }
  if (response?.status === 401) throw new Error('Supabase rejected the deployment token.');
  if (Array.isArray(metadata?.backups)) {
    const times = metadata.backups
      .filter(item => item?.status === 'COMPLETED')
      .map(item => Date.parse(item.inserted_at))
      .filter(Number.isFinite);
    log(times.length ? 'Latest completed backup recorded at ' + new Date(Math.max(...times)).toISOString()
      : 'No completed backup was visible. Confirm a recovery point separately.');
    if (metadata?.pitr_enabled === true) log('Point-in-time recovery is enabled.');
  } else {
    log('Backup metadata was unavailable. Confirm a recovery point separately.');
  }

  const checkedRun = (args, timeout) => {
    const step = args[0] === 'link' ? 'project link' : args[1] === 'push' ? 'migration dry run' : 'catalog check';
    try {
      return run(args, timeout);
    } catch (error) {
      const reason = String(error.stderr ?? '');
      const hint = /unauthorized|invalid access token|invalid jwt/i.test(reason) ? ' Check the deployment token.'
        : /password authentication|failed SASL|database password/i.test(reason) ? ' Check database authentication.'
        : /remote migration|migration history/i.test(reason) ? ' Compare the hosted and local migration histories.' : '';
      throw new Error('Supabase failed the ' + step + '.' + hint);
    }
  };
  // checkBackendTarget passes a boolean capture-output flag as its second
  // argument. The hosted CLI always captures output and expects milliseconds.
  const standardRun = args => checkedRun(args, 90_000);
  const state = checkBackendTarget(standardRun, log);
  checkRecoveryInventory(standardRun, log, state.populated);
  reportWriterInventory(args => checkedRun(args, 10_000), log);
  checkPublishedLaunch(standardRun, state, env, log);
  log('Hosted PostgreSQL compatibility check passed.');
  log('Verified the project, migration plan, PostgreSQL collation and gateway configuration.');
  if (!state.populated) log('The initial account schema is absent.');
  else if (state.needsHold) log('The initial worker drain and legacy write guard are required.');
  else if (!state.published) log('An unpublished deployment requires a full legacy worker drain before retrying.');
  else log(state.exchange_fenced ? 'The bank authorization upgrade is present.' : 'Bank authorization cutover is pending.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkHostedBackend({ token: process.env.SUPABASE_ACCESS_TOKEN });
  } catch (error) {
    // Never forward a transport error or malformed response body to public CI.
    const safe = /^(?:The Supabase access token is missing\.|Supabase rejected the deployment token\.|Supabase failed the (?:project link|migration dry run|catalog check)\.|Mintea requires PostgreSQL 17|Verify the effective PostgREST|Unexpected migration (?:catalog|history)|Could not verify the linked database state|Could not verify the hosted (?:Auth )?recovery inventory\.|The linked Storage inventory is incomplete or unreadable\.)/;
    console.error(safe.test(error.message) || error.message === 'Could not verify the published backend revision and launch settings.'
      ? error.message : 'The hosted database check could not be completed.');
    process.exitCode = 1;
  }
}
