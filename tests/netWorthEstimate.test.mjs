import assert from 'node:assert/strict';
import test from 'node:test';
import {
  estimateNetWorth, MAX_REFERENCE_AGE_DAYS, NET_WORTH_CURRENCIES, worthByCurrency,
} from '../packages/core/src/domain/netWorthEstimate.ts';
import { isManualAccountCurrency } from '../packages/core/src/domain/manualAccounts.ts';

let seq = 0;
const account = (currency, cents, patch) => ({
  id: String(++seq), currency, current_balance_cents: cents, household_id: 'home', visibility: 'private', owner_user_id: 'reader',
  deleted_at: null, merged_into_account_id: null, include_in_net_worth: true, is_hidden: false, ...patch,
});
const publication = (rates = {}, publishedOn = '2026-12-18') => ({
  baseCurrency: 'EUR', source: 'ecb', publishedOn, rates: { EUR: '1', CAD: '1.6000', USD: '1.2000', GBP: '0.8125', ...rates },
});
const estimate = (accounts, currency = 'USD', rates = publication(), day = '2026-12-21') =>
  estimateNetWorth(worthByCurrency(accounts, 'home', 'reader'), currency, day, rates);

test('a display estimate uses only eligible signed balances with native currency totals', () => {
  const accounts = [
    account('CAD', 12000), account('CAD', -2025, { is_hidden: true }), account('usd', 4000), account('EUR', 5000),
    account('USD', -700), account('USD', 34500, { include_in_net_worth: false }),
    account('GBP', 19000, { merged_into_account_id: 'other' }), account('USD', 15200, { deleted_at: '2026-10-08' }),
  ];
  const before = structuredClone(accounts);
  const groups = worthByCurrency(accounts, 'home', 'reader');
  assert.deepEqual(groups, { kind: 'ready', included: 5, hidden: 1, excluded: 1, totals: [
    { currency: 'CAD', cents: 9975, accounts: 2, hidden: 1 },
    { currency: 'EUR', cents: 5000, accounts: 1, hidden: 0 },
    { currency: 'USD', cents: 3300, accounts: 2, hidden: 0 },
  ] });
  const result = estimate(accounts);
  assert.equal(result.kind, 'estimated');
  assert.equal(result.ageDays, 3);
  assert.equal(result.publishedOn, '2026-12-18');
  assert.equal(result.currency, 'USD');
  assert.equal(result.cents, 16781);
  assert.deepEqual(result.contributions.map((r) => r.convertedCents), [7481, 6000, 3300]);
  assert.equal(estimate(accounts, 'CAD').cents, 22375);
  assert.equal(estimate(accounts, 'EUR').cents, 13984);
  assert.deepEqual(accounts, before);
});

test('one exact cross-rate and one final rounding avoid double rounding or hidden pennies', () => {
  const half = publication({ USD: '1.50', CAD: '3', GBP: '3' });
  for (const sign of [1, -1]) {
    // A cent of CAD rounds to zero euro cents but half a US cent.
    const estimateHalf = estimate([account('CAD', sign)], 'USD', half);
    assert.equal(estimateHalf.cents, sign);
    const result = estimate([account('CAD', sign), account('GBP', sign)], 'USD', half);
    assert.equal(result.cents, sign);
    assert.deepEqual(result.contributions.map((row) => row.convertedCents), [sign, sign]);
    assert.equal(result.roundingCents, -sign);
    assert.equal(estimate([account('CAD', sign), account('CAD', sign)], 'USD', half).cents, sign);
  }
  const precise = publication({ USD: '1.0000000000000000', CAD: '2.0000000000000001' });
  assert.equal(estimate([account('CAD', 1)], 'USD', precise).cents, 0);
  assert.equal(estimate([account('CAD', -1)], 'USD', precise).cents, 0);
});

test('missing, unreliable or incompatible rates withhold the entire combined figure', () => {
  const balances = [account('USD', 10000), account('CAD', 20000)];
  assert.equal(estimate(balances, 'USD', null).kind, 'missing');
  for (const rate of [undefined, '0', '000.00', '3e1', '-2', '1,23', '1.00000000000000001', 1.2]) {
    assert.deepEqual(estimate(balances, 'USD', publication({ CAD: rate })), { kind: 'missing', currencies: ['CAD'] });
  }
  assert.deepEqual(estimate(balances, 'CHF'), { kind: 'missing', currencies: ['CHF'] });
  for (const invalid of [{ source: 'other' }, { rates: {} }, { baseCurrency: 'GBP' }, { publishedOn: '2026-12-22' },
      { publishedOn: '2026-12-20' }, { publishedOn: '2026-02-31' }]) {
    assert.deepEqual(estimate(balances, 'USD', { ...publication(), ...invalid }), { kind: 'unavailable' });
  }
  for (const date of ['2026-02-30', '2026-12-21T00:00Z', '2026-12-17']) {
    assert.equal(estimate(balances, 'USD', publication(), date).kind, 'unavailable');
  }
  assert.equal(MAX_REFERENCE_AGE_DAYS, 4);
  assert.equal(estimate(balances, 'USD', publication(), '2026-12-22').kind, 'estimated');
  assert.deepEqual(estimate(balances, 'USD', publication(), '2026-12-23'), { kind: 'stale', publishedOn: '2026-12-18' });
  assert.deepEqual(estimate([...balances, account('JPY', 1)]), { kind: 'unsupported', currencies: ['JPY'] });
  assert.equal(estimate(balances, 'BHD').kind, 'unsupported');
  assert.equal(estimate([...balances, account('BHD', 1, { include_in_net_worth: false })]).kind, 'estimated');
  assert.ok(NET_WORTH_CURRENCIES.every(isManualAccountCurrency));
});

test('untrusted account scope and unsafe cents can never produce partial totals', () => {
  const row = account('EUR', 250);
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(estimate([]).kind, 'empty');
  assert.equal(estimate([row, row]).kind, 'unavailable');
  assert.equal(estimate([row, account('CAD', 9, { household_id: 'other' })]).kind, 'unavailable');
  assert.equal(estimate([row, account('???', 9)]).kind, 'unavailable');
  assert.equal(estimate([row, account('USD', 1, { owner_user_id: 'other' })]).kind, 'unavailable');
  assert.equal(estimate([row, account('USD', 1, { visibility: undefined })]).kind, 'unavailable');
  assert.equal(estimate([row, account('USD', 1, { is_hidden: null })]).kind, 'unavailable');
  assert.equal(estimate([row, account('USD', 1, { visibility: 'family', owner_user_id: 'other' })]).cents, 301);
  assert.equal(worthByCurrency([row], 'home', '').kind, 'unavailable');
  assert.equal(estimate([account('USD', max), account('USD', 1), account('USD', -1)]).cents, max);
  assert.equal(estimate([account('USD', max), account('USD', 1)]).kind, 'limit');
  assert.equal(estimate([account('USD', max), row]).kind, 'limit');
  assert.equal(estimate([account('EUR', max)]).kind, 'limit');
  for (const amount of [0.1, null, '9', undefined, NaN, Infinity, max + 1]) {
    assert.equal(estimate([row, account('GBP', amount)]).kind, 'limit');
  }
});

test('all supported display currencies reconcile individually rounded subtotals in any account order', () => {
  const rates = publication(Object.fromEntries(NET_WORTH_CURRENCIES.map((code, index) =>
    [code, code === 'EUR' ? '1' : String(1 + index) + '.0000000000000001'])));
  const accounts = NET_WORTH_CURRENCIES.map((code, index) => account(code, 777 * (index % 2 ? -index : index)));
  for (const code of NET_WORTH_CURRENCIES) {
    const result = estimate(accounts, code, rates);
    assert.equal(result.kind, 'estimated');
    assert.equal(result.cents, result.contributions.reduce((sum, item) => sum + item.convertedCents, result.roundingCents));
    assert.equal(result.cents, estimate(accounts.toReversed(), code, rates).cents);
  }
});
