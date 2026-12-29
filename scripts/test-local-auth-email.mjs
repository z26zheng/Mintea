/**
 * Opt-in integration rehearsal. All addresses, sessions, OAuth identities,
 * SMTP traffic and redirects stay inside a fresh local fixture per scenario.
 * See docs/AUTH_EMAIL.md. Never log HTTP replies, SMTP bodies or action URLs.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { emailChangeReturnPath } from '../apps/mintea/lib/signInEmailChange.ts';
import { captureMail } from './local-auth-mail.mjs';
import { startLocalGoTrue } from './local-gotrue-fixture.mjs';
import { authEmailTemplatePatch } from './sync-auth-email-templates.mjs';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

const host = '127.0.0.1';
const address = 'fictional-owner@example.test';
// An opaque address models a reader using an alias. SMTP accepts only example.test.
const providerAddress = 'p4d8w2n7kv@example.test';
const runFile = promisify(execFile);
const usesGitLab = mode => mode === 'IDENTITY' || mode === 'HELD_PROVIDER';
const uuid = '????????-????-4???-[89ab]???-????????????';
const paths = ['auth/callback', 'auth/email-change', 'auth/callback[?]flow=signup&attempt=mail.' + uuid,
  'reset-password[?]flow=recovery&attempt=mail.' + uuid, 'reset-password[?]flow=recovery&attempt=signed-in.' + uuid];
const native = ['confirmation', 'recovery', 'recovery', 'password_changed_notification', 'recovery', 'password_changed_notification'];

// One group per distinct inbox. Security notifications can arrive asynchronously,
// so compare exact multisets and separately check action order in the client.
const expected = {
  HELD_RETURN: [['confirmation', 'recovery', 'password_changed_notification']],
  HELD_PROVIDER: [['recovery', 'password_changed_notification']],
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
  if (mode === 'HELD_PROVIDER') check(byRecipient.has(providerAddress));
  if (mode === 'HELD_RETURN' || mode === 'HELD_PROVIDER') {
    check(history.every((message, index) => message.kind === expected[mode][0][index]));
  }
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
    if (usesGitLab(fixture.mode)) {
      if (path === '/oauth/token') return respond(200, { access_token: 'local-only', token_type: 'Bearer', expires_in: 600 });
      if (path === '/api/v4/user') {
        const identity = fixture.gitLabIdentity ?? { email: address, id: 43 };
        return respond(200, { ...identity, confirmed_at: '2020-03-06T10:00:00Z', name: 'Fictional QA' });
      }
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
  if (usesGitLab(mode)) Object.assign(mail, {
    GOTRUE_EXTERNAL_GITLAB_ENABLED: 'true', GOTRUE_EXTERNAL_GITLAB_CLIENT_ID: 'local-fixture',
    GOTRUE_EXTERNAL_GITLAB_SECRET: randomUUID(), GOTRUE_EXTERNAL_GITLAB_URL: origin,
    GOTRUE_EXTERNAL_GITLAB_REDIRECT_URI: origin + '/auth/v1/callback',
  });
  if (mode === 'IDENTITY') mail.GOTRUE_SECURITY_MANUAL_LINKING_ENABLED = 'true';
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

function pkceAttempt() {
  const verifier = randomBytes(48).toString('base64url');
  return {
    verifier,
    challenge: { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 's256' },
  };
}

function emailAttempt(origin, recovery = false) {
  const path = recovery ? '/reset-password?flow=recovery' : '/auth/callback?flow=signup';
  return { ...pkceAttempt(), redirect: '?redirect_to=' + encodeURIComponent(origin + path + '&attempt=mail.' + randomUUID()) };
}

function localAuth(fixture, signal) {
  return (path, { token = fixture.anon, method = 'GET', body } = {}) => {
    const url = new URL(path, fixture.origin + '/auth/v1/');
    check(url.origin === fixture.origin && url.pathname.startsWith('/auth/v1/'));
    const headers = { 'Content-Type': 'application/json' };
    if (fixture.anon) headers.apikey = fixture.anon;
    if (token) headers.Authorization = 'Bearer ' + token;
    return fetch(url, { method, headers, body: body && JSON.stringify(body), redirect: 'manual', signal });
  };
}

async function gitLabReturn(origin, requestLocal) {
  const { verifier, challenge } = pkceAttempt();
  const query = new URLSearchParams({ provider: 'gitlab', redirect_to: origin + '/auth/callback', ...challenge });
  const start = await requestLocal('authorize?' + query);
  check([302, 303].includes(start.status));
  const target = new URL(start.headers.get('location'));
  check(target.origin === origin && target.pathname === '/oauth/authorize' && target.searchParams.get('state'));
  const callback = await requestLocal('callback?' + new URLSearchParams({
    code: 'local-test', state: target.searchParams.get('state'),
  }));
  check([302, 303].includes(callback.status));
  const landing = new URL(callback.headers.get('location'));
  check(landing.origin === origin && landing.pathname === '/auth/callback');
  return { landing, verifier };
}

async function exchangePkce(requestLocal, landing, verifier) {
  const code = landing.searchParams.get('code');
  check(code && !landing.hash && !landing.searchParams.has('error') && !landing.searchParams.has('access_token'));
  const result = await requestLocal('token?grant_type=pkce', { method: 'POST',
    body: { auth_code: code, code_verifier: verifier } });
  check(result.ok);
  const session = await result.json();
  check(session.user?.id && session.access_token && session.refresh_token);
  return session;
}

function providerIdentity(user) {
  check(user?.email === providerAddress && user.email_confirmed_at);
  const linked = user.identities?.filter(identity => identity.provider === 'gitlab');
  check(linked?.length === 1 && linked[0].identity_id);
  return linked[0].identity_id;
}

// PostgREST starts after enrollment migrations. Observe only the local
// profile, roster, counts and password presence at the earlier boundary.
async function providerHousehold(databaseUrl, signal) {
  const prefix = 'postgresql://fixture_auth@/postgres?';
  check(databaseUrl.startsWith(prefix));
  const socket = new URLSearchParams(databaseUrl.slice(prefix.length)).get('host');
  check(socket && dirname(socket) === resolve(tmpdir()) && basename(socket).startsWith('mt-ledger-'));
  const psql = process.env.MINTEA_LOCAL_LEDGER_PSQL ??
    (process.env.MINTEA_LOCAL_LEDGER_PG_BIN ? join(process.env.MINTEA_LOCAL_LEDGER_PG_BIN, 'psql') : 'psql');
  const env = Object.fromEntries(['PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const { stdout } = await runFile(psql, ['--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align',
    '--set=ON_ERROR_STOP=1', '--host=' + socket, '--port=5432', '--username=fixture_admin', '--dbname=postgres',
    '--command', `select json_build_object(
      'user', u.id, 'household', p.household_id, 'hasPassword', nullif(u.encrypted_password, '') is not null,
      'users', (select count(*) from auth.users), 'profiles', (select count(*) from public.profiles),
      'households', (select count(*) from public.households), 'members', (select count(*) from public.household_members))
      from auth.users u join public.profiles p on p.id = u.id
      join public.household_members m on m.user_id = u.id and m.household_id = p.household_id
      where m.role = 'owner'`],
  { env: { ...env, PGOPTIONS: '-c default_transaction_read_only=on' }, signal, timeout: 5000 });
  const state = JSON.parse(stdout);
  check(state.household && state.users === 1 && state.profiles === 1 && state.households === 1 && state.members === 1);
  return state;
}

async function beforeProviderHold(fixture, signal, setStage) {
  setStage('initial provider-only sign-in');
  fixture.gitLabIdentity = { email: providerAddress, id: 44 };
  const requestLocal = localAuth(fixture, signal);
  const { landing, verifier } = await gitLabReturn(fixture.origin, requestLocal);
  const session = await exchangePkce(requestLocal, landing, verifier);
  const identity = providerIdentity(session.user);
  check(session.user.identities.length === 1 && !fixture.mail.history.length);
  setStage('pre-hold provider household');
  const original = await fixture.providerHousehold();
  check(original.user === session.user.id && original.hasPassword === false);
  fixture.returningProvider = { session, identity, original };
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

// The operator closes upstream signup before applying the enrollment SQL.
// Verify continuity on that older schema too, then carry the renewed session
// through the migration. All identities and mail stay inside this fixture.
async function holdBeforeEnrollment(fixture, signal, serviceToken, setStage) {
  if (fixture.mode === 'HELD_RETURN') await beforeSignupHold(fixture, signal, serviceToken);
  else await beforeProviderHold(fixture, signal, setStage);
  const existing = fixture.returning ?? fixture.returningProvider;
  const id = existing.session.user.id;
  const request = localAuth(fixture, signal);
  const post = (path, body) => request(path, { method: 'POST', body });
  const before = await (await request('settings')).json();
  check(before.disable_signup === false && before.external?.email === true);
  const messages = fixture.mail.history.length;
  setStage('upstream signup pause before enrollment migrations');
  await fixture.hold();
  const after = await (await request('settings')).json();
  check(after.disable_signup === true && after.mailer_autoconfirm === false &&
    after.external?.email === true && after.external?.anonymous_users === false);
  const denied = await post('signup', { email: 'closed-before-migration@example.test', password: randomUUID() });
  check([400, 403, 422].includes(denied.status) && (await denied.json()).error_code === 'signup_disabled');
  setStage('existing access and renewal before enrollment migrations');
  const current = await request('user', { token: existing.session.access_token });
  check(current.ok && (await current.json()).id === id);
  const renewal = await post('token?grant_type=refresh_token', { refresh_token: existing.session.refresh_token });
  check(renewal.ok);
  const renewed = await renewal.json();
  check(renewed.access_token && renewed.refresh_token && renewed.user?.id === id);
  existing.session = renewed;
  if (fixture.returning) {
    const result = await post('token?grant_type=password', existing.credentials);
    check(result.ok && (await result.json()).user?.id === id);
  } else {
    const { landing, verifier } = await gitLabReturn(fixture.origin, request);
    const fresh = await exchangePkce(request, landing, verifier);
    check(fresh.user.id === id && providerIdentity(fresh.user) === existing.identity);
    const state = await fixture.providerHousehold();
    check(state.household === existing.original.household && state.user === id && !state.hasPassword);
  }
  check(fixture.mail.history.length === messages);
  setStage('apply enrollment migrations with upstream signup already paused');
}

async function runScenario(fixture, edge, signal, setStage) {
  const { origin, mode, mail } = fixture;
  const requestLocal = localAuth(fixture, signal);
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
  if (mode === 'HELD_PROVIDER') {
    await runProviderReturn(fixture, edge, requestLocal, follow, setStage);
    return;
  }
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

async function runProviderReturn(fixture, edge, requestLocal, follow, setStage) {
  const { origin, mail, returningProvider } = fixture;
  const { original, identity, session } = returningProvider;
  const post = (path, body) => requestLocal(path, { method: 'POST', body });
  const sameReader = async token => {
    const current = await requestLocal('user', { token });
    check(current.ok);
    const user = await current.json();
    check(user.id === original.user && providerIdentity(user) === identity);
    const profile = await edge.transport(edge.origin + '/rest/v1/profiles?select=id,household_id', {
      headers: { Authorization: 'Bearer ' + token },
    });
    check(profile.ok);
    const rows = await profile.json();
    check(rows.length === 1 && rows[0].id === original.user && rows[0].household_id === original.household);
  };

  setStage('closed Auth settings with returning provider enabled');
  const settings = await (await requestLocal('settings')).json();
  check(settings.disable_signup === true && settings.mailer_autoconfirm === false &&
    settings.external?.email === true && settings.external?.gitlab === true && settings.external?.anonymous_users === false);

  setStage('new provider enrollment refused');
  const existing = fixture.gitLabIdentity;
  fixture.gitLabIdentity = { email: 'new-provider@example.test', id: 45 };
  try {
    const { landing } = await gitLabReturn(origin, requestLocal);
    const fragment = new URLSearchParams(landing.hash.slice(1));
    check([landing.searchParams, fragment].some(params => params.get('error_code') === 'signup_disabled') &&
      [landing.searchParams, fragment].every(params => !params.has('code') && !params.has('access_token')));
  } finally {
    fixture.gitLabIdentity = existing;
  }

  setStage('returning provider session and a fresh provider sign-in');
  await sameReader(session.access_token);
  const signIn = async () => {
    const { landing, verifier } = await gitLabReturn(origin, requestLocal);
    const returned = await exchangePkce(requestLocal, landing, verifier);
    await sameReader(returned.access_token);
  };
  await signIn();
  check(!mail.history.length);

  if (fixture.providerClient) {
    // Use the real client for the password change and the next sign-in.
    // The SMTP parser already checked the protected link and its target.
    const returned = await fixture.providerClient({
      address: providerAddress, requestLocal, localOrigin: origin,
      user: original.user, household: original.household,
      readLedger: (url, headers) => {
        check(['/rest/v1/profiles', '/rest/v1/household_members', '/rest/v1/households', '/rest/v1/accounts'].includes(url.pathname));
        return edge.transport(edge.origin + url.pathname + url.search, { headers });
      },
      followRecovery: async () => {
        check(mail.queue.length === 1 && mail.queue[0].to === providerAddress);
        const landing = await follow(mail.queue.shift().link);
        check(landing.pathname === '/reset-password' && landing.searchParams.get('code') && !landing.hash);
        return landing;
      },
    });
    await sameReader(returned);
    await signIn();
    const after = await fixture.providerHousehold();
    check(after.user === original.user && after.household === original.household && after.hasPassword === true);
    return;
  }

  setStage('provider-only account recovery via signed-out PKCE');
  const recovery = emailAttempt(origin, true);
  const request = await post('recover' + recovery.redirect, { email: providerAddress, ...recovery.challenge });
  check(request.ok && mail.queue.length === 1 && mail.queue[0].to === providerAddress);
  setStage('provider recovery link and PKCE exchange');
  const landing = await follow(mail.queue.shift().link);
  const target = new URL(new URLSearchParams(recovery.redirect).get('redirect_to'));
  check(landing.pathname === target.pathname && ['flow', 'attempt'].every(key =>
    landing.searchParams.get(key) === target.searchParams.get(key)));
  const recovered = await exchangePkce(requestLocal, landing, recovery.verifier);
  await sameReader(recovered.access_token);
  setStage('provider account password change with the recovery session');
  const password = 'New-' + randomUUID();
  const changed = await requestLocal('user', { method: 'PUT', token: recovered.access_token, body: { password } });
  check(changed.ok && (await changed.json()).id === original.user);

  setStage('password and provider sign-in after recovery');
  const login = await post('token?grant_type=password', { email: providerAddress, password });
  check(login.ok);
  const signedIn = await login.json();
  check(signedIn.access_token && signedIn.refresh_token);
  await sameReader(signedIn.access_token);
  await signIn();
  const after = await fixture.providerHousehold();
  check(after.user === original.user && after.household === original.household && after.hasPassword === true);
}

async function rehearse(mode, executable, stop, withLedgerFixture, setStage, providerClient) {
  setStage('fixture setup');
  const signupHeld = mode === 'HELD_RETURN' || mode === 'HELD_PROVIDER';
  // Both native clients wait out the real one-minute recovery interval.
  const signal = AbortSignal.any([stop, AbortSignal.timeout(mode === 'NATIVE' ? 270_000 : 150_000)]);
  const fixture = { mode, providerClient, templates: await authEmailTemplatePatch(canonicalMinteaOrigin),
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
    if (mode === 'HELD_PROVIDER') fixture.providerHousehold = () => providerHousehold(options.databaseUrl, signal);
    if (signupHeld) {
      fixture.hold = async () => {
        fixture.upstream = await startLocalGoTrue(options, executable, signal, {
          mail: { ...settings, GOTRUE_DISABLE_SIGNUP: 'true' },
        });
      };
    }
  };
  try {
    const beforeEnrollment = signupHeld ? serviceToken => holdBeforeEnrollment(fixture, signal, serviceToken, setStage)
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
      if (signupHeld) {
        setStage('both signup paths closed after enrollment migrations');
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

export async function rehearseProviderClient(signal, providerClient) {
  check(typeof providerClient === 'function' && process.env.MINTEA_LOCAL_AUTH_EMAIL_QA === '1');
  const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
  return rehearse('HELD_PROVIDER', resolve(process.env.MINTEA_LOCAL_AUTH_GOTRUE), signal,
    withLedgerFixture, () => {}, providerClient);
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
