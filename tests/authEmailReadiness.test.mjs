import assert from 'node:assert/strict';
import test from 'node:test';
import project from '../scripts/production-supabase.json' with { type: 'json' };
import { authEmailTemplatePatch, runAuthEmailTemplates } from '../scripts/sync-auth-email-templates.mjs';
import { authActionHtml, authActionUrl } from '../scripts/auth-email-action.mjs';
import { actionHeaders, actionResponse } from './support/authActionFixture.mjs';

const noticeNames = [
  'password_changed', 'email_changed', 'mfa_factor_enrolled', 'mfa_factor_unenrolled',
  'identity_linked', 'identity_unlinked',
];
const site = 'https://mintea-ai.app';
const legacy = 'https://mintea-seven.vercel.app';
const origin = `https://${project.projectRef}.supabase.co`;
const managementUrl = `https://api.supabase.com/v1/projects/${project.projectRef}/config/auth`;
const publicUrl = `${origin}/auth/v1/settings`;
const fixture = {
  SUPABASE_PROJECT_REF: project.projectRef,
  SUPABASE_ACCESS_TOKEN: 'fixture-management-token',
  EXPO_PUBLIC_SUPABASE_URL: origin,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture_key',
  EXPO_PUBLIC_MINTEA_SITE_URL: site,
};
const patch = await authEmailTemplatePatch(site);
const webReturns = [
  `${site}/auth/callback[?]flow=signup&attempt=mail.????????-????-4???-[89ab]???-????????????`,
  `${site}/reset-password[?]flow=recovery&attempt=mail.????????-????-4???-[89ab]???-????????????`,
  `${site}/reset-password[?]flow=recovery&attempt=signed-in.????????-????-4???-[89ab]???-????????????`,
];
const returns = [...webReturns, ...webReturns.map(url => url.replace(site, legacy)),
  ...webReturns.map((url) => url.replace(site + '/', 'mintea://'))];
const config = {
  ...patch, site_url: site + '/', uri_allow_list: returns.join(', '), mailer_secure_email_change_enabled: true,
  smtp_host: 'smtp.resend.com', smtp_port: '465', smtp_user: 'resend',
  smtp_admin_email: 'support@mintea-ai.app', smtp_sender_name: 'Mintea', smtp_pass: 'fixture-smtp-password',
  external_google_secret: 'fixture-provider-secret',
};
const settings = { external: { email: true, anonymous_users: false }, disable_signup: true, mailer_autoconfirm: false };

function publicAndManagement(overrides = {}, publicOverrides = {}) {
  const calls = [];
  return {
    calls,
    request: async (url, init) => {
      calls.push({ url, init });
      if (url === managementUrl) return Response.json({ ...config, ...overrides });
      if (url === authActionUrl) return actionResponse();
      assert.equal(url, publicUrl);
      return Response.json({ ...settings, ...publicOverrides });
    },
  };
}

test('production verification reads pinned destinations and reports configuration without account or credential details', async () => {
  const { calls, request } = publicAndManagement();
  const result = await runAuthEmailTemplates(['--check-production'], fixture, request);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.output), {
    configurationMatches: true, protectedActionPage: true,
    templates: { confirmation: true, recovery: true, email_change: true, invite: true,
      ...Object.fromEntries(noticeNames.map(name => [name + '_notification', true])) },
    securityNotices: Object.fromEntries(noticeNames.map(name => [name, true])),
    passwordChangeNotice: true, emailChangeNotice: true, resendSmtpConfigured: true,
    approvedSender: true, canonicalSite: true, emailReturns: true,
    secureEmailChange: true, emailChangeRequired: false, emailChangeReturns: false, emailSignIn: true,
    emailConfirmationRequired: true, signupDisabled: true, anonymousDisabled: true,
  });
  assert.doesNotMatch(result.output, /fixture|notify\.mintea|<html|[?]flow=/);
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method ?? 'GET']),
    [[managementUrl, 'GET'], [publicUrl, 'GET'], [authActionUrl, 'GET']]);
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.signal.aborted, false);
    assert.equal(init.body, undefined);
  }
  assert.deepEqual(calls[0].init.headers, { Authorization: 'Bearer fixture-management-token', Accept: 'application/json' });
  assert.deepEqual(calls[1].init.headers, { apikey: 'sb_publishable_fixture_key', Accept: 'application/json' });
  assert.deepEqual(calls[2].init.headers, { Accept: 'text/html' });
});

test('sender settings can be checked before changing signup, return rules or production templates', async () => {
  const oldConfig = { uri_allow_list: '', mailer_subjects_recovery: 'Earlier subject', site_url: legacy };
  const { calls, request } = publicAndManagement(oldConfig, { disable_signup: false });
  const { exitCode, output } = await runAuthEmailTemplates(['--check-transport'], fixture, request);
  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(output), {
    transportSettingsMatch: true, resendSmtpConfigured: true, approvedSender: true,
    emailSignIn: true, emailConfirmationRequired: true,
  });
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method, init.body]),
    [[managementUrl, 'GET', undefined], [publicUrl, 'GET', undefined]]);
  assert.equal(calls[1].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.headers.apikey, undefined);
  for (const [overrides, publicOverrides] of [
    [{ smtp_port: '25' }], [{ smtp_admin_email: 'support@preview.mintea-ai.app' }],
    [{ smtp_sender_name: 'Other' }], [{}, { external: {} }], [{}, { mailer_autoconfirm: true }],
  ]) {
    const current = publicAndManagement(overrides, publicOverrides);
    const failed = await runAuthEmailTemplates(['--check-transport'], fixture, current.request);
    assert.equal(failed.exitCode, 1);
    assert.equal(JSON.parse(failed.output).transportSettingsMatch, false);
    assert.doesNotMatch(failed.output, /@|fixture|\.app|Earlier|secret|password/i);
    assert.equal(current.calls.every(({ init }) => init.method === 'GET'), true);
  }
});

test('all three clients must be able to request fresh email before changing global templates', async () => {
  for (const missing of returns) {
    const limited = [...returns.filter(url => url !== missing), legacy + '/reset-password',
      'mintea:///reset-password', legacy + '/auth/callback[?]flow=signup'];
    const { calls, request } = publicAndManagement({ uri_allow_list: limited.join(',') });
    const check = await runAuthEmailTemplates(['--check-production'], fixture, request);
    assert.equal(check.exitCode, 1);
    assert.equal(JSON.parse(check.output).emailReturns, false);
    await assert.rejects(runAuthEmailTemplates([], fixture, request), /return settings/);
    assert.equal(calls.every(({ init }) => (init.method ?? 'GET') === 'GET' && init.body === undefined), true);
  }
});

test('a production sync stops before writing when sender, site, access or new-account settings have drifted', async () => {
  for (const [overrides, publicOverrides] of [
    [{ site_url: legacy }], [{ smtp_admin_email: 'other@mintea-ai.app' }], [{ smtp_host: '' }],
    [{ mailer_secure_email_change_enabled: false }], [{}, { disable_signup: false }],
    [{}, { disable_signup: undefined }], [{}, { mailer_autoconfirm: true }],
    [{}, { external: { email: true } }], [{}, { external: { email: true, anonymous_users: true } }],
    [{}, { external: { email: false, anonymous_users: false } }],
  ]) {
    const { calls, request } = publicAndManagement(overrides, publicOverrides);
    await assert.rejects(runAuthEmailTemplates([], fixture, request), /Verify production sender/);
    assert.equal(calls.every(({ init }) => (init.method ?? 'GET') === 'GET' && init.body === undefined), true);
  }
});

test('production Auth requires the exact public role mailbox, brand and current signup hold', async () => {
  for (const override of [
    { smtp_admin_email: 'fictional-founder@mintea-ai.app' },
    { smtp_admin_email: 'support@notify.mintea-ai.app' },
    { smtp_admin_email: 'support+alerts@mintea-ai.app' },
    { smtp_admin_email: 'support@mintea-ai.app ' },
    { smtp_admin_email: 'Support@mintea-ai.app' },
    { smtp_admin_email: undefined },
    { smtp_sender_name: 'Fictional Founder' },
  ]) {
    const { request } = publicAndManagement(override);
    const { output, exitCode } = await runAuthEmailTemplates(['--check-production'], fixture, request);
    assert.equal(exitCode, 1);
    assert.equal(JSON.parse(output).approvedSender, false);
    assert.doesNotMatch(output, /@|fictional/i);
  }
  const open = publicAndManagement({}, { disable_signup: false });
  const result = await runAuthEmailTemplates(['--check-production'], fixture, open.request);
  assert.equal(result.exitCode, 1);
  assert.equal(JSON.parse(result.output).signupDisabled, false);
});

test('only the exact live first-party confirmation route permits production template publication', async () => {
  for (const invalid of [
    () => Response.redirect('https://unverified.example.test'),
    () => new Response('<html>SPA Home</html>', { headers: actionHeaders }),
    () => new Response(authActionHtml() + '<script>extra()</script>', { headers: actionHeaders }),
    ...Object.keys(actionHeaders).map(key => () => new Response(authActionHtml(), {
      headers: { ...actionHeaders, [key]: 'unconfirmed' },
    })),
  ]) {
    const { request } = publicAndManagement();
    const check = await runAuthEmailTemplates(['--check-production'], fixture, (url, init) =>
      url === authActionUrl ? invalid() : request(url, init));
    assert.equal(check.exitCode, 1);
    assert.equal(JSON.parse(check.output).protectedActionPage, false);
    const calls = [];
    await assert.rejects(runAuthEmailTemplates([], fixture, async (url, init) => {
      calls.push([url, init.method ?? 'GET', init.headers]);
      return invalid();
    }), /Verify the protected email/);
    assert.deepEqual(calls, [[authActionUrl, 'GET', { Accept: 'text/html' }]]);
  }
  const calls = [];
  const result = await runAuthEmailTemplates([], fixture, async (url, init) => {
    calls.push([url, init.method ?? 'GET']);
    if (url === authActionUrl) return actionResponse();
    if (url === publicUrl) return Response.json(settings);
    if (url === managementUrl && init.method === 'GET') {
      // A stale template and a missing notice flag are what the patch fixes.
      return Response.json({ ...config, mailer_subjects_recovery: 'Old subject',
        mailer_notifications_password_changed_enabled: false });
    }
    assert.deepEqual(JSON.parse(init.body), patch);
    return new Response(null, { status: 204 });
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(calls, [[authActionUrl, 'GET'], [managementUrl, 'GET'], [publicUrl, 'GET'], [managementUrl, 'PATCH']]);
  await assert.rejects(runAuthEmailTemplates([], { ...fixture, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://another.example.com' },
    () => assert.fail('The wrong site must never publish production templates')), /canonical Mintea site/);
});

test('drift in any subject or body fails verification without printing template contents', async () => {
  for (const name of ['confirmation', 'recovery', 'email_change', 'invite',
    ...noticeNames.map(name => name + '_notification')]) {
    for (const field of [`mailer_subjects_${name}`, `mailer_templates_${name}_content`]) {
      const { request } = publicAndManagement({ [field]: 'fixture-drift' });
      const { output, exitCode } = await runAuthEmailTemplates(['--check-production'], fixture, request);
      assert.equal(exitCode, 1);
      const result = JSON.parse(output);
      assert.equal(result.configurationMatches, false);
      assert.deepEqual(Object.keys(result.templates).filter((entry) => !result.templates[entry]), [name]);
      assert.doesNotMatch(output, /fixture-drift/);
    }
  }
});

test('a missing or disabled security notice fails the release check even when its template matches', async () => {
  for (const name of noticeNames) {
    const setting = `mailer_notifications_${name}_enabled`;
    assert.equal(patch[setting], true);
    for (const flag of [false, undefined]) {
      const { request } = publicAndManagement({ [setting]: flag });
      const { output, exitCode } = await runAuthEmailTemplates(['--check-production'], fixture, request);
      assert.equal(exitCode, 1);
      const report = JSON.parse(output);
      assert.equal(report.securityNotices[name], false);
      assert.equal(report.templates[name + '_notification'], true);
    }
  }
});

test('missing notice, SMTP, sender, return, or public email configuration fails closed', async () => {
  const { request } = publicAndManagement({
    mailer_notifications_password_changed_enabled: false, mailer_notifications_email_changed_enabled: null,
    smtp_port: 25, smtp_admin_email: 'fixture@mintea-ai.app.evil.test',
    site_url: 'https://mintea-seven.vercel.app', uri_allow_list: returns.join(',').replace('[?]', '?'),
    mailer_secure_email_change_enabled: false,
  }, { external: { email: false }, mailer_autoconfirm: true, disable_signup: undefined });
  const { output, exitCode } = await runAuthEmailTemplates(['--check-production'], fixture, request);
  const report = JSON.parse(output);
  assert.equal(exitCode, 1);
  for (const name of ['passwordChangeNotice', 'emailChangeNotice', 'resendSmtpConfigured', 'approvedSender',
    'canonicalSite', 'emailReturns', 'secureEmailChange', 'emailSignIn', 'emailConfirmationRequired']) {
    assert.equal(report[name], false, name);
  }
  assert.equal(report.signupDisabled, null);
  assert.doesNotMatch(output, /evil\.test|vercel\.app|flow=signup/);
});

test('enabled email changes require both web origins, the native return and secure confirmation', async () => {
  const env = { ...fixture, EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE: 'true' };
  const missing = publicAndManagement();
  assert.equal((await runAuthEmailTemplates(['--check-production'], env, missing.request)).exitCode, 1);
  const originalRules = [...returns, `${site}/auth/email-change`, 'mintea://auth/email-change'];
  const earlier = publicAndManagement({ uri_allow_list: originalRules.join(',') });
  await assert.rejects(runAuthEmailTemplates([], env, earlier.request), /return settings/);
  assert.equal(earlier.calls.every(({ init }) => (init.method ?? 'GET') === 'GET' && init.body === undefined), true);
  const verified = publicAndManagement({ smtp_port: 465, mailer_secure_email_change_enabled: true,
    uri_allow_list: [...originalRules, `${legacy}/auth/email-change`].join(',') });
  const result = await runAuthEmailTemplates(['--check-production'], env, verified.request);
  assert.equal(result.exitCode, 0);
  assert.equal(JSON.parse(result.output).emailChangeReturns, true);
});

test('rejects ambiguous invocation, an unpinned client or project, and malformed project references before a request', async () => {
  const offline = () => assert.fail('A rejected configuration must not make an HTTP request');
  for (const args of [['--check-producton'], ['--dry-run', '--check-production'], ['--', 'fixture']]) {
    await assert.rejects(runAuthEmailTemplates(args, fixture, offline), /Use no arguments/);
  }
  for (const env of [
    { SUPABASE_PROJECT_REF: 'x'.repeat(20) },
    { EXPO_PUBLIC_SUPABASE_URL: `${origin}.evil.test` },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_fixture' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://another.example.com' },
  ]) {
    await assert.rejects(runAuthEmailTemplates(['--check-production'], { ...fixture, ...env }, offline), /pinned production/);
    await assert.rejects(runAuthEmailTemplates(['--check-transport'], { ...fixture, ...env }, offline), /pinned production/);
  }
  for (const projectRef of ['..', 'path/with/query?', `${project.projectRef}\n`, project.projectRef.toUpperCase()]) {
    await assert.rejects(runAuthEmailTemplates([], { ...fixture, SUPABASE_PROJECT_REF: projectRef }, offline), /valid Supabase project reference/);
  }
  await assert.rejects(runAuthEmailTemplates([], { ...fixture, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, offline), /TLS certificate verification/);
});

test('the existing dry run and template-only sync still support a valid custom project', async () => {
  const env = { SUPABASE_PROJECT_REF: 'a'.repeat(20), EXPO_PUBLIC_MINTEA_SITE_URL: 'https://another.example.com' };
  const dryRun = await runAuthEmailTemplates(['--dry-run'], env, () => assert.fail('Dry runs stay offline'));
  assert.equal(dryRun.exitCode, 0);
  assert.match(dryRun.output, /Validated 10 templates/);
  const synced = await runAuthEmailTemplates([], { ...env, SUPABASE_ACCESS_TOKEN: 'fixture-token' }, async (url, init) => {
    assert.equal(url, `https://api.supabase.com/v1/projects/${env.SUPABASE_PROJECT_REF}/config/auth`);
    assert.equal(init.method, 'PATCH');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(JSON.parse(init.body), await authEmailTemplatePatch(env.EXPO_PUBLIC_MINTEA_SITE_URL));
    return new Response(null, { status: 204 });
  });
  assert.equal(synced.exitCode, 0);
  assert.match(synced.output, /Published 10 Mintea Auth email templates/);
});

test('HTTP redirects, API errors, unchecked reply bodies, and expired requests fail without raw diagnostics', async (t) => {
  for (const response of [
    () => Response.redirect('https://outside.example.test'),
    () => Response.json({ error: 'fixture-sensitive-error' }, { status: 400 }),
    () => new Response('fixture-sensitive-error', { headers: { 'Content-Length': '262145' } }),
    () => new Response('x'.repeat(262145)),
    () => { throw new Error('fixture-sensitive-error'); },
  ]) {
    const request = async (url, init) => {
      if (init.method === 'PATCH') return response();
      if (url === authActionUrl) return actionResponse();
      return Response.json(url === publicUrl ? settings : config);
    };
    await assert.rejects(runAuthEmailTemplates([], fixture, request), { message: 'Auth template sync could not be confirmed.' });
  }
  for (const response of [
    () => new Response('{"fixture-sensitive-error', { headers: { 'Content-Type': 'application/json' } }),
    () => new Response('x'.repeat(262145), { headers: { 'Content-Type': 'application/json' } }),
    () => Response.redirect('https://outside.example.test'),
    () => Response.json([]),
  ]) {
    const request = async (url) => url === managementUrl ? response() : Response.json(settings);
    await assert.rejects(runAuthEmailTemplates(['--check-production'], fixture, request), { message: 'Supabase Auth configuration could not be confirmed.' });
  }
  await assert.rejects(runAuthEmailTemplates(['--check-production'], fixture, async (url) => url === publicUrl
    ? new Response('x'.repeat(32769), { headers: { 'Content-Type': 'application/json' } }) : Response.json(config)),
  { message: 'Public Auth settings could not be confirmed.' });

  t.mock.method(AbortSignal, 'timeout', (milliseconds) => {
    assert.equal(milliseconds, 10_000);
    return AbortSignal.abort();
  });
  await assert.rejects(runAuthEmailTemplates([], fixture, async () => actionResponse()),
    /Verify the protected email/);
});
