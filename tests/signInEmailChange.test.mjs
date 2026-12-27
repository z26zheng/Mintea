import assert from 'node:assert/strict';
import test from 'node:test';
import { emailChangeEligible, signInEmailChangeRedirect } from '../apps/mintea/lib/signInEmailChange.ts';
import { webAuthCode } from '../apps/mintea/lib/authFlow.ts';
import { parseAuthLink } from '../packages/core/src/domain/authLink.ts';

test('email change requires a verified hosted build or explicit loopback QA', () => {
  const hosted = { authUrl: 'https://fixture.supabase.co', webOrigin: 'https://mintea-seven.vercel.app', hostedVerified: false, localTest: false };
  assert.equal(signInEmailChangeRedirect(hosted), null);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true }), 'https://mintea-seven.vercel.app/auth/email-change');
  const siteUrl = 'https://mintea.example.com';
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, siteUrl, webOrigin: siteUrl }), `${siteUrl}/auth/email-change`);
  const canonical = 'https://mintea-ai.app';
  assert.equal(signInEmailChangeRedirect({ ...hosted, webOrigin: canonical, siteUrl: canonical }), null);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, webOrigin: canonical, siteUrl: '' }), null);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, webOrigin: canonical, siteUrl: canonical }), `${canonical}/auth/email-change`);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, siteUrl, webOrigin: 'https://preview.example.com' }), null);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, siteUrl, webOrigin: `${siteUrl}/private` }), null);
  assert.equal(signInEmailChangeRedirect({ ...hosted, hostedVerified: true, siteUrl, webOrigin: undefined }), 'mintea://auth/email-change');
  assert.equal(signInEmailChangeRedirect({ ...hosted, localTest: true }), null);
  for (const authUrl of ['https://127.0.0.1:443', 'https://example.test/path', 'https://example.test/?mode=demo',
    'https://operator@example.test/', 'http://example.test']) {
    assert.equal(signInEmailChangeRedirect({ ...hosted, authUrl, hostedVerified: true }), null);
  }
  const local = { authUrl: 'http://127.0.0.1:54624', webOrigin: 'http://127.0.0.1:8142', hostedVerified: true, localTest: false };
  assert.equal(signInEmailChangeRedirect(local), null);
  assert.equal(signInEmailChangeRedirect({ ...local, localTest: true }), 'http://127.0.0.1:8142/auth/email-change');
  assert.equal(signInEmailChangeRedirect({ ...local, localTest: true, webOrigin: undefined }), 'mintea://auth/email-change');
});

test('only an unambiguous confirmed email sign-in is eligible', () => {
  const user = { email: 'person@example.test', email_confirmed_at: '2026-12-23', app_metadata: { provider: 'email' } };
  assert.equal(emailChangeEligible(user), true);
  assert.equal(emailChangeEligible({ ...user, email_confirmed_at: undefined }), false);
  assert.equal(emailChangeEligible({ ...user, app_metadata: { provider: 'google' } }), false);
  assert.equal(emailChangeEligible({ ...user, identities: [{ provider: 'apple' }] }), false);
  assert.equal(emailChangeEligible({ ...user, app_metadata: {} }), false);
});

test('email change callbacks cannot start signup, sign-in or recovery exchanges', () => {
  assert.equal(webAuthCode('https://mintea-seven.vercel.app/auth/email-change?code=fixture&flow=signup'), null);
  assert.deepEqual(parseAuthLink('mintea://auth/email-change?code=fixture&type=recovery', { scheme: 'mintea' }), { kind: 'none' });
});
