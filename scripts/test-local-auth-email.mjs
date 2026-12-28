/**
 * Opt-in integration rehearsal. All addresses, sessions, OAuth identities,
 * SMTP traffic and redirects stay inside a fresh local fixture per scenario.
 * See docs/AUTH_EMAIL.md. Never log HTTP replies, SMTP bodies or action URLs.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { emailChangeReturnPath } from '../apps/mintea/lib/signInEmailChange.ts';
import { captureMail } from './local-auth-mail.mjs';
import { startLocalGoTrue } from './local-gotrue-fixture.mjs';
import { authEmailTemplatePatch } from './sync-auth-email-templates.mjs';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

const host = '127.0.0.1';
const address = 'fictional-owner@example.test';
const uuid = '????????-????-4???-[89ab]???-????????????';
const paths = ['auth/callback', 'auth/email-change', 'auth/callback[?]flow=signup&attempt=mail.' + uuid,
  'reset-password[?]flow=recovery&attempt=mail.' + uuid, 'reset-password[?]flow=recovery&attempt=signed-in.' + uuid];
const native = ['confirmation', 'recovery', 'recovery', 'password_changed_notification', 'recovery', 'password_changed_notification'];

// One group per distinct inbox. Security notifications can arrive asynchronously,
// so compare exact multisets and separately check action order in the client.
const expected = {
  HELD_RETURN: [['confirmation', 'recovery', 'password_changed_notification']],
  RESET: [['recovery', 'password_changed_notification'], ['recovery', 'password_changed_notification'], ['recovery', 'recovery']],
  CONFIRM_RESEND: [['confirmation', 'confirmation']],
  THROTTLE: [['confirmation', 'recovery']],
  LOST_RESPONSE: [['confirmation', 'recovery'], ['confirmation', 'confirmation']],
  MFA: [['confirmation', 'mfa_factor_unenrolled_notification', 'mfa_factor_enrolled_notification', 'mfa_factor_unenrolled_notification']],
  INVITATION: [['invite', 'recovery', 'password_changed_notification']],
  EMAIL_CHANGE: Array.from({ length: 2 }, () => [
    ['confirmation', 'email_change', 'email_changed_notification'], ['email_change'],
  ]).flat(),
  NATIVE: [native, ['confirmation', 'confirmation'], native, ['confirmation', 'confirmation']],
  IDENTITY: [['confirmation', 'identity_linked_notification', 'identity_unlinked_notification']],
  EXPIRY: [['confirmation', 'confirmation']],
};

function check(value) {
  if (!value) throw new Error('Auth mail rehearsal did not match the expected delivery.');
}

export function verifyHistory(mode, history) {
  const byRecipient = new Map();
  for (const { to, kind } of history) {
    if (!byRecipient.has(to)) byRecipient.set(to, []);
    byRecipient.get(to).push(kind);
  }
  const signature = groups => groups.map(list => [...list].sort().join(',')).sort().join('|');
  check(Object.hasOwn(expected, mode) && signature([...byRecipient.values()]) === signature(expected[mode]));
  if (mode === 'INVITATION') check(byRecipient.has('mintea-invite@example.test'));
  if (['IDENTITY', 'EXPIRY', 'HELD_RETURN'].includes(mode)) check(byRecipient.has(address));
  if (mode === 'HELD_RETURN') check(history.every((message, index) => message.kind === expected.HELD_RETURN[0][index]));
  if (mode === 'EMAIL_CHANGE') {
    // Each security notice must go to the original address, even if the
    // second confirmation came from that same address.
    const previous = history.filter(x => x.kind === 'confirmation').map(x => x.to);
    const notices = history.filter(x => x.kind === 'email_changed_notification').map(x => x.to);
    check(previous.length === 2 && previous.every((to, i) => notices[i] === to));
  }
}

async function listen(server, signal) {
  server.listen(0, host);
  await once(server, 'listening', { signal });
  return server.address().port;
}

function authGateway(fixture, signal) {
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 10000 }, (req, res) => {
    const respond = (status, body = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if ('http://' + req.headers.host !== fixture.origin || req.headers.origin) return respond(403);
    const path = req.url;
    if (path === '/eligibility' && req.method === 'POST' && fixture.admit &&
        req.headers.authorization === 'Bearer ' + fixture.anon) {
      void fixture.admit().then(value => respond(200, value), () => respond(503));
      return;
    }
    if (path === fixture.capturePath && req.method === 'GET') {
      const action = fixture.mail.queue.shift();
      return respond(action ? 200 : 404, action);
    }
    if (path.startsWith('/template/') && req.method === 'GET') {
      const key = path.slice('/template/'.length);
      if (!Object.hasOwn(fixture.templates, key) || !key.endsWith('_content')) return respond(404);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fixture.templates[key]);
    }
    if (fixture.mode === 'IDENTITY') {
      if (path === '/oauth/token') return respond(200, { access_token: 'local-only', token_type: 'Bearer', expires_in: 600 });
      if (path === '/api/v4/user') return respond(200, { email: address, id: 43, confirmed_at: '2020-03-06T10:00:00Z', name: 'Fictional QA' });
      if (path === '/api/v4/user/emails') return respond(200, []);
    }
    const route = path.startsWith('/verify?') ? path : path.startsWith('/auth/v1/') ? path.slice('/auth/v1'.length) : '';
    if (!fixture.upstream || !route.startsWith('/') || route.startsWith('//')) return respond(404);
    const stream = request(fixture.upstream, { path: route, method: req.method, headers: req.headers, signal }, upstream => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    stream.on('error', () => res.headersSent ? res.destroy() : respond(502));
    req.pipe(stream);
  });
  server.maxConnections = 20;
  server.setTimeout(12000, socket => socket.destroy());
  return server;
}

function mailEnvironment({ mode, origin, templates }, port) {
  const mail = {
    API_EXTERNAL_URL: origin + '/auth/v1', GOTRUE_SITE_URL: origin,
    GOTRUE_MAILER_AUTOCONFIRM: String(mode === 'RESET'), GOTRUE_MAILER_SECURE_EMAIL_CHANGE_ENABLED: 'true',
    GOTRUE_SMTP_HOST: host, GOTRUE_SMTP_PORT: String(port), GOTRUE_SMTP_MAX_FREQUENCY: '1s',
    GOTRUE_SMTP_ADMIN_EMAIL: 'auth@example.test', GOTRUE_SMTP_SENDER_NAME: 'Mintea',
    GOTRUE_RATE_LIMIT_EMAIL_SENT: '200', GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true', GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
    GOTRUE_URI_ALLOW_LIST: paths.flatMap(path => [origin + '/' + path, 'mintea://' + path]).join(','),
  };
  if (mode === 'EXPIRY') mail.GOTRUE_MAILER_OTP_EXP = '2';
  if (mode === 'THROTTLE') mail.GOTRUE_SMTP_MAX_FREQUENCY = '60s';
  if (mode === 'IDENTITY') Object.assign(mail, {
    GOTRUE_EXTERNAL_GITLAB_ENABLED: 'true', GOTRUE_EXTERNAL_GITLAB_CLIENT_ID: 'local-fixture',
    GOTRUE_EXTERNAL_GITLAB_SECRET: randomUUID(), GOTRUE_EXTERNAL_GITLAB_URL: origin,
    GOTRUE_EXTERNAL_GITLAB_REDIRECT_URI: origin + '/auth/v1/callback', GOTRUE_SECURITY_MANUAL_LINKING_ENABLED: 'true',
  });
  for (const key of ['CONFIRMATION', 'RECOVERY', 'INVITE', 'EMAIL_CHANGE']) mail['GOTRUE_MAILER_URLPATHS_' + key] = '/auth/v1/verify';
  for (const [key, value] of Object.entries(templates)) {
    if (key.endsWith('_content')) mail['GOTRUE_' + key.slice(0, -8).toUpperCase()] = origin + '/template/' + key;
    else mail['GOTRUE_' + key.toUpperCase()] = String(value);
  }
  return mail;
}

async function launchClient({ mode, origin, capturePath }, anon, signal) {
  const directory = mkdtempSync(join(tmpdir(), 'mt-mail-'));
  try {
    const key = join(directory, 'anon');
    writeFileSync(key, anon, { mode: 0o600, flag: 'wx' });
    const script = fileURLToPath(new URL('./test-local-auth.mjs', import.meta.url));
    const child = spawn(process.execPath, ['--experimental-strip-types', script], {
      env: { PATH: process.env.PATH, MINTEA_LOCAL_AUTH_QA: '1', MINTEA_LOCAL_AUTH_LEDGER: '1', MINTEA_LOCAL_AUTH_URL: origin,
        MINTEA_LOCAL_AUTH_MAIL_URL: origin + capturePath, MINTEA_LOCAL_AUTH_ANON_KEY_FILE: key,
        ['MINTEA_LOCAL_AUTH_' + mode]: '1' },
      stdio: 'ignore', signal,
    });
    check((await once(child, 'close', { signal }))[0] === 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function emailAttempt(origin, recovery = false) {
  const verifier = randomBytes(48).toString('base64url');
  const path = recovery ? '/reset-password?flow=recovery' : '/auth/callback?flow=signup';
  return {
    verifier,
    redirect: '?redirect_to=' + encodeURIComponent(origin + path + '&attempt=mail.' + randomUUID()),
    challenge: { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 's256' },
  };
}

// A confirmed reader and a pending confirmation predate the signup hold.
// Seed them only on the disposable server. Keep its database, signing key
// and gateway when switching to the closed Auth configuration.
async function beforeSignupHold(fixture, signal, serviceToken) {
  const returning = { email: 'existing-reader@example.test', password: 'Test-' + randomUUID() };
  const created = await fetch(fixture.upstream + '/admin/users', {
    signal, method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...returning, email_confirm: true }),
  });
  check(created.ok);
  const existing = await created.json();
  check(existing.id && existing.email_confirmed_at);
  const current = await fetch(fixture.origin + '/auth/v1/token?grant_type=password', {
    signal, method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(returning),
  });
  check(current.ok);
  const session = await current.json();
  check(session.user?.id === existing.id && session.access_token && session.refresh_token && !fixture.mail.history.length);
  fixture.returning = { credentials: returning, session };

  const signup = emailAttempt(fixture.origin);
  const password = 'Test-' + randomUUID();
  const response = await fetch(fixture.origin + '/auth/v1/signup' + signup.redirect, {
    signal, method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: address, password, ...signup.challenge }),
  });
  check(response.ok && fixture.mail.queue.length === 1);
  const pending = await response.json();
  check(pending.id && pending.id !== existing.id && !pending.email_confirmed_at && !pending.access_token);
  fixture.pending = { id: pending.id, password, signup };
}

async function runScenario(fixture, edge, signal, setStage) {
  const { origin, mode, mail } = fixture;
  const requestLocal = async (path, { token = edge.anonToken, method = 'GET', body } = {}) => {
    const url = new URL(path, origin + '/auth/v1/');
    check(url.origin === origin && url.pathname.startsWith('/auth/v1/'));
    return fetch(url, { method, headers: { apikey: edge.anonToken, Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json' }, body: body && JSON.stringify(body), redirect: 'manual', signal });
  };
  const follow = async link => {
    const url = new URL(link);
    check(url.origin === origin && ['/verify', '/auth/v1/verify'].includes(url.pathname));
    const reply = await fetch(url, { signal, redirect: 'manual' });
    check(reply.status === 303);
    const location = new URL(reply.headers.get('location'));
    check(location.origin === origin);
    return location;
  };
  const fields = url => new URLSearchParams(url.hash.slice(1));
  if (mode === 'HELD_RETURN') {
    const { id, password, signup } = fixture.pending;
    const post = (path, body) => requestLocal(path, { method: 'POST', body });
    const exchange = async attempt => {
      check(mail.queue.length === 1 && mail.queue[0].to === address);
      const next = await follow(mail.queue.shift().link);
      check(next.searchParams.get('code') && !fields(next).has('access_token'));
      const response = await post('token?grant_type=pkce', {
        auth_code: next.searchParams.get('code'), code_verifier: attempt.verifier,
      });
      check(response.ok);
      const session = await response.json();
      check(session.access_token && session.user?.id === id);
      return session.access_token;
    };
    const login = async (credentials, expectedId) => {
      const result = await post('token?grant_type=password', credentials);
      check(result.ok);
      const signedIn = await result.json();
      check(signedIn.user?.id === expectedId && signedIn.access_token && signedIn.refresh_token);
    };
    setStage('closed Auth settings and new registration refusal');
    const settings = await (await requestLocal('settings')).json();
    check(settings.disable_signup === true && settings.mailer_autoconfirm === false &&
      settings.external?.email === true && settings.external?.anonymous_users === false);
    const denied = await post('signup', { email: 'no-new-account@example.test', password: randomUUID() });
    check([400, 403, 422].includes(denied.status) && (await denied.json()).error_code === 'signup_disabled');
    setStage('returning session, renewal and password login without mail');
    const { credentials, session } = fixture.returning;
    const current = await requestLocal('user', { token: session.access_token });
    check(current.ok && (await current.json()).id === session.user.id);
    const renewal = await post('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
    check(renewal.ok);
    const renewed = await renewal.json();
    check(renewed.user?.id === session.user.id && renewed.access_token && renewed.refresh_token);
    await login(credentials, session.user.id);
    check(mail.history.length === 1 && mail.history[0].kind === 'confirmation');
    setStage('existing confirmation and password login');
    await exchange(signup);
    await login({ email: address, password }, id);
    check(mail.history.length === 1);
    setStage('returning recovery with signup disabled');
    const recovery = emailAttempt(origin, true);
    const request = await post('recover' + recovery.redirect, { email: address, ...recovery.challenge });
    check(request.ok);
    const token = await exchange(recovery);
    const replacement = 'New-' + randomUUID();
    const changed = await requestLocal('user', { method: 'PUT', token, body: { password: replacement } });
    check(changed.ok && (await changed.json()).id === id);
    await login({ email: address, password: replacement }, id);
    return;
  }
  if (['IDENTITY', 'EXPIRY'].includes(mode)) {
    // Use the same PKCE-only return format required by the published page,
    // including for a resend after a deliberately expired verification.
    let current = emailAttempt(origin);
    const result = await requestLocal('signup' + current.redirect, { method: 'POST',
      body: { email: address, password: 'Test-' + randomUUID(), data: { mintea_signup: await fixture.admit() }, ...current.challenge } });
    check(result.ok && mail.queue.length === 1);
    const { id } = await result.json();
    if (mode === 'EXPIRY') {
      // The two-second lifetime is confined to this disposable instance.
      await sleep(2500, undefined, { signal });
      const expired = await follow(mail.queue.shift().link);
      check(!fields(expired).has('access_token') && !expired.searchParams.has('code') &&
        [fields(expired), expired.searchParams].some(params => params.get('error_code') === 'otp_expired'));
      current = emailAttempt(origin);
      const resend = await requestLocal('resend' + current.redirect, { method: 'POST',
        body: { type: 'signup', email: address, ...current.challenge } });
      check(resend.ok && mail.queue.length === 1);
    }
    const signupReturn = await follow(mail.queue.shift().link);
    check(signupReturn.searchParams.get('code') && !fields(signupReturn).has('access_token'));
    const exchange = await requestLocal('token?grant_type=pkce', { method: 'POST',
      body: { auth_code: signupReturn.searchParams.get('code'), code_verifier: current.verifier } });
    check(exchange.ok);
    const { access_token: token } = await exchange.json();
    check(token && (await (await requestLocal('user', { token })).json()).id === id);
    if (mode !== 'IDENTITY') return;
    const start = await requestLocal('user/identities/authorize?provider=gitlab&skip_http_redirect=true', { token });
    check(start.ok);
    const target = new URL((await start.json()).url);
    check(target.origin === origin && target.pathname === '/oauth/authorize' && target.searchParams.get('state'));
    const callback = await requestLocal('callback?code=local-test&state=' + encodeURIComponent(target.searchParams.get('state')));
    check([302, 303].includes(callback.status) && new URL(callback.headers.get('location')).origin === origin);
    const linked = await (await requestLocal('user', { token })).json();
    const identity = linked.identities.find(entry => entry.provider === 'gitlab');
    check(linked.id === id && linked.identities.length === 2 && identity?.identity_id);
    const removal = await requestLocal('user/identities/' + identity.identity_id, { method: 'DELETE', token });
    check(removal.ok);
    const remaining = await (await requestLocal('user', { token })).json();
    check(remaining.id === id && remaining.identities.length === 1 && remaining.identities[0].provider === 'email');
    return;
  }
  await launchClient(fixture, edge.anonToken, signal);
  if (mode === 'EMAIL_CHANGE') {
    for (const action of mail.history.filter(item => item.kind === 'email_change')) {
      const used = await follow(action.link);
      check(emailChangeReturnPath(used.href) === '/auth/email-change?status=unavailable');
      check(!used.searchParams.has('code') && !fields(used).has('access_token'));
    }
  }
}

async function rehearse(mode, executable, stop, withLedgerFixture, setStage) {
  setStage('fixture setup');
  // Both native clients wait out the real one-minute recovery interval.
  const signal = AbortSignal.any([stop, AbortSignal.timeout(mode === 'NATIVE' ? 270_000 : 150_000)]);
  const fixture = { mode, templates: await authEmailTemplatePatch(canonicalMinteaOrigin),
    help: canonicalMinteaOrigin + '/help', capturePath: '/capture/' + randomUUID() };
  const gateway = authGateway(fixture, signal);
  const mail = captureMail(fixture);
  fixture.mail = mail;
  const startAuth = async options => {
    setStage('local Auth startup');
    fixture.origin = 'http://' + host + ':' + await listen(gateway, signal);
    const port = await listen(mail.server, signal);
    const settings = mailEnvironment(fixture, port);
    fixture.upstream = await startLocalGoTrue(options, executable, signal, { mail: settings });
    if (mode === 'HELD_RETURN') {
      fixture.hold = async () => {
        fixture.upstream = await startLocalGoTrue(options, executable, signal, {
          mail: { ...settings, GOTRUE_DISABLE_SIGNUP: 'true' },
        });
      };
    }
  };
  try {
    const beforeEnrollment = mode === 'HELD_RETURN' ? serviceToken => beforeSignupHold(fixture, signal, serviceToken)
      : mode === 'INVITATION' ? async serviceToken => {
      const response = await fetch(fixture.upstream + '/invite', {
        method: 'POST', signal, redirect: 'error', headers: {
          Authorization: 'Bearer ' + serviceToken, 'Content-Type': 'application/json',
        }, body: JSON.stringify({ email: 'mintea-invite@example.test' }),
      });
      check(response.ok);
    } : undefined;
    const fixtureSql = beforeEnrollment ? '' : 'update mintea_registration.launch set us_email = true;';
    await withLedgerFixture(async ({ edge, client }) => {
      fixture.anon = edge.anonToken;
      if (mode === 'HELD_RETURN') {
        setStage('upstream signup hold');
        await fixture.hold();
        for (const name of ['mintea_signup_open', 'mintea_registration_available']) {
          const result = await client(null).rpc(name);
          check(!result.error && result.data === false);
        }
      }
      fixture.admit = async () => {
        const { data, error } = await client(null).rpc('begin_mintea_signup', {
          p_market: 'US', p_adult: true, p_notice: 'manual-account-2026-12-28',
        });
        check(!error && typeof data === 'string');
        return data;
      };
      setStage('client flow');
      await runScenario(fixture, edge, signal, setStage);
      setStage('delivery wait and teardown');
      const target = expected[mode].flat().length;
      for (let i = 0; i < 40 && mail.history.length < target; i++) await sleep(100, undefined, { signal });
      await sleep(400, undefined, { signal });
    }, signal, { startAuth, beforeEnrollment, fixtureSql, edgeAccess: true, serviceAccess: true });
    setStage('recipient and message checks');
    mail.validate();
    verifyHistory(mode, mail.history);
    console.log(mode + ' passed (' + mail.history.length + ' messages).');
    return mail.history.length;
  } finally {
    gateway.closeAllConnections();
    gateway.close();
    mail.close();
  }
}

async function main() {
  const { MINTEA_LOCAL_AUTH_EMAIL_QA, MINTEA_LOCAL_AUTH_GOTRUE } = process.env;
  const modes = process.argv.length === 2 ? Object.keys(expected) : process.argv.slice(2);
  if (MINTEA_LOCAL_AUTH_EMAIL_QA !== '1' || !MINTEA_LOCAL_AUTH_GOTRUE || modes.some(mode => !Object.hasOwn(expected, mode))) {
    console.error('Set MINTEA_LOCAL_AUTH_EMAIL_QA=1 and MINTEA_LOCAL_AUTH_GOTRUE to a local GoTrue executable. See docs/AUTH_EMAIL.md.');
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  let mode, count = 0, stage = 'initialization';
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    for (mode of modes) {
      controller.signal.throwIfAborted();
      count += await rehearse(mode, resolve(MINTEA_LOCAL_AUTH_GOTRUE), controller.signal, withLedgerFixture, value => { stage = value; });
    }
    console.log('Verified ' + count + ' local Auth messages across ' + modes.length + ' scenarios.');
  } catch {
    // Do not expose the underlying error. It can include a URL, key or personal information.
    console.error(controller.signal.aborted ? 'Auth mail check interrupted.' : 'Local Auth mail check failed during ' + (mode ?? 'setup') + ' (' + stage + ').');
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
