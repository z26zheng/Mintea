import { pathToFileURL } from 'node:url';

export const stores = Object.freeze([
  'auth', 'household', 'family_invites', 'receipts', 'credit', 'bank', 'property',
  'billing', 'assisted_bills', 'savings', 'notifications', 'support',
  'processor_records', 'service_logs', 'backups', 'devices_and_exports',
]);

const nonmemberStores = new Set(['family_invites', 'notifications', 'support', 'processor_records', 'service_logs', 'backups']);
const restrictedStores = new Set(['auth', 'credit', 'bank', 'billing']);
const id = (value) => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
const count = (value) => value === 0 || id(value);
const utc = (value) => typeof value === 'string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const oneOf = (...values) => (value) => values.includes(value);
const nullable = (check) => (value) => value === null || check(value);
const list = (check, limit) => (value) => Array.isArray(value) && value.length <= limit && value.every(check);
const record = (fields) => (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === Object.keys(fields).length &&
  Object.entries(fields).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));

const actionResult = Object.freeze({ access: 'released', correction: 'corrected', withdrawal: 'withdrawn', erasure: 'erased' });
const store = oneOf(...stores);
const operation = oneOf(...Object.keys(actionResult), 'appeal');
const verificationRecord = record({
  kind: oneOf('session', 'fresh_session', 'private_recovery', 'contact_control', 'representative_authority'), at: utc, evidence: id,
});
const responseRecord = record({
  state: oneOf('pending', 'granted', 'partial', 'refused'), sentAt: nullable(utc),
  recipient: nullable(oneOf('subject', 'representative', 'generic_reply')), evidence: nullable(id), reviewer: nullable(id),
  reason: nullable(oneOf('identity_unverified', 'scope', 'third_party_data', 'retention_hold', 'unavailable')),
  appealEvidence: nullable(id),
});
const storeRecord = record({
  store, subject: nullable(id),
  outcome: oneOf(...Object.values(actionResult), 'no_record', 'held', 'refused', 'outside_scope', 'pending'),
  evidence: nullable(id),
});
const caseRecord = record({
  ref: id, subject: id, subjectKind: oneOf('account', 'nonmember'), operation,
  channel: oneOf('signed_in', 'locked_out', 'nonmember', 'representative'),
  receivedAt: utc, dueAt: utc, deadlineEvidence: id, scopeEvidence: id, appealOf: nullable(id),
  extension: nullable(record({ noticeAt: utc, dueAt: utc, evidence: id })),
  scope: list(store, stores.length), verification: nullable(verificationRecord),
  stores: list(storeRecord, stores.length), response: responseRecord,
});
const maintenanceRecord = record({
  mode: oneOf('scheduled', 'manual'), owner: id, ruleEvidence: id, windowEvidence: id, batchEvidence: id,
  cutoffAt: utc, windowStart: utc, windowEnd: utc, finishedAt: utc, nextCheckAt: utc,
  limit: id, examined: count, removed: count, retained: count, held: count, remainingDue: count,
});
const restoreRow = record({
  store, subject: id, state: oneOf('suppressed', 'erased', 'corrected', 'withdrawn', 'absent', 'preserved'), evidence: id,
});
const restoreRecord = record({
  snapshotAt: utc, isolatedAt: utc, through: utc, checkedAt: utc,
  sourceEvidence: id, fenceEvidence: id, reviewerEvidence: id, expectedCount: count,
  required: list(restoreRow, 10_000), observed: list(restoreRow, 10_000),
});
const rehearsalRecord = record({
  asOf: utc, cases: list(caseRecord, 500), maintenance: maintenanceRecord, restore: restoreRecord,
});

function verifyRequest(entry, action) {
  const { verification, channel, scope } = entry;
  if (!verification) return false;
  if (channel === 'locked_out') return verification.kind === 'private_recovery';
  if (channel === 'nonmember') return verification.kind === 'contact_control';
  if (channel === 'representative') return verification.kind === 'representative_authority';
  const sensitive = action === 'erasure' || scope.some((name) => restrictedStores.has(name));
  return verification.kind === 'fresh_session' || (!sensitive && verification.kind === 'session');
}

function reviewCase(entry, prior, asOf, flag) {
  const { subject, scope, stores: outcomes, operation, verification, response, receivedAt, dueAt, extension } = entry;
  const scopeSet = new Set(scope);
  if (!scopeSet.size || scopeSet.size !== scope.length) flag('invalid_scope');
  const nonmember = entry.subjectKind === 'nonmember';
  if (entry.channel !== 'representative' && nonmember !== (entry.channel === 'nonmember')) flag('subject_channel_mismatch');
  if (nonmember && scope.some((name) => !nonmemberStores.has(name))) flag('nonmember_scope');
  if (receivedAt > asOf || dueAt < receivedAt) flag('deadline_order');
  if (verification && (verification.at < receivedAt || verification.at > asOf)) flag('verification_order');
  if (extension && (extension.noticeAt < receivedAt || extension.noticeAt > dueAt || extension.noticeAt > asOf ||
      extension.dueAt <= dueAt || (response.sentAt && extension.noticeAt > response.sentAt))) flag('extension_notice_or_order');
  const responseDeadline = extension?.dueAt ?? dueAt;

  const appeal = operation === 'appeal';
  if (appeal) {
    if (!prior || prior.operation === 'appeal' || prior.subject !== subject || prior.subjectKind !== entry.subjectKind ||
        !['partial', 'refused'].includes(prior.response.state) || !prior.response.sentAt ||
        prior.response.sentAt > receivedAt || scope.some((name) => !prior.scope.includes(name))) flag('appeal_scope_or_order');
    if (response.reviewer !== null && response.reviewer === prior?.response.reviewer) flag('appeal_reviewer');
  } else if (entry.appealOf !== null) flag('unexpected_appeal_reference');

  const action = appeal ? prior?.operation : operation;
  const pending = response.state === 'pending';
  const limited = ['partial', 'refused'].includes(response.state);
  const generic = response.state === 'refused' && response.reason === 'identity_unverified';
  if (pending) {
    if (Object.values(response).some((value) => value !== 'pending' && value !== null)) flag('pending_has_response');
    flag(asOf > responseDeadline ? 'response_overdue' : 'response_pending');
  } else {
    if (!response.evidence || !response.reviewer || !response.sentAt || response.sentAt < receivedAt || response.sentAt > asOf) {
      flag('response_evidence_or_order');
    }
    if (response.sentAt > responseDeadline) flag('response_late');
    if (limited && (!response.reason || !response.appealEvidence)) flag('refusal_or_appeal_notice_missing');
    if (!limited && (response.reason || response.appealEvidence)) flag('unexpected_refusal');
    if (response.state === 'partial' && response.reason === 'identity_unverified') flag('unverified_reply_scope');
    if (generic) {
      if (response.recipient !== 'generic_reply' || verification !== null) flag('unverified_reply_scope');
    } else if (!verifyRequest(entry, action) || verification.at > response.sentAt ||
        response.recipient !== (entry.channel === 'representative' ? 'representative' : 'subject')) {
      flag('verification_or_recipient');
    }
  }

  const storeSet = new Set(outcomes.map((row) => row.store));
  if (outcomes.length !== stores.length || storeSet.size !== stores.length) flag('store_coverage');
  let carriedOut = 0;
  let limitedStores = 0;
  for (const row of outcomes) {
    if (!scopeSet.has(row.store)) {
      if (row.outcome !== 'outside_scope' || row.subject !== null || !row.evidence) flag('out_of_scope_store');
      continue;
    }
    if (row.outcome === 'pending' && pending && row.subject === null && row.evidence === null) continue;
    if (row.outcome === 'outside_scope' || row.outcome === 'pending' || row.subject !== subject || !row.evidence) flag('store_scope_or_evidence');
    if ([actionResult[action], 'no_record'].includes(row.outcome)) carriedOut += 1;
    else if (['held', 'refused'].includes(row.outcome)) limitedStores += 1;
    else flag('store_action_mismatch');
  }
  if ((response.state === 'granted' && carriedOut !== scopeSet.size) ||
      (response.state === 'partial' && (!carriedOut || !limitedStores)) ||
      (response.state === 'refused' && limitedStores !== scopeSet.size)) flag('store_response_mismatch');
  if ((generic && limitedStores !== scopeSet.size) || (carriedOut && !verifyRequest(entry, action))) flag('unverified_store_action');
  if (generic && outcomes.some((row) => !['outside_scope', 'refused'].includes(row.outcome))) flag('unverified_reply_scope');
}

function reviewMaintenance(run, asOf, flag) {
  if (run.cutoffAt > run.windowStart || run.windowStart > run.finishedAt || run.finishedAt > run.windowEnd ||
      run.finishedAt > asOf || run.finishedAt >= run.nextCheckAt) flag('maintenance_window');
  if (run.nextCheckAt < asOf) flag('maintenance_overdue');
  if (run.examined > run.limit || run.examined !== run.removed + run.retained + run.held) flag('maintenance_counts');
  if (run.remainingDue !== 0) flag('maintenance_backlog');
}

const restoreKey = ({ subject, store: name }) => `${subject}/${name}`;

function reviewRestore(restore, cases, byRef, asOf, flag) {
  if (restore.snapshotAt > restore.isolatedAt || restore.isolatedAt > restore.through ||
      restore.through !== asOf || restore.checkedAt !== asOf) flag('restore_fence_or_cutoff');
  const expected = new Map(restore.required.map((row) => [restoreKey(row), row.state]));
  const observed = new Map(restore.observed.map((row) => [restoreKey(row), row.state]));
  if (restore.expectedCount !== restore.required.length || expected.size !== restore.required.length ||
      observed.size !== restore.observed.length) flag('restore_counts_or_duplicates');
  // One unchanged store of an affected person cannot establish isolation.
  const affected = new Set(cases.map((entry) => entry.subject));
  const journalEvidence = new Set([restore.sourceEvidence]);
  for (const row of restore.required) {
    journalEvidence.add(row.evidence);
    if (row.state !== 'preserved') affected.add(row.subject);
  }
  if (!restore.required.some((row) => row.state === 'preserved' && !affected.has(row.subject))) {
    flag('restore_isolation_control_missing');
  }
  if (restore.observed.some((row) => journalEvidence.has(row.evidence))) flag('restore_evidence_reused');
  if (expected.size !== observed.size || [...expected].some(([key, state]) => observed.get(key) !== state)) flag('restore_replay_unverified');
  for (const entry of cases) {
    if (!['granted', 'partial'].includes(entry.response.state)) continue;
    const action = entry.operation === 'appeal' ? byRef.get(entry.appealOf)?.operation : entry.operation;
    for (const row of entry.stores) {
      const state = expected.get(restoreKey(row));
      if (row.outcome === 'erased' && state !== 'erased') flag('missing_erasure_replay');
      if (row.outcome === 'corrected' && state !== 'corrected') flag('missing_correction_replay');
      if (row.outcome === 'withdrawn') {
        if (row.store === 'notifications') {
          if (state !== 'suppressed') flag('missing_suppression_replay');
        } else if (state !== 'withdrawn') flag('missing_withdrawal_replay');
      }
      // An older snapshot can contain a record already gone at the time
      // of a requested change. Never recreate it to carry out the request.
      if (row.outcome === 'no_record' && action !== 'access' && state !== 'absent') {
        flag('missing_absence_replay');
      }
    }
  }
}

export function reviewRightsOperations(input) {
  if (!rehearsalRecord(input)) return { rehearsalPassed: false, issues: [{ area: 'input', code: 'invalid_evidence_shape' }] };
  const { cases, maintenance, restore, asOf } = input;
  const issues = [];
  const byRef = new Map(cases.map((entry) => [entry.ref, entry]));
  if (!cases.length || byRef.size !== cases.length) issues.push({ area: 'input', code: 'case_count_or_duplicates' });
  cases.forEach((entry, index) => reviewCase(entry, byRef.get(entry.appealOf), asOf,
    (code) => issues.push({ area: 'case', index, code })));
  reviewMaintenance(maintenance, asOf, (code) => issues.push({ area: 'maintenance', code }));
  reviewRestore(restore, cases, byRef, asOf, (code) => issues.push({ area: 'restore', code }));
  return { rehearsalPassed: issues.length === 0, cases: cases.length, issues };
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--check') {
    console.error('Usage: node scripts/rights-operations.mjs --check < private-rehearsal.json');
    process.exitCode = 2;
    return;
  }
  let verdict;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new Error('size limit');
      chunks.push(chunk);
    }
    verdict = reviewRightsOperations(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    verdict = { rehearsalPassed: false, issues: [{ area: 'input', code: 'unreadable_or_oversized_evidence' }] };
  }
  console.log(JSON.stringify(verdict));
  process.exitCode = verdict.rehearsalPassed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
