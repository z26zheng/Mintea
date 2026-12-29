import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const owner = '31111111-1111-4111-8111-111111111111';
const other = '32222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const pilot = { MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'pilot', MINTEA_PLAID_PRODUCTION_PILOT_USER_ID: owner };
const pause = { code: 'PLAID_PRODUCTION_ENROLLMENT_PAUSED',
  error: 'New live bank connections are paused. Check Bank connections before trying again, or import a statement.' };
const selector = 'a'.repeat(64);
const reservation = '34444444-4444-4444-8444-444444444444';
const timedClaim = { data: { admitted: true, dispatch_budget_ms: 30_000, reservation_id: reservation } };
const linkToken = 'link-production-synthetic-LiNK_01';
const linkClock = Date.parse('2027-02-28T21:00:00.000Z');
const linkLifetimeMs = (4 * 60 * 60 + 30) * 1000;
const linkExpiration = new Date(linkClock + linkLifetimeMs).toISOString();

function load(path, modules = {}, deno, schedule = setTimeout) {
  const source = readFileSync(new URL(`../supabase/functions/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', 'Deno', 'setTimeout', outputText)((name) => modules[name], exports, deno, schedule);
  return exports;
}
const http = load('_shared/http.ts', { './release.ts': { workerRelease: 'fixture' } });
const callbacks = load('_shared/plaidLinkCallback.ts', { './emailOrigin.ts': load('_shared/emailOrigin.ts') });
const recovery = load('plaid-exchange/recovery.ts', { '../_shared/http.ts': http });
const status = load('plaid-exchange/status.ts', { '../_shared/http.ts': http, './recovery.ts': recovery });
const persist = load('plaid-exchange/persist.ts');

function fixture(endpoint, { environment = 'production', readerId = owner, settings = {}, phase = 'fresh',
  useReleaseHold = false,
  linkClaim = { data: { admitted: true, dispatch_budget_ms: null, reservation_id: null } },
  linkReply = { link_token: 'synthetic-link', expiration: '2026-12-27T06:30:00Z' },
  registerLink = async () => ({ data: true }), claimDelay = 0,
  availability = { data: { availability: 'available', period_ends_at: null } },
  exchangeClaim = { data: { phase: 'paused', claim_id: null } }, linkFailure } = {}) {
  let route;
  const calls = [];
  const setupCalls = [];
  const settingsRead = [];
  const deno = {
    serve(handler) { route = handler; },
    env: { get(name) { settingsRead.push(name); return settings[name]; } },
  };
  const admission = load('_shared/plaidEnrollment.ts', { './http.ts': http }, deno);
  const plaid = {
    PlaidDispatchWindowClosed: class extends Error {},
    requireEnv(name) {
      assert.equal(name, 'SUPABASE_URL');
      return 'https://fixture.example.test';
    },
    plaid(path, body, scope, _signal, dispatchBefore) {
      calls.push({ path, body, scope, dispatchBefore });
      if (linkFailure) return Promise.reject(linkFailure);
      return Promise.resolve(linkReply);
    },
    preparePlaidRequest() {
      assert.fail('A production recovery or a denied exchange must not load provider credentials');
    },
  };
  const admin = {
    rpc(name, args) {
      calls.push({ name, args });
      if (name === 'register_plaid_pilot_link') return registerLink(args);
      if (name === 'read_plaid_pilot_availability_v1') return { single: async () => availability };
      const outcomes = {
        read_plaid_exchange_status: 'uncertain', begin_plaid_exchange: { phase, claim_id: 'synthetic-lease' },
        close_plaid_exchange_without_grant: true, review_saved_plaid_exchange: [],
        attach_plaid_exchange: { phase: 'saved', saved_item_id: itemId },
        finish_saved_plaid_exchange: [{ phase: 'saved', saved_item_id: itemId }],
      };
      const link = name === 'claim_plaid_pilot_link_v2' || name === 'claim_plaid_live_link_v3';
      const exchange = name === 'claim_plaid_pilot_exchange_v2' || name === 'claim_plaid_live_exchange_v3';
      assert.ok(Object.hasOwn(outcomes, name) || link || exchange);
      const reply = link ? linkClaim : exchange ? exchangeClaim : { data: outcomes[name] };
      return Object.assign(Promise.resolve(reply), { single: async () => {
        if (claimDelay && name === 'claim_plaid_pilot_link_v2') await new Promise(resolve => setTimeout(resolve, claimDelay));
        return reply;
      }, abortSignal: async () => reply });
    },
  };
  const modules = {
    '../_shared/http.ts': http,
    '../_shared/bankLaunchScope.ts': useReleaseHold ? load('_shared/bankLaunchScope.ts') : { liveBankSetupOpen: true },
    '../_shared/plaid.ts': plaid,
    '../_shared/plaidEnrollment.ts': admission,
    '../_shared/plaidLinkCallback.ts': callbacks,
    '../_shared/plaidAutomation.ts': { plaidAutomationSignal: async () => undefined },
    '../_shared/plaidSetup.ts': { finishPlaidSetup: async () => {
      setupCalls.push('setup');
      throw new Error('Missing synthetic provider keys');
    } },
    '../_shared/supabase.ts': {
      requireCaller: async () => ({ admin, userId: readerId, householdId: 'current-household' }),
      requireCallerSession: async () => ({ p_session_id: 'current-session', p_aal: 'aal1' }),
      householdPlaidEnvironment: async () => environment,
      loadItemForCaller: async (_caller, requestedId) => {
        setupCalls.push('load-item');
        if (requestedId !== itemId || readerId !== owner) throw new http.HttpError(404, 'Connection not found');
        return { id: itemId, ownerUserId: owner, plaidEnvironment: 'production', accessToken: 'synthetic-item-credential' };
      },
    },
    './exchange.ts': load('plaid-exchange/exchange.ts', {
      '../_shared/http.ts': http, '../_shared/plaid.ts': plaid, '../_shared/plaidEnrollment.ts': admission, './persist.ts': persist,
    }, deno, queueMicrotask),
    './status.ts': status,
    './recovery.ts': recovery,
  };
  load(`plaid-${endpoint}/index.ts`, modules, deno);
  const send = (body) => route(new Request('https://fixture.example.test/bank', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic-session' }, body: JSON.stringify(body),
  }));
  return { send, calls, settingsRead, setupCalls };
}

test('the production release hold overrides flags for old clients and late authorization callbacks', async () => {
  const settings = { ...pilot, MINTEA_PLAID_PAID_CONNECT_ENABLED: 'true', PLAID_COUNTRY_CODES: 'US,CA' };
  const scope = { useReleaseHold: true, settings };
  const link = fixture('link-token', scope);
  assert.deepEqual(await (await link.send({})).json(), pause);
  const repair = await link.send({ itemId });
  assert.equal(repair.status, 503);
  assert.equal((await repair.json()).code, 'PLAID_PRODUCTION_REPAIR_PAUSED');
  assert.deepEqual(link.calls, []);
  assert.deepEqual(link.setupCalls, ['load-item']);
  assert.equal((await fixture('link-token', { ...scope, environment: 'sandbox' }).send({})).status, 200);

  for (const phase of ['fresh', 'busy', 'resume']) {
    const exchange = fixture('exchange', { ...scope, phase });
    const availability = await exchange.send({ action: 'availability-v1' });
    assert.deepEqual(await availability.json(), { availability: 'unavailable', periodEndsAt: null });
    assert.equal(availability.headers.get('Cache-Control'), 'private, no-store');
    for (const body of [
      { publicToken: 'already-issued', initialSync: 'background' },
      { action: 'continue-link', publicToken: 'already-issued' },
      { action: 'finish-saved', selector },
    ]) {
      const response = await exchange.send(body);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), pause);
    }
    assert.deepEqual(await (await exchange.send({ action: 'review-saved' })).json(), { review: null });
    assert.deepEqual(await (await exchange.send({ action: 'status' })).json(), { status: 'uncertain' });
    assert.deepEqual(exchange.calls.map(({ name }) => name), ['read_plaid_exchange_status']);
    assert.deepEqual(exchange.setupCalls, []);
  }
});

test('new production Link stays paused unless the verified caller matches the configured pilot', async () => {
  for (const setup of [{}, { settings: { ...pilot, MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'off' } },
    { settings: { ...pilot, MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'all' } },
    { settings: { MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'pilot' } },
    { settings: { ...pilot, MINTEA_PLAID_PRODUCTION_PILOT_USER_ID: `${owner} ` } },
    { settings: pilot, readerId: other }]) {
    const denied = fixture('link-token', setup);
    const reply = await denied.send({ environment: 'sandbox', ownerId: owner, enabled: true });
    assert.equal(reply.status, 503);
    assert.equal(reply.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await reply.json(), pause);
    assert.deepEqual(denied.calls, []);
  }
  const allowed = fixture('link-token', { settings: { ...pilot, PLAID_COUNTRY_CODES: 'CA,US' } });
  const reply = await allowed.send({});
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { linkToken: 'synthetic-link', expiration: '2026-12-27T06:30:00Z' });
  assert.equal(allowed.calls.length, 2);
  const [claim, dispatch] = allowed.calls;
  assert.deepEqual(claim, { name: 'claim_plaid_pilot_link_v2', args: {
    p_owner_id: owner, p_household_id: 'current-household', p_session_id: 'current-session', p_aal: 'aal1',
  } });
  assert.equal(dispatch.path, '/link/token/create');
  assert.equal(dispatch.scope, 'production');
  assert.equal(dispatch.dispatchBefore, undefined);
  assert.deepEqual(dispatch.body.user, { client_user_id: owner });
  assert.deepEqual(dispatch.body.products, ['transactions']);
  assert.deepEqual(dispatch.body.country_codes, ['US']);
  assert.deepEqual(dispatch.body.transactions, { days_requested: 90 });
});

test('Production Link waits for a positive budget claim and does not retry a lost provider reply', async t => {
  for (const linkClaim of [{ data: false }, { error: { code: 'PGRST202' } }, { data: null }]) {
    const denied = fixture('link-token', { settings: pilot, linkClaim });
    const reply = await denied.send({});
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), pause);
    assert.deepEqual(denied.calls.map(({ name }) => name), ['claim_plaid_pilot_link_v2']);
  }
  t.mock.method(console, 'error', () => {});
  const lost = fixture('link-token', { settings: pilot, linkFailure: new Error('Synthetic reply lost') });
  assert.equal((await lost.send({})).status, 500);
  assert.deepEqual(lost.calls.map(({ name, path }) => name ?? path), ['claim_plaid_pilot_link_v2', '/link/token/create']);
});

test('paid Link requires its timed reservation without contacting the pilot route on denial', async t => {
  t.mock.method(Date, 'now', () => linkClock);
  const settings = { MINTEA_PLAID_PAID_CONNECT_ENABLED: 'true' };
  const allowed = fixture('link-token', {
    settings, linkClaim: timedClaim, linkReply: { link_token: linkToken, expiration: linkExpiration },
  });
  assert.equal((await allowed.send({})).status, 200);
  assert.deepEqual(allowed.calls.map(({ name, path }) => name ?? path),
    ['claim_plaid_live_link_v3', '/link/token/create', 'register_plaid_pilot_link']);
  assert.equal(allowed.calls[0].args.p_allow_pilot, false);

  for (const options of [
    { settings },
    { settings: { ...settings, ...pilot }, linkClaim: { data: { admitted: false } } },
  ]) {
    const denied = fixture('link-token', options);
    assert.equal((await denied.send({})).status, 503);
    assert.deepEqual(denied.calls.map(({ name }) => name), ['claim_plaid_live_link_v3']);
  }
});

test('Production Link never dispatches with a missing, malformed or expired timed claim', async () => {
  const invalid = [
    [{}, 0],
    [{ dispatch_budget_ms: null }, 0],
    [{ reservation_id: null }, 0],
    [{ dispatch_budget_ms: null, reservation_id: reservation }, 0],
    [{ dispatch_budget_ms: 1000, reservation_id: null }, 0],
    [{ dispatch_budget_ms: 1000, reservation_id: 'not-a-uuid' }, 0],
    [{ dispatch_budget_ms: 1000, reservation_id: reservation + '\n' }, 0],
    ...[0, -1, 1.5, '1000', undefined, Infinity, Number.MAX_SAFE_INTEGER + 1].map(
      budget => [{ dispatch_budget_ms: budget, reservation_id: reservation }, 0],
    ),
    [{ dispatch_budget_ms: 1, reservation_id: reservation }, 20],
  ];
  for (const [fields, claimDelay] of invalid) {
    const worker = fixture('link-token', {
      settings: pilot, linkClaim: { data: { admitted: true, ...fields } }, claimDelay,
    });
    const response = await worker.send({});
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), pause);
    assert.deepEqual(worker.calls.map(({ name }) => name), ['claim_plaid_pilot_link_v2']);
  }
});

test('timed production Link releases the exact token only after its fingerprint is registered', async t => {
  t.mock.method(Date, 'now', () => linkClock);
  const expiration = linkExpiration.replace('Z', '+00:00');
  const enteredRegistration = Promise.withResolvers();
  const registration = Promise.withResolvers();
  const worker = fixture('link-token', {
    settings: pilot, linkClaim: timedClaim, linkReply: { link_token: linkToken, expiration },
    registerLink: () => {
      enteredRegistration.resolve();
      return registration.promise;
    },
  });
  let released = false;
  const result = worker.send({}).then(response => {
    released = true;
    return response;
  });
  await Promise.race([enteredRegistration.promise, result]);
  assert.equal(released, false);
  assert.deepEqual(worker.calls.map(({ name, path }) => name ?? path),
    ['claim_plaid_pilot_link_v2', '/link/token/create', 'register_plaid_pilot_link']);
  assert.ok(worker.calls[1].dispatchBefore > performance.now());
  assert.deepEqual(worker.calls[2].args, {
    p_owner_id: owner, p_household_id: 'current-household', p_session_id: 'current-session', p_aal: 'aal1',
    p_reservation_id: reservation,
    p_link_fingerprint: createHash('sha256').update(linkToken).digest('hex'),
    p_expires_at: linkExpiration,
  });
  assert.equal(JSON.stringify(worker.calls).includes(linkToken), false);

  registration.resolve({ data: true });
  const response = await result;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), { linkToken, expiration });
});

test('timed production Link pauses on invalid provider credentials or expiry without binding', async t => {
  t.mock.method(Date, 'now', () => linkClock);
  const invalidReplies = [
    null,
    {},
    ...[null, 1, '', 'link-production-', 'link-sandbox-fixture', 'link-production-bad token', 'link-production-' + 'x'.repeat(257), linkToken + '\n'].map(
      token => ({ link_token: token, expiration: linkExpiration }),
    ),
    ...[undefined, 1, 'not-a-date', '2027-02-29T00:00:00Z', '2027-02-28T24:00:00Z',
      '2027-02-28T22:00:00', '2027-03-01T00:00:00+01:00', linkExpiration + '\n',
      new Date(linkClock).toISOString(), new Date(linkClock - 1).toISOString(),
      new Date(linkClock + linkLifetimeMs + 1).toISOString(), linkExpiration.replace('.000Z', '.000001Z'),
    ].map(expiration => ({ link_token: linkToken, expiration })),
  ];
  for (const linkReply of invalidReplies) {
    const worker = fixture('link-token', { settings: pilot, linkClaim: timedClaim, linkReply });
    const response = await worker.send({});
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), pause);
    assert.deepEqual(worker.calls.map(({ name, path }) => name ?? path), ['claim_plaid_pilot_link_v2', '/link/token/create']);
  }
  const lost = fixture('link-token', { settings: pilot, linkClaim: timedClaim, linkFailure: new Error('Synthetic response lost') });
  assert.deepEqual(await (await lost.send({})).json(), pause);
  assert.deepEqual(lost.calls.map(({ name, path }) => name ?? path), ['claim_plaid_pilot_link_v2', '/link/token/create']);
});

test('timed production Link pauses when binding is unconfirmed or expires during registration', async t => {
  let now = linkClock;
  t.mock.method(Date, 'now', () => now);
  const log = t.mock.method(console, 'error', () => {});
  for (const registerLink of [
    async () => ({ data: false }),
    async () => ({ data: 'true' }),
    async () => ({ data: null }),
    async () => ({ data: true, error: { details: linkToken } }),
    async () => { throw new Error(linkToken); },
    async () => { now = Date.parse(linkExpiration); return { data: true }; },
  ]) {
    const worker = fixture('link-token', {
      settings: pilot, linkClaim: timedClaim, linkReply: { link_token: linkToken, expiration: linkExpiration }, registerLink,
    });
    const response = await worker.send({});
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await response.json(), pause);
    assert.deepEqual(worker.calls.map(({ name, path }) => name ?? path),
      ['claim_plaid_pilot_link_v2', '/link/token/create', 'register_plaid_pilot_link']);
  }
  assert.equal(log.mock.callCount(), 0);
});

test('Sandbox Link and owner-verified production repair do not consult the enrollment setting', async () => {
  const sandbox = fixture('link-token', { environment: 'sandbox' });
  assert.equal((await sandbox.send({})).status, 200);
  assert.equal(sandbox.calls.length, 1);
  assert.equal(sandbox.calls[0].scope, 'sandbox');
  assert.deepEqual(sandbox.calls[0].body.transactions, { days_requested: 90 });
  assert.equal(sandbox.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);

  const repair = fixture('link-token', { environment: 'sandbox' });
  assert.equal((await repair.send({ itemId })).status, 200);
  assert.equal(repair.calls[0].scope, 'production');
  assert.equal(repair.calls[0].body.access_token, 'synthetic-item-credential');
  assert.equal('products' in repair.calls[0].body, false);
  assert.equal('transactions' in repair.calls[0].body, false);
  assert.equal(repair.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);
  const wrongReader = fixture('link-token', { readerId: other });
  assert.equal((await wrongReader.send({ itemId })).status, 404);
  assert.deepEqual(wrongReader.calls, []);
  assert.equal((await repair.send({ itemId: 'not-a-saved-item' })).status, 404);
  assert.equal(repair.calls.length, 1);
});

test('production exchange exposes the same pause and preserves status and saved authorization', async () => {
  const closed = fixture('exchange');
  const denied = await closed.send({ publicToken: 'synthetic-outstanding-public-token' });
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await denied.json(), pause);
  assert.deepEqual(closed.calls.map(({ name }) => name), ['begin_plaid_exchange']);
  for (const exchangeClaim of [{ data: { phase: 'paused', claim_id: null } }, { error: { code: 'PGRST202' } }]) {
    const exhausted = fixture('exchange', { settings: pilot, exchangeClaim });
    const reply = await exhausted.send({ publicToken: 'synthetic-outstanding-public-token' });
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), pause);
    assert.deepEqual(exhausted.calls.map(({ name }) => name), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2']);
    assert.deepEqual(exhausted.calls[0].args, exhausted.calls[1].args);
  }

  const existing = fixture('exchange', { phase: 'resume' });
  assert.deepEqual(await (await existing.send({ action: 'status' })).json(), { status: 'uncertain' });
  assert.deepEqual(await (await existing.send({ action: 'review-saved' })).json(), { review: null });
  assert.deepEqual(await (await existing.send({ action: 'finish-saved', selector })).json(), { itemId });
  assert.deepEqual(await (await existing.send({ publicToken: 'synthetic-saved-public-token' })).json(),
    { itemId, institutionName: null, accountsLinked: 0, setupPending: true });
  assert.deepEqual(existing.calls.map(({ name }) => name), [
    'read_plaid_exchange_status', 'review_saved_plaid_exchange', 'finish_saved_plaid_exchange',
    'begin_plaid_exchange', 'attach_plaid_exchange',
  ]);
  assert.equal(existing.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);
});

test('only explicit no-lease confirmation exhaustion offers an exact client retry', async () => {
  const publicToken = 'synthetic-confirmation-token';
  for (const [claim, retryable] of [
    [{ phase: 'pending', claim_id: null, dispatch_budget_ms: null }, true],
    [{ phase: 'pending', claim_id: 'ambiguous-lease', dispatch_budget_ms: null }, false],
    [{ phase: 'pending', claim_id: null }, false],
  ]) {
    const worker = fixture('exchange', { settings: pilot, exchangeClaim: { data: claim } });
    const reply = await worker.send({ publicToken });
    assert.equal(reply.status, 409);
    const body = await reply.json();
    assert.equal(body.code, retryable ? 'PLAID_LINK_CONFIRMATION_PENDING' : undefined);
    if (retryable) assert.equal(reply.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(JSON.stringify(body).includes(publicToken), false);
    assert.deepEqual(worker.calls.map(({ name }) => name),
      ['begin_plaid_exchange', ...Array(retryable ? 6 : 1).fill('claim_plaid_pilot_exchange_v2')]);
    assert.equal(JSON.stringify(worker.calls).includes(publicToken), false);
  }
});

test('explicit Link retry completes an already saved grant locally even when funding is paused', async () => {
  const worker = fixture('exchange', { phase: 'resume' });
  const response = await worker.send({ action: 'continue-link', publicToken: 'fictional-saved-token' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), { itemId, institutionName: null, accountsLinked: 0 });
  assert.deepEqual(worker.calls.map(({ name }) => name), ['begin_plaid_exchange', 'attach_plaid_exchange']);
  assert.deepEqual(worker.setupCalls, []);
  assert.equal(worker.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);
});

test('explicit Link retry rechecks the policy, makes one pending check and cannot use Sandbox', async () => {
  const retry = { action: 'continue-link', publicToken: 'fictional-token' };
  const paused = fixture('exchange');
  assert.deepEqual(await (await paused.send(retry)).json(), pause);
  assert.deepEqual(paused.calls.map(({ name }) => name), ['begin_plaid_exchange']);

  const pending = fixture('exchange', { settings: pilot, exchangeClaim: {
    data: { phase: 'pending', claim_id: null, dispatch_budget_ms: null },
  } });
  const response = await pending.send(retry);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'PLAID_LINK_CONFIRMATION_PENDING');
  assert.deepEqual(pending.calls.map(({ name }) => name), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2']);
  assert.deepEqual(pending.setupCalls, []);

  for (const [worker, body] of [
    [fixture('exchange', { environment: 'sandbox' }), retry],
    [fixture('exchange'), { ...retry, ownerId: owner }],
  ]) {
    assert.equal((await worker.send(body)).status, 400);
    assert.deepEqual(worker.calls, []);
  }
});

test('checking bank availability cannot start Link, spend a slot, or disclose a private pilot window', async () => {
  const check = { action: 'availability-v1' };
  for (const [options, availability] of [
    [{}, 'unavailable'], [{ settings: pilot, readerId: other }, 'unavailable'],
    [{ environment: 'sandbox' }, 'available'],
  ]) {
    const scope = fixture('exchange', options);
    const response = await scope.send(check);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await response.json(), { availability, periodEndsAt: null });
    assert.deepEqual(scope.calls, []);
    assert.deepEqual(scope.setupCalls, []);
  }
  for (const extra of [{ publicToken: 'synthetic' }, { phoneNumber: '+15550100000' }, { readerId: owner },
    { householdId: 'current-household' }, { environment: 'sandbox' }, { session: 'original' }]) {
    const scope = fixture('exchange', { settings: pilot });
    assert.equal((await scope.send({ ...check, ...extra })).status, 400);
    assert.deepEqual(scope.calls, []);
    assert.deepEqual(scope.setupCalls, []);
  }
});

test('a pilot preview uses only verified scope, validates the provider cutoff and hides raw failures', async () => {
  const end = new Date(Date.now() + 86400000).toISOString();
  const cutoff = new Date(Date.now() + 4 * 3600000).toISOString();
  const response = (availability, period_ends_at) => ({ data: { availability, period_ends_at } });
  for (const [row, availability, periodEndsAt] of [
    [response('available', null), 'available', null],
    [response('available', end.replace('Z', '+00:00')), 'available', end],
    [response('available', cutoff), 'unavailable', cutoff],
    [response('unavailable', end), 'unavailable', end],
    [response('invalid', end), 'unknown', null],
    [response('unknown', end), 'unknown', null],
    [response('available', '2027-02-30T00:00:00Z'), 'unknown', null],
    [response('available', new Date(Date.now() - 1000).toISOString()), 'unknown', null],
    [response('available', new Date(Date.now() + 33 * 86400000).toISOString()), 'unknown', null],
    [{ data: { availability: 'available', period_ends_at: end, user: 'private' } }, 'unknown', null],
    [{ error: { code: 'PGRST202', message: 'private' } }, 'unknown', null],
  ]) {
    const scope = fixture('exchange', { settings: pilot, availability: row });
    const result = await scope.send({ action: 'availability-v1' });
    assert.equal(result.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await result.json(), { availability, periodEndsAt });
    assert.deepEqual(scope.calls, [{ name: 'read_plaid_pilot_availability_v1', args: {
      p_owner_id: owner, p_household_id: 'current-household', p_session_id: 'current-session', p_aal: 'aal1',
    } }]);
    assert.deepEqual(scope.setupCalls, []);
  }
  const stale = fixture('exchange', { settings: pilot, availability: { error: { code: '42501', message: 'private' } } });
  const denied = await stale.send({ action: 'availability-v1' });
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /private/);
});
