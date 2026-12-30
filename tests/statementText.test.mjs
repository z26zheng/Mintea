import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixtureNumber, statementTextExamples } from './support/statementText.mjs';
import { hasPaymentCardNumber, maskPaymentCardLabel } from '../packages/core/src/domain/paymentCardText.ts';
import { maskCsvAccountText, csvSourceAccountLabel } from '../packages/core/src/domain/csvImport.ts';
import { checkSimplefinImportReceipt, prepareCsvImport } from '../packages/core/src/db/import.ts';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, next) {
  const relative = context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !/\.(?:ts|mjs)$/.test(specifier);
  return next(relative ? specifier + '.ts' : specifier, context);
} });
const { captureManualTransaction } = await import(new URL('db/manualCapture.ts', core));
const { updateTransaction, bulkUpdateTransactions, createManualTransaction, applyLedgerMerchantChange,
  applyReversibleLedgerBulkAction, fetchTransactionsPage } = await import(new URL('db/transactions.ts', core));
const { replaceManualDescription, saveTransactionEdit } = await import(new URL('db/transactionEditor.ts', core));
const { saveTransactionSplitEdit } = await import(new URL('db/transactionSplits.ts', core));
const { createManualAccount, updateAccount, saveManualAccount, saveManualCardAccount } = await import(new URL('db/accounts.ts', core));
const { createProperty } = await import(new URL('db/property.ts', core));
const { createCategory, updateCategory, createCategoryGroup, updateCategoryGroup, resolveTransactionMerchant } =
  await import(new URL('db/categories.ts', core));
const { createTag, updateTag } = await import(new URL('db/tags.ts', core));
const { createManualAccountRule } = await import(new URL('db/transactionRules.ts', core));
const { saveActivitySavedSearch } = await import(new URL('db/activitySavedSearch.ts', core));
hooks.deregister();

test('classifies complete groups without slicing longer references or treating every number as a card', () => {
  for (const [label, text, expected] of statementTextExamples()) assert.equal(hasPaymentCardNumber(text), expected, label);
  for (const input of [null, undefined, 12]) assert.equal(hasPaymentCardNumber(input), false);
  // A long number and a large table of ordinary labels must remain usable.
  assert.equal(hasPaymentCardNumber('4'.repeat(200_000)), false);
  let total = 0;
  for (let i = 0; i < 20_000; i++) total += Number(hasPaymentCardNumber('Café · Receipt ' + i + ', ending 0123'));
  assert.equal(total, 0);
});

test('source and destination labels respect the same digit alphabets, keeping only a short suffix', () => {
  for (const [label, text, suspected] of statementTextExamples()) {
    const display = maskPaymentCardLabel(text);
    if (!suspected) {
      assert.equal(display === text, true, label);
      continue;
    }
    assert.equal(display.includes('••••') && !hasPaymentCardNumber(display), true, label);
    assert.equal(hasPaymentCardNumber(maskCsvAccountText(text)), false, label);
  }
  const input = fixtureNumber.match(/.{4}/g).join('\u{10d6e}').replaceAll('4', '\u{11de4}');
  const nominal = 'Rewards ' + input;
  const rendered = 'Rewards •••• ' + fixtureNumber.slice(-4);
  assert.equal(csvSourceAccountLabel({ label: nominal, value: nominal, accountNumber: input, count: 1 }) === rendered, true);
  assert.equal(maskCsvAccountText('A ' + input + ' and B ' + fixtureNumber).split('••••').length, 3);
  const prefix = 'Order 68. Receipt 2026-01-05 4242. Card ';
  const memo = prefix + fixtureNumber + '. Order 8';
  const display = maskPaymentCardLabel(memo);
  assert.equal(display === prefix + '•••• 4242. Order 8', true);
  assert.equal(maskPaymentCardLabel(display) === display, true);
  const separate = '🇨🇦 Été — 店５ · ';
  const after = ' — Savings ２０２６';
  assert.equal(maskPaymentCardLabel(separate + input + after) === separate + '•••• 4242' + after, true);
});

test('an ordinary date with another date, amount or suffix is not one long card number', () => {
  for (let day = 0; day < 365; day++) {
    const date = new Date(Date.UTC(2026, 0, day + 1)).toISOString().slice(0, 10);
    for (const label of ['4242', '123.45', '2026-07-14', '01/19/2026', '19/01/2026']) {
      assert.equal(hasPaymentCardNumber('Posted ' + date + ' ' + label + '.'), false);
      assert.equal(hasPaymentCardNumber(label + '\t' + date), false);
    }
    assert.equal(hasPaymentCardNumber('Posted ' + date + ' ' + fixtureNumber), true);
    assert.equal(hasPaymentCardNumber(fixtureNumber + ' ' + date), true);
  }
});

const destination = { name: 'Checking', owner_user_id: randomUUID(), household_id: randomUUID(),
  visibility: 'private', type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null };
const base = { accountId: randomUUID(), currency: 'USD', rows: [2, 3].map(line =>
  ({ line, date: '2026-12-14', amountCents: -125 * line, description: 'Shop ' + line, originalDescription: 'Meal' })) };
const approval = { approved: [2], overrides: [], reviewedPossible: [], reviewedPending: [] };
const denied = () => {
  let attempts = 0;
  const observe = () => { attempts++; throw new Error('unexpected transport'); };
  return { client: { rpc: observe, from: observe }, check: () => assert.equal(attempts, 0) };
};
async function locallyBlocked(operation) {
  let refusal = false;
  try { await operation(); } catch (error) {
    refusal = /full payment card number/i.test(error.message) && !/\d/.test(error.message);
  }
  assert.equal(refusal, true, 'expected a local refusal with no private text');
}

test('Preview, Import and Check refuse the displayed or original text on any included row before transport', async () => {
  const { client, check } = denied();
  for (const format of [null, 'apple-card', 'camt', 'ofx', 'qfx', 'simplefin']) {
    const bankStatement = format ? { format, readerId: destination.owner_user_id, destination,
      simplefinReviewId: randomUUID(), requestId: randomUUID() } : undefined;
    for (const field of ['description', 'originalDescription']) {
      const rows = [base.rows[0], { ...base.rows[1], [field]: fixtureNumber }];
      for (const action of [undefined, approval, undefined]) {
        await locallyBlocked(() => prepareCsvImport(client, { ...base, bankStatement, rows }, action));
      }
    }
    if (bankStatement) await locallyBlocked(() => prepareCsvImport(client, { ...base, bankStatement: {
      ...bankStatement, destination: { ...destination, name: fixtureNumber },
    } }));
  }
  for (const field of ['destination', 'name', 'groupName']) {
    const categoryReview = { destination: field === 'destination' ? { ...destination, name: fixtureNumber } : destination,
      assignments: [{ line: 2, name: 'Dining', groupName: 'Expenses', ...(field === 'destination' ? {} : { [field]: fixtureNumber }) }] };
    await locallyBlocked(() => prepareCsvImport(client, base, { ...approval, categoryReview }));
  }
  check();
});

test('a SimpleFIN receipt lookup still sends only the household and request ID', async () => {
  let calls = 0;
  const requestId = randomUUID();
  const client = { rpc(name, args) {
    assert.equal(name, 'check_simplefin_import_receipt');
    assert.deepEqual(Object.keys(args).sort(), ['p_household_id', 'p_request_id']);
    assert.equal(args.p_request_id === requestId && args.p_household_id === destination.household_id, true);
    calls++;
    return { abortSignal: async () => ({ data: 2 }) };
  } };
  assert.equal(await checkSimplefinImportReceipt(client, destination.household_id, requestId, new AbortController().signal), 2);
  assert.equal(calls, 1);
});

test('manual text, new labels, search and rules refuse likely card text before any client request', async () => {
  const { client, check } = denied();
  const entry = { id: randomUUID(), updated_at: 'revision' };
  const context = { audience_stamp: 'a'.repeat(64), tag_ids: [] };
  const label = { name: fixtureNumber };
  const description = { description: fixtureNumber };
  for (const patch of [description, { description: 'Meal', notes: fixtureNumber }]) {
    await locallyBlocked(() => captureManualTransaction(client, patch));
    await locallyBlocked(() => createManualTransaction(client, patch));
    await locallyBlocked(() => saveTransactionEdit(client, entry, context, patch));
    await locallyBlocked(() => updateTransaction(client, entry.id, patch));
    await locallyBlocked(() => bulkUpdateTransactions(client, [entry.id], patch));
  }
  for (const action of [
    () => replaceManualDescription(client, { id: entry.id, ...description }),
    () => saveTransactionSplitEdit(client, entry, [], [description]),
    () => saveTransactionEdit(client, entry, context, { merchant_name: fixtureNumber }),
    () => saveTransactionEdit(client, entry, context, { new_tag_names: ['Safe', fixtureNumber] }),
    () => applyLedgerMerchantChange(client, { rows: [entry], choice: { kind: 'name', ...label } }),
    () => applyReversibleLedgerBulkAction(client, { rows: [entry], action: 'categorize', referenceId: 'one',
      categoryReview: { choice: { id: 'one', group_name: fixtureNumber } } }),
    () => fetchTransactionsPage(client, { filters: { search: fixtureNumber } }),
    () => saveActivitySavedSearch(client, 'home', 'Dining', { query: fixtureNumber }),
    () => saveActivitySavedSearch(client, 'home', fixtureNumber, null),
    () => createManualAccountRule(client, description, {}),
    () => createManualAccount(client, label),
    () => createManualAccount(client, { name: 'Wallet', subtype: fixtureNumber }),
    () => createProperty(client, label),
    () => updateAccount(client, entry.id, label),
    () => updateAccount(client, entry.id, { subtype: fixtureNumber }),
    () => saveManualAccount(client, entry, label),
    () => saveManualCardAccount(client, entry, label),
    () => createCategory(client, label),
    () => updateCategory(client, entry.id, label),
    () => createCategoryGroup(client, label),
    () => updateCategoryGroup(client, entry.id, label),
    () => resolveTransactionMerchant(client, entry.id, fixtureNumber),
    () => createTag(client, label),
    () => updateTag(client, entry, label),
  ]) await locallyBlocked(action);
  check();
});

test('a reviewed child split can keep or correct old text without retransmitting it', async () => {
  const child = { id: randomUUID(), updated_at: 'revision', description: fixtureNumber };
  const parent = { id: randomUUID(), updated_at: 'original' };
  const descriptions = [];
  const client = { rpc(name, raw) {
    assert.equal(name, 'save_transaction_split_edit');
    const body = JSON.stringify(raw);
    assert.equal(body.includes(fixtureNumber), false);
    descriptions.push(JSON.parse(body).p_parts[0].description);
    return { data: [] };
  } };
  const save = (id, description) => saveTransactionSplitEdit(client, parent, [child],
    [{ id, description, amountCents: -201, categoryId: null }, { amountCents: -299, categoryId: null }]);
  await save(child.id, fixtureNumber);
  await save(child.id, 'Meal');
  await locallyBlocked(() => save(randomUUID(), fixtureNumber));
  await locallyBlocked(() => save(child.id, 'Changed ' + fixtureNumber));
  assert.deepEqual(descriptions, [undefined, 'Meal']);
});
