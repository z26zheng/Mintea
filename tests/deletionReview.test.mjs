import test from 'node:test';
import assert from 'node:assert/strict';
import { canConfirmDeletion, deletionScopeMatches } from '../apps/mintea/lib/deletionReview.ts';

const preview = {
  outcome: 'left-household', blockedReason: null, ownedAccounts: 3, connections: 2, inProgress: false,
  reviewRevision: 'a'.repeat(64),
};

test('only an explicit confirmation of a complete, permitted preview can start deletion', () => {
  assert.equal(canConfirmDeletion(preview, 'DELETE'), true);
  for (const text of ['delete', ' Delete ', '', 'DELETE ']) assert.equal(canConfirmDeletion(preview, text), false);
  for (const blockedReason of ['shared-owned-history', 'last-owner', 'another-deletion', 'inconsistent-ownership', 'credit-session', 'savings-pending', 'bank-review', 'household-review']) {
    assert.equal(canConfirmDeletion({ ...preview, blockedReason }, 'DELETE'), false);
  }
  for (const invalid of [undefined, {}, { ...preview, outcome: null }, { ...preview, connections: -1 },
    { ...preview, ownedAccounts: NaN }, { ...preview, inProgress: undefined },
    ...[undefined, 'a'.repeat(63), 'A'.repeat(64), 'z'.repeat(64), `${preview.reviewRevision}\n`]
      .map((reviewRevision) => ({ ...preview, reviewRevision }))]) {
    assert.equal(canConfirmDeletion(invalid, 'DELETE'), false);
  }
});

test('a changed preflight requires a fresh review', () => {
  assert.equal(deletionScopeMatches(preview, { ...preview }), true);
  for (const change of [{ outcome: 'household-deleted' }, { connections: 3 }, { ownedAccounts: 4 },
    { reviewRevision: 'b'.repeat(64) }, { reviewRevision: undefined },
    { inProgress: true }, { blockedReason: 'last-owner' }, { blockedReason: 'credit-session' }, { blockedReason: 'savings-pending' }]) {
    assert.equal(deletionScopeMatches(preview, { ...preview, ...change }), false);
  }
});

test('recovery requires an in-progress deletion and fresh typed consent', () => {
  assert.equal(canConfirmDeletion(preview, 'DELETE', true), false);
  const pending = { ...preview, inProgress: true, ownedAccounts: 0, connections: 0 };
  assert.equal(canConfirmDeletion(pending, 'DELETE', true), true);
  assert.equal(canConfirmDeletion(pending, '', true), false);
  assert.equal(canConfirmDeletion({ ...pending, blockedReason: 'last-owner' }, 'DELETE', true), false);
  assert.equal(deletionScopeMatches(pending, { ...pending, inProgress: false }), false);
});
