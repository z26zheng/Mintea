import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkHostedBackend, checkMigrationHistory } from '../scripts/check-hosted-backend.mjs';
import project from '../scripts/production-supabase.json' with { type: 'json' };

const token = 'test-only';
const state = {
  populated: true, upgraded: false, exchange_fenced: false, postgres_17_or_later: true,
  activity_search_collation: true, compatible: true, protected: false,
};

test('the owner can inspect a migration plan without holding writes, changing revisions or deploying', async () => {
  const output = [], calls = [];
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
    run: args => {
      calls.push(args);
      return JSON.stringify([args.at(-1).includes('json_agg') ? { versions: [], notification_states: true } : state]);
    },
  });
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[0], ['link', '--project-ref', project.projectRef, '--yes']);
  assert.deepEqual(calls[3], ['db', 'push', '--linked', '--dry-run', '--yes']);
  for (const index of [1, 2, 4]) {
    assert.deepEqual(calls[index].slice(0, -1), ['db', 'query', '--linked', '--output', 'json', '--agent', 'no']);
    assert.doesNotMatch(calls[index].at(-1), /\b(insert|update|delete|create|drop|alter|grant|revoke|truncate)\b/i);
  }
  assert.match(calls[1].at(-1), /from supabase_migrations.schema_migrations/);
  assert.match(calls[2].at(-1), /pg_catalog\.pg_c_utf8/);
  assert.equal(calls[2].at(-1), calls[4].at(-1));
  assert.match(output.join(' '), /2026-11-01.*initial worker drain/);
  assert.doesNotMatch(output.join(' '), /private|test-only|2026-11-11/);
});

test('history distinguishes remote versions, missing earlier files and known objects without printing unknown fields', () => {
  const output = [];
  const row = { versions: ['20260727000100', '20260809000300'], family_views: true, unrelated: 'private' };
  checkMigrationHistory(() => JSON.stringify({ rows: [row] }), message => output.push(message));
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
  assert.match(workflow, /group: ci-\$\{\{ inputs.backend_preflight && 'preflight-'/);
  const check = workflow.split('  backend-preflight:\n')[1].split('  migrations:\n')[0];
  assert.match(check, /github\.event_name == 'workflow_dispatch' && inputs.backend_preflight/);
  assert.match(check, /github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/);
  assert.match(check, /run: node scripts\/check-hosted-backend\.mjs/);
  assert.doesNotMatch(check, /run: .*deploy-backend/);
  for (const job of ['deploy', 'deploy-functions']) {
    const section = workflow.split('\n  ' + job + ':\n')[1].split('    runs-on:')[0];
    assert.match(section, /if: inputs.backend_preflight != true && github.ref == 'refs\/heads\/main'/);
  }
});
