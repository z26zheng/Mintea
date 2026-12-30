import assert from 'node:assert/strict';
import test from 'node:test';
import { accountChoiceLabel, activityAccountCatalog, distinguishAccounts } from '../apps/mintea/lib/accountDisambiguation.ts';
import { bankConnectionLabelParts } from '../apps/mintea/lib/bankConnectionLabels.ts';
import { fixtureNumber } from './support/statementText.mjs';

const owner = { viewerId: 'owner', householdId: 'home' };
const family = { ...owner, viewerId: 'family' };
const checking = {
  id: 'account-a', household_id: 'home', owner_user_id: 'owner', visibility: 'private',
  name: 'QA debit', type: 'depository', currency: 'USD', plaid_item_id: 'bank-a', mask: '0001',
};
const sameChecking = { ...checking, id: 'account-b', plaid_item_id: 'bank-b' };
const bank = {
  id: 'bank-a', owner_user_id: 'owner', institution_name: 'Test Bank', plaid_phone_number: '+12025550101',
};
const banks = [bank, { ...bank, id: 'bank-b', plaid_phone_number: '+12025550102' }];

function connections(scope) {
  const parts = bankConnectionLabelParts(banks, scope.viewerId);
  return new Map(banks.map(({ id, owner_user_id: ownerId }) => [id, { ...parts.get(id), ownerId }]));
}

test('linked twins use the owner-visible connection labels from the bank settings', () => {
  const labels = distinguishAccounts([checking, sameChecking], connections(owner), owner);
  assert.equal(accountChoiceLabel(checking, labels), 'QA debit · Phone ending in 0101');
  assert.equal(accountChoiceLabel(sameChecking, labels), 'QA debit · Phone ending in 0102');
  assert.deepEqual(distinguishAccounts([sameChecking], connections(owner), owner), new Map());
  assert.doesNotMatch([...labels.values()].join(' '), /1202555|bank-[ab]|account-[ab]/);
});

test('legacy names and bank hints are masked before distinguishing otherwise identical choices', () => {
  const one = { ...checking, name: 'Travel ' + fixtureNumber };
  const two = { ...sameChecking, name: 'Travel ' + fixtureNumber.match(/.{4}/g).join('\u2067') };
  const expected = 'Travel •••• ' + fixtureNumber.slice(-4);
  const hints = new Map([one, two].map(({ plaid_item_id }, index) =>
    [plaid_item_id, { ownerId: owner.viewerId, name: 'Bank ' + fixtureNumber, qualifier: 'Connection ' + (index + 1) }]));
  const labels = distinguishAccounts([two, one], hints, owner);
  assert.equal(accountChoiceLabel(one, labels) === expected + ' · Connection 1', true);
  assert.equal(accountChoiceLabel(two, labels) === expected + ' · Connection 2', true);
  const parts = bankConnectionLabelParts([{ ...bank, institution_name: 'Bank ' + fixtureNumber }], owner.viewerId);
  assert.equal(parts.get(bank.id).name === 'Bank •••• ' + fixtureNumber.slice(-4), true);
  const activity = activityAccountCatalog([two, one], owner);
  assert.equal(activity.labels.get(one.id) === expected + ' · Account 1', true);
  assert.equal(activity.labels.get(two.id) === expected + ' · Account 2', true);
  assert.equal(activity.accounts[1] === one && one.name.endsWith(fixtureNumber), true);
});

test('family labels ignore other readers’ private accounts, private connection hints and stale household rows', () => {
  const shared = [checking, sameChecking].map((account) => ({ ...account, visibility: 'family' }));
  const unreadable = [checking, { ...checking, household_id: 'old-home', id: 'stale' },
    { ...checking, visibility: 'family', deleted_at: 'yesterday', id: 'deleted' },
    { ...checking, visibility: 'family', merged_into_account_id: 'account-a', id: 'merged' }];
  const labels = distinguishAccounts([...shared, ...unreadable], connections(family), family);
  assert.deepEqual([...labels.values()], ['Connection 1', 'Connection 2']);
  // Guard at the label boundary even if another owner's cached phone hints are supplied.
  assert.deepEqual([...distinguishAccounts(shared, connections(owner), family).values()], ['Account 1', 'Account 2']);
  assert.deepEqual(distinguishAccounts([shared[0], sameChecking], connections(family), family), new Map());
});

test('manual duplicates preserve currency, type and stable tie labels without using balances', () => {
  const manual = { ...checking, name: 'Wallet', is_manual: true, plaid_item_id: null, mask: null };
  const twin = { ...manual, id: 'account-b', name: ' wallet ', current_balance_cents: 10_000 };
  const foreign = { ...manual, id: 'account-c', currency: 'CAD' };
  const credit = { ...manual, id: 'account-d', type: 'credit' };
  const labels = distinguishAccounts([twin, manual, foreign, credit], new Map(), owner);
  assert.equal(labels.get(manual.id), 'Cash account · USD · Account 1');
  assert.equal(labels.get(twin.id), 'Cash account · USD · Account 2');
  assert.equal(labels.get(foreign.id), 'Cash account · CAD');
  assert.equal(labels.get(credit.id), 'Credit card');
  assert.deepEqual(distinguishAccounts([{ ...manual, current_balance_cents: 500 }, foreign, credit, twin], new Map(), owner), labels);
  assert.equal(accountChoiceLabel(twin, labels), 'wallet · Cash account · USD · Account 2');
});


test('activity labels use current account fields, skip inactive rows, and cannot contain a connection phone hint', () => {
  const linked = activityAccountCatalog([sameChecking, checking], owner);
  assert.equal(linked.labels.get(checking.id), 'QA debit · Account 1');
  assert.equal(linked.labels.get(sameChecking.id), 'QA debit · Account 2');
  const inactive = { ...checking, deleted_at: 'yesterday' };
  const archived = { ...checking, id: 'archived', merged_into_account_id: sameChecking.id };
  const active = activityAccountCatalog([inactive, sameChecking, archived], owner);
  assert.deepEqual([...active.labels], [[sameChecking.id, 'QA debit']]);
  assert.equal(activityAccountCatalog([checking, sameChecking], family), null);
  assert.equal(activityAccountCatalog([checking, { ...sameChecking, household_id: 'old' }], owner), null);
});
