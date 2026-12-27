import assert from 'node:assert/strict';
import test from 'node:test';
import { closeBillDialog, openBillDialog } from '../apps/mintea/lib/billDialogStack.ts';

test('returning cancels just the top layer, preserving the quote and the selected request', () => {
  const scope = 'current-scope';
  const comparison = { id: 1, dialog: { kind: 'compare-prices', quote: { price: '30.25', setup: '9.99' } } };
  const intake = { id: 2, dialog: { kind: 'assisted-intake' } };
  const request = { id: 3, dialog: { kind: 'assisted-history', caseId: 'synthetic-case' } };
  const schedule = { id: 4, dialog: { kind: 'schedule' } };
  const original = openBillDialog(null, scope, comparison, 'new');
  const assistance = openBillDialog(original, scope, intake, 'push');
  assert.deepEqual(closeBillDialog(assistance, scope, 2), original);
  const submitted = openBillDialog(assistance, scope, request, 'replace');
  assert.deepEqual(submitted.layers.map(({ dialog }) => dialog), [comparison.dialog, request.dialog]);
  const editor = openBillDialog(submitted, scope, schedule, 'push');
  assert.deepEqual(closeBillDialog(editor, scope, 4), submitted);
  assert.deepEqual(closeBillDialog(submitted, scope, 2), original);
  assert.equal(closeBillDialog(original, scope, 1), null);
});

test('a reloaded editor keeps its view identity and delayed closes cannot pop a different transaction', () => {
  const scope = 'current-scope';
  const previous = openBillDialog(null, scope, { id: 1, dialog: 'cancellation as reviewed' }, 'new');
  const reloaded = openBillDialog(previous, scope, { id: 2, dialog: 'same cancellation refreshed' }, 'replace');
  assert.deepEqual(reloaded.layers, [{ id: 1, dialog: 'same cancellation refreshed' }]);
  const newer = openBillDialog(reloaded, scope, { id: 3, dialog: 'another bill transaction' }, 'new');
  assert.equal(closeBillDialog(newer, scope, 1), newer);
  const changedScope = openBillDialog(newer, 'another-scope', { id: 4, dialog: 'current editor' }, 'push');
  assert.deepEqual(changedScope.layers, [{ id: 4, dialog: 'current editor' }]);
  assert.equal(closeBillDialog(changedScope, scope, 4), changedScope);
});
