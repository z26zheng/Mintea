import assert from 'node:assert/strict';
import test from 'node:test';

import { parseCsvFile, parseDelimitedCsvFile } from '../packages/core/src/domain/csvImport.ts';
import { detectHoldingImportColumns, holdingValueCents, HOLDING_IMPORT_TEMPLATE, prepareHoldingImport } from '../packages/core/src/domain/holdings.ts';

const date = '2026-12-21';
const source = (text) => parseCsvFile(HOLDING_IMPORT_TEMPLATE + text);
const prepare = (file, currency = 'USD') => prepareHoldingImport(file, detectHoldingImportColumns(file.grid[0]), currency, date);

test('broker files never turn decimal shares into thousands without a format decision', () => {
  for (const file of [
    source('Fund,F,ETF,"0,250","12,375",2026-12-20,"2,80",EUR'),
    parseDelimitedCsvFile('Name;Quantity;Price;Price date;Asset class\nFund;0,250;12,375;2026-12-20;ETF'),
  ]) {
    const columns = detectHoldingImportColumns(file.grid[0]);
    const initial = prepare(file, 'EUR');
    assert.deepEqual(initial.rows, []);
    assert.deepEqual(initial.choice, { raw: '12,375', field: 'unit price', line: 2, point: '12375', comma: '12.375' });
    const wrong = prepareHoldingImport(file, columns, 'EUR', date, 'decimal-point');
    assert.equal(wrong.rows.length, 0);
    assert.match(wrong.issues[0].message, /positive quantity/);
    const parsed = prepareHoldingImport(file, columns, 'EUR', date, 'decimal-comma');
    assert.deepEqual(parsed.issues, []);
    const [row] = parsed.rows;
    assert.equal(row.quantity_micros, 250000);
    assert.equal(row.unit_price_micros, 12375000);
    assert.equal(holdingValueCents(row.quantity_micros, row.unit_price_micros), 309);
  }
});

test('one interpretation applies to every row and a decimal choice never rounds costs', () => {
  const file = source('Fund,F,stock,"1,234",32,2025-02-03,,USD');
  const columns = detectHoldingImportColumns(file.grid[0]);
  assert.equal(prepareHoldingImport(file, columns, 'USD', date, 'decimal-point').rows[0].quantity_micros, 1234000000);
  assert.equal(prepareHoldingImport(file, columns, 'USD', date, 'decimal-comma').rows[0].quantity_micros, 1234000);
  const mixed = source('Fund,F,stock,"1,25",34.56,2025-02-03,,USD');
  assert.match(prepare(mixed).issues[0].message, /unit price/);
  const invalid = source('Fund,F,stock,1,32,2025-02-03,"12,375",USD');
  assert.match(prepareHoldingImport(invalid, columns, 'USD', date, 'decimal-comma').issues[0].message, /cost basis/);
});

test('the template maps all columns without containing a position to import', () => {
  const template = source('');
  assert.equal(template.grid.length, 1);
  assert.equal(Object.keys(detectHoldingImportColumns(template.grid[0])).length, 8);
  assert.match(prepare(template).problem, /at least one holding/i);
});

test('CSV quantities, prices, zero prices and optional total cost basis preserve exact units', () => {
  const result = prepare(source(
    '"Fund, Inc.",fund.a,ETF,1.234567,12.345678,2025-02-03,"1,234.56",usd\r\n' +
    'Cash,,cash,9.000001,0,2025-02-04,,\r\n' +
    'Fraction,EXT,bond,.000001,0,2025-02-05,90071992547409.91,USD',
  ));
  assert.equal(result.problem, null);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.rows, [
    { line: 2, name: 'Fund, Inc.', ticker: 'FUND.A', asset_class: 'fund', quantity_micros: 1234567,
      unit_price_micros: 12345678, price_as_of: '2025-02-03', cost_basis_cents: 123456, currency: 'USD' },
    { line: 3, name: 'Cash', ticker: null, asset_class: 'cash', quantity_micros: 9000001,
      unit_price_micros: 0, price_as_of: '2025-02-04', cost_basis_cents: null, currency: 'USD' },
    { line: 4, name: 'Fraction', ticker: 'EXT', asset_class: 'bond', quantity_micros: 1,
      unit_price_micros: 0, price_as_of: '2025-02-05', cost_basis_cents: Number.MAX_SAFE_INTEGER, currency: 'USD' },
  ]);
});

test('mis-mapped fields, ambiguous dates, unsupported precision and mismatched currencies need correction', () => {
  const file = source('Sample,S,stock,1,1,2025-03-01,,USD');
  assert.match(prepareHoldingImport(file, { name: 0 }, 'USD', date).problem, /assign the required columns/i);
  assert.match(prepareHoldingImport(file, { ...detectHoldingImportColumns(file.grid[0]), price_as_of: 4 }, 'USD', date).problem, /different CSV column/i);
  for (const [row, error] of [
    ['Sample,S,stock,1,1,03/01/2025,,USD', /price date/],
    ['Sample,S,stock,1,1,2025-02-29,,USD', /price date/],
    ['Sample,S,stock,1,1,2026-12-22,,USD', /price date/],
    ['Sample,S,stock,.0000001,1,2025-03-01,,USD', /positive quantity/],
    ['Sample,S,stock,1,,2025-03-01,,USD', /unit price/],
    ['Sample,S,stock,1,1e09,2025-03-01,,USD', /unit price/],
    ['Sample,S,stock,1,1,2025-03-01,2.031,USD', /cost basis/],
    ['Sample,S,stock,1,1,2025-03-01,,CAD', /account currency/],
    ['Sample,S,mystery,1,1,2025-03-01,,USD', /asset class/],
    ['Sample,S,stock,9007199254.740991,9007199254.740991,2025-03-01,,USD', /exceeds the supported amount/],
    ['Sample,S,stock,1,1,2025-03-01', /same number of columns/],
  ]) {
    const result = prepare(source(row));
    assert.deepEqual(result.rows, [], row);
    assert.equal(result.issues[0].line, 2, row);
    assert.match(result.issues[0].message, error, row);
  }
});

test('ambiguous headers are left unassigned and file row numbers survive quoted newlines', () => {
  assert.equal(detectHoldingImportColumns(['Name', 'Holding Name', 'Unit Price']).name, undefined);
  const parsed = source('"One\nFund",OF,stock,1,2,2025-03-01,,USD\nSecond,S,stock,2,3,2025-03-02,,USD');
  const result = prepare(parsed);
  assert.deepEqual(result.rows.map(({ line, name }) => [line, name]), [[2, 'One Fund'], [4, 'Second']]);
});

test('a unique currency-qualified price and basis map automatically without losing currency checks', () => {
  const fund = (price, basis) => parseCsvFile(
    ['Name', 'Asset class', 'Quantity', price, 'Price date', basis].join(',') + '\nOsprey Fund,Fund,12.25,8.40,2026-12-20,98.75',
  );
  for (const csv of [
    fund('Unit price (USD)', 'Total cost basis (USD)'),
    fund('usd price per unit', 'Total cost [USD]'),
    fund('Price per share in usd', '($) cost_basis'),
  ]) {
    const result = prepare(csv);
    assert.equal(result.problem, null);
    assert.deepEqual(result.issues, []);
    assert.equal(result.rows[0].unit_price_micros, 8400000);
    assert.equal(result.rows[0].cost_basis_cents, 9875);
  }
  assert.match(prepare(fund('Unit price (EUR)', 'Total cost basis (EUR)')).issues[0].message, /unit price column/);
  assert.match(prepare(fund('Price', 'Cost basis [€]')).issues[0].message, /total cost basis column/);
});

test('currency detection leaves ambiguous and non-monetary headings alone', () => {
  assert.deepEqual(detectHoldingImportColumns(['Price', 'Price (USD)', 'Cost basis ($)', 'Total cost [CAD]']), {});
  assert.deepEqual(detectHoldingImportColumns(['Name (USD)', 'Quantity ($)', 'Price change (USD)', 'Price date (EUR)',
    'Price net', 'Cost basis (tax)', 'Price (XYZ)', 'Price (USD) [EUR]', 'Total cost per unit']), {});
});

test('mapped price and basis headings cannot relabel foreign amounts as the account currency', () => {
  const mapping = { name: 0, asset_class: 1, quantity_micros: 2, unit_price_micros: 3, price_as_of: 4, cost_basis_cents: 5 };
  const prepareHeaders = (price, basis, amount = '1100', currency = 'USD') => prepareHoldingImport(parseCsvFile(
    `Name,Asset class,Quantity,${price},Price date,${basis}\nEuropean Fund,fund,12,100.00,2026-12-20,${amount}`,
  ), mapping, currency, date);

  for (const result of [
    prepareHeaders('Unit price (EUR)', 'Cost basis (EUR)'),
    prepareHeaders('Price per share in eur', 'Cost basis'),
    prepareHeaders('Unit price [€]', 'Cost basis'),
    prepareHeaders('Unit price ($)', 'Cost basis', '1100', 'EUR'),
  ]) {
    assert.deepEqual(result.rows, []);
    assert.match(result.issues[0].message, /unit price column must use the account currency/);
  }
  const wrongBasis = prepareHeaders('Unit price (USD)', 'Total cost basis [CAD]');
  assert.deepEqual(wrongBasis.rows, []);
  assert.match(wrongBasis.issues[0].message, /total cost basis column must use the account currency/);

  const matching = prepareHeaders('Unit price ($)', 'Cost basis (USD)');
  assert.deepEqual(matching.issues, []);
  assert.equal(matching.rows[0].cost_basis_cents, 110000);
  assert.equal(prepareHeaders('Unit Price', 'Cost basis (EUR)', '').rows[0].cost_basis_cents, null);
});
