import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { startLocalGoTrue } from '../../scripts/local-gotrue-fixture.mjs';

// Both web release choices must leave the upstream provider available to
// existing clients. Only GET /settings is needed here. Never start an OAuth
// exchange, create a real client or deliver mail from this rehearsal.
export async function startDistributionAuth(options, signal) {
  const executable = process.env.MINTEA_LOCAL_AUTH_GOTRUE;
  assert.ok(executable, 'Specify the reviewed local GoTrue binary.');
  const auth = await startLocalGoTrue(options, resolve(executable), signal, {
    mail: {
      GOTRUE_DISABLE_SIGNUP: 'true',
      GOTRUE_MAILER_AUTOCONFIRM: 'false',
      GOTRUE_EXTERNAL_GOOGLE_ENABLED: 'true',
      GOTRUE_EXTERNAL_GOOGLE_CLIENT_ID: 'local-distribution-fixture',
      GOTRUE_EXTERNAL_GOOGLE_SECRET: randomUUID(),
      GOTRUE_EXTERNAL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:1/callback',
    },
  });
  const response = await fetch(auth + '/settings', { redirect: 'error', signal });
  assert.equal(response.status, 200);
  const settings = await response.json();
  assert.equal(settings.disable_signup, true);
  assert.equal(settings.mailer_autoconfirm, false);
  assert.equal(settings.external.email, true);
  assert.equal(settings.external.google, true);
  assert.equal(settings.external.anonymous_users, false);
  return auth;
}
