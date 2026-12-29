import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const migrations = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));
const operatorScript = fileURLToPath(new URL('../scripts/family-invitation-retention.sql', import.meta.url));
const retentionMigration = '20261228073000_minimize_stale_family_invitations.sql';
const enabled = process.env.MINTEA_LOCAL_INVITE_RETENTION_QA === '1';
const bootstrap = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}',
    email_confirmed_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz);
  create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
  create table auth.mfa_factors (user_id uuid not null, status text not null);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
`;
const actAs = (id) => `set request.jwt.claim.sub='${id}'; set role authenticated;`;

test('a reviewed purge skips an uncommitted redemption on the original invitation lock',
  { skip: !enabled, timeout: 120_000 }, async () => {
    const temporary = mkdtempSync('/tmp/mt-invite-');
    const data = join(temporary, 'db');
    const pg = (name) => process.env.MINTEA_LOCAL_LEDGER_PG_BIN ? join(process.env.MINTEA_LOCAL_LEDGER_PG_BIN, name) : name;
    const psql = process.env.MINTEA_LOCAL_LEDGER_PSQL ?? pg('psql');
    const env = Object.fromEntries(['PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']
      .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
    const args = ['-X', '-w', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', temporary,
      '-p', '5432', '-U', 'invite_fixture', '-d', 'postgres'];
    const sql = async (statement) => (await run(psql, [...args, '-c', statement], { env, timeout: 8_000 })).stdout.trim();
    const json = async (statement) => JSON.parse(await sql(statement));
    let redeem;
    let redeemed;
    try {
      execFileSync(pg('initdb'), ['-D', data, '-U', 'invite_fixture', '--auth-local=trust', '--auth-host=reject',
        '--no-locale', '--encoding=UTF8', '--no-sync'], { env, timeout: 25_000 });
      execFileSync(pg('pg_ctl'), ['-D', data, '-l', join(temporary, 'postgres.log'), '-w', '-t', '5', 'start',
        '-o', `-h '' -k '${temporary}' -c statement_timeout=8000`], { env, timeout: 8_000 });
      const setup = join(temporary, 'setup.sql');
      const names = readdirSync(migrations).filter((name) => /^\d{14}_[\w-]+\.sql$/.test(name) && name <= retentionMigration).sort();
      assert.ok(names.includes(retentionMigration));
      const files = names.map((name) => `\\i ${name}`);
      writeFileSync(setup, [bootstrap, ...files].join('\n'), { mode: 0o600 });
      // Loading hundreds of historical migrations can exceed ten seconds on
      // a busy laptop. The later lock and statement deadlines stay independent.
      await run(psql, [...args, '-f', setup], { cwd: migrations, env, timeout: 60_000 });

      const owner = randomUUID();
      const reader = randomUUID();
      await sql(`insert into auth.users(id,email) values ('${owner}','owner@example.test'),('${reader}','reader@example.test')`);
      const home = await sql(`select household_id from public.profiles where id='${owner}'`);
      const invitation = await json(`${actAs(owner)} select to_jsonb(row) from public.create_family_invitation('reader@example.test') row`);
      const stale = await json(`${actAs(owner)} select to_jsonb(row) from public.create_family_invitation('stale@example.test') row`);
      const revision = await sql(`${actAs(reader)} select revision from public.preview_family_invitation('${invitation.token}')`);
      assert.match(revision, /^[a-f\d]{64}$/);
      await sql(`update public.family_invitations set expires_at='2025-01-01' where id='${stale.id}'`);
      const expiry = await sql(`update public.family_invitations set expires_at=clock_timestamp()+interval '3 seconds'
        where id='${invitation.id}' returning expires_at`);

      redeem = spawn(psql, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
      redeemed = new Promise((resolve) => redeem.once('close', resolve));
      const output = createInterface({ input: redeem.stdout });
      let diagnostic = '';
      redeem.stderr.on('data', (chunk) => { diagnostic += chunk; });
      const locked = new Promise((resolve, reject) => {
        output.on('line', (line) => { if (line === home) resolve(); });
        void redeemed.then(() => reject(new Error(`Redemption ended before holding the invitation row: ${diagnostic}`)));
        AbortSignal.timeout(7_000).addEventListener('abort', () => reject(new Error('Redemption did not obtain its invitation lock.')), { once: true });
      });
      redeem.stdin.write(`begin; ${actAs(reader)}
        select household_id from public.accept_reviewed_family_invitation('${invitation.token}','${revision}');\n`);
      await locked;
      await sql(`select pg_sleep(greatest(extract(epoch from '${expiry}'::timestamptz - clock_timestamp()), 0) + 0.05)`);

      async function review(digest) {
        const settings = [`--set=household_id=${home}`, `--set=cutoff=${expiry}`, '--set=batch_limit=2'];
        if (digest) settings.push(`--set=review_digest=${digest}`);
        const result = await run(psql, [...args, ...settings, '-f', operatorScript], { env, timeout: 8_000 });
        const [expired, revoked, applied, reviewDigest] = result.stdout.trim().split('|');
        assert.match(reviewDigest, /^[a-f\d]{64}$/);
        return { expired_count: Number(expired), revoked_count: Number(revoked), applied_count: Number(applied), review_digest: reviewDigest };
      }
      const both = await review();
      assert.equal(both.expired_count, 2, 'the read-only snapshot still sees the invitation before the join commits');
      assert.equal(both.applied_count, 0);
      await assert.rejects(review(both.review_digest), /Invitation retention review changed/);

      redeem.stdin.end('commit;\n');
      assert.equal(await redeemed, 0);
      await assert.rejects(review(both.review_digest), /Invitation retention review changed/);
      const onlyStale = await review();
      assert.equal(onlyStale.expired_count, 1);
      assert.equal((await review(onlyStale.review_digest)).applied_count, 1);
      assert.equal(await sql(`${actAs(reader)} select household_id from public.accept_reviewed_family_invitation('${invitation.token}','${revision}')`),
        home);
    } finally {
      if (redeem && redeem.exitCode === null) redeem.kill();
      if (redeemed) await redeemed;
      try {
        if (existsSync(join(data, 'postmaster.pid'))) {
          execFileSync(pg('pg_ctl'), ['-D', data, '-m', 'immediate', '-w', '-t', '5', 'stop'], { env, timeout: 8_000 });
        }
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    }
  });
