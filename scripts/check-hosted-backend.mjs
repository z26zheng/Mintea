#!/usr/bin/env node
// Manual CI preflight. Never print credentials, backup URLs or raw CLI output.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkBackendTarget } from './deploy-backend.mjs';
import project from './production-supabase.json' with { type: 'json' };

function runCli(args) {
  return execFileSync('supabase', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 90_000,
  });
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
  const state = checkBackendTarget(checkedRun, log);
  log('Hosted PostgreSQL compatibility check passed.');
  log('Verified the project, migration plan, PostgreSQL collation and gateway configuration.');
  log(state.upgraded ? (state.exchange_fenced ? 'The bank authorization upgrade is present.' : 'Bank authorization cutover is pending.')
    : state.populated ? 'The initial worker drain and legacy write guard are required.' : 'The initial account schema is absent.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkHostedBackend({ token: process.env.SUPABASE_ACCESS_TOKEN });
  } catch (error) {
    // Never forward a transport error or malformed response body to public CI.
    const safe = /^(?:The Supabase access token is missing\.|Supabase rejected the deployment token\.|Supabase failed the (?:project link|migration dry run|catalog check)\.|Mintea requires PostgreSQL 17|Verify the effective PostgREST|Unexpected migration (?:catalog|history)|Could not verify the linked database state)/;
    console.error(safe.test(error.message) ? error.message : 'The hosted database check could not be completed.');
    process.exitCode = 1;
  }
}
