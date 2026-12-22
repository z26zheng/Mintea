import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCategoryLookup, resolveCategoryId } from '../supabase/functions/_shared/categoryMap.ts';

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
