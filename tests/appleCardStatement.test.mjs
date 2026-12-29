import assert from 'node:assert/strict';
import test from 'node:test';

import { prepareCsvImport } from '../packages/core/src/db/import.ts';
import { parseAppleCardStatement } from '../packages/core/src/domain/appleCardStatement.ts';
import { parseTransactionCsvFile } from '../packages/core/src/domain/csvImport.ts';

const header = ['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)', 'Purchased By'];
const purchase = ['12/30/2025', '1/2/2026', ' Fictional Market ', 'Market label', 'Groceries', 'Sale', '11.25', 'Sample Cardholder'];
const refund = ['1/3/2026', '1/4/2026', 'Market return', 'Market label', 'Groceries', 'Return', '-1.1', 'Other Cardholder'];
const payment = ['2026-01-05', '2026-01-06', 'Card Payment', '', 'Payment', 'Payment', '-20', 'Other Cardholder'];
const outputHeader = ['Date', 'Description', 'Amount', 'Currency'];

test('Apple Card rows preserve order, use clearing dates, and split purchase, refund and payment summaries', () => {
  const result = parseAppleCardStatement([header, purchase, refund, purchase, payment], 4);
  assert.deepEqual(result, {
    grid: [
      outputHeader,
      ['2026-01-02', 'Fictional Market', '-11.25', 'USD'],
      ['2026-01-04', 'Market return', '1.10', 'USD'],
      ['2026-01-02', 'Fictional Market', '-11.25', 'USD'],
      ['2026-01-06', 'Card Payment', '20.00', 'USD'],
    ],
    purchases: 2, refunds: 1, payments: 1,
    purchaseCents: 2250, refundCents: 110, paymentCents: 2000,
    paymentRows: [4], refundRows: [2],
    transactionDates: ['2025-12-30', '2026-01-03', '2025-12-30', '2026-01-05'],
  });
  assert.doesNotMatch(JSON.stringify(result), /Sample Cardholder|Other Cardholder|Market label|Groceries/);
});

test('Apple Card recognizes the version without Purchased By and never changes the input grid', () => {
  const sevenColumns = [Object.freeze(header.slice(0, -1)), Object.freeze(purchase.slice(0, -1))];
  const result = parseAppleCardStatement(Object.freeze(sevenColumns), 1);
  assert.deepEqual(result.grid, [outputHeader, ['2026-01-02', 'Fictional Market', '-11.25', 'USD']]);
  assert.equal(result.purchaseCents, 1125);
  assert.deepEqual(result.paymentRows, []);
  assert.deepEqual(result.refundRows, []);
});

test('unrelated CSV headers keep the generic route', () => {
  for (const unrelated of [
    [],
    [['Date', 'Description', 'Amount']],
    [header.with(7, 'Unknown reader field')],
    [header.slice(0, -1).with(2, 'Type')],
    [['Transaction Date', 'Clearing Date', 'Description', 'Amount (CAD)', 'Account']],
    [['Date', 'Description', 'Purchased By', 'Amount']],
    [['Transaction Date', 'Posting Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)', 'Notes']],
    [['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)', 'Account Name']],
    [['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)', 'Card Number']],
    [['Transaction Date', 'Posting Date', 'Description', 'Merchant', 'Category', 'Type', 'Purchased By']],
  ]) assert.equal(parseAppleCardStatement(unrelated, 20_000), null);
});

test('a seven-column bank CSV without an Apple purchaser label keeps ordinary CAD mapping', () => {
  const generic = header.slice(0, -1).with(6, 'Amount (CAD)');
  assert.equal(parseAppleCardStatement([generic, purchase.slice(0, -1)], 100), null);
});

test('Apple-shaped unknown or ambiguous headers stop instead of returning generic CSV', () => {
  for (const variant of [
    header.with(6, 'Amount (CAD)'),
    ['Transaction Date', 'Clearing Date', 'Description', 'Amount (USD)', 'Purchased By'],
    header.with(6, 'Amount'),
    header.with(3, 'Description'),
    [...header, 'Amount (USD)'],
    header.filter((name) => name !== 'Clearing Date'),
    [header[1], header[0], ...header.slice(2)],
  ]) {
    assert.throws(() => parseAppleCardStatement([variant, purchase], 20_000), /unexpected columns/);
  }
});

test('Apple Card handles BOM, quoted USD groupings, and harmless heading variations', () => {
  const file = parseTransactionCsvFile([
    '\uFEFFTransaction Date,Clearing  Date,Description,Merchant,Category,Type,Amount (usd),Purchased By',
    '01/03/2026,01/04/2026,"Market, Downtown",Market,Shopping,Sale,"$1,234.56",Sample Cardholder',
    '01/05/2026,01/06/2026,Payment,,Payment,Payment,"−$1,200.00",Other Cardholder',
  ].join('\r\n'));
  const result = parseAppleCardStatement(file.grid, 2);
  assert.deepEqual(result.grid, [
    outputHeader, ['2026-01-04', 'Market, Downtown', '-1234.56', 'USD'], ['2026-01-06', 'Payment', '1200.00', 'USD'],
  ]);
  assert.equal(result.purchaseCents, 123456);
  assert.equal(result.paymentCents, 120000);
});

test('Apple Card handles known type aliases with consistent signs', () => {
  for (const kind of ['Sales', 'Purchase', 'purchases']) {
    const result = parseAppleCardStatement([header, purchase.with(5, kind).with(6, '+2')], 1);
    assert.equal(result.purchaseCents, 200);
    assert.equal(result.grid[1][2], '-2.00');
  }
  for (const kind of ['Refund', 'Credits', 'Returns']) {
    const result = parseAppleCardStatement([header, refund.with(5, kind).with(6, '-2')], 1);
    assert.equal(result.refundCents, 200);
    assert.equal(result.grid[1][2], '2.00');
  }
  assert.equal(parseAppleCardStatement([header, payment.with(5, 'Payments')], 1).paymentCents, 2000);
});

test('Apple Card rejects unknown types and sign mismatches without including cell contents in errors', () => {
  assert.throws(() => parseAppleCardStatement([header, purchase.with(5, 'Sample Cardholder')], 1),
    { message: 'Apple Card transaction 1 has an unsupported transaction type.' });
  for (const row of [purchase.with(6, '-11.25'), refund.with(6, '11.25'), payment.with(6, '20')]) {
    assert.throws(() => parseAppleCardStatement([header, row], 1), /sign that does not match/);
  }
});

test('Apple Card validates both dates, nonempty descriptions, and the original width of every record', () => {
  assert.throws(() => parseAppleCardStatement([header, purchase.with(0, '2/29/2025')], 1), /invalid transaction or clearing date/);
  for (const date of ['2/30/2026', '2/29/26', '2026-04-31', '13/1/2026', '2026-01-06T10:00:00Z']) {
    assert.throws(() => parseAppleCardStatement([header, purchase.with(1, date)], 1), /invalid transaction or clearing date/);
  }
  assert.equal(parseAppleCardStatement([header, purchase.with(1, '2/29/2024')], 1).grid[1][0], '2024-02-29');
  assert.throws(() => parseAppleCardStatement([header, purchase.with(2, ' ')], 1), /no usable description/);
  assert.throws(() => parseAppleCardStatement([header, purchase, refund.slice(0, -1)], 2),
    { message: 'Apple Card transaction 2 does not match the statement columns.' });
});

test('Apple Card rejects malformed amounts, cent overflow, summary overflow and excessive row counts', () => {
  for (const amount of ['0', '-0.00', '0,250', '00,250.50', '10,00.00', '$-1.25', '€1.25', '1.234,56', '1.001', '1e2', '90071992547409.92']) {
    assert.throws(() => parseAppleCardStatement([header, purchase.with(6, amount)], 1), /invalid USD amount/);
  }
  const largest = purchase.with(6, '90071992547409.91');
  const result = parseAppleCardStatement([header, largest], 1);
  assert.equal(result.purchaseCents, Number.MAX_SAFE_INTEGER);
  assert.equal(result.grid[1][2], '-90071992547409.91');
  assert.throws(() => parseAppleCardStatement([header, largest, purchase], 2), /total too large/);
  assert.throws(() => parseAppleCardStatement([header, purchase, refund], 1), /too many transactions/);
  assert.throws(() => parseAppleCardStatement([header], 1), /no transactions/);
});

test('Apple Card sends the original date as review evidence alongside the same clearing date on retry', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { async single() {
      return { data: { new_lines: [2], exact_match_lines: [], possible_match_lines: [], pending_match_lines: [],
        pending_match_deadlines: {}, inserted_count: args.p_approved_lines ? 1 : 0, preview_changed: false,
        ...(name.endsWith('_v5') ? { possible_match_evidence: {} } : { statement_saved: !!args.p_approved_lines }) }, error: null };
    } };
  } };
  const parsed = parseAppleCardStatement([header, purchase], 1);
  const input = {
    accountId: 'card', currency: 'USD',
    rows: [{ line: 2, date: parsed.grid[1][0], transactionDate: parsed.transactionDates[0], amountCents: -1125, description: parsed.grid[1][1] }],
    bankStatement: {
      format: 'apple-card', readerId: 'reader', requestId: 'request', destination: {
        name: 'Fixture card', owner_user_id: 'reader', household_id: 'household', visibility: 'private',
        type: 'credit', is_manual: false, plaid_item_id: 'item', plaid_account_id: 'fixture-account',
      },
    },
  };
  const approval = { approved: [2], overrides: [], reviewedPossible: [], reviewedPending: [] };
  await prepareCsvImport(client, input);
  await prepareCsvImport(client, input, approval);
  await prepareCsvImport(client, input);
  for (const { name, args } of calls) {
    assert.equal(name, 'import_reviewed_apple_card');
    assert.equal(args.p_request_id, 'request');
    assert.deepEqual(args.p_rows, [{ line: 2, date: '2026-01-02', transaction_date: '2025-12-30',
      description: 'Fictional Market', amount_cents: -1125, hidden: false }]);
  }
  const paid = { ...input.rows[0], amountCents: 2500, description: 'PAYMENT', transferCandidate: true };
  await prepareCsvImport(client, { ...input, rows: [paid] });
  assert.equal(calls.at(-1).args.p_rows[0].card_payment, true);
  await prepareCsvImport(client, { ...input, rows: [{ ...paid, transferCandidate: false }] });
  assert.equal('card_payment' in calls.at(-1).args.p_rows[0], false);
  for (const format of ['ofx', 'qfx', 'camt']) {
    await prepareCsvImport(client, { ...input, bankStatement: { ...input.bankStatement, format }, rows: [paid] });
    assert.equal(calls.at(-1).name, 'import_reviewed_bank_statement');
    assert.equal('card_payment' in calls.at(-1).args.p_rows[0], false);
    assert.equal('transaction_date' in calls.at(-1).args.p_rows[0], false);
  }
  await prepareCsvImport(client, { ...input, currency: 'CAD', bankStatement: undefined, rows: [paid] });
  assert.equal(calls.at(-1).name, 'import_reviewed_csv_transactions_v5');
  assert.equal(calls.at(-1).args.p_currency, 'CAD');
  assert.equal('transaction_date' in calls.at(-1).args.p_rows[0], false);
  assert.equal('card_payment' in calls.at(-1).args.p_rows[0], false);
});
