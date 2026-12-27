import assert from 'node:assert/strict';
import test from 'node:test';

import { accountDisplayBalance, creditUtilization, groupAccounts, groupAccountsByInstitution, groupAccountsByCurrency, matchesAccountSearch, summarizeNetWorth } from '../packages/core/src/domain/accounts.ts';
import { filterAccountsForList } from '../packages/core/src/domain/accountList.ts';

test('the zero-balance account filter is reversible and keeps nonzero rows', () => {
  const accounts = [
    { id: 'zero', current_balance_cents: 0, is_hidden: false },
    { id: 'asset', current_balance_cents: 125_00, is_hidden: false },
    { id: 'debt', current_balance_cents: -80_00, is_hidden: false },
    { id: 'hidden-zero', current_balance_cents: 0, is_hidden: true },
  ];

  assert.deepEqual(
    filterAccountsForList(accounts).map((account) => account.id),
    ['zero', 'asset', 'debt'],
  );
  assert.deepEqual(
    filterAccountsForList(accounts, true).map((account) => account.id),
    ['asset', 'debt'],
  );
});

test('overpaid credit balances are assets in net worth and never show as debt used', () => {
  const card = { type: 'credit', is_asset: false, limit_cents: 10000, current_balance_cents: 2500,
    deleted_at: null, include_in_net_worth: true };
  assert.deepEqual(accountDisplayBalance(card), { cents: 2500, isOwed: false });
  assert.equal(creditUtilization(card), 0);
  assert.equal(summarizeNetWorth([card]).netCents, 2500);
  assert.equal(creditUtilization({ ...card, current_balance_cents: -12000 }), 1.2);
  assert.equal(creditUtilization({ ...card, limit_cents: 0 }), null);
});

test('net worth offsets large signed balances before converting any totals to JS cents', () => {
  const balance = (amount, asset = true) => ({
    name: 'Account', display_order: 1, type: asset ? 'depository' : 'credit',
    is_asset: asset, current_balance_cents: amount, deleted_at: null, include_in_net_worth: true,
  });
  const max = Number.MAX_SAFE_INTEGER;
  const accounts = [balance(max), balance(2), balance(-max, false)];
  assert.deepEqual(summarizeNetWorth(accounts), { assetsCents: null, liabilitiesCents: -max, netCents: 2 });
  assert.equal(groupAccounts(accounts)[0].totalCents, null);
  assert.equal(groupAccounts([balance(max), balance(2), balance(-max)])[0].totalCents, 2);
  assert.equal(summarizeNetWorth([balance(max), balance(1)]).netCents, null);
  assert.equal(summarizeNetWorth([balance(max + 1), balance(-max, false)]).netCents, null);
  assert.equal(summarizeNetWorth([balance(0.1)]).assetsCents, null);
  assert.equal(summarizeNetWorth([balance(50), { ...balance(Infinity), include_in_net_worth: false }]).netCents, 50);
});

test('account search spans display names, mask, institution and type without using private connection labels', () => {
  const account = { name: 'Emerald savings', mask: '2210', type: 'depository', visibility: 'family',
    institution: { id: 'bank', name: 'West Bank', phoneNumber: '+15550000000' } };
  assert.equal(matchesAccountSearch(account, ' WEST   2210 savings '), true);
  assert.equal(matchesAccountSearch(account, 'Family cash'), true);
  assert.equal(matchesAccountSearch(account, 'savings private'), false);
  assert.equal(matchesAccountSearch(account, '15550000000'), false);
  assert.equal(matchesAccountSearch(account, '123', '123 Garden Road'), true);
  assert.equal(matchesAccountSearch(account, '    '), true);
});

test('institution groups net signed balances without changing account filters or net worth', () => {
  const account = { deleted_at: null, is_asset: true, include_in_net_worth: true, current_balance_cents: 10_000,
    institution: { id: 'bank', name: 'West Bank' } };
  const accounts = [
    account, { ...account, is_asset: false, current_balance_cents: -2_000 },
    { ...account, institution: null, is_manual: true, include_in_net_worth: false },
    { ...account, institution: null, is_hidden: true },
  ];
  const shown = filterAccountsForList(accounts);
  const groups = groupAccountsByInstitution(shown);
  assert.deepEqual(groups.map(({ label, totalCents }) => [label, totalCents]), [['Manual accounts', 10_000], ['West Bank', 8_000]]);
  assert.equal(summarizeNetWorth(accounts).netCents, 18_000);
  assert.equal(groupAccountsByInstitution([account, { ...account, current_balance_cents: Number.MAX_SAFE_INTEGER }])[0].totalCents, null);
});

test('an all-currencies search never nets balances of different currencies for one bank or type', () => {
  const account = { name: 'Daily', type: 'depository', display_order: 0, institution: { id: 'a', name: 'Bay Bank' } };
  const rows = [
    { ...account, currency: 'USD', current_balance_cents: -453 },
    { ...account, currency: 'cad', current_balance_cents: 2000 },
    { ...account, currency: ' CAD', current_balance_cents: -1 },
  ];
  for (const byBank of [false, true]) {
    const groups = groupAccountsByCurrency(rows, ['USD', 'CAD', 'CAD', 'EUR'], byBank);
    assert.deepEqual(groups.map((row) => [row.currency, row.totalCents]), [['USD', -453], ['CAD', 1999]]);
    assert.deepEqual(groups.map((row) => row.label), Array(2).fill(byBank ? 'Bay Bank' : 'Cash'));
    assert.notEqual(groups[0].key, groups[1].key);
  }
  assert.deepEqual(rows.filter((row) => matchesAccountSearch(row, 'cad Daily')), rows.slice(1));
});
