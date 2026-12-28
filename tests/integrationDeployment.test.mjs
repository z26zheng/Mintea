import test from 'node:test';
import assert from 'node:assert/strict';
import { clientFunctions, connectFunctions, origin, release } from '../scripts/verify-production-readiness.mjs';
import { inspectDeployment } from '../scripts/check-integration-deployment.mjs';

const sha = 'a4bd6100'.repeat(5);
const version = release + '@' + sha;
const config = {
  EXPO_PUBLIC_SUPABASE_URL: origin,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  GITHUB_SHA: sha,
};
const marker = origin + '/rest/v1/rpc/mintea_release_version';
const auth = origin + '/auth/v1/settings';
const current = origin + '/rest/v1/rpc/mintea_signup_open';
const legacy = origin + '/rest/v1/rpc/mintea_registration_available';
const endpoints = clientFunctions.map((name) => origin + '/functions/v1/' + name);
const settings = {
  external: { email: true, google: true, apple: false, phone: false, anonymous_users: false },
  disable_signup: false, mailer_autoconfirm: false, arbitrary: 'never-echo',
};
function reply(url) {
  if (url === marker) return Response.json(version);
  if (url === auth) return Response.json(settings);
  if (url === current || url === legacy) return Response.json(false);
  return new Response(null, { status: 204, headers: { 'x-mintea-release': version } });
}

test('reads a public release marker around the complete worker inventory and reports known Auth flags only', async () => {
  const calls = [];
  const result = await inspectDeployment(config, async (url, options) => {
    calls.push({ url, options });
    return reply(url);
  });
  assert.deepEqual(calls.map((call) => call.url), [marker, auth, current, legacy, ...endpoints, marker]);
  for (const { url, options } of calls) {
    const worker = endpoints.includes(url);
    assert.equal(options.method, worker ? 'OPTIONS' : 'GET');
    assert.deepEqual(options.headers, worker ? undefined : { apikey: config.EXPO_PUBLIC_SUPABASE_ANON_KEY });
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.body, undefined);
  }
  assert.equal(result.revisionsMatch, true);
  assert.equal(result.authObserved, true);
  assert.deepEqual(result.signup, { currentOpen: false, legacyOpen: false });
  assert.equal(result.signupHeld, false, 'the upstream Auth setting must also be closed');
  assert.deepEqual(result.auth, {
    email: true, google: true, apple: false, phone: false, anonymous: false,
    signupDisabled: false, emailAutoconfirm: false,
  });
  assert.equal(result.workers['native-push-dispatch'], 'matched');
  assert.equal(result.workers['notification-email-feedback'], 'matched');
  assert.deepEqual(connectFunctions.map((name) => result.workers[name]), ['matched', 'matched', 'matched']);
  assert.doesNotMatch(JSON.stringify(result), /never-echo|publishable|https:|aaaa|a4bd6100/);
});

test('the read-only diagnostic distinguishes a closed signup from an open or missing status', async () => {
  const closed = { ...settings, disable_signup: true };
  const inspect = fault => inspectDeployment(config, async url => {
    if (url === auth) return Response.json(closed);
    if (url === fault) return url === current
      ? new Response('never-echo', { status: 404 })
      : Response.json(true);
    return reply(url);
  });
  assert.equal((await inspect()).signupHeld, true);
  const unavailable = await inspect(current);
  assert.deepEqual(unavailable.signup, { currentOpen: null, legacyOpen: false });
  assert.equal(unavailable.signupHeld, false);
  assert.doesNotMatch(JSON.stringify(unavailable), /never-echo/);
  const open = await inspect(legacy);
  assert.deepEqual(open.signup, { currentOpen: false, legacyOpen: true });
  assert.equal(open.signupHeld, false);
});

test('inspects every service after a missing release RPC without echoing any server content', async () => {
  const result = await inspectDeployment(config, async (url) => {
    if (url === marker) return new Response('never-echo', { status: 404 });
    if (url === auth) return Response.json({ external: { google: 'false', email: false }, phone: 'never-echo' });
    if (url === endpoints[0]) throw Error('never-echo');
    if (url === endpoints[1]) return new Response('never-echo', { status: 401 });
    if (url === endpoints[2]) return new Response('never-echo');
    if (url === endpoints[3]) return new Response(null, { headers: { 'x-mintea-release': 'never-echo' } });
    if (url === endpoints[4]) return new Response(null, { status: 500, headers: { 'x-mintea-release': version } });
    return reply(url);
  });
  assert.equal(result.before, 'not found');
  assert.equal(result.after, 'not found');
  assert.deepEqual(Object.keys(result.workers), clientFunctions);
  assert.deepEqual(Object.values(result.workers).slice(0, 5),
    ['unavailable', 'access denied', 'no revision', 'different revision', 'unavailable']);
  assert.equal(result.revisionsMatch, false);
  assert.equal(result.authObserved, false);
  assert.equal(result.auth.email, false);
  assert.equal(result.auth.google, null);
  assert.doesNotMatch(JSON.stringify(result), /never-echo/);
});

test('rejects a moving release, a broken or oversized settings body, and redirects', async () => {
  for (const body of [
    () => Response.json({ ...settings, extra: 'x'.repeat(33 * 1024) }),
    () => new Response('bad', { headers: { 'content-type': 'application/json' } }),
    () => new Response(JSON.stringify(settings), { headers: { 'content-type': 'text/plain' } }),
    () => Response.redirect('https://example.org'),
    () => new Response(new ReadableStream({ start(c) { c.error(Error('never-echo')); } }),
      { headers: { 'content-type': 'application/json' } }),
  ]) {
    let reads = 0;
    const result = await inspectDeployment(config, async (url) => {
      if (url === marker && ++reads === 2) return Response.json(release + '@' + 'f'.repeat(40));
      return url === auth ? body() : reply(url);
    });
    assert.equal(result.before, 'matched');
    assert.equal(result.after, 'different revision');
    assert.equal(result.revisionsMatch, false);
    assert.equal(result.authObserved, false);
    assert.ok(Object.values(result.auth).every((flag) => flag === null));
  }
});

test('rejects arbitrary targets, keys, user sessions and ambiguous revisions before any request', async () => {
  let requests = 0;
  for (const override of [
    { EXPO_PUBLIC_SUPABASE_URL: 'https://example.org/' },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_fixture' },
    { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.fixture' },
    { GITHUB_SHA: sha.slice(0, 10) },
    { VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40) },
  ]) {
    await assert.rejects(inspectDeployment({ ...config, ...override }, async () => { requests++; }));
  }
  assert.equal(requests, 0);
});

test('the web and store release gate requires both signup reads closed and preserves returning email sign-in', async () => {
  const { publicSignupHeld } = await import('../scripts/verify-production-readiness.mjs');
  const closed = { ...settings, disable_signup: true };
  const observed = [];
  const held = (fault, response) => publicSignupHeld(async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { apikey: config.EXPO_PUBLIC_SUPABASE_ANON_KEY });
    assert.equal(options.body, undefined);
    assert.ok([auth, current, legacy].includes(url));
    observed.push(url);
    return url === fault ? response() : Response.json(url === auth ? closed : false);
  }, config.EXPO_PUBLIC_SUPABASE_ANON_KEY);
  assert.equal(await held(), true);
  assert.deepEqual(observed, [auth, current, legacy]);
  for (const changed of [
    settings, { ...closed, disable_signup: 'true' }, { ...closed, mailer_autoconfirm: true },
    { ...closed, external: { email: true } }, { ...closed, external: { ...closed.external, anonymous_users: true } },
    { ...closed, external: { ...closed.external, email: false } },
  ]) assert.equal(await held(auth, () => Response.json(changed)), false);
  for (const endpoint of [auth, current, legacy]) {
    for (const fail of [
      () => Response.json(true), () => Response.json('false'), () => Response.json(null),
      () => Response.json(false, { status: 206 }), () => new Response('false'),
      () => Response.json('x'.repeat(32769)), () => new Response(null, { status: 503 }),
      () => { throw new TypeError('offline'); },
    ]) assert.equal(await held(endpoint, fail), false);
  }
});
