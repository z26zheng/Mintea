import assert from 'node:assert/strict';
import test from 'node:test';
import {
  csvImportDestinationIdentity, csvImportOutcome, csvSourceProgressStatus,
} from '../apps/mintea/lib/csvImportChecklist.ts';

const account = {
  id: 'account', household_id: 'home', owner_user_id: 'reader', currency: 'USD',
  visibility: 'private', type: 'depository', deleted_at: null, merged_into_account_id: null,
};
const destination = { id: account.id, name: 'Checking', currency: 'USD', identity: csvImportDestinationIdentity(account) };
const plan = (toImport = [], duplicates = [], possibleMatches = [], pendingMatches = []) => ({
  rows: [], toImport: toImport.map((line) => ({ line })), duplicates: duplicates.map((line) => ({ line })),
  possibleMatches: possibleMatches.map((line) => ({ line })),
  pendingMatches: pendingMatches.map((line) => ({ line })),
});
const status = (outcome, latest = account) => csvSourceProgressStatus({ destination, outcome }, latest);

test('duplicate-only sources are covered only when there are no remaining or skipped rows', () => {
  assert.equal(status(csvImportOutcome(plan([], [2, 3]), 0)), 'matched');
  assert.equal(status(csvImportOutcome(plan([], [2, 3]), 1)), 'review');
  assert.equal(status(csvImportOutcome(plan([], [], []), 0)), 'review');
  assert.equal(status(undefined), 'mapped');
  assert.equal(csvSourceProgressStatus(undefined, account), 'unmapped');
});

test('partial or conflicting import receipts leave work to review', () => {
  const proposed = plan([2], [3], [4, 5]);
  assert.deepEqual(csvImportOutcome(proposed, 1), { imported: 0, exact: 1, pending: 1, pendingBank: 0, possible: 2, skipped: 1 });
  const partial = csvImportOutcome(proposed, 0, { approval: { approved: [2, 4], reviewedPossible: [4, 5], reviewedPending: [], overrides: [4] }, imported: 2 });
  assert.deepEqual(partial, { imported: 2, exact: 1, pending: 0, pendingBank: 0, possible: 1, skipped: 0 });
  assert.equal(status(partial), 'review');
  const approval = { approved: [2, 4, 5], reviewedPossible: [4, 5], reviewedPending: [], overrides: [4, 5] };
  assert.equal(status(csvImportOutcome(proposed, 0, { approval, imported: 3 })), 'imported');
  assert.equal(status(csvImportOutcome(proposed, 0, { approval, imported: 2 })), 'review');
});

test('an old mapping becomes unavailable when its owner, household, visibility, currency or activity status changes', () => {
  const matched = csvImportOutcome(plan([], [2]), 0);
  for (const change of [{ owner_user_id: 'partner' }, { household_id: 'other' }, { currency: 'CAD' },
    { visibility: 'family' }, { deleted_at: '2026-12-20' }, { merged_into_account_id: 'another' }]) {
    assert.equal(status(matched, { ...account, ...change }), 'unavailable');
  }
  assert.equal(csvSourceProgressStatus({ destination, outcome: matched }, undefined), 'unavailable');
});

test('sources stay in review while rows await bank posting after a partial import', () => {
  const proposed = plan([2], [3], [], [4]);
  const approval = { approved: [2], reviewedPossible: [], reviewedPending: [4], overrides: [] };
  const outcome = csvImportOutcome(proposed, 0, { approval, imported: 1 });
  assert.deepEqual(outcome, { imported: 1, exact: 1, pending: 0, possible: 0, pendingBank: 1, skipped: 0 });
  assert.equal(status(outcome), 'review');
  assert.equal(status(csvImportOutcome(plan([], [2, 3], [], [4]), 0)), 'review');
  assert.equal(status(csvImportOutcome(plan([], [2, 3, 4]), 0)), 'matched');
});
