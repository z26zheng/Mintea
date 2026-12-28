import assert from 'node:assert/strict';
import test from 'node:test';
import { respondToMonthlyConsent } from '../supabase/functions/property-value/monthlyConsent.ts';

const accountId = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
const reference = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
const version = 'rentcast-monthly-us-2026-12-28-v1';
const expectedRevision = '2026-12-28T01:23:45.000001+00:00';
const session = { p_session_id: 'verified-session', p_aal: 'aal2' };
const signal = new AbortController().signal;
const disclosure = {
  version, purpose: 'monthly-property-estimates', provider: 'RentCast', market: 'US',
  channel: 'property-value', text: 'Synthetic disclosure text.',
};
const allow = { action: 'allow-monthly-estimates', accountId, version, expectedRevision, requestId: reference };

function fixture(result) {
  const requests = [];
  return {
    requests,
    run(body) {
      return respondToMonthlyConsent({
        householdId: 'verified-household',
        userId: 'verified-owner',
        admin: {
          rpc(name, args) {
            requests.push({ name, args });
            return { abortSignal: (received) => {
              assert.equal(received, signal);
              return Promise.resolve(result);
            } };
          },
        },
      }, session, body, signal);
    },
  };
}

test('monthly consent accepts only reviewed scope and obtains owner and session from the caller', async () => {
  const reply = { status: 'granted', grantId: reference, revision: '2026-12-28T01:23:46+00:00' };
  const route = fixture({ data: { ...reply, property: 'private fixture field' } });
  const response = await route.run(allow);
  assert.deepEqual(await response.json(), reply);
  assert.deepEqual(route.requests, [{
    name: 'change_rentcast_monthly_consent',
    args: { p_owner_id: 'verified-owner', p_household_id: 'verified-household', ...session,
      p_account_id: accountId, p_decision: 'grant', p_disclosure_version: version,
      p_expected_updated_at: expectedRevision, p_reference: reference },
  }]);
  for (const input of [
    { ...allow, viewer: 'other user' },
    { ...allow, address: 'not accepted' },
    { ...allow, expectedRevision: 'not-a-date' },
    { ...allow, requestId: null },
    { ...allow, version: null },
  ]) await assert.rejects(route.run(input), { status: 400 });
  assert.equal(route.requests.length, 1);
});

test('review returns only the current choice and disclosure, and stop applies to the exact grant', async () => {
  const read = fixture({ data: { status: 'current', activeGrantId: reference, revision: expectedRevision,
    disclosure: { ...disclosure, other: 'private fixture field' }, address: 'private fixture field' } });
  assert.deepEqual(await (await read.run({ action: 'review-monthly-estimates', accountId })).json(), {
    activeGrantId: reference, revision: expectedRevision, disclosure,
  });
  assert.equal(read.requests[0].name, 'read_rentcast_monthly_consent');

  const revoke = fixture({ data: { status: 'withdrawn', grantId: reference, revision: expectedRevision } });
  assert.equal((await (await revoke.run({ action: 'stop-monthly-estimates', accountId, grantId: reference })).json()).status,
    'withdrawn');
  assert.deepEqual(revoke.requests[0].args, {
    p_owner_id: 'verified-owner', p_household_id: 'verified-household', ...session,
    p_account_id: accountId, p_decision: 'withdraw', p_disclosure_version: null, p_expected_updated_at: null, p_reference: reference,
  });
});

test('a stale or malformed consent result fails closed', async () => {
  await assert.rejects(fixture({ data: { status: 'scope_changed' } }).run(allow), { status: 409 });
  await assert.rejects(fixture({ error: { code: '42501' } }).run(allow), { status: 409 });
  await assert.rejects(fixture({ data: { status: 'granted', grantId: accountId, revision: expectedRevision } }).run(allow),
    { status: 503 });
});
