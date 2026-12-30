import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCategoryLookup, ledgerCategoryEvidence, resolveCategoryId } from '../supabase/functions/_shared/categoryMap.ts';

const category = (id, name, system_key = null) => ({ id, name, system_key });
const uncategorized = category('unassigned', 'Needs a Category', 'uncategorized');
const transfer = category('system-transfer', 'Moves Between Accounts', 'transfer');
const payment = category('system-card-payment', 'Card Payoffs', 'credit_card_payment');
const accountTransfer = { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' };
const incomingTransfer = { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_ACCOUNT_TRANSFER' };
const investment = { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS' };
const cardPayment = { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' };

test('renamed transfer system categories beat copies of their original names in either order', () => {
  const categories = [
    uncategorized, transfer, payment, category('expense-transfer', 'Transfer'),
    category('other-transfer', 'TRANSFER'), category('expense-payment', 'Credit Card Payment'),
    category('other-payment', 'CREDIT CARD PAYMENT'), category('loan', 'Loan Repayment'),
  ];
  for (const rows of [categories, [...categories].reverse()]) {
    const lookup = buildCategoryLookup(rows);
    assert.equal(resolveCategoryId(accountTransfer, lookup), transfer.id);
    assert.equal(resolveCategoryId(incomingTransfer, lookup), transfer.id);
    assert.equal(resolveCategoryId(cardPayment, lookup), payment.id);
    assert.equal(resolveCategoryId({ primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_OTHER_PAYMENT' }, lookup), 'loan');
    assert.equal(resolveCategoryId(null, lookup), uncategorized.id);
  }
});

test('legacy transfer names must be unique and ambiguous card payments can use Transfer', () => {
  const legacy = [
    uncategorized, category('legacy-transfer', ' Transfer '),
    category('legacy-payment', 'credit card payment'), category('expense-loan', 'Loan Repayment'),
  ];
  assert.equal(resolveCategoryId(accountTransfer, buildCategoryLookup(legacy)), 'legacy-transfer');
  assert.equal(resolveCategoryId(cardPayment, buildCategoryLookup(legacy)), 'legacy-payment');
  const ambiguous = [...legacy, category('second-payment', ' Credit Card Payment ')];
  assert.equal(resolveCategoryId(cardPayment, buildCategoryLookup(ambiguous)), 'legacy-transfer');
  ambiguous.push(category('second-transfer', 'transfer'));
  assert.equal(resolveCategoryId(accountTransfer, buildCategoryLookup(ambiguous)), uncategorized.id);
  assert.equal(resolveCategoryId(cardPayment, buildCategoryLookup(ambiguous)), uncategorized.id);
});

test('ordinary mappings choose unique names and fall back without picking between duplicates', () => {
  const grocery = { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' };
  const rows = [
    uncategorized, transfer, category('investment', 'Investments'),
    category('grocery', 'Groceries'), category('restaurant', 'Restaurants'),
  ];
  assert.equal(resolveCategoryId(investment, buildCategoryLookup(rows)), 'investment');
  assert.equal(resolveCategoryId(grocery, buildCategoryLookup(rows)), 'grocery');
  const ambiguous = [...rows, category('second-investment', ' INVESTMENTS '), category('second-grocery', 'GROCERIES')];
  assert.equal(resolveCategoryId(investment, buildCategoryLookup(ambiguous)), transfer.id);
  assert.equal(resolveCategoryId(grocery, buildCategoryLookup(ambiguous)), 'restaurant');
  ambiguous.push(category('second-restaurant', 'restaurants'));
  assert.equal(resolveCategoryId(grocery, buildCategoryLookup(ambiguous)), uncategorized.id);
});

test('unrecognized or ambiguous medical purchases never default to a doctor visit', () => {
  const doctor = category('care', 'Doctor');
  const pharmacy = category('store', 'Pharmacy');
  const dental = category('teeth', 'Dentist');
  const pets = category('animals', 'Pets');
  const rows = [uncategorized, doctor, pharmacy, dental, pets];
  const provider = (detailed) => ({ primary: 'MEDICAL', detailed });
  for (const detailed of ['MEDICAL_OTHER_MEDICAL', 'MEDICAL_UNRECOGNIZED', 'MEDICAL_EYE_CARE', 'MEDICAL_NURSING_CARE', '']) {
    assert.equal(resolveCategoryId(provider(detailed), buildCategoryLookup(rows)), uncategorized.id, detailed);
    assert.equal(resolveCategoryId(provider(detailed), buildCategoryLookup([doctor])), null);
  }
  for (const [detailed, exact] of [
    ['MEDICAL_DENTAL_CARE', dental], ['MEDICAL_PHARMACIES_AND_SUPPLEMENTS', pharmacy],
    ['MEDICAL_VETERINARY_SERVICES', pets], ['MEDICAL_PRIMARY_CARE', doctor],
  ]) {
    const renamed = rows.map((row) => row === exact ? { ...row, name: 'Personal' } : row);
    const ambiguous = [...rows, category('other', ` ${exact.name.toUpperCase()} `)];
    assert.equal(resolveCategoryId(provider(detailed), buildCategoryLookup(rows)), exact.id);
    for (const options of [renamed, ambiguous, [...ambiguous].reverse()]) {
      assert.equal(resolveCategoryId(provider(detailed), buildCategoryLookup(options)), uncategorized.id, detailed);
    }
  }
});

test('only financial movement evidence crosses the bank category storage boundary', () => {
  for (const category of [
    null,
    { primary: 'MEDICAL', detailed: 'MEDICAL_EYE_CARE', confidence_level: 'HIGH' },
    { primary: 'MEDICAL', detailed: 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS' },
    { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' },
    { primary: 'UNRECOGNIZED', detailed: 'UNRECOGNIZED', extra: 'irrelevant' },
  ]) assert.equal(ledgerCategoryEvidence(category), null);

  for (const primary of ['TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS']) {
    const raw = { primary, detailed: 'UNNEEDED_DETAIL', confidence_level: 'HIGH', extra: 'irrelevant' };
    assert.deepEqual(ledgerCategoryEvidence(raw), { primary });
    assert.equal(raw.detailed, 'UNNEEDED_DETAIL');
  }
  const card = { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' };
  for (const confidence_level of ['VERY_HIGH', 'HIGH', 'MEDIUM', 'LOW', 'VERY_LOW', 'UNKNOWN']) {
    assert.deepEqual(ledgerCategoryEvidence({ ...card, confidence_level, extra: 'irrelevant' }), { ...card, confidence_level });
  }
  assert.deepEqual(ledgerCategoryEvidence({ ...card, confidence_level: 'NEW_VALUE' }), { ...card, confidence_level: 'UNKNOWN' });
  assert.deepEqual(ledgerCategoryEvidence({ ...card, confidence_level: '' }), card);
  assert.deepEqual(ledgerCategoryEvidence(card), card);
  assert.deepEqual(ledgerCategoryEvidence({ ...card, primary: 'OTHER' }), { detailed: card.detailed });
});
