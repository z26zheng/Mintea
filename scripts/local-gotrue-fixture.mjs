// Disposable GoTrue shared by the account-removal and SMTP rehearsals.
// The ledger fixture owns the private database, signing key and teardown.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function startLocalGoTrue({ databaseUrl, signingKey, spawnAuth }, executable, signal,
  { migrations = join(dirname(executable), 'migrations'), mail = {} } = {}) {
  const socket = createServer();
  let port;
  socket.listen(0, '127.0.0.1');
  try {
    await once(socket, 'listening', { signal });
    port = socket.address().port;
  } finally {
    await new Promise((done) => socket.close(done));
  }
  const upstream = `http://127.0.0.1:${port}`;
  const variables = {
    API_EXTERNAL_URL: upstream, GOTRUE_SITE_URL: upstream, GOTRUE_MAILER_AUTOCONFIRM: 'true',
    ...mail,
    GOTRUE_API_HOST: '127.0.0.1', GOTRUE_API_PORT: String(port),
    GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: databaseUrl, GOTRUE_DB_NAMESPACE: 'auth',
    GOTRUE_DB_MIGRATIONS_PATH: migrations,
    GOTRUE_JWT_SECRET: signingKey,
    GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_RATE_LIMIT_SIGN_IN_SIGN_UP: '100',
  };
  const migrationProcess = spawnAuth(executable, ['migrate'], variables);
  const [migrationStatus] = await once(migrationProcess.child, 'close', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  assert.equal(migrationStatus, 0, 'GoTrue should initialize its Auth tables on the disposable PostgreSQL socket');
  const auth = spawnAuth(executable, ['serve'], variables);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (auth.stopped || auth.error) throw new Error(`Could not start disposable GoTrue (${auth.error ?? 'exited'}).`);
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    const health = await fetch(`${upstream}/health`, { signal: bounded, redirect: 'error' }).catch(() => null);
    if (health?.ok) {
      const { version } = await health.json();
      assert.match(version, /^v?2\.200\.0$/);
      console.log(`Disposable GoTrue ${version} is ready.`);
      return upstream;
    }
    await sleep(100, undefined, { signal });
  }
  throw new Error('Disposable GoTrue did not report a healthy Auth API.');
}
