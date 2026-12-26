#!/usr/bin/env node
// Manual CI preflight. Never print credentials, backup URLs or raw CLI output.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkBackendTarget, readUpgradeState } from './deploy-backend.mjs';
import project from './production-supabase.json' with { type: 'json' };

function runCli(args) {
  return execFileSync('supabase', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000,
  });
}

// A failed dry run can conceal both an incompatible database and an
// earlier installation with extra migrations. Inspect only catalog objects
// and version numbers. Do not log SQL, migration contents or household data.
export function checkMigrationHistory(run, log) {
  const query = `
    select coalesce(json_agg(version order by version), '[]'::json) as versions,
      to_regclass('public.notification_states') is not null as notification_states,
      to_regclass('public.notifications') is not null as notifications,
      to_regclass('public.family_activity_events') is not null as family_activity,
      to_regclass('public.budget_plan_contributions') is not null as contributions,
      to_regprocedure('public.current_view_account_ids(text)') is not null as family_views,
      exists(select from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'accounts'
        and policyname = 'accounts_update_owner') as owner_controls
    from supabase_migrations.schema_migrations`;
  const raw = JSON.parse(run(['db', 'query', '--linked', '--output', 'json', '--agent', 'no', query]));
  const rows = Array.isArray(raw) ? raw : raw?.rows;
  const versions = rows?.[0]?.versions;
  if (rows?.length !== 1 || !Array.isArray(versions) ||
      !versions.every(v => typeof v === 'string' && /^\d{14}$/.test(v))) {
    throw new Error('Unexpected migration history.');
  }
  const local = readdirSync('supabase/migrations').filter(name => /^\d{14}_.*\.sql$/.test(name))
    .map(name => name.slice(0, 14)).sort();
  const extra = versions.filter(v => !local.includes(v));
  const gaps = local.filter(v => v < versions.at(-1) && !versions.includes(v));
  log(`Hosted history contains ${versions.length} migrations through ${versions.at(-1) ?? 'none'}.`);
  for (const [label, values] of [['Hosted-only versions', extra], ['Gaps in hosted history', gaps]]) {
    if (values.length) log(label + ' ' + values.slice(0, 15).join(', '));
  }
  const objects = ['notification_states', 'notifications', 'family_activity', 'contributions', 'family_views', 'owner_controls'];
  log('Detected legacy objects ' + objects.filter(key => rows[0][key] === true).join(', '));
}

export async function checkHostedBackend({ token, request = fetch, run = runCli, log = console.log }) {
  if (!token) throw new Error('The Supabase access token is missing.');
  const response = await request(`https://api.supabase.com/v1/projects/${project.projectRef}/database/backups`, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401) throw new Error('Supabase rejected the deployment token.');
  if (response.ok) {
    const metadata = await response.json();
    const times = (Array.isArray(metadata?.backups) ? metadata.backups : [])
      .filter(item => item?.status === 'COMPLETED')
      .map(item => Date.parse(item.inserted_at))
      .filter(Number.isFinite);
    log(times.length ? 'Latest completed backup recorded at ' + new Date(Math.max(...times)).toISOString()
      : 'No completed backup was visible. Confirm a recovery point separately.');
    if (metadata?.pitr_enabled === true) log('Point-in-time recovery is enabled.');
  } else {
    log('Backup metadata was unavailable. Confirm a recovery point separately.');
  }

  const checkedRun = (args) => {
    const step = args[0] === 'link' ? 'project link' : args[1] === 'push' ? 'migration dry run' : 'catalog check';
    try {
      return run(args);
    } catch (error) {
      const reason = String(error.stderr ?? '');
      const hint = /unauthorized|invalid access token|invalid jwt/i.test(reason) ? ' Check the deployment token.'
        : /password authentication|failed SASL|database password/i.test(reason) ? ' Check database authentication.'
        : /remote migration|migration history/i.test(reason) ? ' Compare the hosted and local migration histories.' : '';
      throw new Error('Supabase failed the ' + step + '.' + hint);
    }
  };
  const state = checkBackendTarget(args => {
    const result = checkedRun(args);
    if (args[0] === 'link') {
      try {
        checkMigrationHistory(checkedRun, log);
      } catch {
        log('Could not verify the hosted migration list. Check it separately.');
      }
      readUpgradeState(checkedRun);
      log('Hosted PostgreSQL compatibility check passed.');
    }
    return result;
  });
  log('Verified the project, migration plan, PostgreSQL collation and gateway configuration.');
  log(state.upgraded ? (state.exchange_fenced ? 'The bank authorization upgrade is present.' : 'Bank authorization cutover is pending.')
    : state.populated ? 'The initial worker drain and legacy write guard are required.' : 'The initial account schema is absent.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkHostedBackend({ token: process.env.SUPABASE_ACCESS_TOKEN });
  } catch (error) {
    // Never forward a transport error or malformed response body to public CI.
    const safe = /^(?:The Supabase access token is missing\.|Supabase rejected the deployment token\.|Supabase failed the (?:project link|migration dry run|catalog check)\.|Mintea requires PostgreSQL 17|Verify the effective PostgREST|Could not verify the linked database state)/;
    console.error(safe.test(error.message) ? error.message : 'The hosted database check could not be completed.');
    process.exitCode = 1;
  }
}
