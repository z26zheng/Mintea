import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient } from '@tanstack/react-query';

import {
  accountAccessFingerprint, createAccountAccessMonitor, createAccountFormReceipt, createStatementDestinationSetup, createTransferAccountSetup,
  keepPersonalPlans, verifiedOutcomeAccount,
} from '../apps/mintea/lib/accountAccess.ts';

const household = 'family';
const viewer = 'alex';
const partner = 'bob';
const members = [
  { household_id: household, user_id: viewer, role: 'owner' },
  { household_id: household, user_id: partner, role: 'member' },
];
const accounts = [
  { household_id: household, id: 'checking', owner_user_id: viewer, plaid_item_id: null, visibility: 'family' },
  { household_id: household, id: 'savings', owner_user_id: partner, plaid_item_id: 'synthetic-link', visibility: 'family' },
];

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('the invitation shortcut requires a verified sole owner with no accounts', async () => {
  const solo = [members[0]];
  let fingerprint = accountAccessFingerprint(viewer, solo, []);
  const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => fingerprint });
  assert.equal(monitor.isSoloOwnerWithNoAccounts(viewer, household), false);
  await monitor.activate();
  assert.equal(monitor.isSoloOwnerWithNoAccounts(viewer, household), true);
  assert.equal(monitor.isSoloOwnerWithNoAccounts(partner, household), false);
  assert.equal(monitor.isSoloOwnerWithNoAccounts(viewer, 'different household'), false);
  for (const [people, rows] of [[members, []], [[{ ...members[0], role: 'member' }], []], [solo, [accounts[0]]]]) {
    fingerprint = accountAccessFingerprint(viewer, people, rows);
    await monitor.verify();
    assert.equal(monitor.isSoloOwnerWithNoAccounts(viewer, household), false);
  }
  monitor.pause();
});

test('account setup checks a receipt only for one new unlinked account owned by the same reader', async () => {
  const added = { ...accounts[0], id: 'new', visibility: 'private' };
  for (const [next, eligible] of [
    [[...accounts, added], true],
    [[...accounts, { ...added, owner_user_id: partner }], false],
    [[...accounts, { ...added, plaid_item_id: 'linked' }], false],
    [[...accounts, added, { ...added, id: 'another' }], false],
    [[{ ...accounts[0], visibility: 'private' }, accounts[1], added], false],
  ]) {
    let fingerprint = accountAccessFingerprint(viewer, members, accounts);
    const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => fingerprint });
    await monitor.activate();
    const scope = { viewer, householdId: household, revision: monitor.getSnapshot().revision };
    assert.equal(monitor.possibleOwnAccountAddition(scope), false);
    fingerprint = accountAccessFingerprint(viewer, members, next);
    await monitor.verify();
    assert.equal(monitor.possibleOwnAccountAddition(scope), eligible);
    assert.equal(monitor.verifiedAccountAdded({ ...scope, accountId: 'other' }), false);
    assert.equal(monitor.verifiedAccountAdded({ ...scope, accountId: 'new' }), eligible);
    monitor.pause();
    assert.equal(monitor.possibleOwnAccountAddition(scope), false);
  }
});

test('only the active owner can recover a rejected entry after its exact verified sharing change', async () => {
  const scene = {};
  const session = {};
  const draft = { kind: 'expense', accountId: 'checking', destinationId: null, amount: '4.20', currency: 'USD' };
  const handoff = createTransferAccountSetup();
  const original = accountAccessFingerprint(viewer, members, accounts);
  const changed = [{ ...accounts[0], visibility: 'private' }, accounts[1]];
  const scope = accountAccessFingerprint(viewer, members, changed);
  for (const [next, keep] of [
    [scope, true], [original, false],
    [accountAccessFingerprint(viewer, [members[0]], changed), false],
    [accountAccessFingerprint(viewer, members, [changed[0], { ...changed[1], owner_user_id: viewer }]), false],
  ]) {
    let current = original;
    const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => current });
    await monitor.activate();
    current = next;
    await handoff.rememberRejected(scene, viewer, household, session, 0, monitor, draft);
    // A later sharing change must not restore an old conflict that left the
    // original editor mounted and available for further changes.
    if (current === original) { current = scope; await monitor.verify(); }
    const take = (key) => handoff.takeRejected(key, viewer, household, session,
      monitor.getSnapshot().revision, monitor.verifiedScope());
    assert.equal(take({}), undefined);
    assert.equal(take(scene), keep ? draft : undefined);
    assert.equal(take(scene), undefined);
    monitor.pause();
  }
});

test('access fingerprint ignores read order and detects changes that affect partner or household access', () => {
  const shared = accountAccessFingerprint(viewer, members, accounts);
  assert.equal(accountAccessFingerprint(viewer, [...members].reverse(), [...accounts].reverse()), shared);
  assert.equal(accountAccessFingerprint(viewer, members, accounts.map((account) => ({ ...account, current_balance_cents: 10 }))), shared);
  assert.notEqual(accountAccessFingerprint(viewer, members, accounts.slice(0, 1)), shared);
  assert.notEqual(accountAccessFingerprint(viewer, members, [{ ...accounts[0], visibility: 'private' }, accounts[1]]), shared);
  assert.notEqual(accountAccessFingerprint(viewer, members.slice(0, 1), accounts), shared);
  assert.notEqual(accountAccessFingerprint(viewer, [{ ...members[0], role: 'member' }, members[1]], accounts), shared);
  assert.notEqual(accountAccessFingerprint(viewer, members, [accounts[0], { ...accounts[1], owner_user_id: viewer }]), shared);
  assert.notEqual(accountAccessFingerprint(viewer, members, [accounts[0], { ...accounts[1], plaid_item_id: null }]), shared);
  assert.notEqual(accountAccessFingerprint(viewer, [{ ...members[0], household_id: 'next' }], []), shared);
  assert.throws(() => accountAccessFingerprint(viewer, members.slice(1), []), /current household/);
  assert.throws(() => accountAccessFingerprint(viewer, members, [{ ...accounts[0], household_id: 'next' }]), /household changed/);
});

test('a statement can return through one owned account addition only in its original reader and scene', async () => {
  const receipt = createAccountFormReceipt();
  const draft = { source: { name: 'first.csv' } };
  const fingerprint = (rows, people = members) => accountAccessFingerprint(viewer, people, rows);
  const original = fingerprint(accounts);
  const added = { ...accounts[0], id: 'new-checking', visibility: 'private' };
  const next = fingerprint([added, ...accounts]);
  const read = (scope, user = viewer, home = household, version = 4) =>
    receipt.statementAfterSetup(user, home, version, scope);
  receipt.rememberStatement(viewer, household, 3, original, draft);
  assert.equal(read(next), draft);
  assert.equal(read(next, partner), undefined);
  assert.equal(read(next, viewer, 'another'), undefined);
  assert.equal(read(next, viewer, household, 3), undefined);
  assert.equal(read(next, viewer, household, 5), undefined);
  assert.equal(createAccountFormReceipt().statementAfterSetup(viewer, household, 4, next), undefined);
  for (const scope of [
    undefined, 'broken', original, fingerprint([...accounts, { ...added, owner_user_id: partner }]),
    fingerprint([...accounts, { ...added, plaid_item_id: 'linked' }]),
    fingerprint([...accounts, added, { ...added, id: 'extra' }]),
    fingerprint([added, ...accounts], members.slice(0, 1)),
    fingerprint([added, ...accounts], [{ ...members[0], role: 'member' }, members[1]]),
    fingerprint([added, accounts[0]]),
    fingerprint([added, { ...accounts[0], visibility: 'private' }, accounts[1]]),
    fingerprint([added, { ...accounts[0], owner_user_id: partner }, accounts[1]]),
    fingerprint([added, { ...accounts[0], plaid_item_id: 'new-link' }, accounts[1]]),
  ]) assert.equal(read(scope), undefined);
  receipt.clearStatement();
  assert.equal(read(next), undefined);
});

test('statement account suggestions are one-shot and limited to their route and access scope', () => {
  const { accountCreation } = createStatementDestinationSetup();
  const sessionScope = {};
  const suggestion = { originatingRoute: 'import', viewer, householdId: household, revision: 3, sessionScope,
    type: 'credit', currency: 'CAD' };
  const read = (route = 'import', user = viewer, home = household, revision = 3, session = sessionScope) =>
    accountCreation.take(route, user, home, revision, session);
  for (const mismatched of [
    ['activity'], ['import', partner], ['import', viewer, 'other-home'], ['import', viewer, household, 4],
    ['import', viewer, household, 3, {}],
  ]) {
    accountCreation.remember(suggestion);
    assert.equal(read(...mismatched), undefined);
    assert.equal(read(), undefined);
  }
  accountCreation.remember(suggestion);
  accountCreation.clear('activity');
  assert.equal(read(), suggestion);
  assert.equal(read(), undefined);
  accountCreation.remember(suggestion);
  accountCreation.clear('import');
  assert.equal(read(), undefined);
});

test('returning before a slow access refresh retains the file for the next scene, while cancel expires it', async () => {
  const scope = accountAccessFingerprint(viewer, members, accounts);
  const expanded = accountAccessFingerprint(viewer, members, [...accounts, { ...accounts[0], id: 'new' }]);
  for (const result of ['created', 'cancelled', 'stale read', 'unavailable']) {
    const pending = Promise.withResolvers();
    const reads = [scope, pending.promise, result === 'cancelled' ? scope : expanded];
    const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: async () => reads.shift() });
    await monitor.activate();
    const receipt = createAccountFormReceipt();
    const draft = { source: { name: 'in-progress.csv' } };
    receipt.rememberStatement(viewer, household, 0, monitor.verifiedScope(), draft);
    const check = monitor.verify();
    const returned = receipt.settleStatement(monitor);
    if (result === 'unavailable') pending.reject(new Error('Offline'));
    else pending.resolve(result === 'created' ? expanded : scope);
    await Promise.all([check, returned]);
    if (result === 'cancelled') {
      assert.equal(monitor.getSnapshot().revision, 0);
      assert.equal(receipt.statementAfterSetup(viewer, household, 1, expanded), undefined);
    } else {
      assert.equal(monitor.getSnapshot().revision, 1);
      assert.equal(receipt.statementAfterSetup(viewer, household, 1, monitor.verifiedScope()), draft);
      await receipt.settleStatement(monitor);
      assert.equal(receipt.statementAfterSetup(viewer, household, 1, expanded), undefined);
    }
    monitor.pause();
  }
});

test('transfer setup restores once after the matching account alone enlarges the same verified scope', async () => {
  const scene = {};
  const sessionScope = {};
  const draft = { accountId: 'checking', destinationId: null, sourceCurrency: 'CAD', amount: '12.37', description: 'Pocket money',
    date: '2026-12-15', tagIds: ['tag'], notes: 'Keep this memo', showDetails: true };
  const setup = createTransferAccountSetup();
  const fingerprint = (rows, people = members) => accountAccessFingerprint(viewer, people, rows);
  const added = { ...accounts[0], id: 'new-checking', visibility: 'private' };
  const original = fingerprint(accounts);
  const next = fingerprint([...accounts, added]);
  const pendingRead = deferred();
  let read = () => original;
  const monitor = createAccountAccessMonitor({ initialCache: {}, replaceCache: () => ({}), read: () => read() });
  await monitor.activate();
  const token = setup.begin(scene, viewer, household, 0, original, draft, sessionScope, 'CAD');
  assert.equal(setup.destinationCurrency(token, viewer, household, sessionScope), 'CAD');
  assert.equal(setup.destinationCurrency(token, viewer, household, {}), undefined);
  assert.equal(setup.destinationCurrency(token, partner, household, sessionScope), undefined);
  assert.equal(setup.destinationCurrency(token, viewer, 'new-home', sessionScope), undefined);
  assert.equal(setup.destinationCurrency('unrelated', viewer, household, sessionScope), undefined);
  setup.confirm(token, viewer, household, added.id);
  read = () => pendingRead.promise;
  const returning = setup.verifyReturn(scene, monitor);
  assert.equal(monitor.getSnapshot().revision, 0);
  assert.equal(setup.take({}, viewer, 1, next, sessionScope), undefined);
  assert.equal(setup.has(scene), true);
  pendingRead.resolve(next);
  await returning;
  assert.equal(monitor.getSnapshot().revision, 1);
  assert.equal(setup.take(scene, viewer, 1, monitor.verifiedScope(), sessionScope), draft);
  assert.equal(setup.take(scene, viewer, 1, next, sessionScope), undefined);
  monitor.pause();

  for (const [scope, confirmation, currentViewer, revision, currentSession = sessionScope] of [
    [next, null, viewer, 1],
    [next, 'unrelated-account', viewer, 1],
    [next, added.id, partner, 1],
    [next, added.id, viewer, 2],
    [next, added.id, viewer, 1, {}],
    [fingerprint([accounts[0], added]), added.id, viewer, 1],
    [fingerprint([...accounts, added, { ...added, id: 'second-account' }]), added.id, viewer, 1],
    [fingerprint([{ ...accounts[0], visibility: 'private' }, accounts[1], added]), added.id, viewer, 1],
    [fingerprint([...accounts, added], members.slice(0, 1)), added.id, viewer, 1],
    [accountAccessFingerprint(viewer, [{ ...members[0], household_id: 'new-home' }], []), added.id, viewer, 1],
  ]) {
    const attempt = setup.begin(scene, viewer, household, 0, original, draft, sessionScope);
    if (confirmation) setup.confirm(attempt, viewer, household, confirmation);
    assert.equal(setup.take(scene, currentViewer, revision, scope, currentSession), undefined);
    setup.confirm(attempt, viewer, household, added.id);
    assert.equal(setup.take(scene, viewer, 1, next, sessionScope), undefined);
  }
  const closed = setup.begin(scene, viewer, household, 0, original, draft, sessionScope);
  setup.clear(scene);
  const replacement = setup.begin(scene, viewer, household, 0, original, draft, sessionScope);
  setup.confirm(closed, viewer, household, added.id);
  setup.confirm(replacement, partner, household, added.id);
  setup.confirm(replacement, viewer, 'new-home', added.id);
  assert.equal(setup.take(scene, viewer, 1, next, sessionScope), undefined);
});

test('only a confirmed scope change rotates all financial caches and retains the viewer’s personal plans', async () => {
  const original = new QueryClient();
  original.setQueryData(['transactions', 'partner'], ['synthetic account activity']);
  original.setQueryData(['reports', 'totals'], { total: 42 });
  original.setQueryData(['notifications'], { unread: 1 });
  original.setQueryData(['personal-plans', viewer], { scenario: 'my local scenario' });
  original.setQueryData(['personal-plans', partner], { scenario: 'different viewer' });
  let timestamp = 150_000;
  let scope = 'both';
  let requests = 0;
  const monitor = createAccountAccessMonitor({
    initialCache: original,
    read: async () => { requests += 1; return scope; },
    replaceCache: (previous) => keepPersonalPlans(previous, new QueryClient(), viewer),
    now: () => timestamp,
  });

  await monitor.activate();
  await monitor.verify({ block: true, maxAgeMs: 10_000 });
  assert.equal(requests, 1);
  assert.equal(monitor.getSnapshot().cache, original);
  timestamp += 12_000;
  await monitor.verify({ block: true, maxAgeMs: 10_000 });
  assert.equal(requests, 2);
  assert.equal(monitor.getSnapshot().revision, 0);
  assert.equal(monitor.getSnapshot().cache, original);

  const late = deferred();
  const oldRequest = original.fetchQuery({ queryKey: ['transactions', 'late'], queryFn: () => late.promise });
  scope = 'own only';
  await monitor.verify();
  const rotated = monitor.getSnapshot();
  assert.equal(rotated.status, 'ready');
  assert.equal(rotated.revision, 1);
  assert.notEqual(rotated.cache, original);
  assert.deepEqual(rotated.cache.getQueryData(['personal-plans', viewer]), { scenario: 'my local scenario' });
  assert.equal(rotated.cache.getQueryData(['personal-plans', partner]), undefined);
  assert.equal(rotated.cache.getQueryData(['reports', 'totals']), undefined);
  assert.equal(rotated.cache.getQueryData(['notifications']), undefined);
  assert.equal(rotated.cache.getQueryData(['transactions', 'partner']), undefined);

  late.resolve('response issued with the old account access');
  await oldRequest;
  assert.equal(rotated.cache.getQueryData(['transactions', 'late']), undefined);
  original.clear();
  rotated.cache.clear();
});

test('foreground checks coalesce, abort on pause, and ignore a late permission response', async () => {
  const reads = [];
  const original = {};
  const monitor = createAccountAccessMonitor({
    initialCache: original,
    read: (signal) => {
      const waiting = deferred();
      reads.push({ ...waiting, signal });
      return waiting.promise;
    },
    replaceCache: () => ({}),
  });
  const initial = monitor.activate();
  assert.equal(monitor.verify({ block: true }), initial);
  await Promise.resolve();
  assert.equal(reads.length, 1);
  reads[0].resolve('shared access');
  await initial;
  assert.equal(monitor.getSnapshot().status, 'ready');

  const older = monitor.verify();
  assert.equal(monitor.getSnapshot().status, 'ready');
  await Promise.resolve();
  monitor.pause();
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(monitor.getSnapshot().status, 'checking');
  const latest = monitor.activate();
  await Promise.resolve();
  reads[2].resolve('own only');
  await latest;
  const replacement = monitor.getSnapshot().cache;
  assert.notEqual(replacement, original);
  reads[1].resolve('shared access');
  await older;
  assert.equal(monitor.getSnapshot().cache, replacement);
  assert.equal(monitor.getSnapshot().revision, 1);
});

test('a confirmed membership change replaces an active stale read and covers the old household until verified', async () => {
  const stale = deferred();
  const fresh = deferred();
  const results = ['Family', stale.promise, fresh.promise];
  const signals = [];
  const monitor = createAccountAccessMonitor({
    initialCache: {}, replaceCache: () => ({}),
    read: async (signal) => { signals.push(signal); return results.shift(); },
  });
  await monitor.activate();
  const earlier = monitor.verify();
  await Promise.resolve();
  assert.equal(monitor.verifiedScope(), 'Family');

  const rechecking = monitor.verifyAfterMembershipChange();
  assert.equal(signals[1].aborted, true);
  assert.equal(monitor.getSnapshot().status, 'checking');
  assert.equal(monitor.verifiedScope(), undefined);
  stale.resolve('Family');
  await earlier;
  assert.equal(monitor.getSnapshot().status, 'checking');
  assert.equal(signals.length, 3);
  assert.equal(signals[2].aborted, false);

  fresh.resolve('personal');
  await rechecking;
  assert.equal(monitor.verifiedScope(), 'personal');
  assert.equal(monitor.getSnapshot().revision, 1);
});

test('a membership change leaves a paused monitor and its pending sign-out decision untouched', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fresh = deferred();
  let reads = 0;
  const monitor = createAccountAccessMonitor({
    initialCache: {}, replaceCache: () => ({}),
    read: async () => ++reads === 1 ? 'Family' : fresh.promise,
  });
  await monitor.activate();
  monitor.pause();
  const hidden = monitor.getSnapshot();
  await monitor.verifyAfterMembershipChange();
  assert.equal(monitor.getSnapshot(), hidden);
  assert.equal(reads, 1);

  const stopWaiting = monitor.waitForSessionVerification();
  t.mock.timers.tick(1_500);
  const review = monitor.reviewRecoveryExit({}, 'signed-out');
  const decision = monitor.beginRecoveryExit(review);
  const renewing = monitor.getSnapshot();
  await monitor.verifyAfterMembershipChange();
  assert.equal(monitor.getSnapshot(), renewing);
  assert.equal(monitor.getSnapshot().recoveryExit, decision);
  assert.equal(reads, 1);
  stopWaiting();

  const resumed = monitor.activate();
  await Promise.resolve();
  assert.equal(reads, 2);
  assert.equal(monitor.verifiedScope(), undefined);
  fresh.resolve('personal');
  await resumed;
  assert.equal(monitor.verifiedScope(), 'personal');
  assert.equal(monitor.getSnapshot().revision, 1);
  assert.equal(monitor.getSnapshot().recoveryExit, decision);
});

test('failed and timed-out checks cover current data and retry without discarding an unchanged draft cache', async () => {
  let mode = 'ready';
  const original = {};
  const monitor = createAccountAccessMonitor({
    initialCache: original,
    read: async () => {
      if (mode === 'offline') throw new Error('Offline');
      if (mode === 'hang') return new Promise(() => {});
      return 'same scope';
    },
    replaceCache: () => ({}),
    timeoutMs: 10,
  });
  await monitor.activate();
  mode = 'offline';
  await monitor.verify({ block: true });
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  assert.equal(monitor.getSnapshot().cache, original);
  mode = 'hang';
  await monitor.verify({ block: true });
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  mode = 'ready';
  await monitor.verify({ block: true });
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.equal(monitor.getSnapshot().cache, original);
  assert.equal(monitor.getSnapshot().revision, 0);
});

test('a screen gaining focus as access becomes ready cannot reopen a completed check', async () => {
  let reads = 0;
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: async () => { reads += 1; return 'scope'; }, replaceCache: () => ({}),
  });
  const events = [];
  monitor.subscribe(() => {
    const { status } = monitor.getSnapshot();
    events.push(status);
    if (status === 'ready') void monitor.verify({ block: true, maxAgeMs: 10_000 });
  });
  await monitor.activate();
  assert.equal(reads, 1);
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.deepEqual(events, ['ready']);
});

test('a membership retry requested from a failure listener starts a new read', async () => {
  let reads = 0;
  let retried;
  const monitor = createAccountAccessMonitor({
    initialCache: {},
    read: async () => { if (!reads++) throw new Error('Transient'); return 'scope'; },
    replaceCache: () => ({}),
  });
  monitor.subscribe(() => {
    if (monitor.getSnapshot().status === 'unavailable') retried = monitor.verify({ block: true });
  });
  await monitor.activate();
  await retried;
  assert.equal(reads, 2);
  assert.equal(monitor.getSnapshot().status, 'ready');
});

test('quick initial and later blocking checks finish without an access recovery prompt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let read = deferred();
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: () => read.promise, replaceCache: () => ({}),
  });
  const initial = monitor.activate();
  assert.equal(monitor.getSnapshot().status, 'checking');
  t.mock.timers.tick(1_499);
  read.resolve('scope');
  await initial;
  assert.equal(monitor.getSnapshot().status, 'ready');
  t.mock.timers.tick(1);
  assert.equal(monitor.getSnapshot().status, 'ready');

  read = deferred();
  const refresh = monitor.verify({ block: true });
  t.mock.timers.tick(1_499);
  assert.equal(monitor.getSnapshot().status, 'checking');
  read.resolve('scope');
  await refresh;
  t.mock.timers.tick(1);
  assert.equal(monitor.getSnapshot().status, 'ready');
});

test('slow blocking rechecks offer exits for an already verified account', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const trigger of ['foreground', 'upgrade']) {
    let read = deferred();
    const monitor = createAccountAccessMonitor({
      initialCache: {}, read: () => read.promise, replaceCache: () => ({}),
    });
    const initial = monitor.activate();
    read.resolve('original scope');
    await initial;
    read = deferred();
    let check;
    if (trigger === 'foreground') {
      monitor.pause();
      check = monitor.activate();
    } else {
      check = monitor.verify();
      t.mock.timers.tick(2_000);
      assert.equal(monitor.getSnapshot().status, 'ready');
      assert.equal(monitor.verify({ block: true }), check);
    }

    t.mock.timers.tick(1_499);
    assert.equal(monitor.getSnapshot().status, 'checking', trigger);
    assert.equal(monitor.verify({ block: true }), check);
    t.mock.timers.tick(1);
    assert.equal(monitor.getSnapshot().status, 'checking-slow', trigger);
    const review = monitor.reviewRecoveryExit({}, 'switch-account');
    assert.equal(review?.phase, 'confirm', trigger);
    read.resolve('updated scope');
    await check;
    assert.equal(monitor.getSnapshot().status, 'ready', trigger);
    assert.equal(monitor.getSnapshot().recoveryExit, review, trigger);
    assert.equal(monitor.beginRecoveryExit(review)?.phase, 'pending', trigger);
  }
});

test('a slow same-reader renewal offers exits without a membership read and holds a review through reactivation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: async () => { reads++; return 'scope'; }, replaceCache: () => assert.fail('Changed cache'),
  });
  await monitor.activate();
  monitor.pause();
  const stop = monitor.waitForSessionVerification();
  t.mock.timers.tick(1_499);
  assert.equal(monitor.getSnapshot().status, 'checking');
  stop();
  t.mock.timers.tick(1);
  assert.equal(monitor.getSnapshot().status, 'checking');
  const finish = monitor.waitForSessionVerification();
  t.mock.timers.tick(1_500);
  assert.equal(monitor.getSnapshot().status, 'checking-slow');
  const review = monitor.reviewRecoveryExit({}, 'signed-out');
  assert.equal(review.phase, 'confirm');
  assert.equal(reads, 1);
  finish();
  await monitor.activate();
  assert.equal(reads, 2);
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.equal(monitor.getSnapshot().recoveryExit, review);
  const request = monitor.beginRecoveryExit(review);
  monitor.failRecoveryExit(request);
  assert.equal(monitor.getSnapshot().recoveryExit.phase, 'failed');
  monitor.cancelRecoveryExit(monitor.getSnapshot().recoveryExit);
  assert.equal(monitor.getSnapshot().recoveryExit, null);
});

test('a slow initial access check preserves the exact exit review after it resolves', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const read = deferred();
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: () => read.promise, replaceCache: () => ({}),
  });
  const scope = {};
  const initial = monitor.activate();
  assert.equal(monitor.reviewRecoveryExit(scope, 'switch-account'), null);
  t.mock.timers.tick(1_500);
  const review = monitor.reviewRecoveryExit(scope, 'switch-account');
  assert.equal(review.phase, 'confirm');
  read.resolve('scope');
  await initial;
  assert.equal(monitor.getSnapshot().status, 'ready');
  assert.equal(monitor.getSnapshot().recoveryExit, review);
  const confirmed = monitor.beginRecoveryExit(review);
  assert.equal(confirmed.phase, 'pending');
  assert.equal(monitor.beginRecoveryExit(review), null);
  monitor.cancelRecoveryExit(confirmed);
  assert.equal(monitor.getSnapshot().recoveryExit, confirmed);
});

test('a retry after failed access stays distinguishable from the first check', async (t) => {
  let response = Promise.withResolvers();
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: () => response.promise, replaceCache: () => ({}),
  });
  t.after(() => monitor.pause());
  const first = monitor.activate();
  assert.equal(monitor.getSnapshot().status, 'checking');
  await Promise.resolve();
  response.reject(new Error('Offline'));
  await first;
  assert.equal(monitor.getSnapshot().status, 'unavailable');

  response = Promise.withResolvers();
  const retry = monitor.verify({ block: true });
  assert.equal(monitor.getSnapshot().status, 'retrying');
  assert.equal(monitor.verify({ block: true }), retry);
  assert.equal(monitor.getSnapshot().status, 'retrying');
  await Promise.resolve();
  response.resolve('same scope');
  await retry;
  assert.equal(monitor.getSnapshot().status, 'ready');

  response = Promise.withResolvers();
  const failed = monitor.verify();
  await Promise.resolve();
  response.reject(new Error('Offline'));
  await failed;
  const reconnect = monitor.verify();
  assert.equal(monitor.getSnapshot().status, 'retrying');
  monitor.pause();
  await reconnect;
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  response = Promise.withResolvers();
  const resumed = monitor.activate();
  assert.equal(monitor.getSnapshot().status, 'retrying');
  await Promise.resolve();
  response.resolve('same scope');
  await resumed;
  assert.equal(monitor.getSnapshot().status, 'ready');
  monitor.pause();
  assert.equal(monitor.getSnapshot().status, 'checking');
});

test('refocusing a continuously visible page leaves its pressed control mounted during a fresh access check', async () => {
  let time = 120_000;
  let check = deferred();
  const monitor = createAccountAccessMonitor({
    initialCache: {}, read: () => check.promise, replaceCache: () => ({}), now: () => time,
  });
  const focus = () => monitor.verify({ maxAgeMs: 1_000, blockAfterMs: 60_000 });
  const first = monitor.activate();
  check.resolve('original');
  await first;
  const ready = monitor.getSnapshot();
  check = deferred();
  time += 2_000;
  const refocused = focus();
  assert.equal(monitor.getSnapshot(), ready);
  check.resolve('original');
  await refocused;
  assert.equal(monitor.getSnapshot(), ready);

  // A revoked account still rotates the cache on the foreground check.
  time += 2_000;
  check = deferred();
  const changed = focus();
  check.resolve('access reduced');
  await changed;
  assert.equal(monitor.getSnapshot().revision, 1);
  assert.notEqual(monitor.getSnapshot().cache, ready.cache);

  // A page that was hidden must remain covered, even if it was hidden briefly.
  monitor.pause();
  time += 100;
  check = deferred();
  const resumed = monitor.activate();
  assert.equal(focus(), resumed);
  assert.equal(monitor.getSnapshot().status, 'checking');
  check.resolve('access reduced');
  await resumed;
  assert.equal(monitor.getSnapshot().status, 'ready');

  // A missed timer or a clock change can turn an in-flight tick into a barrier.
  for (const elapsed of [60_000, -100]) {
    check = deferred();
    const tick = monitor.verify();
    time += elapsed;
    assert.equal(focus(), tick);
    assert.equal(monitor.getSnapshot().status, 'checking');
    check.resolve('access reduced');
    await tick;
    assert.equal(monitor.getSnapshot().status, 'ready');
  }
});

test('account creation and removal return once after access verification replaces the editor cache', async () => {
  for (const form of ['new', 'new-property', 'checking']) {
    const receipt = createAccountFormReceipt();
    const fingerprint = (rows) => accountAccessFingerprint(viewer, members, rows);
    let visible = form === 'checking' ? accounts : accounts.slice(1);
    const monitor = createAccountAccessMonitor({
      initialCache: { id: 'first' },
      read: async () => fingerprint(visible),
      replaceCache: () => ({ id: 'second' }),
    });
    await monitor.activate();
    assert.equal(receipt.getSnapshot(), null);
    assert.equal(receipt.take(form), false);
    const observed = [];
    const unsubscribe = receipt.subscribe(() => observed.push(receipt.getSnapshot()));
    receipt.complete(form);
    visible = form === 'checking' ? accounts.slice(1) : accounts;
    await monitor.verify();
    unsubscribe();
    assert.equal(monitor.getSnapshot().cache.id, 'second');
    assert.equal(receipt.getSnapshot(), form);
    assert.equal(receipt.take('another form'), false);
    assert.equal(receipt.take(form), true);
    receipt.complete(form);
    assert.equal(receipt.take(form), false);
    assert.deepEqual(observed, [form]);
    // A later scene, including a second visit by the same reader, starts clean.
    assert.equal(createAccountFormReceipt().take(form), false);
  }
});

test('recovery and merge outcomes follow a single access refresh and require the verified destination owner', () => {
  const owned = { ...accounts[0], visibility: 'private', deleted_at: null, merged_into_account_id: null };
  for (const result of [{ kind: 'recovery' }, { kind: 'merge', moved: 3, archived: 1, bank: 'pending' }]) {
    const scene = createAccountFormReceipt();
    const outcome = { ...result, accountId: owned.id, viewer, householdId: household, revision: 2 };
    const seen = [];
    const unsubscribe = scene.subscribe(() => seen.push(scene.getOutcome()));
    scene.report(outcome);
    const resolve = (rows, id = viewer, revision = 3) => verifiedOutcomeAccount(scene.getOutcome(), rows, id, revision);
    assert.equal(resolve([owned]), owned);
    assert.equal(resolve([owned], viewer, 2), owned);
    assert.equal(resolve([owned], partner), undefined);
    assert.equal(resolve([owned], viewer, 4), undefined);
    assert.equal(resolve([owned], viewer, 1), undefined);
    assert.equal(resolve(undefined), undefined);
    assert.equal(resolve([]), undefined);
    for (const change of [{ owner_user_id: partner }, { household_id: 'elsewhere' }, { id: 'another' },
      { deleted_at: 'today' }, { merged_into_account_id: 'new' }]) {
      assert.equal(resolve([{ ...owned, ...change }]), undefined);
    }
    assert.equal(Boolean(resolve([{ ...owned, visibility: 'family' }])), result.kind === 'merge');
    assert.equal(scene.getSnapshot(), null);
    assert.equal(createAccountFormReceipt().getOutcome(), null);
    scene.report(null);
    unsubscribe();
    assert.equal(resolve([owned]), undefined);
    assert.deepEqual(seen, [outcome, null]);
  }
});

test('a newer creation takes priority and only its identifiers survive a pause until handled', async t => {
  const monitor = createAccountAccessMonitor({
    initialCache: {}, replaceCache: () => ({}), viewer, login: { revision: 0 },
    read: async () => accountAccessFingerprint(viewer, members, accounts),
  });
  t.after(monitor.attachReceipts());
  await monitor.activate();
  const { setupScope, receiptScope } = monitor.getSnapshot();
  const confirmations = {};
  const scene = createAccountFormReceipt(confirmations, action => monitor.canUseReceipt(setupScope, receiptScope, action));
  const session = {};
  const scope = { viewerId: viewer, householdId: household };
  const attempt = { requestId: 'fictional-request-1234', expiresAt: 123 };
  const prior = scene.beginCreation('new', monitor, viewer, session);
  const current = scene.beginCreation('new', monitor, viewer, session);
  prior(accounts[0], scope, attempt);
  assert.equal(scene.getSnapshot(), null);
  monitor.pause();
  current({ ...accounts[0], name: 'Private balance', current_balance_cents: 98765 },
    { ...scope, email: 'private@example.com' }, { ...attempt, address: 'Example Street' });
  assert.equal(scene.takeCreation('new'), undefined);
  assert.doesNotMatch(JSON.stringify(confirmations), /Private balance|98765|private@example|Example Street/);
  await monitor.activate();
  assert.equal(scene.getSnapshot(), 'new');
  assert.equal(scene.takeCreation('new-property'), undefined);
  assert.equal(scene.take('new'), false);
  const saved = scene.takeCreation('new');
  assert.equal(saved.accountId, accounts[0].id);
  assert.deepEqual(saved.attempt, attempt);
  assert.equal(scene.takeCreation('new'), undefined);
  assert.equal(scene.take('new'), true);
  assert.doesNotMatch(JSON.stringify(confirmations), /fictional-request/);
  monitor.pause();
});

test('a recording continuation is published with account creation and belongs to that account form', () => {
  const scene = createAccountFormReceipt();
  const account = { ...accounts[0], deleted_at: null, merged_into_account_id: null };
  const recording = { accountId: account.id, viewer, householdId: household, sessionScope: {}, revision: 1 };
  const read = [];
  scene.subscribe(() => read.push([scene.getSnapshot(), scene.getRecording()]));
  scene.complete('new', recording);
  scene.complete('new', { ...recording, accountId: 'different' });
  assert.deepEqual(read, [['new', recording]]);
  assert.equal(verifiedOutcomeAccount(scene.getRecording(), [account], viewer, 2), account);
  assert.equal(verifiedOutcomeAccount(scene.getRecording(), [account], partner, 2), undefined);
  assert.equal(verifiedOutcomeAccount(scene.getRecording(), [account], viewer, 3), undefined);
  assert.equal(scene.take('new'), true);
  assert.equal(scene.take('new'), false);
  assert.equal(createAccountFormReceipt().getRecording(), null);
});
