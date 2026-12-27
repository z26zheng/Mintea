import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accessDeadline, creditOperations, progressMessage, sameReport,
} from '../apps/mintea/lib/creditAccess.ts';

const start = Date.parse('2026-12-22T09:00:00Z');
const at = m => new Date(start + m * 60_000).toISOString();
const open = { id: 'session', phase: 'available', bureau: 'Equifax', mode: 'simulator', expiresAt: at(15) };

test('A report is visible only inside the shorter of the two verified windows', () => {
  assert.ok(sameReport(open, { ...open }, start));
  assert.ok(sameReport({ ...open, phase: 'verified' }, open, start));
  for (const change of [{ id: 'another' }, { id: undefined }, { bureau: 'TransUnion' }, { bureau: undefined },
    { mode: 'spinwheel-sandbox' }, { expiresAt: at(0) }, { expiresAt: 'invalid' }, { phase: 'close' },
    { phase: 'busy' }, { phase: 'unknown' }, { phase: 'off' }]) {
    assert.equal(sameReport(open, { ...open, ...change }, start), false);
    assert.equal(sameReport({ ...open, ...change }, open, start), false);
  }
  assert.equal(sameReport(open, { ...open, phase: 'requested' }, start), false);
  assert.equal(sameReport(null, open, start), false);
  assert.equal(sameReport(open, open, start + 15 * 60000), false);
});

test('Verification stops at the earlier SMS or access deadline, and missing times fail closed', () => {
  const verification = { ...open, phase: 'verification' };
  assert.equal(accessDeadline(verification), 0);
  assert.equal(accessDeadline({ ...verification, challengeUntil: at(5) }), Date.parse(at(5)));
  assert.equal(accessDeadline({ ...verification, challengeUntil: at(20) }), Date.parse(at(15)));
  assert.equal(accessDeadline({ ...open, challengeUntil: at(0) }), Date.parse(at(15)));
});

test('Revocation supersedes an outstanding request without letting a late callback affect the next one', () => {
  const operations = creditOperations();
  const first = operations.start();
  assert.equal(operations.start(), null);
  const revoke = operations.start('withdraw');
  assert.equal(first.signal.aborted, true);
  assert.equal(first.current(), false);
  first.finish();
  first.cancel();
  assert.equal(operations.start('withdraw'), null);
  assert.equal(revoke.current(), true);
  revoke.finish();
  assert.equal(operations.idle(), true);
  const check = operations.start();
  operations.cancel();
  assert.ok(check.signal.aborted);
  assert.equal(check.current(), false);
});

test('A status check never consumes a visible user action or interrupts a pending withdrawal', () => {
  const operations = creditOperations();
  const background = operations.start('background');
  const read = operations.start();
  assert.equal(background.signal.aborted, true);
  assert.ok(read.current());
  assert.equal(operations.start('background'), null);
  const revoke = operations.start('withdraw');
  assert.equal(operations.start(), null);
  assert.equal(operations.start('background'), null);
  assert.ok(revoke.current());
  operations.cancel();
});

test('Incomplete test reports distinguish waiting from frozen and unavailable files', () => {
  assert.match(progressMessage('pending'), /existing request/);
  assert.match(progressMessage('frozen'), /don’t need to lift a freeze/);
  assert.match(progressMessage('unavailable'), /couldn’t provide/);
});
