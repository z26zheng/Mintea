import assert from 'node:assert/strict';
import test from 'node:test';
import { handler, HttpError, readJson } from '../supabase/functions/_shared/http.ts';

test('unexpected exceptions never send database or provider details to the user or logs', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const req = new Request('https://example.test');
  for (const error of [
    Object.assign(new Error('person@example.test balance 7000'), { code: 'sensitive', details: 'private request' }),
    { body: 'provider response', cause: new Error('personal data') },
    'raw internal data',
  ]) {
    const response = await handler(async () => { throw error; })(req);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Unexpected server error. Please try again.' });
  }
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), Array(3).fill(['Unexpected request failure']));
});

test('controlled validation errors remain actionable, and preflights do no work', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const send = handler(async (req) => {
    await readJson(req);
    throw new HttpError(409, 'Review the changed receipt.');
  });
  const request = (body) => new Request('https://example.test', { method: 'POST', body });
  const conflict = await send(request('{}'));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'Review the changed receipt.' });
  const invalid = await send(request('incomplete'));
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Expected a JSON body' });
  const preflight = await send(new Request('https://example.test', { method: 'OPTIONS' }));
  assert.equal(preflight.status, 200);
  assert.equal(log.mock.callCount(), 0);
});
