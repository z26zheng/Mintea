import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isManualAccountCurrency, manualAccountAmountInput, manualAccountContribution, manualActivityAccounts, parseManualAccountAmount,
} from '../packages/core/src/domain/manualAccounts.ts';

test('activity setup never treats outdated access as an empty household or offers retired accounts', () => {
  const candidate = { id: 'a', currency: 'USD', owner_user_id: 'me', household_id: 'home', visibility: 'private' };
  const read = (...rows) => manualActivityAccounts(rows, 'home', 'me');
  const bank = { ...candidate, id: 'b', owner_user_id: 'you', visibility: 'family', plaid_item_id: 'plaid' };
  assert.deepEqual(read(candidate, bank), { eligible: [candidate, bank], setup: null, scopeChanged: false });
  for (const stale of [{ ...candidate, owner_user_id: 'you' }, { ...bank, household_id: 'previous' }]) {
    assert.deepEqual(read(candidate, stale), { eligible: [], setup: null, scopeChanged: true });
  }
  assert.equal(read({ ...candidate, deleted_at: 'yesterday' }, { ...bank, merged_into_account_id: 'c' }).setup, 'empty');
  assert.equal(read({ ...bank, is_hidden: true }, { ...candidate, type: 'real_estate' }).setup, 'hidden');
  assert.equal(read({ ...bank, is_hidden: true, currency: 'KWD' }).setup, 'currency');
});

test('manual balances preserve debt credits and overdrawn assets', () => {
  assert.equal(manualAccountContribution(2500, false), -2500);
  assert.equal(manualAccountContribution(-2500, false), 2500);
  assert.equal(manualAccountContribution(-2500, true), -2500);
  assert.equal(manualAccountContribution(2500, true), 2500);
  assert.equal(manualAccountContribution(0, false), 0);
  for (const cents of [-500, 0, 500, Number.MAX_SAFE_INTEGER]) {
    for (const isAsset of [true, false]) {
      assert.equal(manualAccountContribution(parseManualAccountAmount(manualAccountAmountInput(cents, isAsset)), isAsset), cents);
    }
  }
});

test('manual entry accepts exact minor units and only two-decimal currencies', () => {
  assert.equal(parseManualAccountAmount(' -1,234.56 '), -123456);
  assert.equal(parseManualAccountAmount('0'), 0);
  assert.equal(parseManualAccountAmount('.20'), 20);
  for (const input of ['1.001', '1,00', '90071992547409.92', '1e3', 'USD 30', '']) {
    assert.equal(parseManualAccountAmount(input), null);
  }
  for (const currency of ['USD', 'CAD', 'EUR', 'GBP', 'CHF']) assert.equal(isManualAccountCurrency(currency), true);
  for (const currency of ['JPY', 'KRW', 'KWD', 'XAU', 'ZZZ']) assert.equal(isManualAccountCurrency(currency), false);
});
