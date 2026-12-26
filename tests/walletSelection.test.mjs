import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseWalletTransactions, dismissWalletPicker, walletPickerAvailable } from '../apps/mintea/lib/walletPicker.ts';
import { MAX_WALLET_SELECTION, normalizeWalletSelection } from '../apps/mintea/lib/walletSelection.ts';

const today = '2028-03-03';
const sample = {
  label: 'Example purchase', cents: 199, direction: 'debit', postingDay: '2028-03-02', transactionDay: '2028-02-29',
};
const selected = (rows, pending = 0, unsupported = 0) => ({ status: 'selected', rows, pending, unsupported });
const failed = { status: 'failed' };

test('keeps equal-looking Wallet rows and sums debit and credit cents exactly', () => {
  const debit = { ...sample, cents: Number.MAX_SAFE_INTEGER };
  const credit = { ...debit, label: 'Example credit', direction: 'credit', transactionDay: '2028-03-01' };
  const latest = { ...sample, postingDay: today, cents: 5 };
  const input = selected([debit, credit, debit, credit, latest], 1, 2);

  const result = normalizeWalletSelection(input, today);

  assert.deepEqual(result, {
    status: 'selected', rows: [latest, credit, credit, debit, debit], pending: 1, unsupported: 2,
    debitCents: 18_014_398_509_481_987n, creditCents: 18_014_398_509_481_982n,
  });
  assert.deepEqual(input.rows, [debit, credit, debit, credit, latest]);
  assert.notStrictEqual(result.rows[3], result.rows[4]);
});

test('limits the selection by kept plus excluded rows and accepts all-excluded selections', () => {
  const rows = Array.from({ length: MAX_WALLET_SELECTION - 2 }, () => sample);
  assert.equal(normalizeWalletSelection(selected(rows, 1, 1), today).status, 'selected');
  assert.deepEqual(normalizeWalletSelection(selected(rows, 1, 2), today), failed);
  assert.deepEqual(normalizeWalletSelection(selected([], 51, 49), today), {
    status: 'selected', rows: [], pending: 51, unsupported: 49, debitCents: 0n, creditCents: 0n,
  });
  for (const counts of [[0, 0], [-1, 1], [0, 101], [0.5, 1], ['2', 1]]) {
    assert.deepEqual(normalizeWalletSelection(selected([], ...counts), today), failed);
  }
});

test('rejects impossible, noncanonical, and future days relative to the requested zone’s today', () => {
  for (const date of ['0000-01-01', '2028-02-30', '2027-02-29', '2028-3-01', '2028-03-01T11:00:00Z', '2028-03-04']) {
    assert.deepEqual(normalizeWalletSelection(selected([{ ...sample, postingDay: date }]), today), failed);
    assert.deepEqual(normalizeWalletSelection(selected([{ ...sample, transactionDay: date }]), today), failed);
  }
  assert.equal(normalizeWalletSelection(selected([sample]), '2028-03-02').status, 'selected');
  assert.deepEqual(normalizeWalletSelection(selected([sample]), '2028-03-01'), failed);
  assert.deepEqual(normalizeWalletSelection(selected([sample]), ''), failed);
});

test('validates exact bridge shape, private fields, and positive safe integer cents', () => {
  const cases = [
    null, [], { status: 'unknown' }, { status: 'cancelled', reason: 'Synthetic private error' },
    { ...selected([sample]), accountID: 'synthetic-private-value' }, selected({ 0: sample, length: 1 }),
    selected([null]), selected(new Array(1)), selected([{ ...sample, id: 'synthetic-private-value' }]),
    selected([{ ...sample, direction: 'both' }]),
  ];
  for (const cents of [0, -1, 0.5, '10', Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    cases.push(selected([{ ...sample, cents }]));
  }
  for (const value of cases) assert.deepEqual(normalizeWalletSelection(value, today), failed);
});

test('validates the 80 Unicode scalar label boundary without exposing rejected labels', () => {
  const label = '🍎'.repeat(80);
  assert.equal(normalizeWalletSelection(selected([{ ...sample, label }]), today).rows[0].label, label);
  for (const unsafe of ['', ' ', label + 'x', 'Synthetic\u0000 label', 'Synthetic\u202E label', 'Synthetic\u2028 label', '\uD83D']) {
    assert.deepEqual(normalizeWalletSelection(selected([{ ...sample, label: unsafe }]), today), failed);
  }
});

test('preserves known terminal outcomes and keeps the non-iOS adapter unavailable', async () => {
  for (const status of ['cancelled', 'unavailable', 'too_many', 'mixed_accounts', 'failed']) {
    assert.deepEqual(normalizeWalletSelection({ status }, today), { status });
  }
  assert.equal(walletPickerAvailable(), false);
  assert.deepEqual(await chooseWalletTransactions('America/Los_Angeles'), { status: 'unavailable' });
  assert.equal(dismissWalletPicker(), undefined);
});
