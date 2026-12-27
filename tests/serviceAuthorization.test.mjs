import assert from 'node:assert/strict';
import test from 'node:test';
import { hasSeparateServiceAuthorization } from '../supabase/functions/_shared/serviceAuthorization.ts';

for (const header of ['x-mintea-savings-worker-secret', 'x-mintea-credit-cleanup-secret']) {
  test(`${header} requires both configured credentials and refuses a shared credential`, () => {
    const key = 'fixture-service';
    const secret = 'fixture-worker';
    const headers = new Headers({ Authorization: `Bearer ${key}`, [header]: secret });
    assert.equal(hasSeparateServiceAuthorization(headers, key, header, secret), true);
    assert.equal(hasSeparateServiceAuthorization(headers, key, header, undefined), false);
    assert.equal(hasSeparateServiceAuthorization(headers, undefined, header, secret), false);
    headers.set(header, key);
    assert.equal(hasSeparateServiceAuthorization(headers, key, header, key), false);
    assert.equal(hasSeparateServiceAuthorization(headers, key, header, secret), false);
    headers.set(header, secret);
    headers.delete('Authorization');
    assert.equal(hasSeparateServiceAuthorization(headers, key, header, secret), false);
  });
}
