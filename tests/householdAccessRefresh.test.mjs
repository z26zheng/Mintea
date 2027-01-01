import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { accountAccessFingerprint, createAccountAccessMonitor, readAccountAccess } from '../apps/mintea/lib/accountAccess.ts';

const member = { user_id: 'reader', household_id: 'original', role: 'member' };
const owner = { user_id: 'owner', household_id: 'original', role: 'owner' };
const original = [member, owner];
const personal = [{ ...member, household_id: 'personal', role: 'owner' }];
const account = { id: 'first', household_id: 'original', owner_user_id: 'owner', visibility: 'family', plaid_item_id: null };

function setup(initial = [account]) {
  const lists = { household_members: original, accounts: initial };
  const client = {
    from(table) {
      let start;
      let end;
      return {
        select() { return this; },
        order() { return this; },
        is() { return this; },
        range(a, b) { start = a; end = b; return this; },
        async abortSignal(signal) {
          assert(signal instanceof AbortSignal);
          const rows = lists[table];
          const result = typeof rows === 'function' ? await rows(start, signal) : await rows;
          if (!Array.isArray(result)) return result;
          const data = typeof rows === 'function' ? result : result.slice(start, end + 1);
          return { data, error: null, status: 200 };
        },
      };
    },
  };
  const monitor = createAccountAccessMonitor({
    initialCache: {}, replaceCache: () => ({}),
    read: (signal, review) => readAccountAccess(client, member.user_id, signal, review),
  });
  return { monitor, lists };
}

test('a changed membership covers the prior household while its account check is still in flight', async () => {
  const { monitor, lists } = setup();
  assert.equal(monitor.getSnapshot().changedWhileChecking, false);
  await monitor.activate();
  const previous = monitor.getSnapshot();
  assert.equal(previous.changedWhileChecking, false);
  const delay = Promise.withResolvers();
  lists.accounts = delay.promise;
  lists.household_members = personal;
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(monitor.getSnapshot().status, 'checking');
    assert.equal(monitor.verifiedScope(), undefined);
    assert.equal(monitor.getSnapshot().cache, previous.cache);
    assert.equal(monitor.getSnapshot().changedWhileChecking, true);
    assert.equal(monitor.getSnapshot().revision, 0);
  } finally {
    delay.resolve([]);
    await check;
  }
  assert.equal(monitor.verifiedScope(), accountAccessFingerprint(member.user_id, personal, []));
  assert.notEqual(monitor.getSnapshot().cache, previous.cache);
  assert.equal(monitor.getSnapshot().changedWhileChecking, false);
  assert.equal(monitor.getSnapshot().revision, 1);
});

test('loss of a shared account covers the screen even when the membership reply comes last', async () => {
  const { monitor, lists } = setup();
  await monitor.activate();
  const delay = Promise.withResolvers();
  lists.household_members = delay.promise;
  lists.accounts = [];
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(monitor.getSnapshot().status, 'checking');
  } finally {
    delay.resolve(original);
    await check;
  }
  assert.equal(monitor.getSnapshot().revision, 1);
  assert.equal(monitor.getSnapshot().status, 'ready');
});

test('a role or connection change covers old data before the other answer can grant access', async () => {
  for (const kind of ['role', 'account owner', 'bank', 'visibility']) {
    const initial = kind === 'visibility' ? { ...account, owner_user_id: 'reader' } : account;
    const { monitor, lists } = setup([initial]);
    await monitor.activate();
    const delay = Promise.withResolvers();
    if (kind === 'role') {
      lists.household_members = [{ ...member, role: 'owner' }, { ...owner, role: 'member' }];
      lists.accounts = delay.promise;
    } else {
      lists.household_members = delay.promise;
      const change = kind === 'account owner' ? { owner_user_id: 'reader' } :
        kind === 'bank' ? { plaid_item_id: 'new' } : { visibility: 'private' };
      lists.accounts = [{ ...initial, ...change }];
    }
    const check = monitor.verify();
    try {
      await settle();
      assert.equal(monitor.verifiedScope(), undefined, kind);
      assert.equal(monitor.getSnapshot().status, 'checking', kind);
    } finally {
      delay.resolve(kind === 'role' ? [account] : original);
      await check;
    }
    assert.equal(monitor.getSnapshot().revision, 1);
  }
});

test('a matching partial page and a reordered roster leave the current control mounted', async () => {
  const all = Array.from({ length: 501 }, (_, i) => ({ ...account, id: String(i) }));
  const { monitor, lists } = setup(all);
  await monitor.activate();
  const previous = monitor.getSnapshot();
  lists.household_members = [...original].reverse();
  const tail = Promise.withResolvers();
  lists.accounts = (offset) => offset === 0 ? all.slice(0, 500) : tail.promise;
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(monitor.getSnapshot(), previous);
  } finally {
    tail.resolve(all.slice(500));
    await check;
  }
  assert.equal(monitor.getSnapshot(), previous);
});

test('an early mismatch covers stale rows without waiting for the final account page', async () => {
  const all = Array.from({ length: 501 }, (_, i) => ({ ...account, id: String(i) }));
  const { monitor, lists } = setup(all);
  await monitor.activate();
  const tail = Promise.withResolvers();
  lists.accounts = (offset) => offset === 0 ? [{ ...all[0], plaid_item_id: 'new' }, ...all.slice(1, 500)] : tail.promise;
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(monitor.getSnapshot().status, 'checking');
  } finally {
    tail.resolve(all.slice(500));
    await check;
  }
  assert.equal(monitor.getSnapshot().revision, 1);
});

test('a superseded response cannot cover a freshly verified household', async () => {
  const { monitor, lists } = setup();
  await monitor.activate();
  const earlier = Promise.withResolvers();
  lists.household_members = earlier.promise;
  const oldCheck = monitor.verify();
  await settle();
  lists.household_members = original;
  await monitor.verifyAfterMembershipChange();
  const fresh = monitor.getSnapshot();
  assert.equal(fresh.status, 'ready');
  earlier.resolve(personal);
  await oldCheck;
  await settle();
  assert.equal(monitor.getSnapshot(), fresh);
});

test('a failed second read keeps the workspace covered and a successful retry still rotates it', async () => {
  const { monitor, lists } = setup();
  await monitor.activate();
  const delay = Promise.withResolvers();
  lists.accounts = delay.promise;
  lists.household_members = personal;
  const check = monitor.verify();
  await settle();
  delay.reject(new Error('Offline'));
  await check;
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  assert.equal(monitor.getSnapshot().changedWhileChecking, true);
  assert.equal(monitor.verifiedScope(), undefined);
  lists.accounts = [];
  await monitor.verify();
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.equal(monitor.getSnapshot().changedWhileChecking, false);
  assert.equal(monitor.getSnapshot().revision, 1);
});

test('an old account page paired with a new household never reopens the prior screen', async () => {
  const { monitor, lists } = setup();
  await monitor.activate();
  const states = [];
  const unsubscribe = monitor.subscribe(() => { states.push(monitor.getSnapshot().status); });
  const delay = Promise.withResolvers();
  lists.accounts = delay.promise;
  lists.household_members = personal;
  const check = monitor.verify();
  await settle();
  delay.resolve([account]);
  await check;
  assert.deepEqual(states, ['checking', 'unavailable']);
  assert.equal(monitor.verifiedScope(), undefined);
  assert.equal(monitor.getSnapshot().revision, 0);
  lists.accounts = [];
  await monitor.verify();
  assert.deepEqual(states, ['checking', 'unavailable', 'retrying', 'ready']);
  assert.equal(monitor.verifiedScope(), accountAccessFingerprint(member.user_id, personal, []));
  unsubscribe();
});

test('a missing account at an exact page boundary is detected when the empty last page arrives', async () => {
  const first = Array.from({ length: 500 }, (_, i) => ({ ...account, id: String(i) }));
  const { monitor, lists } = setup([...first, account]);
  await monitor.activate();
  const membership = Promise.withResolvers();
  const tail = Promise.withResolvers();
  lists.household_members = membership.promise;
  lists.accounts = (offset) => offset === 0 ? first : tail.promise;
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(monitor.getSnapshot().status, 'ready');
    tail.resolve([]);
    await settle();
    assert.equal(monitor.getSnapshot().status, 'checking');
  } finally {
    tail.resolve([]);
    membership.resolve(original);
    await check;
  }
  assert.equal(monitor.getSnapshot().revision, 1);
  assert.equal(monitor.verifiedScope(), accountAccessFingerprint(member.user_id, original, first));
});

// A request refused by the financial access hook is different from a
// connectivity failure. Neither response says whether Auth itself signed out.
const financialRefusal = (message = 'Sign in again or verify your authenticator to access Mintea.') => ({
  status: 403, data: null, error: { code: '42501', message },
});

test('a confirmed financial denial retires saved financial reads even if the same household returns', async () => {
  for (const key of ['accounts', 'household_members']) {
    for (const refusal of [financialRefusal(), financialRefusal('Verify your authenticator to access Mintea.')]) {
      const { lists, monitor } = setup();
      await monitor.activate();
      const previous = monitor.getSnapshot();
      const originalReply = lists[key];
      lists[key] = refusal;
      await monitor.verify({ block: key === 'household_members' });
      const covered = monitor.getSnapshot();
      assert.equal(covered.status, 'unavailable');
      assert.equal(monitor.verifiedScope(), undefined);
      assert.equal(monitor.lastVerifiedHousehold(), undefined);
      assert.equal(covered.changedWhileChecking, true);
      assert.notEqual(covered.cache, previous.cache);
      assert.equal(covered.revision, previous.revision + 1);
      const scope = {};
      const decision = monitor.reviewRecoveryExit(scope, 'switch-account');
      assert.ok(decision);
      await monitor.verify({ block: true });
      assert.equal(monitor.getSnapshot().cache, covered.cache);
      assert.equal(monitor.getSnapshot().revision, covered.revision);
      assert.equal(monitor.getSnapshot().recoveryExit, decision);
      lists[key] = originalReply;
      await monitor.verify();
      const current = monitor.getSnapshot();
      assert.equal(current.recoveryExit, decision);
      monitor.cancelRecoveryExit(decision);
      assert.equal(monitor.getSnapshot().recoveryExit, null);
      assert.equal(current.status, 'ready');
      assert.equal(current.changedWhileChecking, false);
      assert.equal(current.revision, covered.revision);
      assert.equal(current.cache, covered.cache);
      assert.equal(monitor.lastVerifiedHousehold(), member.household_id);
    }
  }
});

test('a connection failure or an unrelated permission error covers the screen without dropping drafts', async () => {
  const denied = financialRefusal();
  for (const failure of [
    { status: 0, error: new Error('Offline'), data: null },
    { ...denied, status: 401 }, { ...denied, status: 503 },
    { ...denied, error: { ...denied.error, code: 'PGRST301' } },
    { ...denied, error: new Error('Gateway denied') },
    financialRefusal('Other access refusal'), financialRefusal(denied.error.message + ' extra'),
  ]) {
    const { lists, monitor } = setup();
    await monitor.activate();
    const previous = monitor.getSnapshot();
    const restore = lists.accounts;
    lists.accounts = failure;
    await monitor.verify();
    assert.equal(monitor.getSnapshot().status, 'unavailable');
    assert.equal(monitor.verifiedScope(), undefined);
    assert.equal(monitor.lastVerifiedHousehold(), member.household_id);
    assert.equal(monitor.getSnapshot().revision, previous.revision);
    assert.equal(monitor.getSnapshot().cache, previous.cache);
    lists.accounts = restore;
    await monitor.verify();
    assert.deepEqual(monitor.getSnapshot(), previous);
  }
});

test('a refusal on a later page retires the old screen before the sibling query finishes', async () => {
  const { lists, monitor } = setup();
  const page = Array.from({ length: 500 }, (_, i) => ({ ...account, id: String(i) }));
  lists.accounts = start => start ? [] : page;
  await monitor.activate();
  const before = monitor.getSnapshot();
  const pages = [];
  let sibling;
  const pending = Promise.withResolvers();
  lists.household_members = (start, signal) => {
    pages.push(start);
    sibling = signal;
    return start ? [] : pending.promise;
  };
  lists.accounts = start => start ? financialRefusal() : page;
  const check = monitor.verify();
  try {
    await settle();
    assert.equal(sibling.aborted, true);
    assert.equal(monitor.getSnapshot().status, 'unavailable');
    assert.notEqual(monitor.getSnapshot().cache, before.cache);
    assert.equal(monitor.getSnapshot().revision, before.revision + 1);
    assert.equal(monitor.lastVerifiedHousehold(), undefined);
  } finally {
    // A transport may still deliver a full page after cancellation.
    pending.resolve(Array.from({ length: 500 }, (_, i) => ({ ...member, user_id: String(i) })));
    await check;
  }
  await settle();
  assert.deepEqual(pages, [0]);
  assert.equal(monitor.getSnapshot().status, 'unavailable');
});

test('an early network failure cannot mask a financial denial from the other read', async () => {
  for (const failed of ['accounts', 'household_members']) {
    const { monitor, lists } = setup();
    await monitor.activate();
    const prior = monitor.getSnapshot();
    const delayed = Promise.withResolvers();
    lists[failed] = { data: null, error: new Error('Offline'), status: 0 };
    let sibling;
    lists[failed === 'accounts' ? 'household_members' : 'accounts'] = (_start, signal) => {
      sibling = signal;
      return delayed.promise;
    };
    const check = monitor.verify();
    try {
      await settle();
      assert.equal(sibling.aborted, false);
      assert.equal(monitor.verifiedScope(), undefined);
      assert.equal(monitor.getSnapshot().cache, prior.cache);
    } finally {
      delayed.resolve(financialRefusal());
      await check;
    }
    assert.equal(monitor.getSnapshot().status, 'unavailable');
    assert.notEqual(monitor.getSnapshot().cache, prior.cache);
    assert.equal(monitor.getSnapshot().revision, prior.revision + 1);
    assert.equal(monitor.lastVerifiedHousehold(), undefined);
  }
});

test('a definitive refusal during first access cancels the remaining read', async () => {
  for (const denied of ['accounts', 'household_members']) {
    const { monitor, lists } = setup();
    const pending = Promise.withResolvers();
    let sibling;
    lists[denied] = financialRefusal();
    lists[denied === 'accounts' ? 'household_members' : 'accounts'] = (_start, signal) => {
      sibling = signal;
      return pending.promise;
    };
    const check = monitor.activate();
    try {
      await settle();
      assert.equal(sibling.aborted, true);
      assert.equal(monitor.getSnapshot().status, 'unavailable');
      assert.equal(monitor.getSnapshot().revision, 0);
    } finally {
      pending.resolve([]);
      await check;
    }
  }
});

test('an old refusal cannot retire a different access check that already completed', async () => {
  const { lists, monitor } = setup();
  await monitor.activate();
  const earlier = Promise.withResolvers();
  lists.accounts = earlier.promise;
  const first = monitor.verify();
  await settle();
  lists.accounts = [];
  lists.household_members = personal;
  await monitor.verifyAfterMembershipChange();
  const confirmed = monitor.getSnapshot();
  earlier.resolve(financialRefusal());
  await first;
  await settle();
  assert.equal(monitor.getSnapshot(), confirmed);
  assert.equal(monitor.lastVerifiedHousehold(), 'personal');
  assert.equal(confirmed.status, 'ready');
});
