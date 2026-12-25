import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { HttpError } from '../_shared/http.ts';
import { recoverSavedAuthorization, recoveryAction } from './recovery.ts';

const selector = 'a6'.repeat(32);
const itemId = '1e5b4b76-d1d8-4100-a828-e0254621913a';
const scope = {
  p_owner_id: '7d18c157-c951-484a-843e-6acf52a39d3b',
  p_household_id: '56a84948-0868-4a89-aa7c-6be2324045f4',
  p_environment: 'sandbox',
  p_session_id: '2f46d523-67a1-41bd-9b10-a05c84454322',
  p_aal: 'aal2',
} as const;
const preview = { action: 'review-saved' } as const;
const confirm = { action: 'finish-saved', selector } as const;
const expected = (status: number) => (error: unknown) => error instanceof HttpError &&
  error.status === status && !error.message.includes(selector) && !error.message.includes('secret');
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();

function fixture(reply: unknown, status = 200) {
  const requests: { path: string; method?: string; body: unknown }[] = [];
  const admin = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const url = new URL(String(input));
      requests.push({ path: url.pathname + url.search, method: init?.method, body: JSON.parse(String(init?.body)) });
      return Promise.resolve(Response.json(reply, { status }));
    } },
  });
  const controller = new AbortController();
  return { requests, controller,
    run: (request: typeof preview | typeof confirm) => recoverSavedAuthorization(admin, scope, request, controller.signal) };
}

Deno.test('only explicit saved authorization actions can enter recovery', () => {
  for (const input of [null, {}, { publicToken: 'link' }, { action: 'status' }, { action: 'resume' }]) {
    assert.equal(recoveryAction(input), null);
  }
  assert.deepEqual(recoveryAction(preview), preview);
  assert.deepEqual(recoveryAction(confirm), confirm);
  for (const input of [{ ...preview, selector }, { ...preview, environment: 'production' }, { ...preview, publicToken: 'link' },
    { ...confirm, owner: scope.p_owner_id }, { ...confirm, phoneNumber: '+12025550122' }, { ...confirm, publicToken: 'link' },
    { ...confirm, itemId }, { action: confirm.action }, { ...confirm, selector: 'a' }, { ...confirm, selector: selector.toUpperCase() },
    { ...confirm, selector: selector + '\n' }, { ...confirm, selector: [selector] }, Object.create(preview)]) {
    assert.throws(() => recoveryAction(input), expected(400));
  }
});

Deno.test('preview discloses only the scoped selector, saved time and review expiry, without contacting Plaid', async () => {
  const stagedAt = iso(-300_000);
  const expiresAt = iso(300_000);
  const worker = fixture([{ selector, staged_at: stagedAt.replace('Z', '251+00:00'), expires_at: expiresAt,
    provider_access_token: 'secret', owner_user_id: scope.p_owner_id }]);
  const response = await worker.run(preview);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), { review: { selector, stagedAt, expiresAt } });
  assert.deepEqual(worker.requests, [{ path: '/rest/v1/rpc/review_saved_plaid_exchange', method: 'POST', body: scope }]);
  for (const empty of [[], [{ selector, staged_at: stagedAt, expires_at: iso(-1000) }]]) {
    assert.deepEqual(await (await fixture(empty).run(preview)).json(), { review: null });
  }
});

Deno.test('preview normalizes PostgreSQL session offsets and rejects invalid local times', async () => {
  const stagedAt = iso(-300_000);
  const expiresAt = iso(300_000);
  function localTimestamp(instant: string, minutes: number, suffix: string) {
    return new Date(Date.parse(instant) + minutes * 60_000).toISOString().replace('Z', suffix);
  }
  const row = { selector, staged_at: localTimestamp(stagedAt, -480, '157-08:00'),
    expires_at: localTimestamp(expiresAt, 345, '+05:45') };
  const response = await fixture([row]).run(preview);
  assert.deepEqual(await response.json(), { review: { selector, stagedAt, expiresAt } });
  for (const malformed of [
    '2026-02-30T00:45:00-08:00', '2026-12-31T24:00:00+14:00',
    stagedAt.slice(0, -1), stagedAt.replace('Z', '+00:60'), stagedAt.replace('Z', '+14:01'),
    stagedAt.replace('Z', '-15:00'), stagedAt.replace('Z', '1234-08:00'),
  ]) {
    await assert.rejects(fixture([{ ...row, staged_at: malformed }]).run(preview), expected(503));
  }
});

Deno.test('preview rejects malformed, inconsistent, duplicate or unavailable reviews', async () => {
  const row = { selector, staged_at: iso(-300_000), expires_at: iso(300_000) };
  for (const reply of [null, row, [null], [row, row], [{ ...row, selector: 'x' }], [{ ...row, staged_at: '2026-02-30T12:00:00Z' }],
    [{ ...row, expires_at: '2026-01-01' }], [{ ...row, staged_at: iso(90_000) }], [{ ...row, staged_at: iso(-86_400_001) }],
    [{ ...row, expires_at: iso(1_500_000) }], [{ ...row, expires_at: row.staged_at }]]) {
    await assert.rejects(fixture(reply).run(preview), expected(503));
  }
  await assert.rejects(fixture({ code: '42501', message: 'secret' }, 403).run(preview), expected(503));
});

Deno.test('finish sends only the selected review to the locked database operation and does no sync', async () => {
  const worker = fixture([{ phase: 'saved', saved_item_id: itemId, provider_item_id: 'secret' }]);
  const response = await worker.run(confirm);
  assert.deepEqual(await response.json(), { itemId });
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(worker.requests, [{ path: '/rest/v1/rpc/finish_saved_plaid_exchange', method: 'POST',
    body: { ...scope, p_selector: selector, p_phone: null } }]);
});

Deno.test('a stale, cancelled, or uncertain confirmation cannot report success or start another operation', async () => {
  const row = { phase: 'saved', saved_item_id: itemId };
  for (const reply of [[], null, [null], [row, row], [{ ...row, saved_item_id: 'secret' }], [{ ...row, phase: 'busy' }]]) {
    const worker = fixture(reply);
    await assert.rejects(worker.run(confirm), expected(503));
    assert.equal(worker.requests.length, 1);
  }
  await assert.rejects(fixture([{ phase: 'review', saved_item_id: null }]).run(confirm), expected(409));
  await assert.rejects(fixture({ code: '42501', message: selector }, 403).run(confirm), expected(503));
  const aborted = fixture([row]);
  aborted.controller.abort();
  await assert.rejects(aborted.run(confirm), expected(409));
  await assert.rejects(aborted.run(preview), expected(409));
  assert.deepEqual(aborted.requests, []);
});
