import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assessConnection,
  assessConnectionForLaunch,
  recommendPlaidStatementImport,
  summarizeConnections,
  CONSENT_WARNING_DAYS,
  STALE_AFTER_DAYS,
} from '../packages/core/src/domain/connectionHealth.ts';

const NOW = new Date('2026-07-29T12:00:00Z');

const item = (overrides = {}) => ({
  status: 'good',
  error_code: null,
  error_message: null,
  last_synced_at: '2026-07-29T06:00:00Z',
  consent_expires_at: null,
  institution_name: 'Chase',
  ...overrides,
});

test('a healthy, freshly synced connection is quiet', () => {
  const health = assessConnection(item(), NOW);
  assert.equal(health.severity, 'ok');
  assert.equal(health.label, 'Connected');
  assert.equal(health.action, null);
});

test('the launch hold keeps saved live bank warnings and points owners to management', () => {
  const expiring = item({ status: 'pending_expiration', error_code: 'PENDING_EXPIRATION' });
  const revoked = item({ status: 'revoked', error_code: 'USER_PERMISSION_REVOKED' });
  const review = item({ status: 'error', error_code: 'BANK_PERMISSION_REVIEW' });
  for (const connection of [expiring, revoked, review]) {
    const before = assessConnection(connection, NOW);
    for (const plaid_environment of ['production', null, undefined]) {
      const held = assessConnectionForLaunch({ ...connection, plaid_environment }, NOW);
      assert.equal(held.label, before.label);
      assert.equal(held.severity, before.severity);
      assert.equal(held.action, 'review-connection');
      assert.match(held.detail, /Reconnecting live banks is paused\. Review or disconnect/);
    }
    assert.deepEqual(assessConnectionForLaunch({ ...connection, plaid_environment: 'sandbox' }, NOW), before);
  }
  const pending = item({ status: 'error', error_code: 'INITIAL_SETUP_PENDING', plaid_environment: 'production' });
  assert.match(assessConnectionForLaunch(pending, NOW).detail, /Finishing live bank setup is paused/);
  assert.equal(assessConnectionForLaunch(pending, NOW).action, null);
  for (const connection of [item(), item({ status: 'error', error_code: 'ITEM_NOT_SUPPORTED' })]) {
    assert.deepEqual(assessConnectionForLaunch({ ...connection, plaid_environment: 'production' }, NOW), assessConnection(connection, NOW));
  }
});

test('a partial bank withdrawal preserves history and distinguishes paused and expired permissions', () => {
  const partial = item({ error_code: 'BANK_ACCESS_CHANGED' });
  const pending = item({ status: 'error', error_code: 'BANK_PERMISSION_REVIEW' });
  const owner = assessConnection(partial, NOW);
  assert.equal(owner.label, 'Bank access changed');
  assert.equal(owner.action, 'reconnect');
  assert.match(owner.detail, /Some accounts or balances/);
  assert.match(owner.detail, /Saved history/);
  assert.equal(assessConnection(pending, NOW).label, 'Bank updates paused');
  for (const state of [partial, pending]) {
    const family = assessConnection(state, NOW, false);
    assert.equal(family.action, null);
    assert.doesNotMatch(family.detail, /review access|saved history|reconnect/i);
    assert.equal(assessConnection({ ...state, consent_expires_at: NOW.toISOString() }, NOW).label, 'Access expired');
  }
});

test('translates a Plaid error code into something actionable', () => {
  const health = assessConnection(
    item({ status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' }),
    NOW,
  );

  assert.equal(health.severity, 'critical');
  assert.equal(health.label, 'Needs sign-in');
  assert.match(health.detail, /sign in again/);
  assert.equal(health.action, 'reconnect');
});

test('an unsupported bank connection offers statement import', () => {
  for (const error_code of ['ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED', 'SETUP_ACCOUNTS_UNSUPPORTED']) {
    const health = assessConnection(item({ status: 'error', error_code }), NOW);
    assert.deepEqual(health, {
      severity: 'critical',
      label: 'Unsupported',
      detail: 'Your bank no longer supports syncing through this connection.',
      action: 'import-statement',
    });
  }
  const temporary = assessConnection(item({ status: 'error', error_code: 'INSTITUTION_NOT_AVAILABLE' }), NOW);
  assert.equal(temporary.label, 'Error');
});

test('a Link exit without an eligible account recommends import without declaring a saved bank unsupported', () => {
  for (const error_code of ['PRODUCTS_NOT_SUPPORTED', 'NO_ACCOUNTS']) {
    assert.equal(recommendPlaidStatementImport(error_code), true);
    const health = assessConnection(item({ status: 'error', error_code }), NOW);
    assert.equal(health.label, 'Error');
    assert.notEqual(health.action, 'import-statement');
  }
});

test('a balance-only warning keeps consent renewal available when access is expiring or expired', () => {
  const balanceOnly = item({ status: 'error', error_code: 'BALANCE_REFRESH_UNSUPPORTED' });
  const soon = new Date(NOW.getTime() + 86_400_000).toISOString();
  for (const [consent_expires_at, label, severity] of [
    [soon, 'Expiring soon', 'warning'],
    [NOW.toISOString(), 'Access expired', 'critical'],
    ['2026-07-28T12:00:00Z', 'Access expired', 'critical'],
  ]) {
    const projection = { ...balanceOnly, consent_expires_at };
    const health = assessConnection(projection, NOW);
    assert.equal(health.label, label);
    assert.equal(health.severity, severity);
    assert.equal(health.action, 'reconnect');
    assert.match(health.detail, /Reconnect.*transaction updates/);
    assert.match(health.detail, /can’t refresh balances.*Check your bank for current balances/);
    assert.doesNotMatch(health.detail, /Transactions may still update/);

    const family = assessConnection({ ...projection, error_code: null }, NOW, false);
    assert.deepEqual(assessConnection(projection, NOW, false), family);
    assert.equal(family.action, null);
    assert.doesNotMatch(family.detail, /reconnect|consent|balances/iu);
  }

  const active = assessConnection(balanceOnly, NOW);
  assert.equal(active.label, 'Balance refresh unavailable');
  assert.equal(active.action, null);
  assert.match(active.detail, /Transactions may still update/);
});

test('reports incomplete cached balances independently of a successful transaction sync', () => {
  const incomplete = item({ error_code: 'BALANCE_REFRESH_INCOMPLETE' });
  const health = assessConnection(incomplete, NOW);
  assert.equal(health.label, 'Some balances may be out of date');
  assert.equal(health.severity, 'warning');
  assert.equal(health.action, null);
  assert.match(health.detail, /Transactions may still update/);
  assert.match(summarizeConnections([incomplete], NOW).message, /check your bank/i);

  const shared = assessConnection({ ...incomplete, error_code: 'BANK_UPDATES_INCOMPLETE' }, NOW);
  assert.equal(shared.label, 'Needs attention');
  assert.equal(shared.action, null);
  assert.doesNotMatch(shared.detail, /balance|Plaid|reconnect/i);
  assert.deepEqual(assessConnection(incomplete, NOW, false), shared);
  assert.equal(assessConnection({ ...incomplete, consent_expires_at: NOW.toISOString() }, NOW).label, 'Access expired');
});

test('expired consent does not override an explicit connection failure', () => {
  const expiry = { consent_expires_at: NOW.toISOString() };
  for (const [status, error_code, label, action] of [
    ['error', 'ITEM_NOT_SUPPORTED', 'Unsupported', 'import-statement'],
    ['pending_expiration', 'ITEM_NOT_SUPPORTED', 'Unsupported', 'import-statement'],
    ['login_required', 'ITEM_LOGIN_REQUIRED', 'Needs sign-in', 'reconnect'],
    ['revoked', 'USER_PERMISSION_REVOKED', 'Revoked', 'reconnect'],
  ]) {
    const health = assessConnection(item({ status, error_code, ...expiry }), NOW);
    assert.equal(health.label, label);
    assert.equal(health.action, action);
  }
});

test('pending account setup recommends refresh while real expiry still requires renewal', () => {
  const pending = item({ status: 'error', error_code: 'INITIAL_SETUP_PENDING', last_synced_at: null });
  const health = assessConnection(pending, NOW);
  assert.equal(health.label, 'Account setup pending');
  assert.equal(health.action, null);
  assert.match(health.detail, /Settings.*Refresh banks.*finish importing accounts/);
  assert.doesNotMatch(health.detail, /reconnect/i);
  assert.equal(assessConnection({ ...pending, consent_expires_at: NOW.toISOString() }, NOW).action, 'reconnect');
  assert.equal(assessConnection({ ...pending, error_code: null }, NOW, false).label, 'Needs attention');
  assert.doesNotMatch(assessConnection(pending, NOW, false).detail, /setup|refresh banks/i);
  assert.equal(assessConnection(item(), NOW).label, 'Connected');
});

test('a Family member gets the warning without owner-only recovery advice or diagnostics', () => {
  for (const problem of [
    { status: 'error' },
    { status: 'error', error_code: 'ITEM_NOT_SUPPORTED' },
    { status: 'error', error_code: 'INSTITUTION_NO_LONGER_SUPPORTED' },
    { status: 'error', error_code: 'BALANCE_REFRESH_UNSUPPORTED' },
    { status: 'login_required', error_message: 'Owner diagnostic' },
    { status: 'pending_expiration' },
    { consent_expires_at: '2026-07-30T12:00:00Z' },
    { consent_expires_at: '2026-07-25T12:00:00Z' },
  ]) {
    const health = assessConnection(item(problem), NOW, false);
    assert.equal(health.action, null);
    assert.doesNotMatch(health.detail, /owner diagnostic|reconnect|unsupported|sign in|statement/iu);
    assert.match(health.detail, /updates/);
    assert.ok(['critical', 'warning'].includes(health.severity));
  }
  assert.deepEqual(assessConnection(item(), NOW, false), assessConnection(item(), NOW));
});

test('falls back to the bank message rather than swallowing an unknown code', () => {
  const health = assessConnection(
    item({
      status: 'error',
      error_code: 'SOME_NEW_CODE_WE_HAVE_NOT_SEEN',
      error_message: 'The institution is temporarily unavailable.',
    }),
    NOW,
  );

  assert.equal(health.detail, 'The institution is temporarily unavailable.');
  assert.equal(health.action, 'reconnect');
});

test('still says something useful when Plaid gives no message at all', () => {
  const health = assessConnection(
    item({ status: 'error', error_code: null, error_message: null }),
    NOW,
  );

  assert.equal(health.severity, 'critical');
  assert.ok(health.detail.length > 0);
  assert.equal(health.action, 'reconnect');
});

test('warns before consent expires, not after', () => {
  const soon = new Date(NOW.getTime() + (CONSENT_WARNING_DAYS - 1) * 86_400_000);
  const health = assessConnection(
    item({ consent_expires_at: soon.toISOString() }),
    NOW,
  );

  assert.equal(health.severity, 'warning');
  assert.equal(health.label, 'Expiring soon');
  assert.equal(health.action, 'reconnect');
});

test('treats a healthy connection with distant consent expiry as fine', () => {
  const later = new Date(NOW.getTime() + (CONSENT_WARNING_DAYS + 10) * 86_400_000);
  const health = assessConnection(
    item({ consent_expires_at: later.toISOString() }),
    NOW,
  );

  assert.equal(health.severity, 'ok');
});

test('expired consent is critical even while the status still reads good', () => {
  // Plaid can leave status untouched until the next sync attempt; the date is
  // what the user actually needs to act on.
  const past = new Date(NOW.getTime() - 86_400_000);
  const health = assessConnection(
    item({ consent_expires_at: past.toISOString() }),
    NOW,
  );

  assert.equal(health.severity, 'critical');
  assert.equal(health.action, 'reconnect');
});

test('flags a connection that reports success but has gone quiet', () => {
  const old = new Date(NOW.getTime() - STALE_AFTER_DAYS * 86_400_000);
  const health = assessConnection(
    item({ last_synced_at: old.toISOString() }),
    NOW,
  );

  assert.equal(health.severity, 'warning');
  assert.equal(health.label, 'Out of date');
  assert.match(health.detail, /may be behind/);
});

test('does not offer reconnect for mere staleness', () => {
  // The connection reports healthy, so sending the user through Link would
  // most likely change nothing.
  const old = new Date(NOW.getTime() - (STALE_AFTER_DAYS + 30) * 86_400_000);
  assert.equal(
    assessConnection(item({ last_synced_at: old.toISOString() }), NOW).action,
    null,
  );
});

test('a never-synced connection is informational, not an error', () => {
  const health = assessConnection(item({ last_synced_at: null }), NOW);
  assert.equal(health.severity, 'info');
  assert.equal(health.action, null);
});

test('summary stays silent when every connection is healthy', () => {
  const summary = summarizeConnections([item(), item()], NOW);
  assert.equal(summary.severity, 'ok');
  assert.equal(summary.needingAttention, 0);
  assert.equal(summary.message, null);
});

test('summary leads with the most severe connection', () => {
  const stale = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
  const summary = summarizeConnections(
    [
      item({ institution_name: 'PNC', last_synced_at: stale }),
      item({
        institution_name: 'Chase',
        status: 'login_required',
        error_code: 'ITEM_LOGIN_REQUIRED',
      }),
    ],
    NOW,
  );

  assert.equal(summary.severity, 'critical');
  assert.equal(summary.needingAttention, 2);
  assert.match(summary.message, /^Chase:/);
  assert.match(summary.message, /1 other connection also needs attention/);
});

test('summary counts only what is actually wrong', () => {
  const summary = summarizeConnections(
    [item(), item({ status: 'revoked' }), item()],
    NOW,
  );

  assert.equal(summary.needingAttention, 1);
  assert.doesNotMatch(summary.message, /other connection/);
});

test('consent remains active until the exact expiry instant', () => {
  const expiry = new Date(NOW.getTime() + 60 * 60_000);
  assert.equal(assessConnection(item({ consent_expires_at: expiry.toISOString() }), NOW).label, 'Expiring soon');
  assert.equal(assessConnection(item({ consent_expires_at: expiry.toISOString() }), expiry).label, 'Access expired');
});

test('a pending expiration becomes critical at its known deadline for the owner and Family', () => {
  const pending = item({
    status: 'pending_expiration', error_code: 'PENDING_EXPIRATION', error_message: 'Owner diagnostic',
    consent_expires_at: NOW.toISOString(),
  });
  const beforeExpiry = new Date(NOW.getTime() - 1);
  assert.equal(assessConnection(pending, beforeExpiry).label, 'Expiring soon');
  assert.deepEqual(assessConnection(pending, beforeExpiry, false), {
    severity: 'warning', label: 'Expiring soon', detail: 'Access to bank updates is expiring soon.', action: null,
  });

  for (const at of [NOW, new Date(NOW.getTime() + 1)]) {
    assert.deepEqual(assessConnection(pending, at), {
      severity: 'critical', label: 'Access expired',
      detail: 'Your bank has withdrawn access. Reconnect to start updating again.', action: 'reconnect',
    });
    assert.deepEqual(assessConnection(pending, at, false), {
      severity: 'critical', label: 'Needs attention',
      detail: 'Some updates from this bank may be unavailable.', action: null,
    });
  }

  const withoutDeadline = { ...pending, consent_expires_at: null };
  assert.equal(assessConnection(withoutDeadline, NOW).severity, 'warning');
  assert.equal(assessConnection(withoutDeadline, NOW, false).severity, 'warning');
});
