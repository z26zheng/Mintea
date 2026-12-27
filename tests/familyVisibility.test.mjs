import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const moduleUrl = new URL('../packages/core/src/db/family.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === moduleUrl && specifier === './client') {
    return { url: 'data:text/javascript,export const unwrap = (result) => { if (result.error) throw result.error; return result.data; };', shortCircuit: true };
  }
  if (context.parentURL === moduleUrl && specifier === './session') {
    return { url: 'data:text/javascript,export function fetchProfile() { throw new Error("Unexpected profile lookup"); }', shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
const { applyFamilyVisibility, previewFamilyVisibility } = await import(moduleUrl);
hooks.deregister();

const visible = { account_id: 'account', visibility: 'private', updated_at: 'reviewed-version', other_members: 1, audience_key: 'member' };

function client(rows = [visible]) {
  const calls = [];
  return { calls, rpc: async (name, body) => {
    calls.push({ name, body });
    return { data: name === 'preview_family_account_visibility' ? rows : [{ account_id: 'account', visibility: 'family', updated_at: 'new-version' }], error: null };
  } };
}

test('individual visibility preview is read-only and confirmation submits the reviewed version and audience', async () => {
  const api = client();
  const review = await previewFamilyVisibility(api, 'household', [{ accountId: 'account', visibility: 'family', expectedUpdatedAt: 'reviewed-version' }]);
  assert.deepEqual(api.calls, [{ name: 'preview_family_account_visibility', body: { p_household_id: 'household', p_account_ids: ['account'] } }]);
  assert.equal(review.accounts[0].nextVisibility, 'family');
  const updated = await applyFamilyVisibility(api, review);
  assert.deepEqual(api.calls[1], { name: 'apply_family_account_visibility', body: {
    p_household_id: 'household', p_audience_key: 'member', p_changes: [{
      account_id: 'account', expected_visibility: 'private', expected_updated_at: 'reviewed-version', visibility: 'family',
    }],
  } });
  assert.deepEqual(updated, [{ account_id: 'account', visibility: 'family', updated_at: 'new-version' }]);
});

test('an account detail editor with an old version must reload before reviewing sharing', async () => {
  const api = client();
  await assert.rejects(previewFamilyVisibility(api, 'household', [{
    accountId: 'account', visibility: 'family', expectedUpdatedAt: 'old-version',
  }]), /changed while you were editing/);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].name, 'preview_family_account_visibility');
});
