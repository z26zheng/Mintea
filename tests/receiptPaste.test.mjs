import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateReceiptItemSplit, MAX_RECEIPT_PASTE_CHARS, MAX_RECEIPT_PASTE_LINES, parseReceiptItemAmount, readReceiptPaste,
} from '../packages/core/src/domain/splits.ts';
import { saveTransactionSplitEdit } from '../packages/core/src/db/transactionSplits.ts';

test('only clear item prices become candidates and summary lines remain available for review', () => {
  const result = readReceiptPaste([
    'Corner store', 'COFFEE 4.50', 'TEA 2.25', 'Bagel CAD 3.50', 'Milk $2.25',
    'Subtotal 12.50', 'Sales tax 0.50', 'Total tax 0.50', 'Total discounts 1.00',
    'Total CAD 12.00', 'Amount paid 12.00', 'Credit VISA 12.00', 'Change 0.00',
    'Another item USD 7.00', 'Service charge 0.50', '10:15', 'Order # 23161', '',
  ].join('\r\n'), 'CAD');

  assert.deepEqual(result.items, [
    { line: 2, name: 'COFFEE', price: '4.50', confirmSymbol: false },
    { line: 3, name: 'TEA', price: '2.25', confirmSymbol: false },
    { line: 4, name: 'Bagel', price: '3.50', confirmSymbol: false },
    { line: 5, name: 'Milk', price: '2.25', confirmSymbol: true },
  ]);
  assert.deepEqual(result.excluded.map(({ reason }) => reason), [
    'unclear', 'total', 'tax', 'tax', 'discount', 'total', 'payment', 'payment', 'payment', 'currency', 'adjustment', 'unclear', 'payment',
  ]);
  assert.deepEqual(result.printedTotal, { cents: 1200, confirmSymbol: false });
});

test('localized grouping, explicit whole prices and currency markers retain exact hundredths', () => {
  const euros = readReceiptPaste([
    'Books €1.234,56', 'Tea 1\u202f224,05 EUR', 'Cake 2,20 €', 'Bread | 3',
    'Other USD 2.30', 'Different £2.00', 'Subtotal 2463,81', 'TOTAL €2463,81',
  ].join('\n'), 'EUR');
  assert.deepEqual(euros.items.map(({ price, confirmSymbol }) => [parseReceiptItemAmount(price), confirmSymbol]),
    [[123456, true], [122405, false], [220, true], [300, false]]);
  assert.deepEqual(euros.excluded.slice(0, 2).map(({ reason }) => reason), ['currency', 'currency']);
  assert.deepEqual(euros.printedTotal, { cents: 246381, confirmSymbol: true });

  const yen = readReceiptPaste('Tea ¥120\nOnigiri JPY 300\nMiso 200 JPY\nCurry\t100\nBox 1,200\nTotal JPY 720', 'JPY');
  assert.deepEqual(yen.items.map(({ price }) => parseReceiptItemAmount(price)), [12000, 30000, 20000, 10000]);
  assert.deepEqual(yen.excluded.map(({ reason }) => reason), ['unclear', 'total']);
  assert.equal(yen.printedTotal.cents, 72000);
  assert.deepEqual(readReceiptPaste('Paper CHF 1,234.56\nPens 1\u00a0234.56 CHF', 'CHF').items.map(({ price }) => price),
    ['1234.56', '1234.56']);
  const mixed = readReceiptPaste('Coffee USD $4.50\nTea CAD $2.10\nJuice usd 2.00\nBun cad 3.00\nMilk 2.5oz 3.10', 'CAD');
  assert.deepEqual(mixed.items.map(({ name, confirmSymbol }) => [name, confirmSymbol]), [
    ['Tea', false], ['Bun', false], ['Milk 2.5oz', false],
  ]);
  assert.deepEqual(mixed.excluded.map(({ reason }) => reason), ['currency', 'currency']);
});

test('multiple prices, uncertain quantities, unsupported precision and malformed amounts are excluded', () => {
  const result = readReceiptPaste([
    '2xMilk 4.50', 'Milk x2 4.50', 'Milk qty 2 4.50', 'Milk 2.25 4.50', 'Milk 1,234', 'Milk 1 234,00',
    'Milk 1,234.567', 'Milk 12.3', 'Milk 1.2.3', 'Milk 1e3', 'Milk -2.00', 'Milk 0.00',
    '100.00', 'Milk CAD 90071992547409.92', 'Milk CAD 1.00 USD', 'Total CAD 1.00\nTotal CAD 2.00',
  ].join('\n'), 'CAD');
  assert.deepEqual(result.items, []);
  assert.equal(result.excluded.length, 17);
  assert.equal(result.excluded[14].reason, 'currency');
  assert.equal(result.printedTotal, null);
  for (const input of ['a'.repeat(MAX_RECEIPT_PASTE_CHARS + 1), 'Coffee 4.50\n'.repeat(MAX_RECEIPT_PASTE_LINES)]) {
    assert.deepEqual(readReceiptPaste(input, 'USD'), { items: [], excluded: [], printedTotal: null, overflow: true });
  }
});

test('reviewed pasted prices use the normal cent allocator and keep line text out of saved splits', async () => {
  const parsed = readReceiptPaste('Coffee 4.49 USD\nPaperback 6.46 USD\nTax 0.50\nCoupon -0.45\nTOTAL 11.00', 'USD');
  const plan = calculateReceiptItemSplit(-1100, parsed.items.map(({ name, price }, index) => ({
    name, amountCents: parseReceiptItemAmount(price), categoryId: index === 0 ? 'food' : 'books',
  })));
  assert.equal(plan.subtotalCents, 1095);
  assert.equal(plan.adjustmentCents, 5);
  assert.deepEqual(plan.parts, [{ amountCents: -451, categoryId: 'food' }, { amountCents: -649, categoryId: 'books' }]);

  const calls = [];
  const client = { rpc: async (method, input) => { calls.push([method, JSON.parse(JSON.stringify(input))]); return { error: null }; } };
  await saveTransactionSplitEdit(client, { id: 'purchase', updated_at: 'reviewed-version' }, [], plan.parts);
  assert.deepEqual(calls, [['save_transaction_split_edit', {
    p_transaction_id: 'purchase', p_expected_updated_at: 'reviewed-version', p_expected_children: [],
    p_parts: [{ category_id: 'food', amount_cents: -451 }, { category_id: 'books', amount_cents: -649 }],
  }]]);
});

test('Vision lookalikes in receipt metadata never turn tax or totals into merchandise', () => {
  const scanned = ['MINTEA TEST MARKET', 'Coffee 4.49', 'Notebook 6.46', '\u0422ax 0.05', 'TOTAL 11.00'];
  const review = readReceiptPaste(scanned.join('\n'), 'USD');
  assert.deepEqual(review.items.map(({ name, price }) => [name, price]), [['Coffee', '4.49'], ['Notebook', '6.46']]);
  assert.deepEqual(review.excluded.find(({ line }) => line === 4), { line: 4, text: scanned[3], reason: 'tax' });
  assert.equal(review.printedTotal.cents, 1100);
  const mixed = readReceiptPaste('\u0422ea 4.00\nWater 1.\u041E0\n\u03A4\u0410\u0425 0.19\nT\u041ETAL 5.19', 'USD');
  assert.equal(mixed.items.length, 1);
  assert.equal(mixed.items[0].name, '\u0422ea');
  assert.deepEqual(mixed.excluded.map(({ reason }) => reason), ['unclear', 'tax', 'total']);
  assert.equal(mixed.printedTotal.cents, 519);
});
