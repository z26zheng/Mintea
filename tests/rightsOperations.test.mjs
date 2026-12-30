import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { reviewRightsOperations, stores } from '../scripts/rights-operations.mjs';

const at = (day) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const storeRow = (scope, outcomes, subject) => stores.map((store) => scope.includes(store)
  ? { store, subject, outcome: outcomes[store], evidence: 101 }
  : { store, subject: null, outcome: 'outside_scope', evidence: 102 });

function request(ref, channel, operation, kind, outcomes, overrides = {}) {
  const subject = overrides.subject ?? ref + 10;
  const scope = Object.keys(outcomes);
  const verification = kind === null ? null : { kind, at: at(21), evidence: 109 };
  const response = {
    state: 'granted', sentAt: at(22), recipient: channel === 'representative' ? 'representative' : 'subject',
    evidence: 103, reviewer: 104, reason: null, appealEvidence: null, ...overrides.response,
  };
  return {
    ref, subject, subjectKind: channel === 'nonmember' ? 'nonmember' : 'account', operation, channel,
    receivedAt: at(20), dueAt: at(25), deadlineEvidence: 105, scopeEvidence: 106,
    appealOf: null, extension: null, scope, verification, stores: storeRow(scope, outcomes, subject), ...overrides, response,
  };
}

const restoreJournal = [
  { subject: 13, store: 'notifications', state: 'suppressed', evidence: 111 },
  { subject: 14, store: 'family_invites', state: 'erased', evidence: 112 },
  { subject: 100, store: 'household', state: 'preserved', evidence: 113 },
  { subject: 12, store: 'household', state: 'corrected', evidence: 114 },
];
const key = ({ subject, store }) => `${subject}/${store}`;

function restoreFixture(applied = restoreJournal) {
  // A stale isolated backup has the erased invite and could deliver optional mail again.
  const rows = new Set(['14/family_invites', '100/household']);
  const suppression = new Set();
  const labels = new Map([['12/household', 'Old label']]);
  for (const row of applied) {
    if (row.state === 'erased') rows.delete(key(row));
    if (row.state === 'suppressed') suppression.add(row.subject);
    if (row.state === 'corrected') labels.set(key(row), 'Reviewed label');
  }
  const observed = restoreJournal.map((row) => {
    let state;
    if (labels.has(key(row))) state = labels.get(key(row)) === 'Reviewed label' ? 'corrected' : 'preserved';
    else if (row.store === 'notifications') state = suppression.has(row.subject) ? 'suppressed' : 'preserved';
    else state = rows.has(key(row)) ? 'preserved' : 'erased';
    return { ...row, state, evidence: 120 };
  });
  return {
    snapshotAt: at(19), isolatedAt: at(27), through: at(28), checkedAt: at(28), sourceEvidence: 121, fenceEvidence: 122,
    reviewerEvidence: 123, expectedCount: restoreJournal.length, required: structuredClone(restoreJournal), observed,
  };
}

function example() {
  return {
    asOf: at(28),
    cases: [
      request(1, 'signed_in', 'access', 'fresh_session', { receipts: 'released', credit: 'released' }),
      request(2, 'locked_out', 'correction', 'private_recovery', { household: 'corrected' }),
      request(3, 'signed_in', 'withdrawal', 'session', { notifications: 'withdrawn' }),
      request(4, 'nonmember', 'erasure', 'contact_control', { family_invites: 'erased' }),
      request(5, 'locked_out', 'access', null, { bank: 'refused' }, { response: {
        state: 'refused', reason: 'identity_unverified', recipient: 'generic_reply', appealEvidence: 125,
      } }),
      request(6, 'locked_out', 'appeal', 'private_recovery', { bank: 'released' }, {
        subject: 15, appealOf: 5, receivedAt: at(23), verification: { kind: 'private_recovery', at: at(23), evidence: 126 },
        response: { sentAt: at(24), reviewer: 127 },
      }),
      request(7, 'representative', 'access', 'representative_authority', { support: 'released', receipts: 'refused' }, {
        response: { state: 'partial', reason: 'third_party_data', appealEvidence: 128 },
      }),
    ],
    maintenance: {
      mode: 'scheduled', owner: 129, ruleEvidence: 130, windowEvidence: 131, batchEvidence: 132,
      cutoffAt: at(19), windowStart: at(27), windowEnd: at(28), finishedAt: at(27), nextCheckAt: at(29),
      limit: 10, examined: 5, removed: 3, retained: 1, held: 1, remainingDue: 0,
    },
    restore: restoreFixture(),
  };
}

const codes = (input) => reviewRightsOperations(input).issues.map(({ code }) => code);

test('an unverified identity cannot accompany a partial release, even on appeal', () => {
  for (const appeal of [false, true]) {
    const input = example();
    const partial = input.cases.at(-1);
    if (appeal) {
      input.cases.push(structuredClone(partial));
      Object.assign(input.cases.at(-1), { ref: 8, operation: 'appeal', appealOf: partial.ref, receivedAt: at(23) });
      input.cases.at(-1).verification.at = at(23);
      Object.assign(input.cases.at(-1).response, { sentAt: at(24), reviewer: 211 });
    }
    assert.deepEqual(codes(input), []);
    input.cases.at(-1).response.reason = 'identity_unverified';
    assert.ok(codes(input).includes('unverified_reply_scope'));
  }
});

test('an unrelated restore control must survive outside both case subjects and replay changes', () => {
  for (const subject of [11, 13, 14, 101]) {
    const input = example();
    for (const rows of [input.restore.required, input.restore.observed]) {
      rows.find((row) => row.state === 'preserved').subject = subject;
      if (subject === 101) rows.push({
        store: 'credit', subject, state: 'erased', evidence: rows === input.restore.required ? 221 : 222,
      });
    }
    input.restore.expectedCount = input.restore.required.length;
    assert.deepEqual(codes(input), ['restore_isolation_control_missing']);
    input.restore.required.push({ store: 'household', subject: 103, state: 'preserved', evidence: 223 });
    input.restore.observed.push({ store: 'household', subject: 103, state: 'preserved', evidence: 224 });
    input.restore.expectedCount += 1;
    assert.deepEqual(codes(input), []);
  }
});

test('a copied restore journal is not independent evidence of the restored records', () => {
  const input = example();
  input.restore.observed = structuredClone(input.restore.required).reverse();
  assert.deepEqual(codes(input), ['restore_evidence_reused']);
  input.restore = restoreFixture();
  input.restore.observed[1].evidence = input.restore.required[2].evidence;
  assert.deepEqual(codes(input), ['restore_evidence_reused']);
  input.restore.observed[1].evidence = input.restore.sourceEvidence;
  assert.deepEqual(codes(input), ['restore_evidence_reused']);
  // A single independent observation report can cover multiple rows.
  input.restore.observed[1].evidence = input.restore.observed[2].evidence;
  assert.deepEqual(codes(input), []);
});

test('closed rehearsal covers scoped cases, a refusal and independent appeal across all stores', () => {
  assert.deepEqual(reviewRightsOperations(example()), { rehearsalPassed: true, cases: 7, issues: [] });
  const input = example();
  input.cases[4].stores.find((row) => row.store === 'bank').outcome = 'released';
  assert.ok(codes(input).includes('unverified_store_action'));
  input.cases[4].stores.find((row) => row.store === 'bank').outcome = 'held';
  assert.deepEqual(codes(input), ['unverified_reply_scope']);
});

test('verification and every store result must match the approved subject and channel', () => {
  const input = example();
  input.cases[0].verification.kind = 'session';
  input.cases[0].stores.find((row) => row.store === 'receipts').subject = 100;
  input.cases[0].stores = input.cases[0].stores.filter((row) => row.store !== 'processor_records');
  input.cases[1].verification.kind = 'contact_control';
  input.cases[3].scope.push('household');
  input.cases[6].response.recipient = 'subject';
  assert.deepEqual(new Set(codes(input)), new Set([
    'verification_or_recipient', 'store_coverage', 'store_scope_or_evidence', 'nonmember_scope',
    'store_action_mismatch', 'store_response_mismatch', 'unverified_store_action',
  ]));
  const representative = example();
  representative.cases[6].subjectKind = 'nonmember';
  assert.deepEqual(codes(representative), ['nonmember_scope']);
});

test('response deadline remains anchored to intake and an extension needs timely notice', () => {
  const input = example();
  input.cases[0].dueAt = at(21);
  assert.deepEqual(codes(input), ['response_late']);
  input.cases[0].extension = { noticeAt: at(21), dueAt: at(23), evidence: 133 };
  assert.deepEqual(codes(input), []);
  input.cases[0].extension.noticeAt = at(22);
  assert.deepEqual(codes(input), ['extension_notice_or_order']);

  const pending = example();
  pending.cases[0].response = {
    state: 'pending', sentAt: null, recipient: null, evidence: null, reviewer: null, reason: null, appealEvidence: null,
  };
  assert.deepEqual(codes(pending), ['response_overdue']);
  pending.cases[0].dueAt = pending.asOf;
  assert.deepEqual(codes(pending), ['response_pending']);
});

test('a refusal requires appeal instructions and an appeal cannot reuse its reviewer or widen scope', () => {
  const input = example();
  input.cases[4].response.appealEvidence = null;
  input.cases[5].response.reviewer = input.cases[4].response.reviewer;
  input.cases[5].scope.push('credit');
  assert.ok(codes(input).includes('refusal_or_appeal_notice_missing'));
  assert.ok(codes(input).includes('appeal_reviewer'));
  assert.ok(codes(input).includes('appeal_scope_or_order'));
});

test('low-traffic maintenance requires its own completed window, reconciled batch and next check', () => {
  const input = example();
  input.maintenance = {
    ...input.maintenance, mode: 'manual', examined: 0, removed: 0, retained: 0, held: 0,
  };
  assert.deepEqual(codes(input), []);
  input.maintenance.nextCheckAt = at(27);
  input.maintenance.removed = 1;
  input.maintenance.remainingDue = 1;
  assert.deepEqual(codes(input), ['maintenance_window', 'maintenance_overdue', 'maintenance_counts', 'maintenance_backlog']);
});

test('restoring a stale invitation and consent fails until erasure and suppression are replayed', () => {
  const input = example();
  input.restore = restoreFixture([]);
  assert.deepEqual(codes(input), ['restore_replay_unverified']);
  input.restore = restoreFixture(restoreJournal.filter((row) => row.state !== 'preserved'));
  assert.deepEqual(codes(input), []);
  assert.deepEqual(restoreFixture([...restoreJournal, ...restoreJournal]), restoreFixture());
  input.restore = restoreFixture([...restoreJournal, { ...restoreJournal[2], state: 'erased' }]);
  assert.deepEqual(codes(input), ['restore_replay_unverified']);
});

test('a replay cannot silently skip case effects, duplicate observations or overrun the restore fence', () => {
  const input = example();
  input.restore.required = input.restore.required.slice(2);
  input.restore.observed = input.restore.observed.slice(2);
  input.restore.expectedCount = input.restore.required.length;
  assert.deepEqual(codes(input), ['missing_suppression_replay', 'missing_erasure_replay']);
  input.restore.observed.push(input.restore.observed[0]);
  input.restore.through = at(29);
  assert.ok(codes(input).includes('restore_counts_or_duplicates'));
  assert.ok(codes(input).includes('restore_fence_or_cutoff'));
  input.restore = restoreFixture();
  input.restore.through = at(27);
  assert.deepEqual(codes(input), ['restore_fence_or_cutoff']);
});

test('a restored household must reflect a correction for the right person and store', () => {
  const input = example();
  input.restore = restoreFixture(restoreJournal.filter((row) => row.state !== 'corrected'));
  assert.deepEqual(codes(input), ['restore_replay_unverified']);
  for (const mismatch of [{ subject: 41 }, { store: 'bank' }, { state: 'preserved' }]) {
    input.restore = restoreFixture();
    for (const rows of [input.restore.required, input.restore.observed]) {
      Object.assign(rows.find((row) => row.state === 'corrected'), mismatch);
    }
    assert.deepEqual(codes(input), ['missing_correction_replay']);
  }
});

test('non-mail withdrawals and missing records require their own restore evidence', () => {
  for (const [operation, store, outcome, state, missing] of [
    ['withdrawal', 'bank', 'withdrawn', 'withdrawn', 'missing_withdrawal_replay'],
    ['withdrawal', 'property', 'withdrawn', 'withdrawn', 'missing_withdrawal_replay'],
    ['erasure', 'auth', 'no_record', 'absent', 'missing_absence_replay'],
    ['correction', 'support', 'no_record', 'absent', 'missing_absence_replay'],
    ['withdrawal', 'notifications', 'no_record', 'absent', 'missing_absence_replay'],
  ]) {
    const input = example();
    const entry = request(8, 'signed_in', operation, 'fresh_session', { [store]: outcome });
    input.cases.push(entry);
    assert.deepEqual(codes(input), [missing]);
    const row = { subject: entry.subject, store, state };
    input.restore.required.push({ ...row, evidence: 321 });
    input.restore.expectedCount++;
    input.restore.observed.push({ ...row, evidence: 322, state: 'preserved' });
    assert.deepEqual(codes(input), ['restore_replay_unverified']);
    input.restore.observed.at(-1).state = state;
    assert.deepEqual(codes(input), []);
    input.restore.observed.at(-1).evidence = input.restore.required.at(-1).evidence;
    assert.deepEqual(codes(input), ['restore_evidence_reused']);
  }
});

test('one subject and store cannot silently replace a different obligation', () => {
  const input = example();
  input.cases.push(request(8, 'signed_in', 'erasure', 'fresh_session', { household: 'erased' }, { subject: 12 }));
  assert.deepEqual(codes(input), ['missing_erasure_replay']);
  for (const rows of [input.restore.required, input.restore.observed]) {
    rows.find((row) => row.subject === 12).state = 'erased';
  }
  assert.deepEqual(codes(input), ['missing_correction_replay']);
});

test('partial decisions and appeals check only the changes that were granted', () => {
  const input = example();
  const partial = request(8, 'signed_in', 'withdrawal', 'fresh_session', {
    bank: 'withdrawn', property: 'refused',
  }, { response: { state: 'partial', reason: 'scope', appealEvidence: 351 } });
  input.cases.push(partial);
  assert.deepEqual(codes(input), ['missing_withdrawal_replay']);
  function reconcile(store, state) {
    const row = { subject: partial.subject, store, state };
    input.restore.required.push({ ...row, evidence: 352 });
    input.restore.observed.push({ ...row, evidence: 353 });
    input.restore.expectedCount++;
  }
  reconcile('bank', 'withdrawn');
  assert.deepEqual(codes(input), []);

  const appeal = request(9, 'signed_in', 'appeal', 'fresh_session', { property: 'no_record' }, {
    subject: partial.subject, appealOf: partial.ref, receivedAt: at(23),
    verification: { kind: 'fresh_session', at: at(23), evidence: 354 },
    response: { sentAt: at(24), reviewer: 355 },
  });
  input.cases.push(appeal);
  assert.deepEqual(codes(input), ['missing_absence_replay']);
  reconcile('property', 'absent');
  assert.deepEqual(codes(input), []);
  input.cases[5].stores.find((row) => row.store === 'bank').outcome = 'no_record';
  assert.deepEqual(codes(input), [], 'an access appeal does not require changing the record');
});

test('the CLI reports only schema and finding codes and never echoes source input', () => {
  const cli = new URL('../scripts/rights-operations.mjs', import.meta.url);
  const run = (input) => spawnSync(process.execPath, [decodeURIComponent(cli.pathname), '--check'], { input, encoding: 'utf8' });
  const successful = run(JSON.stringify(example()));
  assert.equal(successful.status, 0);
  assert.equal(JSON.parse(successful.stdout).rehearsalPassed, true);
  const inconsistent = example();
  inconsistent.cases[6].response.reason = 'identity_unverified';
  inconsistent.restore.required[2].subject = inconsistent.cases[6].subject;
  inconsistent.restore.required[0].evidence = 87563214;
  inconsistent.restore.observed = structuredClone(inconsistent.restore.required);
  const refused = run(JSON.stringify(inconsistent));
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, '');
  assert.deepEqual(JSON.parse(refused.stdout), {
    rehearsalPassed: false, cases: 7, issues: [
      { area: 'case', index: 6, code: 'unverified_reply_scope' },
      { area: 'restore', code: 'restore_isolation_control_missing' },
      { area: 'restore', code: 'restore_evidence_reused' },
    ],
  });
  for (const input of [
    JSON.stringify({ ...example(), email: 'private@example.test' }),
    '{"email":"private@example.test"',
    'private@example.test'.repeat(112_000),
  ]) {
    const blocked = run(input);
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).rehearsalPassed, false);
    assert.doesNotMatch(blocked.stdout + blocked.stderr, /private@example\.test/);
  }
});
