import assert from 'node:assert/strict';
import { HttpError } from '../_shared/http.ts';
import { parseDisconnectRequest } from './disconnectRequest.ts';

const itemId = '12345678-0000-4000-8000-000000000001';
const accountId = '12345678-0000-4000-8000-000000000002';

Deno.test('a legacy Item request cannot implicitly remove all connected accounts', () => {
  assert.throws(() => parseDisconnectRequest({ itemId }),
    (error) => error instanceof HttpError && error.status === 409 && /choose what to do with the accounts/i.test(error.message));
  assert.throws(() => parseDisconnectRequest({ itemId, mode: null }),
    (error) => error instanceof HttpError && error.status === 400);
});

Deno.test('explicit dispositions preserve the reviewed last account when one was specified', () => {
  for (const mode of ['keep', 'remove']) {
    const request = { itemId, mode, expectedLastAccountId: accountId };
    assert.deepEqual(parseDisconnectRequest(request), request);
    assert.deepEqual(parseDisconnectRequest({ itemId, mode }), { itemId, mode, expectedLastAccountId: undefined });
  }
  assert.throws(() => parseDisconnectRequest({ itemId, mode: 'remove', expectedLastAccountId: 'invalid' }),
    (error) => error instanceof HttpError && error.status === 400);
});
