import assert from 'node:assert/strict';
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

function load(path, modules = {}, deno) {
  const source = readFileSync(new URL(`../supabase/functions/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', 'Deno', outputText)((name) => modules[name], exports, deno);
  return exports;
}
const http = load('_shared/http.ts', { './release.ts': { workerRelease: 'fixture' } });
const callbacks = load('_shared/plaidLinkCallback.ts', { './emailOrigin.ts': load('_shared/emailOrigin.ts') });
const status = load('plaid-exchange/status.ts', { '../_shared/http.ts': http });
const recovery = load('plaid-exchange/recovery.ts', { '../_shared/http.ts': http });
const persist = load('plaid-exchange/persist.ts');

function fixture(endpoint, { environment = 'production', readerId = owner, settings = {}, phase = 'exchange' } = {}) {
  let route;
  const calls = [];
  const settingsRead = [];
  const deno = {
    serve(handler) { route = handler; },
    env: { get(name) { settingsRead.push(name); return settings[name]; } },
  };
  const admission = load('_shared/plaidEnrollment.ts', { './http.ts': http }, deno);
  const plaid = {
    requireEnv(name) {
      assert.equal(name, 'SUPABASE_URL');
      return 'https://fixture.example.test';
    },
    plaid(path, body, scope) {
      calls.push({ path, body, scope });
      return Promise.resolve({ link_token: 'synthetic-link', expiration: '2026-12-27T06:30:00Z' });
    },
    preparePlaidRequest() {
      assert.fail('A production recovery or a denied exchange must not load provider credentials');
    },
  };
  const admin = {
    auth: { getClaims: async () => ({ data: { claims: { sub: readerId, session_id: 'current-session', aal: 'aal1' } } }) },
    rpc(name, args) {
      calls.push({ name, args });
      const outcomes = {
        read_plaid_exchange_status: 'uncertain', begin_plaid_exchange: { phase, claim_id: 'synthetic-lease' },
        close_plaid_exchange_without_grant: true, review_saved_plaid_exchange: [],
        attach_plaid_exchange: { phase: 'saved', saved_item_id: itemId },
        finish_saved_plaid_exchange: [{ phase: 'saved', saved_item_id: itemId }],
      };
      assert.ok(Object.hasOwn(outcomes, name));
      const reply = { data: outcomes[name] };
      return Object.assign(Promise.resolve(reply), { single: async () => reply, abortSignal: async () => reply });
    },
  };
  const modules = {
    '../_shared/http.ts': http,
    '../_shared/plaid.ts': plaid,
    '../_shared/plaidEnrollment.ts': admission,
    '../_shared/plaidLinkCallback.ts': callbacks,
    '../_shared/plaidSetup.ts': { finishPlaidSetup: async () => { throw new Error('Missing synthetic provider keys'); } },
    '../_shared/supabase.ts': {
      requireCaller: async () => ({ admin, userId: readerId, householdId: 'current-household' }),
      householdPlaidEnvironment: async () => environment,
      loadItemForCaller: async (_caller, requestedId) => {
        if (requestedId !== itemId || readerId !== owner) throw new http.HttpError(404, 'Connection not found');
        return { id: itemId, ownerUserId: owner, plaidEnvironment: 'production', accessToken: 'synthetic-item-credential' };
      },
    },
    './exchange.ts': load('plaid-exchange/exchange.ts', {
      '../_shared/http.ts': http, '../_shared/plaid.ts': plaid, '../_shared/plaidEnrollment.ts': admission, './persist.ts': persist,
    }),
    './status.ts': status,
    './recovery.ts': recovery,
  };
  load(`plaid-${endpoint}/index.ts`, modules, deno);
  const send = (body) => route(new Request('https://fixture.example.test/bank', {
    method: 'POST', headers: { Authorization: 'Bearer synthetic-session' }, body: JSON.stringify(body),
  }));
  return { send, calls, settingsRead };
}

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
  const allowed = fixture('link-token', { settings: pilot });
  assert.equal((await allowed.send({})).status, 200);
  assert.equal(allowed.calls[0].path, '/link/token/create');
  assert.equal(allowed.calls[0].scope, 'production');
  assert.deepEqual(allowed.calls[0].body.user, { client_user_id: owner });
  assert.deepEqual(allowed.calls[0].body.products, ['transactions']);
});

test('Sandbox Link and owner-verified production repair do not consult the enrollment setting', async () => {
  const sandbox = fixture('link-token', { environment: 'sandbox' });
  assert.equal((await sandbox.send({})).status, 200);
  assert.equal(sandbox.calls[0].scope, 'sandbox');
  assert.equal(sandbox.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);

  const repair = fixture('link-token', { environment: 'sandbox' });
  assert.equal((await repair.send({ itemId })).status, 200);
  assert.equal(repair.calls[0].scope, 'production');
  assert.equal(repair.calls[0].body.access_token, 'synthetic-item-credential');
  assert.equal('products' in repair.calls[0].body, false);
  assert.equal(repair.settingsRead.some((name) => name.startsWith('MINTEA_PLAID_PRODUCTION_')), false);
  const wrongReader = fixture('link-token', { readerId: other });
  assert.equal((await wrongReader.send({ itemId })).status, 404);
  assert.deepEqual(wrongReader.calls, []);
});

test('production exchange exposes the same pause and preserves status and saved authorization', async () => {
  const closed = fixture('exchange');
  const denied = await closed.send({ publicToken: 'synthetic-outstanding-public-token' });
  assert.equal(denied.status, 503);
  assert.equal(denied.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await denied.json(), pause);
  assert.deepEqual(closed.calls.map(({ name }) => name), ['begin_plaid_exchange', 'close_plaid_exchange_without_grant']);
  const [begin, close] = closed.calls.map(({ args }) => args);
  assert.equal(close.p_fingerprint, begin.p_fingerprint);
  assert.equal(close.p_reason, 'not_dispatched');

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
