import assert from 'node:assert/strict';
import test from 'node:test';
import { captureWebAuthReturn } from '../apps/mintea/lib/webAuthStartup.ts';

function capture(path, denied = false) {
  const state = { id: 1 };
  const addresses = [];
  const result = captureWebAuthReturn({
    location: { href: 'https://app.invalid' + path },
    history: {
      state,
      replaceState(previous, _, address) {
        assert.equal(previous, state);
        if (denied) throw new Error('Unavailable');
        addresses.push(address);
      },
    },
  });
  return { result, addresses };
}

test('only a single web code survives cleanup and the browser keeps no copy in its route', () => {
  assert.deepEqual(capture('/reset-password?code=sample&lang=en#help'), {
    result: { recovery: true, code: 'sample' }, addresses: ['/reset-password?lang=en#help'],
  });
  assert.deepEqual(capture('/?code=sample'), {
    result: { recovery: false, code: 'sample' }, addresses: ['/sign-in'],
  });
  assert.deepEqual(capture('/?code=sample&type=recovery'), {
    result: { recovery: true, code: 'sample' }, addresses: ['/reset-password'],
  });
});

test('rejected or ambiguous callbacks are cleared without starting an exchange', () => {
  for (const suffix of [
    '?code=one&code=two', '?code=one#error=expired', '?error_code=expired&code=one',
    '#access_token=one&refresh_token=two', '?code=one#code=two', '?code=', '#error_description=unavailable',
  ]) {
    assert.deepEqual(capture('/reset-password' + suffix), {
      result: { recovery: true, code: null }, addresses: ['/reset-password'],
    });
  }
  assert.equal(capture('/reset-password?code=one', true).result.code, null);
});

test('normal navigation and unrelated routes do not start an auth return', () => {
  for (const path of ['/', '/?lang=en#help', '/family/accept?code=keep', '/reset-password']) {
    assert.deepEqual(capture(path), { result: null, addresses: [] });
  }
});
