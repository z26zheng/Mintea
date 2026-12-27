import { execFileSync, spawnSync } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBuiltWebRevision, checkProductionWebSettings, vercelPublicSettings } from './check-client-export.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicSettings = [...vercelPublicSettings, 'EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE'];
const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function settings(source, revision) {
  if ([source.VERCEL_GIT_COMMIT_SHA, source.GITHUB_SHA].some(value => value && value !== revision)) {
    throw new Error('The supplied build revision disagrees with the environment.');
  }
  if (source.VERCEL_ENV && source.VERCEL_ENV !== 'production') {
    throw new Error('Run this production rehearsal outside the preview or development environment.');
  }
  if (source.EXPO_NO_CLIENT_ENV_VARS && !['0', 'false'].includes(source.EXPO_NO_CLIENT_ENV_VARS)) {
    throw new Error('Enable Expo public client settings for the production rehearsal.');
  }
  if (Object.keys(source).some(name => name.startsWith('EXPO_PUBLIC_') && !publicSettings.includes(name))) {
    throw new Error('Use only the supported public production settings for the rehearsal.');
  }
  if (source.EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE && !['true', 'false'].includes(source.EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE)) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE to true or false.');
  }

  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', ...publicSettings]
    .filter(name => source[name] !== undefined).map(name => [name, source[name]]));
  return {
    ...env,
    PATH: [dirname(process.execPath), env.PATH || '/usr/bin:/bin'].join(delimiter),
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_SHA: revision,
    GITHUB_REPOSITORY: 'z26zheng/Mintea',
    EXPO_NO_DOTENV: '1',
    EXPO_OFFLINE: '1',
    EXPO_NO_TELEMETRY: '1',
    NPM_CONFIG_OFFLINE: 'true',
    NPM_CONFIG_USERCONFIG: '/dev/null',
  };
}

function checkCheckout(revision, env) {
  const options = { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  let head, changes;
  try {
    head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], options).trim();
    changes = execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false',
      'status', '--porcelain', '--untracked-files=normal'], options);
  } catch {
    throw new Error('Could not verify the local Git checkout.');
  }
  if (head !== revision) throw new Error('Check out the approved full Git revision before rehearsing.');
  if (changes) throw new Error('Use a clean checkout for the production rehearsal.');
}

try {
  const [, , revision, option, workers, ...extra] = process.argv;
  const validWorkers = option === '--max-workers' && /^[1-9]\d*$/.test(workers ?? '') && Number.isSafeInteger(Number(workers));
  if (!fullRevision.test(revision ?? '') || extra.length || (option !== undefined && !validWorkers)) {
    throw new Error('Usage: node scripts/rehearse-production-web.mjs <full-git-sha> [--max-workers <positive-integer>]');
  }
  const env = settings(process.env, revision);
  checkCheckout(revision, env);
  checkProductionWebSettings(env);
  console.log('Building the production client with the supplied public settings and installed dependencies.');
  const args = validWorkers ? [option, workers] : [];
  const build = spawnSync('sh', ['scripts/build-production-web.sh', ...args], { cwd: root, env, stdio: 'ignore' });
  if (build.status !== 0) throw new Error('The local production export or artifact check failed.');
  checkCheckout(revision, env);
  try {
    checkBuiltWebRevision(fileURLToPath(new URL('../apps/mintea/dist', import.meta.url)), env);
  } catch {
    throw new Error('Could not verify the local production export against the approved revision.');
  }
  console.log('Verified the local production client for ' + revision + '. Hosted readiness and publication require separate verification.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
