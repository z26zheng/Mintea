import assert from 'node:assert/strict';
import test from 'node:test';

import { toCsv, transactionExportColumns } from '../packages/core/src/domain/csv.ts';
import {
  buildImportRows,
  csvCategorySuggestions,
  csvSourceAccountLabel,
  csvSourceAccounts,
  defaultCsvSourceAccount,
  detectColumns,
  detectDateOrder,
  importColumnProblem,
  maskCsvAccountText,
  parseCsv,
  parseCsvFile,
  parseCsvAmount,
  parseDelimitedCsvFile,
  parseTransactionCsvForReview,
  parseTransactionCsvFile,
  parseCsvDate,
  planImport,
  recoverTransactionCsvHeader,
  rowDateRange,
  suggestedCsvAmountSign,
  sumImportAmounts,
} from '../packages/core/src/domain/csvImport.ts';

test('parses a plain file', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n'), [
    ['a', 'b'],
    ['1', '2'],
  ]);
});

test('generic CSV selects a unique header delimiter while statements can recognize a mapped header', () => {
  assert.deepEqual(parseDelimitedCsvFile('Date;Balance;Currency\n2026-12-20;123,45;EUR'), {
    grid: [['Date', 'Balance', 'Currency'], ['2026-12-20', '123,45', 'EUR']], lines: [1, 2], delimiter: ';',
  });
  assert.equal(parseDelimitedCsvFile('Name\tQuantity\nExample\t1.5').delimiter, '\t');
  const ambiguous = 'Date;Description;Amount;Memo,Text\n2026-01-02;Coffee;2.50;misc';
  assert.equal(parseDelimitedCsvFile(ambiguous).delimiter, ',');
  assert.equal(parseTransactionCsvFile(ambiguous).delimiter, ';');
});

test('a quoted field may contain the delimiter', () => {
  assert.deepEqual(parseCsv('date,description\n2026-01-02,"AMAZON, MKTPLACE"\n'), [
    ['date', 'description'],
    ['2026-01-02', 'AMAZON, MKTPLACE'],
  ]);
});

test('doubled quotes decode to one quote', () => {
  assert.deepEqual(parseCsv('a\n"He said ""hi"""\n'), [['a'], ['He said "hi"']]);
});

test('a quoted field may contain a line break', () => {
  const [, row] = parseCsv('a,b\n"line one\nline two",x\n');
  assert.deepEqual(row, ['line one\nline two', 'x']);
});

test('accepts CRLF and strips a byte-order mark', () => {
  // Excel writes both; the BOM would otherwise corrupt the first header.
  assert.deepEqual(parseCsv('﻿date,amount\r\n2026-01-02,5\r\n'), [
    ['date', 'amount'],
    ['2026-01-02', '5'],
  ]);
});

test('a trailing newline does not create a phantom row', () => {
  assert.equal(parseCsv('a,b\n1,2\n\n').length, 2);
});

test('preserves empty fields between delimiters', () => {
  assert.deepEqual(parseCsv('a,b,c\n1,,3\n')[1], ['1', '', '3']);
});

test('detects the usual header names', () => {
  const mapping = detectColumns(['Transaction Date', 'Description', 'Amount']);
  assert.deepEqual(mapping, { date: 0, description: 1, amount: 2 });
});

test('detects separate debit and credit columns', () => {
  const mapping = detectColumns(['Date', 'Payee', 'Debit', 'Credit']);
  assert.equal(mapping.debit, 2);
  assert.equal(mapping.credit, 3);
  assert.equal(mapping.amount, undefined);
});

test('available credit and balances are never suggested as transaction amounts', () => {
  const grid = parseCsv([
    'Posting Date,Description,Debit Amount,Available Credit,Credit Limit,Running Credit Balance,Credit Amount',
    '12/19/2026,Market,38.19,2500.00,4000.00,1450.00,',
    '12/20/2026,Market refund,,2512.00,4000.00,1438.00,12.00',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  assert.deepEqual(columns, { date: 0, description: 1, debit: 2, credit: 6 });
  assert.deepEqual(buildImportRows(grid, columns).rows.map(({ amountCents }) => amountCents), [-3819, 1200]);

  for (const heading of ['Available Credit', 'Credit Limit', 'Running Credit Balance', 'Available Amount']) {
    const header = ['Posting Date', 'Description', heading];
    assert.match(importColumnProblem(detectColumns(header), header), /Choose an amount column/);
  }
});

test('card-number and balance headers cannot stand in for the transaction amount', () => {
  const cardHeadings = [
    'Credit Card Number', 'Debit Card Number', 'Credit Card #', 'Debit Card No.', 'Credit Card Last 4', 'Credit Card Suffix',
    'Last 4 Digits of Credit Card', 'Credit Card Number (Last Four Digits)', 'Debit Card Mask',
  ];
  for (const heading of [...cardHeadings, 'Available Balance', 'Balance after debit']) {
    const header = ['Posting Date', 'Text Description', heading];
    const columns = detectColumns(header);
    assert.equal(columns.description, 1);
    assert.match(importColumnProblem(columns, header), /Choose an amount column/);
    if (heading.includes('Card')) assert.equal(columns.sourceAccount, 2);

    const withAmount = [...header, 'Transaction Amount'];
    const parsed = buildImportRows([withAmount, ['12/19/2026', 'Market', '1234567890', '-38.19']], detectColumns(withAmount));
    assert.deepEqual(parsed.rows.map(({ amountCents }) => amountCents), [-3819]);
  }

  for (const heading of cardHeadings) {
    const header = ['Posting Date', 'Description', 'Account Name', heading, 'Debit Amount', 'Credit Amount'];
    const grid = [header, ['2026-12-19', 'Market', 'Checking', '1284', '5.00', ''],
      ['2026-12-20', 'Adjustment without amount', 'Checking', '1284', '', ''],
      ['2026-12-21', 'Refund', 'Checking', '1284', '', '2.50']];
    const columns = detectColumns(header);
    assert.deepEqual(columns, { date: 0, description: 1, sourceAccount: 2, debit: 4, credit: 5 });
    assert.deepEqual(buildImportRows(grid, columns).rows.map(({ line, amountCents }) => [line, amountCents]), [[2, -500], [4, 250]]);
    const withoutCredit = grid.map((row) => row.slice(0, -1));
    assert.deepEqual(buildImportRows(withoutCredit, detectColumns(withoutCredit[0])).rows.map(({ amountCents }) => amountCents), [-500]);
  }
});

test('a real amount column wins over a debit/credit pair', () => {
  const mapping = detectColumns(['Date', 'Memo', 'Debit', 'Credit', 'Amount']);
  assert.equal(mapping.amount, 4);
  assert.equal(mapping.debit, undefined);
});

test('reads the shapes banks actually write amounts in', () => {
  assert.equal(parseCsvAmount('1234.56'), 123456);
  assert.equal(parseCsvAmount('$1,234.56'), 123456);
  assert.equal(parseCsvAmount('-45.00'), -4500);
  assert.equal(parseCsvAmount('(45.00)'), -4500);
  assert.equal(parseCsvAmount('45.00-'), -4500);
  assert.equal(parseCsvAmount('+45'), 4500);
  assert.equal(parseCsvAmount('  12.30  '), 1230);
});

test('unparseable money is null, never zero', () => {
  // A silent zero would import a transaction with the wrong amount, which is
  // worse than skipping the row.
  assert.equal(parseCsvAmount(''), null);
  assert.equal(parseCsvAmount('n/a'), null);
  assert.equal(parseCsvAmount('12.3.4'), null);
});

test('a leading four-digit field can only be a year', () => {
  assert.equal(detectDateOrder(['2026-01-02', '2026-03-04']), 'iso');
});

test('a day over twelve proves the order', () => {
  assert.equal(detectDateOrder(['01/13/2026', '02/03/2026']), 'mdy');
  assert.equal(detectDateOrder(['13/01/2026', '03/02/2026']), 'dmy');
});

test('refuses to guess when every row reads both ways', () => {
  // 03/04 is March 4th or April 3rd; choosing silently moves it by a month.
  assert.equal(detectDateOrder(['03/04/2026', '05/06/2026']), null);
});

test('refuses to guess when the file contradicts itself', () => {
  assert.equal(detectDateOrder(['13/01/2026', '01/13/2026']), null);
});

test('parses dates in the order it is told', () => {
  assert.equal(parseCsvDate('03/04/2026', 'mdy'), '2026-03-04');
  assert.equal(parseCsvDate('03/04/2026', 'dmy'), '2026-04-03');
  assert.equal(parseCsvDate('2026-03-04', 'iso'), '2026-03-04');
});

test('expands a two-digit year into this century', () => {
  assert.equal(parseCsvDate('03/04/26', 'mdy'), '2026-03-04');
});

test('future two-digit years need an explicit century and cannot establish the statement format', () => {
  const grid = parseCsv([
    'Date;Description;Amount',
    '12/31/99;Archived US expense;-12.50',
    '31/12/99;Archived EU expense;-12.50',
    '13/04/26;Day-first date;-15,20',
    '03/04/26;Ambiguous date;-5,35',
    '31/12/1999;Corrected historic date;-12,50',
  ].join('\n'), ';');
  const result = buildImportRows(grid, detectColumns(grid[0]), { reportingYear: 2026 });
  assert.equal(result.dateOrder, 'dmy');
  assert.equal(result.dateOrderAssumed, false);
  assert.equal(result.amountFormat, 'decimal-comma');
  assert.equal(result.amountFormatAssumed, false);
  assert.deepEqual(result.rows.map(({ date }) => date), ['2026-04-13', '2026-04-03', '1999-12-31']);
  assert.deepEqual(result.problems.map(({ line }) => line), [2, 3]);
  assert.ok(result.problems.every(({ reason }) => /four-digit year/.test(reason)));

  const explicit = parseCsv('Date,Description,Amount\n2027-01-01,Explicit future date,-12.50');
  assert.equal(buildImportRows(explicit, detectColumns(explicit[0]), { reportingYear: 2026 }).rows[0].date, '2027-01-01');
});

test('rejects a day that does not exist in that month', () => {
  // Date would otherwise roll February 30th forward into March.
  assert.equal(parseCsvDate('02/30/2026', 'mdy'), null);
  assert.equal(parseCsvDate('13/01/2026', 'mdy'), null);
});

test('builds rows from a typical export', () => {
  const grid = parseCsv(
    'Date,Description,Amount\n01/15/2026,"TRADER JOES #123",-45.20\n01/16/2026,PAYROLL,2500.00\n',
  );
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.equal(result.problems.length, 0);
  assert.deepEqual(result.rows, [
    { line: 2, date: '2026-01-15', description: 'TRADER JOES #123', amountCents: -4520 },
    { line: 3, date: '2026-01-16', description: 'PAYROLL', amountCents: 250000 },
  ]);
});

test('a debit column means money out even though it is written unsigned', () => {
  const grid = parseCsv('Date,Payee,Debit,Credit\n01/15/2026,RENT,1500.00,\n01/16/2026,REFUND,,25.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.deepEqual(
    result.rows.map((r) => r.amountCents),
    [-150000, 2500],
  );
});

test('one bad line does not cost the whole import', () => {
  const grid = parseCsv(
    'Date,Description,Amount\n01/15/2026,GOOD,-10.00\nnot-a-date,BAD,-10.00\n01/17/2026,ALSO GOOD,-20.00\n',
  );
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.equal(result.rows.length, 2);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].line, 3);
  assert.match(result.problems[0].reason, /Could not read the date/);
});

test('reports the line number a problem is on, counting the header', () => {
  const grid = parseCsv('Date,Description,Amount\n01/15/2026,,-10.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));
  assert.deepEqual(result.problems, [{ line: 2, reason: 'No description' }]);
});

test('a zero amount is a problem, not a transaction', () => {
  const grid = parseCsv('Date,Description,Amount\n01/15/2026,NOTHING,0.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));
  assert.equal(result.rows.length, 0);
  assert.match(result.problems[0].reason, /zero/);
});

test('says so when the date order had to be assumed', () => {
  const grid = parseCsv('Date,Description,Amount\n03/04/2026,X,-1.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.equal(result.dateOrderAssumed, true);
  assert.equal(result.dateOrder, 'mdy');
});

test('does not claim an assumption when the file proved the order', () => {
  const grid = parseCsv('Date,Description,Amount\n03/14/2026,X,-1.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.equal(result.dateOrderAssumed, false);
  assert.equal(result.dateOrder, 'mdy');
});

test('an explicit order overrides detection', () => {
  const grid = parseCsv('Date,Description,Amount\n03/04/2026,X,-1.00\n');
  const result = buildImportRows(grid, detectColumns(grid[0]), { dateOrder: 'dmy' });

  assert.equal(result.rows[0].date, '2026-04-03');
  assert.equal(result.dateOrderAssumed, false);
});

test('a file with no usable columns fails clearly instead of importing nothing quietly', () => {
  const grid = parseCsv('Foo,Bar\n1,2\n');
  const result = buildImportRows(grid, detectColumns(grid[0]));

  assert.equal(result.rows.length, 0);
  assert.match(result.problems[0].reason, /date and description/);
});

test('a second import of the same file adds nothing', () => {
  const rows = [
    { line: 2, date: '2026-01-15', description: 'TRADER JOES', amountCents: -4520 },
    { line: 3, date: '2026-01-16', description: 'PAYROLL', amountCents: 250000 },
  ];
  const plan = planImport(rows, [
    { date: '2026-01-15', amountCents: -4520 },
    { date: '2026-01-16', amountCents: 250000 },
  ]);

  assert.equal(plan.toImport.length, 0);
  assert.equal(plan.duplicates.length, 2);
});

test('matches across a rewritten description', () => {
  // Plaid renames the charge; the same money should not land twice.
  const plan = planImport(
    [{ line: 2, date: '2026-01-15', description: 'SQ *BLUE BOT 0012', amountCents: -675 }],
    [{ date: '2026-01-15', amountCents: -675 }],
  );

  assert.equal(plan.toImport.length, 0);
});

test('two genuine repeats import when the account holds only one', () => {
  const plan = planImport(
    [
      { line: 2, date: '2026-01-15', description: 'COFFEE', amountCents: -500 },
      { line: 3, date: '2026-01-15', description: 'COFFEE', amountCents: -500 },
    ],
    [{ date: '2026-01-15', amountCents: -500 }],
  );

  assert.equal(plan.duplicates.length, 1);
  assert.equal(plan.toImport.length, 1);
});

test('same amount on a different day is not a duplicate', () => {
  const plan = planImport(
    [{ line: 2, date: '2026-01-16', description: 'COFFEE', amountCents: -500 }],
    [{ date: '2026-01-15', amountCents: -500 }],
  );

  assert.equal(plan.toImport.length, 1);
});

test('an opposite sign is not a duplicate', () => {
  // A $50 refund is not the $50 charge it reverses.
  const plan = planImport(
    [{ line: 2, date: '2026-01-15', description: 'REFUND', amountCents: 5000 }],
    [{ date: '2026-01-15', amountCents: -5000 }],
  );

  assert.equal(plan.toImport.length, 1);
});

test('everything imports into an empty account', () => {
  const plan = planImport(
    [{ line: 2, date: '2026-01-15', description: 'X', amountCents: -100 }],
    [],
  );

  assert.equal(plan.toImport.length, 1);
  assert.equal(plan.rows[0].duplicate, false);
});

test('the duplicate window spans exactly what the file covers', () => {
  assert.deepEqual(
    rowDateRange([
      { line: 2, date: '2026-03-04', description: 'B', amountCents: -1 },
      { line: 3, date: '2026-01-15', description: 'A', amountCents: -1 },
    ]),
    { start: '2026-01-15', end: '2026-03-04' },
  );
  assert.equal(rowDateRange([]), null);
});

test('money parsing refuses ambiguous separators, fractional cents, and unsafe amounts', () => {
  for (const value of ['12,50', '12.001', '90071992547409.92', '10 00']) {
    assert.equal(parseCsvAmount(value), null);
  }
  assert.equal(parseCsvAmount('.05'), 5);
  assert.equal(parseCsvAmount('90071992547409.91'), Number.MAX_SAFE_INTEGER);
});

test('money parsing accepts consistent space grouping with either decimal convention', () => {
  for (const separator of [' ', '\u00a0', '\u202f']) {
    assert.equal(parseCsvAmount(`1${separator}234${separator}567.89`), 123456789);
    assert.equal(parseCsvAmount(`€−1${separator}234,56`, 'decimal-comma'), -123456);
    assert.equal(parseCsvAmount(`(1${separator}234,56 €)`, 'decimal-comma'), -123456);
    assert.equal(parseCsvAmount(`1${separator}234`, 'decimal-comma'), 123400);
    assert.equal(parseCsvAmount(`1${separator}234,56`, 'decimal-point'), null);
    assert.equal(parseCsvAmount(`1${separator}234.56`, 'decimal-comma'), null);
  }
  assert.equal(parseCsvAmount('90\u202f071\u202f992\u202f547\u202f409.91'), Number.MAX_SAFE_INTEGER);
  for (const amount of [
    '1 23.45', '1234 567.89', '0 123.45', '1  234.56', '1 234 56', '1 234.5 6',
    '1\u00a0234\u202f567.89', '1\t234.56', '1\u2009234.56', '1 234,567', '1 234.567',
    '1,234 567.89', '1 234,567.89', '1 234.567,89', '1 234e2', '1 234.56-+',
    '90\u202f071\u202f992\u202f547\u202f409.92',
  ]) {
    assert.equal(parseCsvAmount(amount, 'decimal-point'), null, amount);
    assert.equal(parseCsvAmount(amount, 'decimal-comma'), null, amount);
  }
});

test('regional CSV grouping detects decimal comma with signed cents and keeps ambiguous dates undecided', () => {
  const file = parseTransactionCsvFile('Date;Description;Amount (EUR)\r\n' +
    '23/12/2026;Groceries;-1\u202f234,56\r\n24/12/2026;Refund;2\u00a0345,67');
  const options = { lines: file.lines, amountSign: 'positive-inflow', currency: 'EUR' };
  const result = buildImportRows(file.grid, detectColumns(file.grid[0]), options);
  assert.equal(file.delimiter, ';');
  assert.equal(result.dateOrder, 'dmy');
  assert.equal(result.dateOrderAssumed, false);
  assert.equal(result.amountFormat, 'decimal-comma');
  assert.equal(result.amountFormatAssumed, false);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.rows.map(({ line, date, amountCents }) => [line, date, amountCents]),
    [[2, '2026-12-23', -123456], [3, '2026-12-24', 234567]]);

  const ambiguous = parseTransactionCsvFile('Date;Description;Amount (EUR)\n03/04/2026;Groceries;-1\u202f234,56');
  const columns = detectColumns(ambiguous.grid[0]);
  assert.equal(buildImportRows(ambiguous.grid, columns, options).dateOrderAssumed, true);
  const confirmed = buildImportRows(ambiguous.grid, columns, { ...options, dateOrder: 'dmy' });
  assert.deepEqual(confirmed.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-04-03', -123456]]);
});

test('rejects malformed quoted records rather than dropping or combining rows', () => {
  assert.throws(() => parseCsv('date,description\n2026-01-02,"unclosed'), /Unclosed quote/);
  assert.throws(() => parseCsv('date,description\n2026-01-02,"quoted"other'), /Invalid CSV quote/);
  assert.deepEqual(parseCsv('a,b\r1,2\r'), [['a', 'b'], ['1', '2']]);
});

test('mixed ISO and day-first dates are read without reinterpreting a year-first row', () => {
  const grid = parseCsv('Date,Description,Amount\n2026-01-14,A,-20\n14/02/2026,B,-30');
  const result = buildImportRows(grid, detectColumns(grid[0]));
  assert.deepEqual(result.rows.map((row) => row.date), ['2026-01-14', '2026-02-14']);
});

test('statement import skips pending and allocation rows, preserves hidden state, and enforces currency', () => {
  const grid = parseCsv(
    'Date,Description,Amount,Currency,Hidden,Pending,Split of\n' +
    '2026-01-15,Hidden,-10,CAD,yes,no,\n' +
    '2026-01-16,Pending,-15,CAD,no,yes,\n' +
    '2026-01-18,Part,-10,CAD,no,no,original\n' +
    '2026-01-19,Foreign,-2,USD,no,no,\n' +
    '2026-01-20,Conflicting symbol,€1,CAD,no,no,\n',
  );
  const result = buildImportRows(grid, detectColumns(grid[0]), { currency: 'CAD' });
  assert.deepEqual(result.rows, [{ line: 2, date: '2026-01-15', description: 'Hidden', amountCents: -1000, hidden: true }]);
  assert.deepEqual(result.problems.map((problem) => problem.line), [3, 4, 5, 6]);
});

test('recognizes protected Mintea file text and refuses to combine different source accounts', () => {
  const headings = 'Date,Description,Original description,Amount,Ledger amount,Account ID,Hidden,Split of,ID\n';
  const first = "2026-01-01,'=1+1,''Source,-5,-5,checking,no,,test\n";
  const grid = parseCsv(headings + first);
  assert.deepEqual(buildImportRows(grid, detectColumns(grid[0])).rows[0], {
    line: 2, date: '2026-01-01', description: '=1+1', amountCents: -500, originalDescription: "'Source",
  });
  const multi = parseCsv(headings + first + '2026-01-02,Other,Other,-1,-1,savings,no,,two');
  assert.match(buildImportRows(multi, detectColumns(multi[0])).problems[0].reason, /more than one account/);
});

test('Mintea account names and literal category names round-trip through spreadsheet escaping', () => {
  const base = { date: '2026-01-15', currency: 'USD', amount_cents: -1200, parent_id: null, tags: [] };
  const data = [
    { ...base, id: 'purchase', description: '=Literal merchant', original_description: "'Statement",
      account_id: 'checking', account: { name: '=Checking' }, category: { name: "'Shared" } },
    { ...base, id: 'same-account', description: 'Another charge', account_id: 'checking', account: { name: '=Checking' },
      category: { name: '\u200B=SUM(1)' } },
    { ...base, id: 'other-account', description: 'Other', account_id: 'savings', account: { name: "  'Savings" } },
  ];
  const { grid, lines } = parseTransactionCsvFile(toCsv(data, transactionExportColumns()));
  const mapping = detectColumns(grid[0]);
  assert.deepEqual(csvSourceAccounts(grid, mapping).groups.map(({ value, label }) => [value, label]),
    [['checking', '=Checking'], ['savings', "'Savings"]]);
  const result = buildImportRows(grid, mapping, { lines, sourceAccountValue: 'checking', currency: 'USD' });
  assert.deepEqual(result.rows[0], {
    line: 2, date: '2026-01-15', description: '=Literal merchant', originalDescription: "'Statement", amountCents: -1200,
  });
  assert.deepEqual(result.sourceReview.categoryByLine, new Map([[2, "'Shared"]]));

  const other = parseCsv("Date,Description,Amount,Category\n2026-01-15,'Shop,-12,''Shared");
  const external = buildImportRows(other, detectColumns(other[0]));
  assert.equal(external.rows[0].description, "'Shop");
  assert.deepEqual(external.sourceReview.categoryByLine, new Map([[2, "''Shared"]]));
});

test('clearing a Mintea split parent reference cannot import the allocation as a second charge', () => {
  const base = { date: '2026-01-15', currency: 'CAD', account_id: 'checking', parent_id: null, tags: [] };
  const parent = { ...base, id: 'purchase', description: 'Market', amount_cents: -10000 };
  const allocation = { ...base, id: 'allocation', parent_id: 'purchase', description: 'Market groceries', amount_cents: -2500 };
  const pending = { ...base, id: 'pending', is_pending: true, description: 'Pending charge', amount_cents: -2000 };
  const transfer = { ...base, id: 'outgoing-leg', transfer_pair_id: 'incoming-leg', description: 'Move funds', amount_cents: -1500 };
  const { grid, lines } = parseTransactionCsvFile(toCsv([parent, allocation, pending, transfer], transactionExportColumns()));
  const options = { currency: 'CAD', lines };
  const original = buildImportRows(grid, detectColumns(grid[0]), options);
  assert.deepEqual(original.rows.map(({ line, amountCents, transferCandidate }) => [line, amountCents, transferCandidate]), [
    [2, -10000, undefined], [5, -1500, true],
  ]);
  assert.match(original.problems[0].reason, /Split allocation skipped/);
  assert.match(original.problems[1].reason, /Pending transaction skipped/);
  const allocationOnly = buildImportRows([grid[0], grid[2]], detectColumns(grid[0]), options);
  assert.deepEqual(allocationOnly.rows, []);
  assert.match(allocationOnly.problems[0].reason, /Split allocation skipped/);

  const splitColumn = grid[0].indexOf('Split of');
  grid[2][splitColumn] = '';
  const edited = buildImportRows(grid, detectColumns(grid[0]), options);
  assert.deepEqual(edited.rows, original.rows);
  assert.equal(edited.problems[0].line, 3);
  assert.match(edited.problems[0].reason, /missing.*Ledger amount/i);

  const withoutSplitColumn = grid.map((cells) => cells.filter((_, index) => index !== splitColumn));
  const removedColumn = buildImportRows(withoutSplitColumn, detectColumns(withoutSplitColumn[0]), options);
  assert.deepEqual(removedColumn.rows, original.rows);
  assert.deepEqual(removedColumn.problems, edited.problems);
});

test('conflicting Mintea amount and split evidence or repeated transaction IDs exclude affected rows', () => {
  const grid = parseCsv('Date,Description,Amount,Ledger amount,Account ID,Hidden,Split of,ID\n'
    + '2026-01-15,Split with money,-20,-20,checking,no,parent,allocation\n'
    + '2026-01-15,Self-reference,-20,,checking,no,self,SELF\n'
    + '2026-01-15,Edited sign,20,-20,checking,no,,sign\n'
    + '2026-01-15,Duplicate original,-20,-20,checking,no,,duplicate\n'
    + '2026-01-15,Duplicate edit,-25,-25,checking,no,,DUPLICATE\n'
    + '2026-01-15,Good purchase,-20,-20,checking,no,,good\n'
    + '2026-01-16,Unrelated account,-25,-25,savings,no,,good\n');
  const options = { sourceAccountValue: 'checking' };
  const columns = detectColumns(grid[0]);
  const result = buildImportRows(grid, columns, options);
  assert.deepEqual(result.rows.map(({ line, amountCents }) => [line, amountCents]), [[7, -2000]]);
  assert.deepEqual(result.problems.map(({ line }) => line), [2, 3, 4, 5, 6]);
  assert.match(result.problems[0].reason, /Split of.*Ledger amount/);
  assert.match(result.problems[1].reason, /own ID/);
  assert.match(result.problems[2].reason, /Ledger amount.*does not match.*Amount/);
  assert.match(result.problems[3].reason, /Duplicate transaction ID/);
  assert.match(result.problems[4].reason, /Duplicate transaction ID/);
  assert.equal(result.sourceScope.otherAccounts, 1);

  const mappedLedger = buildImportRows(grid, { ...columns, amount: grid[0].indexOf('Ledger amount') }, options);
  assert.deepEqual(mappedLedger.rows, result.rows);
  assert.deepEqual(mappedLedger.problems, result.problems);

  const aliased = [grid[0].map((heading) => heading === 'Hidden' ? 'Is Hidden' : heading), ...grid.slice(1)];
  const aliasedResult = buildImportRows(aliased, detectColumns(aliased[0]), options);
  assert.deepEqual(aliasedResult.problems, result.problems);
});

test('Mintea files reject duplicate identity columns while ordinary statements keep their existing mapping', () => {
  const header = 'Date,Description,Amount,Ledger amount,Account ID,Hidden,Split of,ID';
  const row = '2026-01-15,Market,-10,-10,checking,no,,purchase';
  for (const heading of ['Ledger amount', 'Split of', 'ID', 'Linked transfer']) {
    const linkedHeader = heading === 'Linked transfer' ? `${header},Linked transfer` : header;
    const linkedRow = heading === 'Linked transfer' ? `${row},no` : row;
    const grid = parseCsv(`${linkedHeader},${heading}\n${linkedRow},extra`);
    const result = buildImportRows(grid, detectColumns(grid[0]));
    assert.deepEqual(result.rows, []);
    assert.ok(result.fileProblem.includes(`multiple ${heading} columns`));
  }
  const generic = parseCsv('Date,Description,Amount,ID,ID\n2026-01-15,Market,-10,one,two');
  assert.equal(buildImportRows(generic, detectColumns(generic[0])).rows[0].amountCents, -1000);
});

test('conflicting protected account headers cannot combine different source accounts', () => {
  const grid = parseCsv([
    'Date,Description,Amount,Account ID,Account UUID',
    '2026-01-15,Checking charge,-10,shared,checking',
    '2026-01-15,Savings charge,-15,shared,savings',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  assert.match(importColumnProblem(columns, grid[0]), /multiple Account ID columns/);
  const result = buildImportRows(grid, { ...columns, accountId: 4 }, { sourceAccountValue: 'shared' });
  assert.deepEqual(result.rows, []);
  assert.match(result.fileProblem, /multiple Account ID columns/);
});

test('a second split or hidden column cannot silently drop its safeguard', () => {
  for (const [heading, first, second] of [['Split of', '', 'parent'], ['Hidden', 'no', 'yes']]) {
    const grid = parseCsv(`Date,Description,Amount,${heading},${heading}\n2026-01-15,Market allocation,-10,${first},${second}`);
    const result = buildImportRows(grid, detectColumns(grid[0]));
    assert.deepEqual(result.rows, []);
    assert.match(result.fileProblem, new RegExp(`multiple ${heading} columns`));
  }
});

test('exported transfers keep their review marker and signs without exposing the linked transaction outside the export', () => {
  const base = { date: '2026-01-15', currency: 'CAD', account_id: 'checking', account: { name: 'Checking' },
    category: null, merchant: null, tags: [], is_pending: false, is_hidden: false, parent_id: null };
  const outgoing = { ...base, id: 'checking-leg', transfer_pair_id: 'private-savings-leg',
    description: '=To, savings', original_description: "'From statement", amount_cents: -4500 };
  const incoming = { ...base, id: 'private-savings-leg', account_id: 'savings', account: { name: 'Private savings' },
    transfer_pair_id: 'checking-leg', description: 'From checking', notes: 'Private counterpart note', amount_cents: 4500 };
  const ordinary = { ...base, id: 'fee', description: 'Account fee', amount_cents: -500, transfer_pair_id: null };

  const scopedCsv = toCsv([outgoing, ordinary], transactionExportColumns());
  assert.doesNotMatch(scopedCsv, /private-savings-leg|Private savings|Private counterpart note/);
  assert.deepEqual(parseTransactionCsvFile(scopedCsv).grid[1].slice(1, 3), ["'=To, savings", "''From statement"]);

  const { grid, lines } = parseTransactionCsvFile(toCsv([outgoing, incoming, ordinary], transactionExportColumns()));
  const columns = detectColumns(grid[0]);
  const options = { currency: 'CAD', amountSign: 'positive-outflow', lines };
  assert.deepEqual(buildImportRows(grid, columns, { ...options, sourceAccountValue: 'checking' }).rows, [
    { line: 2, date: base.date, description: '=To, savings', originalDescription: "'From statement", amountCents: -4500, transferCandidate: true },
    { line: 4, date: base.date, description: 'Account fee', amountCents: -500 },
  ]);
  assert.deepEqual(buildImportRows(grid, columns, { ...options, sourceAccountValue: 'savings' }).rows, [
    { line: 3, date: base.date, description: 'From checking', amountCents: 4500, transferCandidate: true },
  ]);
  const wrongCurrency = buildImportRows(grid, columns, { ...options, currency: 'USD', sourceAccountValue: 'savings' });
  assert.deepEqual(wrongCurrency.rows, []);
  assert.match(wrongCurrency.problems[0].reason, /Currency CAD does not match/);
});

test('a Mintea reimport scopes duplicate and category review to one account without reallocating splits or transfers', () => {
  const base = { date: '2026-01-15', currency: 'USD', account_id: 'checking', account: { name: 'Checking' },
    category: { name: 'Food' }, merchant: null, tags: [], is_pending: false, is_hidden: false, parent_id: null };
  const rows = [
    { ...base, id: 'parent', description: 'Market', amount_cents: -7000 },
    { ...base, id: 'child', parent_id: 'parent', description: 'Groceries', amount_cents: -5000 },
    { ...base, id: 'out', transfer_pair_id: 'in', description: 'To savings', amount_cents: -1400 },
    { ...base, id: 'in', transfer_pair_id: 'out', account_id: 'savings', account: { name: 'Savings' }, description: 'From checking', amount_cents: 1400 },
    { ...base, id: 'unrelated', account_id: 'savings', account: { name: 'Savings' }, description: 'An unrelated debit', amount_cents: -7000 },
  ];
  const { grid, lines } = parseTransactionCsvFile(toCsv(rows, transactionExportColumns()));
  const columns = detectColumns(grid[0]);
  const parseAccount = (sourceAccountValue) => buildImportRows(grid, columns, { sourceAccountValue, lines, currency: 'USD' });
  const checking = parseAccount('checking');
  assert.deepEqual(checking.rows.map(({ line, amountCents, transferCandidate }) => [line, amountCents, transferCandidate]),
    [[2, -7000, undefined], [4, -1400, true]]);
  assert.equal(checking.sourceReview.skippedAllocations, 1);
  assert.equal(checking.sourceReview.categoryByLine, undefined);
  assert.deepEqual(planImport(checking.rows, checking.rows).toImport, []);

  const savings = parseAccount('savings');
  const preview = planImport(savings.rows, []);
  assert.deepEqual(preview.toImport.map(({ line, amountCents, transferCandidate }) => [line, amountCents, transferCandidate]),
    [[5, 1400, true], [6, -7000, undefined]]);
  const group = { id: 'expense', type: 'expense', household_id: 'owner' };
  const category = { id: 'food', name: 'Food', group_id: group.id, household_id: 'owner', system_key: null };
  const suggest = (approvedRows) => csvCategorySuggestions({
    approvedRows, categoryByLine: savings.sourceReview.categoryByLine, householdId: 'owner',
    categories: [category], groups: [group],
  });
  assert.deepEqual(suggest(preview.toImport), [{ source: 'Food', lines: [6], category, group }]);
  assert.deepEqual(suggest(planImport(savings.rows, savings.rows).toImport), []);
});

test('transfer hints remain optional for prior exports and hand-edited files', () => {
  const header = 'Date,Description,Category,Amount,Ledger amount,Account ID,Hidden,Split of,ID';
  const row = '2026-01-15,Transfer description,,5.00,5.00,checking,no,,record';
  for (const text of [`${header}\n${row}`, `${header},Linked transfer\n${row},`, `${header},Linked transfer\n${row},unknown`]) {
    const { grid } = parseTransactionCsvFile(text);
    const result = buildImportRows(grid, detectColumns(grid[0]));
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].transferCandidate, undefined);
  }

  const thirdParty = parseCsv('Date,Description,Category,Amount,Linked transfer\n2026-01-15,Fee,Fees,-5,yes\n2026-01-15,Payment,Transfer,5,unknown');
  const result = buildImportRows(thirdParty, detectColumns(thirdParty[0]));
  assert.deepEqual(result.rows.map(({ transferCandidate }) => transferCandidate), [undefined, true]);
});

test('a transfer category remains visible across whitespace and independently labeled category columns', () => {
  const grid = parseCsv([
    'Date,Description,Amount,Category,Transaction Category',
    '2026-01-15,Payment,-52.20, Credit   Card Payment ,',
    '2026-01-16,Transfer to checking,52.20,Other,Transfer',
    '2026-01-17,Coffee,-5,Food,Dining',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]));
  assert.deepEqual(result.rows.map(({ transferCandidate }) => transferCandidate), [true, true, undefined]);
  assert.equal(result.sourceReview.categoryByLine, undefined);
});

test('debit and credit headers containing Amount are kept separate', () => {
  assert.deepEqual(detectColumns(['Date', 'Description', 'Debit Amount', 'Credit Amount']), {
    date: 0, description: 1, debit: 2, credit: 3,
  });
});

test('user mapping resolves unknown headers and applies one confirmed sign convention', () => {
  const grid = parseCsv('When,Details from statement,Change,Unit\n03/04/2026,Coffee,5,CAD\n04/04/2026,Return,-2,CAD');
  const mapping = { date: 0, description: 1, amount: 2, currency: 3 };
  assert.equal(importColumnProblem(mapping, grid[0]), null);
  const result = buildImportRows(grid, mapping, { dateOrder: 'dmy', amountSign: 'positive-outflow', currency: 'CAD' });
  assert.deepEqual(result.rows.map(({ date, amountCents }) => [date, amountCents]), [
    ['2026-04-03', -500], ['2026-04-04', 200],
  ]);
  assert.match(importColumnProblem({ ...mapping, description: 0 }, grid[0]), /different column/);
  assert.match(importColumnProblem({ ...mapping, debit: 3 }, grid[0]), /either a signed amount/);
  assert.match(importColumnProblem({ ...mapping, amount: 99 }, grid[0]), /file’s header/);
});

test('explicit mapping retains recognized flags, account and currency safeguards', () => {
  const csv = 'When,Memo,Change,Currency,Pending,Hidden,Split of,Account ID\n';
  const grid = parseCsv(csv + '2026-02-15,Outside,-5,USD,no,no,,one\n'
    + '2026-02-15,Pending,-5,CAD,yes,no,,one\n2026-02-15,Split,-5,CAD,no,no,parent,one\n'
    + '2026-02-15,Hidden,-5,CAD,no,yes,,one');
  const result = buildImportRows(grid, { date: 0, description: 1, amount: 2 }, { currency: 'CAD' });
  assert.deepEqual(result.rows, [{ line: 5, date: '2026-02-15', description: 'Hidden', amountCents: -500, hidden: true }]);
  assert.match(result.problems[0].reason, /Currency USD/);
  assert.match(result.problems[1].reason, /Pending transaction skipped/);
  assert.match(result.problems[2].reason, /Split allocation skipped/);
  const multiple = parseCsv(csv + '2026-02-15,One,-5,CAD,no,no,,one\n2026-02-15,Two,-5,CAD,no,no,,two');
  assert.match(buildImportRows(multiple, { date: 0, description: 1, amount: 2 }).fileProblem, /more than one account/);
});

test('physical file line numbers survive empty and multiline records', () => {
  const { grid, lines } = parseCsvFile('Date,Description,Amount\r\n\r\n2026-02-10,"two\r\nlines",-2\r\n2026-02-11,,1');
  assert.deepEqual(lines, [1, 3, 5]);
  const result = buildImportRows(grid, detectColumns(grid[0]), { lines });
  assert.equal(result.rows[0].line, 3);
  assert.deepEqual(result.problems, [{ line: 5, reason: 'No description' }]);
  assert.throws(() => parseCsvFile('Date,Description\n\n2026-02-10,"two\nlines'), /line 3/);
});

test('invalid or malformed dates do not settle the order for ambiguous rows', () => {
  const grid = parseCsv('Date,Description,Amount\n03/04/2026,Coffee,-5\n99/01/2026,Invalid,-5\n01/20/2026,Invalid,-1,extra');
  assert.equal(buildImportRows(grid, detectColumns(grid[0])).dateOrderAssumed, true);
  assert.equal(detectDateOrder(['04/04/2026', '2026-05-04']), 'mdy');
  assert.equal(parseCsvDate('02/01-2026', 'mdy'), null);
  assert.equal(parseCsvDate('2026-01-0002', 'iso'), null);
});

test('amount parsing rejects contradictory signs and totals remain exact beyond safe integer cents', () => {
  for (const value of ['(+5)', '(-5)', '-5-', '+5-', '$5$']) assert.equal(parseCsvAmount(value), null);
  assert.equal(parseCsvAmount('−5'), -500);
  const totals = sumImportAmounts([
    { amountCents: Number.MAX_SAFE_INTEGER }, { amountCents: Number.MAX_SAFE_INTEGER }, { amountCents: -1 },
  ]);
  assert.deepEqual(totals, { inflow: 18014398509481982n, outflow: 1n, net: 18014398509481981n });
});

test('each chosen source account is scoped before date, decimal, and direction interpretation', () => {
  const file = parseTransactionCsvFile('Date;Description;Account;Amount;Transaction Type;Currency\r\n'
    + '25/12/2026;"First\r\nmerchant";Everyday;12,50;debit;EUR\r\n'
    + '12/25/2026;Different account;Card;2.50;credit;CAD\r\n'
    + '03/04/2026;Refund;Everyday;1.234,56;credit;EUR\r\n'
    + '04/04/2026;Unclear type;Everyday;3,00;transfer;EUR\r\n'
    + '03/04/2026;Unknown account;;5,00;debit;EUR\r\n'
    + '03/04/2026;Malformed;Everyday;5,00;debit;EUR;extra');
  const columns = detectColumns(file.grid[0]);
  assert.equal(file.delimiter, ';');
  const scope = csvSourceAccounts(file.grid, columns);
  assert.deepEqual(scope.groups.map(({ value, count }) => [value, count]), [['Everyday', 3], ['Card', 1]]);
  assert.equal(scope.unassigned, 2);
  assert.match(buildImportRows(file.grid, columns, { lines: file.lines }).fileProblem, /more than one account/);
  const everyday = buildImportRows(file.grid, columns, {
    lines: file.lines, amountSign: 'direction-column', sourceAccountValue: 'Everyday', currency: 'EUR',
  });
  assert.equal(everyday.dateOrder, 'dmy');
  assert.equal(everyday.amountFormat, 'decimal-comma');
  assert.deepEqual(everyday.sourceScope, { selected: 3, otherAccounts: 1, unassigned: 2 });
  assert.deepEqual(everyday.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [
    [2, '2026-12-25', -1250], [5, '2026-04-03', 123456],
  ]);
  assert.match(everyday.problems[0].reason, /direction/);
  assert.deepEqual(everyday.unassignedProblems, [
    { line: 7, reason: 'The mapped source account cell is blank' },
    { line: 8, reason: 'This row has a different number of columns from the header' },
  ]);

  const card = buildImportRows(file.grid, columns, {
    lines: file.lines, amountSign: 'direction-column', sourceAccountValue: 'Card', currency: 'CAD',
  });
  assert.equal(card.dateOrder, 'mdy');
  assert.equal(card.amountFormat, 'decimal-point');
  assert.deepEqual(card.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [[4, '2026-12-25', 250]]);
});

test('protected account identifiers separate identical names and exact selection preserves whitespace', () => {
  const grid = parseCsv('Date,Description,Amount,Account,Account_ID\n'
    + '2026-12-15,From first,-5,Checking,first\n2026-12-16,From second,-5,Checking,second\n'
    + '2026-12-17,Whitespace variant,-5,Checking,"second "\n2026-12-18,Blank,-5,Checking,');
  const columns = { date: 0, description: 1, amount: 2, sourceAccount: 3 };
  assert.deepEqual(csvSourceAccounts(grid, columns).groups, [
    { value: 'first', label: 'Checking', count: 1 }, { value: 'second', label: 'Checking', count: 1 },
    { value: 'second ', label: 'Checking', count: 1 },
  ]);
  assert.deepEqual(buildImportRows(grid, columns, { sourceAccountValue: 'second' }).rows.map(({ line }) => line), [3]);
  assert.deepEqual(buildImportRows(grid, columns, { sourceAccountValue: 'second ' }).rows.map(({ line }) => line), [4]);
  assert.match(buildImportRows(grid, columns, { sourceAccountValue: 'Checking' }).fileProblem, /choose a source account/i);
  assert.match(buildImportRows(grid.map((row) => row.slice(0, 3)), { date: 0, description: 1, amount: 2 },
    { sourceAccountValue: 'first' }).fileProblem, /source account column/);
});

test('a source column can be mapped explicitly, while mixed or grouping-only amounts require a format choice', () => {
  const file = parseTransactionCsvFile('When\tDescription\tAmount\tWallet from export\n'
    + '2026-12-15\tGrouping only\t1,234\tCash\n2026-12-15\tOther\t8.12\tCard');
  assert.equal(file.delimiter, '\t');
  const columns = { date: 0, description: 1, amount: 2, sourceAccount: 3 };
  assert.equal(buildImportRows(file.grid, columns, { sourceAccountValue: 'Cash' }).amountFormatAssumed, true);
  assert.equal(buildImportRows(file.grid, columns, { sourceAccountValue: 'Cash', amountFormat: 'decimal-point' }).rows[0].amountCents, 123400);
  const mixed = parseCsv('Date,Description,Amount\n2026-01-02,One,10.20\n2026-01-03,Two,"10,20"');
  const result = buildImportRows(mixed, detectColumns(mixed[0]));
  assert.equal(result.amountFormatAssumed, true);
  assert.equal(parseCsvAmount('€1.234,56-', 'decimal-comma'), -123456);
  assert.equal(parseCsvAmount('90071992547409,91', 'decimal-comma'), Number.MAX_SAFE_INTEGER);
});

test('inactive debit and credit zeros never choose a decimal separator for the statement', () => {
  const { grid } = parseTransactionCsvFile([
    'Date;Description;Debit;Credit;Currency',
    '2026-12-19;Expense;12,50;0.00;EUR',
    '2026-12-20;Refund;0.00;1.234,56;EUR',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]), { currency: 'EUR' });
  assert.deepEqual(result.problems, []);
  assert.equal(result.amountFormat, 'decimal-comma');
  assert.equal(result.amountFormatAssumed, false);
  assert.deepEqual(result.rows.map(({ amountCents }) => amountCents), [-1250, 123456]);

  const grouped = parseCsv('Date;Description;Debit;Credit\n2026-12-19;Grouping only;1,250;0.00', ';');
  const columns = detectColumns(grouped[0]);
  assert.equal(buildImportRows(grouped, columns).amountFormatAssumed, true);
  assert.equal(buildImportRows(grouped, columns, { amountFormat: 'decimal-point' }).rows[0].amountCents, -125000);
});

test('a leading zero cannot be the first thousands group in either decimal format', () => {
  for (const value of ['0,250', '00,250', '0,250.00', '€-0,250']) assert.equal(parseCsvAmount(value), null);
  for (const value of ['0.250', '-0.250', '0.250,00']) assert.equal(parseCsvAmount(value, 'decimal-comma'), null);
  assert.equal(parseCsvAmount('0.25'), 25);
  assert.equal(parseCsvAmount('0,25', 'decimal-comma'), 25);

  const grid = parseCsv('Date;Description;Debit;Credit;Currency\n2026-12-19;European expense;0,250;0.00;EUR', ';');
  const result = buildImportRows(grid, detectColumns(grid[0]), { currency: 'EUR', amountFormat: 'decimal-point' });
  assert.deepEqual(result.rows, []);
  assert.match(result.problems[0].reason, /valid debit or credit/);
});

test('a source value that collapses distinct account names or numbers is unavailable', () => {
  const grid = parseCsv('Date,Description,Amount,Account,Account Number\n'
    + '2026-12-15,First,-5,Checking,1111\n2026-12-16,Second,-5,Checking,2222\n'
    + '2026-12-17,Third,-5,Savings,1111\n2026-12-18,Fourth,-5,Savings,3333');
  const mapping = detectColumns(grid[0]);
  assert.equal(csvSourceAccounts(grid, mapping).groups[0].ambiguous, true);
  assert.match(buildImportRows(grid, mapping, { sourceAccountValue: '1111' }).fileProblem, /multiple account names/);
  assert.match(buildImportRows(grid, { ...mapping, sourceAccount: 3 }, { sourceAccountValue: 'Checking' }).fileProblem, /multiple account names, numbers, or institutions/);
  assert.deepEqual(buildImportRows(grid, mapping, { sourceAccountValue: '2222' }).rows.map(({ line }) => line), [3]);
});

test('an Apple Card-shaped statement uses the clearing date and its declared amount currency', () => {
  const file = parseTransactionCsvFile([
    'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By',
    '12/17/2026,12/18/2026,SQ * FICTIONAL MARKET,Fictional Market,Shopping,Sale,11.25,Sample Person',
    '12/19/2026,12/20/2026,PAYMENT,Payment,Payment,Payment,-20.00,Sample Person',
  ].join('\n'));
  const columns = detectColumns(file.grid[0]);
  const options = { dateOrder: 'mdy', amountSign: 'positive-outflow' };
  const mismatched = buildImportRows(file.grid, columns, { ...options, currency: 'CAD' });
  assert.deepEqual(mismatched.rows, []);
  assert.equal(mismatched.declaredCurrency, 'USD');
  assert.match(mismatched.problems[0].reason, /USD.*CAD/);
  const usd = buildImportRows(file.grid, columns, { ...options, currency: 'USD' });
  assert.deepEqual(usd.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-18', -1125], ['2026-12-20', 2000]]);
  const original = buildImportRows(file.grid, { ...columns, date: 0 }, { ...options, currency: 'USD' });
  assert.deepEqual(original.rows.map(({ date }) => date), ['2026-12-17', '2026-12-19']);
});

test('row currency cannot override a conflicting explicit currency on the chosen amount column', () => {
  const file = parseCsv('Date,Description,Amount (USD),Currency\n2026-12-19,Market,-15.00,CAD\n2026-12-20,Market,8.00,USD');
  const result = buildImportRows(file, detectColumns(file[0]), { currency: 'USD' });
  assert.deepEqual(result.rows.map(({ line, amountCents }) => [line, amountCents]), [[3, 800]]);
  assert.match(result.problems[0].reason, /USD.*CAD/);
  const cad = buildImportRows(file, detectColumns(file[0]), { currency: 'CAD' });
  assert.deepEqual(cad.rows, []);
  assert.match(cad.problems[0].reason, /USD.*CAD/);
  const net = parseCsv('Date,Description,Amount (NET)\n2026-12-19,Market,-15.00');
  const amountWithoutCurrency = buildImportRows(net, detectColumns(net[0]), { currency: 'CAD' });
  assert.equal(amountWithoutCurrency.declaredCurrency, undefined);
  assert.equal(amountWithoutCurrency.rows[0].amountCents, -1500);
});

test('explicit currency codes and symbols in mapped amount headings protect the ledger currency', () => {
  for (const [header, currency] of [
    ['Amount CAD', 'CAD'], ['CAD Amount', 'CAD'], ['Amount cad', 'CAD'], ['Cad Amount', 'CAD'],
    ['EUR Amount', 'EUR'], ['Amount in CAD', 'CAD'], ['Amount (€)', 'EUR'], ['£ Amount', 'GBP'],
  ]) {
    const grid = parseCsv(`Date,Description,${header}\n2026-12-19,Market,-15.00\n2026-12-20,Refund,8.00`);
    const mapping = detectColumns(grid[0]);
    assert.equal(mapping.amount, 2);
    const wrong = buildImportRows(grid, mapping, { currency: 'USD' });
    assert.equal(wrong.declaredCurrency, currency);
    assert.deepEqual(wrong.rows, []);
    assert.ok(wrong.problems.every(({ reason }) => reason === `Currency ${currency} does not match the destination account (USD)`));
    const right = buildImportRows(grid, mapping, { currency });
    assert.deepEqual(right.rows.map(({ amountCents }) => amountCents), [-1500, 800]);
  }

  const conflicting = parseCsv('Date,Description,USD Amount (EUR)\n2026-12-19,Market,-15.00');
  assert.deepEqual(buildImportRows(conflicting, detectColumns(conflicting[0]), { currency: 'USD' }).problems,
    [{ line: 2, reason: 'An amount header contains conflicting currencies' }]);

  for (const header of ['Amount all', 'AMOUNT ALL', 'Amount net']) {
    const grid = parseCsv(`Date,Description,${header}\n2026-12-19,Market,-15.00`);
    const result = buildImportRows(grid, detectColumns(grid[0]), { currency: 'CAD' });
    assert.equal(result.declaredCurrency, undefined);
    assert.equal(result.rows[0].amountCents, -1500);
  }

  const bracketed = parseCsv('Date,Description,Amount (ALL)\n2026-12-19,Market,-15.00');
  assert.equal(buildImportRows(bracketed, detectColumns(bracketed[0]), { currency: 'CAD' }).declaredCurrency, 'ALL');
});

test('a shared currency symbol in an active amount header must agree with the row or destination currency', () => {
  for (const [symbol, compatible] of [['$', ['USD', 'CAD']], ['¥', ['JPY', 'CNY']]]) {
    const grid = parseCsv(`Date,Description,Amount (${symbol})\n2026-12-19,Market,-15.00`);
    const columns = detectColumns(grid[0]);
    for (const currency of compatible) {
      const approved = buildImportRows(grid, columns, { currency });
      assert.equal(approved.declaredCurrency, undefined);
      assert.equal(approved.rows[0].amountCents, -1500);
    }
    const rejected = buildImportRows(grid, columns, { currency: 'EUR' });
    assert.deepEqual(rejected.rows, []);
    assert.match(rejected.problems[0].reason, /Amount symbol.*currency/);

    const withCurrency = parseCsv(`Date,Description,Amount (${symbol}),Currency\n2026-12-19,Market,-15.00,EUR`);
    const mismatched = buildImportRows(withCurrency, detectColumns(withCurrency[0]));
    assert.deepEqual(mismatched.rows, []);
    assert.match(mismatched.problems[0].reason, /Amount symbol.*currency/);
  }

  const split = parseCsv('Date,Description,Debit ($),Credit (¥)\n2026-12-19,Purchase,15.00,0\n2026-12-20,Refund,0,8.00');
  const mapping = detectColumns(split[0]);
  const cad = buildImportRows(split, mapping, { currency: 'CAD' });
  const cny = buildImportRows(split, mapping, { currency: 'CNY' });
  assert.deepEqual(cad.rows.map(({ line, amountCents }) => [line, amountCents]), [[2, -1500]]);
  assert.deepEqual(cny.rows.map(({ line, amountCents }) => [line, amountCents]), [[3, 800]]);
});

test('only the used debit or credit heading constrains each currency', () => {
  const grid = parseCsv('Date,Description,Debit CAD,Credit USD\n2026-12-19,Canadian purchase,15.00,0\n2026-12-20,US refund,0,8.00');
  const mapping = detectColumns(grid[0]);
  const usd = buildImportRows(grid, mapping, { currency: 'USD' });
  assert.equal(usd.declaredCurrency, undefined);
  assert.deepEqual(usd.rows.map(({ line, amountCents }) => [line, amountCents]), [[3, 800]]);
  const cad = buildImportRows(grid, mapping, { currency: 'CAD' });
  assert.deepEqual(cad.rows.map(({ line, amountCents }) => [line, amountCents]), [[2, -1500]]);
});

test('mapped CSV rows honor transaction currency and hidden flag aliases', () => {
  const grid = parseCsv([
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Transaction Currency,Original Currency,Is Hidden',
    '2026-12-19,Foreign purchase,Groceries,Checking,FOREIGN,,-15.00,,CAD,CAD,no',
    '2026-12-20,Hidden refund,Groceries,Checking,REFUND,,8.00,,USD,CAD,yes',
    '2026-12-21,Visible purchase,Groceries,Checking,VISIBLE,,-7.25,,USD,USD,false',
  ].join('\n'));
  const { currency, hidden, ...columns } = detectColumns(grid[0]);
  assert.equal(currency, 8);
  assert.equal(hidden, 10);
  assert.deepEqual(suggestedCsvAmountSign(grid[0], columns), { source: 'Monarch Money', sign: 'positive-inflow' });
  const result = buildImportRows(grid, columns, { currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(result.rows.map(({ line, amountCents, hidden }) => [line, amountCents, !!hidden]),
    [[3, 800, true], [4, -725, false]]);
  assert.deepEqual(result.problems, [{ line: 2, reason: 'Currency CAD does not match the destination account (USD)' }]);
});

test('amount header currencies work without Intl.supportedValuesOf', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'supportedValuesOf');
  Object.defineProperty(Intl, 'supportedValuesOf', { value: undefined, configurable: true });
  try {
    const offline = await import('../packages/core/src/domain/csvImport.ts?currency-fallback');
    const file = offline.parseCsv('Date,Description,Amount [CAD]\n2026-12-20,Sample,-9.00');
    const columns = offline.detectColumns(file[0]);
    const usd = offline.buildImportRows(file, columns, { currency: 'USD' });
    assert.equal(usd.declaredCurrency, 'CAD');
    assert.deepEqual(usd.rows, []);
    assert.match(usd.problems[0].reason, /CAD.*USD/);
    assert.equal(offline.buildImportRows(file, columns, { currency: 'CAD' }).rows[0].amountCents, -900);
  } finally {
    if (descriptor) Object.defineProperty(Intl, 'supportedValuesOf', descriptor);
    else delete Intl.supportedValuesOf;
  }
});

test('an unrecognized currency label blocks only rows that use the affected amount column', () => {
  const file = parseCsv('Date,Description,Debit (ZZZ),Credit (CAD),Currency\n'
    + '2026-12-19,Unknown,15.00,,CAD\n2026-12-20,Known,0,8.00,CAD');
  const result = buildImportRows(file, detectColumns(file[0]), { currency: 'CAD' });
  assert.deepEqual(result.rows.map(({ line, amountCents }) => [line, amountCents]), [[3, 800]]);
  assert.equal(result.declaredCurrency, undefined);
  assert.deepEqual(result.problems, [{ line: 2, reason: 'Unknown currency label (ZZZ) in the amount header' }]);
});

test('a Monarch-shaped statement preserves its original statement description for deduplication', () => {
  const file = parseCsv([
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-19,Renamed coffee,Coffee,Checking,SQ * FICTIONAL CAFÉ,, -5.20,',
  ].join('\n'));
  const columns = detectColumns(file[0]);
  const result = buildImportRows(file, columns, { currency: 'USD' });
  assert.equal(result.rows[0].description, 'Renamed coffee');
  assert.equal(result.rows[0].originalDescription, 'SQ * FICTIONAL CAFÉ');

  const originalOnly = parseCsv('Date,Original Statement,Amount\n2026-12-19,STATEMENT CAFÉ,-5.20');
  const original = buildImportRows(originalOnly, detectColumns(originalOnly[0]), { currency: 'USD' });
  assert.equal(original.rows[0].description, 'STATEMENT CAFÉ');
  assert.equal(original.rows[0].originalDescription, 'STATEMENT CAFÉ');
});

test('delimiter detection starts with the first nonblank statement header and preserves physical row numbers', () => {
  const file = parseTransactionCsvFile('\uFEFF\r\n   \r\nDate;Description;Amount (EUR)\r\n2026-12-19;Train ticket;12,80');
  assert.equal(file.delimiter, ';');
  const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { currency: 'EUR', lines: file.lines, amountSign: 'positive-outflow' });
  assert.deepEqual(result.rows.map(({ line, amountCents }) => [line, amountCents]), [[4, -1280]]);
});

test('statement header recovery keeps decimal commas, multiline descriptions and original line numbers', () => {
  const file = [
    '\uFEFFStatement for December',
    'Account;"Checking account; 123456789"',
    '',
    'Date;Description;Amount (EUR)',
    '2026-12-19;"Train\r\nticket";12,80',
    '2026-12-20;Bookstore;24,50',
  ].join('\r\n');
  const recovered = recoverTransactionCsvHeader(file);
  assert.deepEqual(recovered, {
    headerLine: 4,
    delimiter: ';',
    lines: [4, 5, 7],
    grid: [['Date', 'Description', 'Amount (EUR)'], ['2026-12-19', 'Train\r\nticket', '12,80'], ['2026-12-20', 'Bookstore', '24,50']],
  });
  const rows = buildImportRows(recovered.grid, detectColumns(recovered.grid[0]), {
    lines: recovered.lines, currency: 'EUR', amountSign: 'positive-outflow',
  }).rows;
  assert.deepEqual(rows.map(({ line, amountCents }) => [line, amountCents]), [[5, -1280], [7, -2450]]);
});

test('statement dates and account references can precede a single identifiable header', () => {
  for (const heading of ['Statement for June 1, 2026', 'Statement period: 01/06/2026 – 30/06/2026',
    'Transactions for May through June 2026', 'Account: Checking ending in 3321', 'Account number: •••• 3321']) {
    const escaped = heading.includes(',') ? '"' + heading + '"' : heading;
    const recovered = recoverTransactionCsvHeader(escaped + '\nDate,Description,Amount\n2026-06-20,Tea,-1.85');
    assert.equal(recovered?.headerLine, 2, heading);
  }
});

test('statement recovery skips empty records only in the recovered table delimiter', () => {
  for (const [delimiter, empty, differentDelimiter] of [[';', ';;;;', ',,,,'], ['\t', '""\t\t""', ';;;;']]) {
    const table = `Date${delimiter}Description${delimiter}Amount\r\n2026-12-19${delimiter}Rail${delimiter}-8.00`;
    const text = `\uFEFFAccount statement\r\n${empty}\r\n${table}`;
    const expected = { delimiter, headerLine: 3, lines: [3, 4],
      grid: [['Date', 'Description', 'Amount'], ['2026-12-19', 'Rail', '-8.00']] };
    assert.deepEqual(recoverTransactionCsvHeader(text), expected);
    assert.deepEqual(parseTransactionCsvForReview(text), expected);

    const wrongSeparator = `Account statement\r\n${differentDelimiter}\r\n${table}`;
    assert.equal(recoverTransactionCsvHeader(wrongSeparator), null);
    assert.throws(() => parseTransactionCsvForReview(wrongSeparator), /statement header on line 3/);
  }
});

test('a comma in an unquoted statement date is metadata only when the table delimiter keeps the date together', () => {
  for (const delimiter of [';', '\t']) {
    const text = ['Statement for June 1, 2026', ['Date', 'Description', 'Amount'].join(delimiter),
      ['2026-06-20', 'Rail', '-8.00'].join(delimiter)].join('\n');
    const expected = { delimiter, headerLine: 2, lines: [2, 3],
      grid: [['Date', 'Description', 'Amount'], ['2026-06-20', 'Rail', '-8.00']] };
    assert.deepEqual(recoverTransactionCsvHeader(text), expected);
    assert.deepEqual(parseTransactionCsvForReview(text), expected);
  }
  const comma = 'Statement for June 1, 2026\nDate,Description,Amount\n2026-06-20,Rail,-8.00';
  assert.equal(recoverTransactionCsvHeader(comma), null);
  assert.throws(() => parseTransactionCsvForReview(comma), /statement header on line 2/);
});

test('statement header recovery keeps tab-delimited accounts and protected columns in review', () => {
  const recovered = recoverTransactionCsvHeader([
    'Account statement',
    'Date\tDescription\tAmount\tCurrency\tAccount\tStatus',
    '2026-12-19\tMarket\t-8.90\tUSD\tChecking\tPosted',
    '2026-12-20\tBookstore\t-12.40\tUSD\tSavings\tPending',
  ].join('\n'));
  assert.equal(recovered?.delimiter, '\t');
  const columns = detectColumns(recovered.grid[0]);
  assert.deepEqual(recovered.lines, [2, 3, 4]);
  assert.deepEqual(csvSourceAccounts(recovered.grid, columns).groups.map(({ label, count }) => [label, count]), [
    ['Checking', 1], ['Savings', 1],
  ]);
  assert.equal(columns.status, 5);
});

test('statement header recovery is bounded and never skips data, duplicate headers or malformed quoting', () => {
  const table = 'Date,Description,Amount\n2026-12-19,Train ticket,-12.80';
  const semicolonTable = 'Date;Description;Amount\n2026-12-19;Train ticket;-12,80';
  for (const [reason, file] of [
    ['ordinary first header', table],
    ['ordinary first header with blanks', `\n\n${table}`],
    ['pending statement title', `Statement for pending transactions\n${table}`],
    ['named currency in the title', `Statement for December in Swiss francs\n${table}`],
    ['unit in account metadata', `Account,Swiss francs checking\n${table}`],
    ['status in account metadata', `Account: Pending only\n${table}`],
    ['free text in a balance', `Opening balance,24.00 euros\n${table}`],
    ['unit in a statement period', `Statement period: October (pounds)\n${table}`],
    ['the currency is only in the preamble', `Account currency,EUR\n${table}`],
    ['a currency code in the title', `Statement for December (cad)\n${table}`],
    ['a currency symbol on a balance', `Opening Balance,£62.00\n${table}`],
    ['locale-specific transaction before the header', `2026-12-18;Market;-10,15\n${table}`],
    ['date and amount before the header', `2026-12-18,-10.15\n${table}`],
    ['transaction after metadata but before the header', `Account statement\n2026-12-18,Market,-10.15\n${semicolonTable}`],
    ['two possible delimiters on the same header', 'Account statement\nDate,Description,Amount,Memo;Date;Description;Amount\n2026-12-19,Train ticket,-12.80,'],
    ['repeated header', `Statement\n${table}\n${table}`],
    ['second statement with a different delimiter', `Statement\n${table}\n${semicolonTable}`],
    ['second statement with different columns of the same width', `Statement\n${table}\nDatum,Bezeichnung,Betrag\n2026-12-20,Markt,-5.00`],
    ['malformed metadata quote', `Account,"Fictional checking\n${table}`],
    ['header embedded in a quoted cell', `Account,"Fictional checking\n${table}\n"`],
    ['malformed transaction quote', `Account statement\n${table}\n2026-12-20,"Bookstore,-12.40`],
    ['conflicting status columns', 'Account statement\nDate,Description,Amount,Status,Transaction Status\n2026-12-19,Coffee,-4.00,Posted,Pending'],
    ['metadata beyond the line bound', `${'\n'.repeat(16)}Account statement\n${table}`],
    ['metadata beyond the character bound', `Statement for ${'x'.repeat(16_384)}\n${table}`],
  ]) {
    assert.equal(recoverTransactionCsvHeader(file), null, reason);
  }
  assert.deepEqual(parseTransactionCsvFile(table).lines, [1, 2]);
  assert.equal(parseTransactionCsvFile(`Statement for December\n${semicolonTable}`).delimiter, ',');
});

test('CSV intake blocks a recognizable table after a rejected preamble instead of mapping the preamble', () => {
  const table = 'Date,Description,Amount\n2026-12-19,Train ticket,-12.80';
  const semicolonTable = 'Date;Description;Amount\n2026-12-19;Train ticket;-12,80';
  for (const [preamble, rows, line] of [
    ['Statement,Pending only,December', table, 2],
    ['Account currency,EUR,Checking', semicolonTable, 2],
    ['Account,"Unclosed description', table, 2],
    ['Account statement', `${table}\n2026-12-20,Missing amount`, 2],
    ['Statement,Pending only,December' + '\n'.repeat(16), semicolonTable, 18],
  ]) {
    assert.throws(() => parseTransactionCsvForReview(`${preamble}\n${rows}`),
      new RegExp(`statement header on line ${line}\\. .*Keep currency and pending status`));
  }
});

test('dated rows cannot hide a later statement header or change the currency of earlier purchases', () => {
  for (const first of ['Datum,Text,Betrag', 'Date,Description,Amount', 'Posting Date,Merchant,Amount (USD)']) {
    for (const delimiter of [',', ';', '\t']) {
      const source = [
        first,
        '2026-12-19,Tea,-4.50',
        '',
        ['Date', 'Description', 'Amount (EUR)'].join(delimiter),
        ['2026-12-20', 'Rail', '-10.00'].join(delimiter),
      ].join('\r\n');
      assert.throws(() => parseTransactionCsvForReview(source), /statement header on line 4.*Keep currency/);
    }
  }
  const tabular = [
    'Opening balance,100.00,,',
    'Status,Pending,2026-12-21,1234',
    'Date,Description,Amount,Reference',
    '2026-12-22,Rail,-10.00,4321',
  ];
  assert.throws(() => parseTransactionCsvForReview(tabular.join('\n')), /statement header on line 3/);
});

test('a date in an extra header cell cannot hide a switch in currency or debit columns', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const headings of [
      ['Date', 'Description', 'Amount (EUR)', '2026-12-21'],
      ['2026-12-21', 'Posted date', 'Payee', 'Debit (GBP)', 'Credit (GBP)'],
      ['Merchant', '2026-12-21', 'Transaction amount in EUR', 'Date posted'],
    ]) {
      for (const start of ['Date,Description,Amount (USD)', 'Datum,Text,Betrag']) {
        const text = [start, '2026-12-19,Tea,-4.50', headings.join(delimiter), '2026-12-22,Rail,-10.00'].join('\n');
        assert.throws(() => parseTransactionCsvForReview(text), /statement header on line 3/, text);
      }
    }
  }
});

test('a header with an as-of date in the first column also stops preamble recovery', () => {
  const text = ['Account statement', 'Date,Description,Amount,Reference', '2026-12-19,Tea,-4.50,T1',
    '2026-12-21,Date,Description,Amount (EUR)', '2026-12-22,Rail,-8.90,T2'].join('\n');
  assert.equal(recoverTransactionCsvHeader(text), null);
  assert.throws(() => parseTransactionCsvForReview(text), /statement header on line 2/);
});

test('a missing date on a purchase with header-like text inside its memo remains a row error', () => {
  for (const delimiter of [';', '\t']) {
    const text = [
      ['Date', 'Description', 'Amount'],
      ['2026-12-19', 'Train', '-5.50'],
      ['', 'Date night,Description from receipt,Outstanding amount', '-2.00'],
      ['bad date', 'Date,Description,Amount', '-3.50'],
      ['2026-12-22', 'Tea', '-4.50'],
    ].map(row => row.join(delimiter)).join('\n');
    const csv = parseTransactionCsvForReview(text);
    const result = buildImportRows(csv.grid, detectColumns(csv.grid[0]), { lines: csv.lines, currency: 'USD' });
    assert.deepEqual(result.rows.map(row => [row.line, row.amountCents]), [[2, -550], [5, -450]]);
    assert.deepEqual(result.problems.map(problem => problem.line), [3, 4]);
    assert.ok(result.problems.every(problem => /date/i.test(problem.reason)));
    assert.throws(() => parseTransactionCsvForReview(text + '\nDate,Description,Amount (EUR)'), /statement header on line 6/);
    assert.throws(() => parseTransactionCsvForReview(text + '\n;Posting status: Pending;1234'.replaceAll(';', delimiter)),
      /details on line 6/);
  }
});

test('a later section is detected beyond the recovery limit and outside a multiline purchase', () => {
  const rows = [
    'Datum;Text;Betrag',
    '2026-12-19;"Train ticket',
    'Date;Description;Amount',
    'Zone 1";-12,80',
    ...Array(20).fill('2026-12-20;Books;-5,40'),
    'Date;Description;Amount (EUR)',
    '2026-12-21;Tea;-1,80',
  ];
  assert.throws(() => parseTransactionCsvForReview(rows.join('\n')), /statement header on line 25/);
});

test('column labels and section notices remain visible across quoted lines and intervening activity', () => {
  for (const header of ['Date,Description,Amount', 'Datum,Text,Betrag']) {
    for (const notice of ['Date,Description,"Amount\n(EUR)"', 'Currency: EUR', 'Status,Pending', 'Pending transactions only']) {
      assert.throws(() => parseTransactionCsvForReview([
        header, '2026-12-19,Tea,-4.50', notice, '2026-12-20,Rail,-10.00',
      ].join('\n')), /on line 3.*Keep currency and pending status/);
    }
  }
  assert.throws(() => parseTransactionCsvForReview([
    'Opening balance,100.00,,', 'Status,Pending,2026-12-21,1234',
    'Datum,Text,Betrag,Reference', '2026-12-22,Rail,-10.00,4321',
  ].join('\n')), /Keep currency and pending status/);
  const table = parseTransactionCsvForReview([
    'Date,Description,Amount', '2026-12-19,Status: Pending,-4.50', '2026-12-20,Currency: EUR,-10.00',
  ].join('\n'));
  assert.deepEqual(table.lines, [1, 2, 3]);
});

test('manual mapping never interprets a dated purchase or its memo as a displaced header', () => {
  const csv = parseTransactionCsvForReview([
    'Datum,Text,Betrag,Notiz,Kategorie',
    '2026-12-19,Date night,-42.50,Description from receipt,Outstanding amount',
    '2026-12-20,Pending only,-2.00,Status: Pending,Currency: CAD',
  ].join('\n'));
  const result = buildImportRows(csv.grid, { date: 0, description: 1, amount: 2 },
    { lines: csv.lines, currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(result.rows.map(row => row.amountCents), [-4250, -200]);
  assert.equal(csv.headerLine, undefined);
});

test('status or currency declarations cannot be mapped around unfamiliar column labels', () => {
  const table = 'Datum,Bezeichnung,Betrag\n2026-12-19,Train ticket,-12.80';
  for (const intro of [
    'Statement,Pending only,December', 'Account currency,EUR,Checking',
    'Account,USD,Checking', 'Status,Pending,Card', 'Statement for pending transactions',
    'Date,Description,Amount,Pending only', 'Statement for December in Swiss francs',
    'Account statement\nAccount currency: CAD', 'Statement period,2026-12-21\nStatus: Pending',
    'Statement,2026-12-21,Pending only', 'Pending-only transactions', 'Currency,Swiss francs,Checking', 'Account,Swiss francs checking,December',
    'Status,Pending,2026-12-21', 'Account currency,2026-12-21,EUR', 'Account,Checking\nStatus: Processing',
    'Account: Pending only,December,Checking', 'ACCOUNT NAME = Unposted transactions only,December,Checking',
    'Account currency code,EUR,Checking', 'Currency code,Swiss francs,Checking',
    'Processing transactions,December,Checking', 'Authorized transactions,December,Checking',
    'Statement for authorised transactions', 'Account: Processing only,December,Checking',
    'Statement currency code: EUR,December,Checking', 'Amount currency code=EUR,December,Checking',
  ]) {
    assert.throws(() => parseTransactionCsvForReview(intro + '\n' + table), /Keep currency and pending status in the table/, intro);
  }
  assert.throws(() => parseTransactionCsvForReview('Account statement\nDate,Description,Amount,Pending only\n2026-12-19,Bus,-2.10,'),
    /statement header on line 2/);
});

test('a semicolon statement can recover a plain balance with a decimal comma', () => {
  const rows = 'Date;Description;Amount\n2026-12-19;Train ticket;-12,80';
  for (const intro of ['Opening balance;1.234,56', 'Closing balance;1234,50', 'Opening balance;-12,30']) {
    const file = parseTransactionCsvForReview(intro + '\n' + rows);
    assert.equal(file.headerLine, 2);
    assert.equal(file.delimiter, ';');
    assert.equal(recoverTransactionCsvHeader(intro + '\n' + rows)?.headerLine, 2);
    assert.deepEqual(file.lines, [2, 3]);
  }
  for (const intro of ['2026-12-17,Book,-12.34', 'Opening balance;1.234,56,USD', 'Opening balance;€1.234,56']) {
    assert.throws(() => parseTransactionCsvForReview(intro + '\n' + rows), /statement header on line 2/);
  }
});

test('balance units and pending metadata cannot disappear above manually mapped columns', () => {
  const table = 'Datum,Text,Betrag\n2026-12-19,Train ticket,-12.80';
  for (const intro of ['Opening Balance,€62.00,Checking', 'Closing balance,62.00 CHF,Checking',
    'Opening balance: 62 euros,Checking', 'Closing balance,Checking,£55.00']) {
    assert.throws(() => parseTransactionCsvForReview(intro + '\n' + table), /Keep currency and pending status/, intro);
  }
  const dated = 'Statement,Pending only,2026-12-21,1234\nDatum,Text,Betrag,Reference\n2026-12-19,Train ticket,-12.80,ABC';
  for (const prior of ['', 'Statement period,2026-12-01 to 2026-12-31,,\n']) {
    assert.throws(() => parseTransactionCsvForReview(prior + dated), /Keep currency and pending status/);
  }
  const purchase = parseTransactionCsvForReview('Date,Description,Amount\n2026-12-19,Opening Balance,-5.00');
  assert.equal(purchase.grid.length, 2);
});

test('posting-status notices above custom columns cannot be manually mapped', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const label of ['Posting status: Pending', 'Posting-status: Pending', 'Posting_status = Pending', 'Transaction status: Unposted']) {
      const text = [[label, 'December', 'Checking'], ['Datum', 'Text', 'Betrag'], ['2026-12-19', 'Train ticket', '-12.80']]
        .map((row) => row.join(delimiter)).join('\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 1.*Keep currency and pending status/, label);
    }
  }
});

test('a recovered statement retains pending rows that only have a transaction date', () => {
  for (const [statusColumn, pending, posted] of [['Posting status', 'Pending', 'Posted'], ['Pending', 'true', 'false']]) {
    const table = ['Account statement', 'Statement period,December 2026',
      `Transaction Date,Posted Date,Description,Amount,${statusColumn}`, '',
      `2026-12-19,,Train ticket,-12.80,${pending}`, `2026-12-20,2026-12-21,Tea,-4.50,${posted}`].join('\n');
    const file = parseTransactionCsvForReview(table);
    assert.equal(file.headerLine, 3);
    assert.deepEqual(file.lines, [3, 5, 6]);
    assert.deepEqual(file.grid[1], ['2026-12-19', '', 'Train ticket', '-12.80', pending]);
    const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
    assert.deepEqual(result.rows.map(({ line, date, description }) => [line, date, description]), [[6, '2026-12-21', 'Tea']]);
    assert.deepEqual(result.problems, [{ line: 5, reason: 'Pending transaction skipped. Import it after it posts' }]);
    const onlyPending = parseTransactionCsvForReview(table.slice(0, table.lastIndexOf('\n')));
    assert.deepEqual(onlyPending.lines, [3, 5]);
    assert.deepEqual(buildImportRows(onlyPending.grid, detectColumns(onlyPending.grid[0]), { lines: onlyPending.lines }).problems,
      result.problems);

    for (const invalid of [table.replace(`-12.80,${pending}`, `-12.80,${posted}`),
      table.replace('2026-12-19', '2026-02-30'), table.replace('2026-12-19,,', '2026-12-19,invalid,'),
      table.replace('Train ticket,-12.80,', 'Train ticket,-12.80,extra,')]) {
      assert.throws(() => parseTransactionCsvForReview(invalid), /statement header on line 3/);
    }
  }
});

test('bare pending section labels cannot give later purchases the first table’s status', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const columns of [['Date', 'Description', 'Amount', 'Pending'], ['Datum', 'Text', 'Betrag', 'Pending']]) {
      const heading = columns.join(delimiter);
      const purchase = ['2026-12-19', 'Pending', '-12.80', 'false'].join(delimiter);
      const table = [heading, purchase];
      const file = parseTransactionCsvForReview(table.join('\n'));
      const result = buildImportRows(file.grid, { date: 0, description: 1, amount: 2 }, { lines: file.lines, currency: 'USD' });
      assert.deepEqual(result.rows.map(({ description }) => description), ['Pending']);
      for (const label of [['Pending'], ['Pending', '', '', ''], ['Unposted'], ['Uncleared']]) {
        assert.throws(() => parseTransactionCsvForReview([...table, label.join(delimiter), purchase].join('\n')),
          /details on line 3.*Keep currency and pending status/, label[0]);
      }
    }
  }
});

test('ordinary status, pending, account and currency headings remain mappable in any position', () => {
  const values = {
    Date: '2026-12-19', Description: 'Rail', Amount: '-12.80',
    Datum: '2026-12-19', Text: 'Rail', Betrag: '-12.80',
    Status: 'Posted', Pending: 'No', Currency: 'USD', Account: 'Checking',
  };
  for (const labels of ['Datum,Text,Betrag,Currency,Pending', 'Date,Description,Amount,Status,Currency',
    'Status,Pending,Date,Description,Amount', 'Account,Date,Pending,Description,Amount', 'Currency,Datum,Text,Betrag,Pending',
    'Status,Pending,Datum,Text,Betrag', 'Account,Pending,Datum,Text,Betrag']) {
    const header = labels.split(',');
    const csv = parseTransactionCsvForReview(labels + '\n' + header.map(label => values[label]).join(','));
    assert.deepEqual(csv.grid[0], header);
    const mapping = detectColumns(header);
    if (header.includes('Datum')) Object.assign(mapping, {
      date: header.indexOf('Datum'), description: header.indexOf('Text'), amount: header.indexOf('Betrag'),
    });
    const result = buildImportRows(csv.grid, mapping, {
      lines: csv.lines, currency: 'USD', amountSign: 'positive-inflow',
      ...(header.includes('Account') && { sourceAccountValue: 'Checking' }),
    });
    assert.deepEqual(result.rows.map(row => row.amountCents), [-1280], labels);
  }
});

test('a custom table keeps its delimiter when a dated purchase memo resembles another header', () => {
  for (const delimiter of [';', '\t']) {
    const file = parseTransactionCsvForReview([
      ['Datum', 'Text', 'Betrag'],
      ['2026-12-19', 'Date night,Description from receipt,Outstanding amount', '-12,80'],
      ['2026-12-20', 'Status: Pending,Description,Amount', '-4,00'],
    ].map(row => row.join(delimiter)).join('\n'));
    assert.equal(file.headerLine, undefined);
    assert.equal(file.delimiter, delimiter);
    assert.deepEqual(file.lines, [1, 2, 3]);
    const { rows } = buildImportRows(file.grid, { date: 0, description: 1, amount: 2 }, {
      lines: file.lines, currency: 'EUR', amountSign: 'positive-inflow',
    });
    assert.deepEqual(rows.map(row => row.amountCents), [-1280, -400]);
  }
});

test('a dated statement declaration cannot change the interpretation of a custom table', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const notice of [
      ['Status', 'Pending', '2026-12-21', '1234'], ['Account currency', '2026-12-21', 'EUR'],
      ['Currency: EUR', '2026-12-21', '1234'], ['Status: Pending', '2026-12-21'],
      [' ', 'Transaction status', 'Unposted', '2026-12-21'], ['Pending transactions only', '2026-12-21', '1234'],
    ]) {
      for (const header of [['Datum', 'Text', 'Betrag'], ['Date', 'Description', 'Amount']]) {
        const file = [
          header, ['2026-12-18', '"Train\nfare"', '-4.50'], [], notice, ['2026-12-22', 'Rail', '-10.00'],
        ].map(row => row.join(delimiter)).join('\r\n');
        assert.throws(() => parseTransactionCsvForReview(file), /details on line 5.*Keep currency and pending status/, notice.join('|'));
      }
    }
  }
});

test('leading memos in a known description column stay distinct from dated section labels', () => {
  for (const title of ['', 'Account statement\n']) {
    const table = title + 'Description,Date,Amount\nTea,2026-12-18,-8.00\n';
    const csv = parseTransactionCsvForReview(table + 'Status: Pending,2026-12-19,-4.50\nCurrency: EUR,2026-12-20,-1.50');
    const result = buildImportRows(csv.grid, detectColumns(csv.grid[0]),
      { lines: csv.lines, currency: 'USD', amountSign: 'positive-inflow' });
    assert.deepEqual(result.rows.map(row => row.amountCents), [-800, -450, -150]);
    const notice = table + 'Account currency,2026-12-21,EUR\nRail,2026-12-22,-10.00';
    assert.throws(() => parseTransactionCsvForReview(notice), /Keep currency and pending status/);
    assert.equal(recoverTransactionCsvHeader(notice), null);
    const status = title + 'Description,Reference,Date,Amount\nTea,abc,2026-12-18,-8.00\nStatus,Pending,2026-12-21,1234\nRail,def,2026-12-22,-10.00';
    assert.throws(() => parseTransactionCsvForReview(status), /Keep currency and pending status/);
    assert.equal(recoverTransactionCsvHeader(status), null);
  }
});

test('date-first section notices are blocked with ordinary, custom, and recovered headings', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const notice of [
      ['2026-12-21', 'Posting status', 'Pending'], ['2026-12-21', 'Statement currency', 'EUR'],
      ['2026-12-21', 'Pending transactions only', '1234'], ['2026-12-21', 'Posting status: Pending', '1234'],
      ['2026-12-21', 'Status: Pending transactions only', '1234'],
      ['2026-12-21', 'Transaction status: Pending', '1234'], ['2026-12-21', 'Authorised transactions', '1234'],
      ['2026-12-21', 'Statement currency: EUR', '1234'],
      ['2026-12-21', 'Statement currency: Swiss francs', '1234'],
      ['2026-12-21', 'ACCOUNT currency code = 日本円', '1234'],
      ['2026-12-21', 'Reporting currency: pesos mexicanos', '1234'],
      ['2026-12-21', 'Base currency: ₽ (roubles)', '1234'],
    ]) {
      const statement = (headings) => [headings, ['2026-12-19', 'Tea', '-4.50'], notice, ['2026-12-22', 'Rail', '-10.00']]
        .map(row => row.join(delimiter)).join('\n');
      for (const headings of [['Datum', 'Text', 'Betrag'], ['Date', 'Description', 'Amount']]) {
        assert.throws(() => parseTransactionCsvForReview(statement(headings)), /details on line 3.*Keep currency and pending status/);
      }
      const recovered = 'Account statement\n' + statement(['Date', 'Description', 'Amount']);
      assert.throws(() => parseTransactionCsvForReview(recovered), /statement header on line 2.*Keep currency and pending status/);
      assert.equal(recoverTransactionCsvHeader(recovered), null);
    }
  }
});

test('split posting-status declarations accept either position of only as a section marker', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const status of ['Only pending', 'Only-pending', 'Only_pending.', 'ONLY: pending', 'Pending only', 'Pending only:']) {
      const text = [
        ['Date', 'Description', 'Amount', 'Notes'],
        ['2026-12-21', 'Posting status', '1234', status],
      ].map((row) => row.join(delimiter)).join('\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency and pending status/, status);
      assert.equal(recoverTransactionCsvHeader('Account statement\n' + text), null);
    }
    const file = parseTransactionCsvForReview([
      ['Date', 'Description', 'Amount', 'Posting status', 'Notes'],
      ['2026-12-21', 'Posting status', '-8.00', 'Posted', 'Only pending errands'],
    ].map((row) => row.join(delimiter)).join('\n'));
    assert.equal(buildImportRows(file.grid, detectColumns(file.grid[0])).rows.length, 1);
  }
});

test('a mapped status section is blocked even when a later status label is followed by an unrelated note', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const [statusColumn, posted] of [['Status', 'Posted'], ['Pending', 'No']]) {
      const headline = ['Date', 'Reference', statusColumn, 'Description', 'Amount', 'Notes'];
      const notice = ['2026-12-20', 'receipt', 'Pending transactions only', 'Posting status', '1234', 'Unrelated note'];
      const purchase = ['2026-12-21', 'receipt', posted, 'Posting status', '-8.00', 'Personal note'];
      const csv = (rows) => rows.map(row => row.join(delimiter)).join('\n');
      const text = csv([headline, notice, purchase]);
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency and pending status/);
      assert.equal(recoverTransactionCsvHeader('Account statement\n' + text), null);

      const file = parseTransactionCsvForReview(csv([headline, purchase]));
      const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
      assert.deepEqual(result.rows.map(({ description, amountCents }) => [description, amountCents]), [['Posting status', -800]]);
      assert.deepEqual(result.problems, []);
    }
  }
});

test('a dated purchase can use a statement word as its description with ordinary, custom, and recovered headings', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const [headings, prefix, date, description] of [
      [['Date', 'Description', 'Amount'], '', 0, 1],
      [['Description', 'Date', 'Amount'], '', 1, 0],
      [['Text', 'Datum', 'Betrag'], '', 1, 0],
      [['Description', 'Date', 'Amount'], 'Account statement\n', 1, 0],
    ]) {
      const purchases = ['Status', 'Currency', ...(headings.includes('Description') ? ['Status: Pending', 'Currency: EUR'] : [])];
      const rows = purchases.map(memo => date === 0 ? ['2026-12-21', memo, '-7.60'] : [memo, '2026-12-21', '-7.60']);
      const file = parseTransactionCsvForReview(prefix + [headings, ...rows].map(row => row.join(delimiter)).join('\n'));
      const result = buildImportRows(file.grid, { date, description, amount: 2 },
        { lines: file.lines, currency: 'USD', amountSign: 'positive-inflow' });
      assert.deepEqual(result.rows.map(row => row.description), purchases);
      assert.deepEqual(result.problems, []);
    }
  }
  const file = parseTransactionCsvForReview('Description,Status,Date,Amount\nStatus,Pending,2026-12-21,-7.60\nTea,Posted,2026-12-22,-4.00');
  const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(result.rows.map(row => row.description), ['Tea']);
  assert.match(result.problems[0].reason, /Pending transaction skipped/);

  const referenced = parseTransactionCsvForReview('Description,Reference,Date,Amount\nCurrency,Invoice 123,2026-12-21,-7.60');
  assert.deepEqual(buildImportRows(referenced.grid, detectColumns(referenced.grid[0]),
    { lines: referenced.lines, currency: 'USD', amountSign: 'positive-inflow' }).rows.map(row => row.description), ['Currency']);
});

test('statement warnings in a later description cannot become purchases after amounts or references', () => {
  for (const [header, notice, purchase] of [
    ['Date,Amount,Description', '2026-12-19,1234,Statement currency: Swiss francs', '2026-12-20,-7.99,Bookshop'],
    ['Reference,Date,Description,Amount', 'Q99,2026-12-19,Posting status: Pending,1234', 'Q100,2026-12-20,Bookshop,-7.99'],
    ['Date,Amount,Description,Reference', '2026-12-19,1234,Account currency,Swiss francs', '2026-12-20,-7.99,Bookshop,Q100'],
    ['Date,Amount,Description', '2026-12-19,1234,Pending transactions only', '2026-12-20,-7.99,Bookshop'],
  ]) {
    for (const title of ['', 'Account statement\n']) {
      const source = title + [header, notice, purchase].join('\n');
      assert.throws(() => parseTransactionCsvForReview(source), /Keep currency and pending status/, header);
      assert.equal(recoverTransactionCsvHeader(source), null);
    }
  }
  const custom = 'Datum,Betrag,Text\n2026-12-19,1234,Statement currency: Swiss francs\n2026-12-20,-7.99,Bookshop';
  assert.throws(() => parseTransactionCsvForReview(custom), /Keep currency and pending status/);
  const good = parseTransactionCsvForReview([
    'Date,Amount,Description,Notes',
    '2026-12-19,-7.99,Bookshop,Statement currency: EUR',
    '2026-12-20,-8.00,Currency: EUR,Travel memo',
    '2026-12-21,-6.95,Status: Pending,Personal note',
  ].join('\n'));
  const result = buildImportRows(good.grid, detectColumns(good.grid[0]),
    { lines: good.lines, currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(result.rows.map(row => row.amountCents), [-799, -800, -695]);
});

test('explicit statement currency names in separate fields remain declarations even beside a reference number', () => {
  const table = 'Description,Reference,Date,Amount\nTea,Receipt 1,2026-12-18,-8.00\n';
  for (const title of ['', 'Account statement\n']) {
    for (const notice of ['Statement currency,Swiss francs', 'Account currency,krónur', 'Reporting currency code,人民幣']) {
      const text = title + table + notice + ',2026-12-19,1234\nTrain,Receipt 2,2026-12-20,-10.00';
      assert.throws(() => parseTransactionCsvForReview(text), /Keep currency and pending status/);
      assert.equal(recoverTransactionCsvHeader(text), null);
    }
  }
});

test('an adjacent currency code or symbol exposes an account-level declaration before manual mapping', () => {
  for (const delimiter of [',', ';', '\t']) {
    const csv = (rows) => rows.map(row => row.join(delimiter)).join('\n');
    const custom = ['Währung', 'Text', 'Datum', 'Betrag'];
    assert.match(importColumnProblem(detectColumns(custom), custom), /Choose a date and description/);
    for (const currency of ['EUR', '€']) {
      for (const amount of ['1234', '-12.34']) {
        const notice = [currency, 'Account currency', '2026-12-20', amount];
        const purchase = ['EUR', 'Rail', '2026-12-21', '-8.00'];
        assert.throws(() => parseTransactionCsvForReview(csv([custom, notice, purchase])),
          /details on line 2.*Keep currency and pending status/);
      }
    }

    const customFile = parseTransactionCsvForReview(csv([custom, ['EUR', 'Currency', '2026-12-20', '-8.00']]));
    const reviewed = buildImportRows(customFile.grid, { currency: 0, description: 1, date: 2, amount: 3 }, { currency: 'EUR' });
    assert.deepEqual(reviewed.rows.map(({ description, amountCents }) => [description, amountCents]), [['Currency', -800]]);
    const mapped = parseTransactionCsvForReview(csv([['Currency', 'Description', 'Date', 'Amount'],
      ['EUR', 'Account currency', '2026-12-20', '-8.00'], ['USD', 'Rail', '2026-12-21', '-9.00']]));
    const result = buildImportRows(mapped.grid, detectColumns(mapped.grid[0]), { lines: mapped.lines, currency: 'EUR' });
    assert.deepEqual(result.rows.map(({ description, amountCents }) => [description, amountCents]), [['Account currency', -800]]);
    assert.deepEqual(result.problems.map(({ line, reason }) => [line, reason]), [[3, 'Currency USD does not match the destination account (EUR)']]);
  }
});

test('statement currency labels and written-out units cannot trade places to become a purchase', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const headings of [['Date', 'Description', 'Amount', 'Reference'], ['Datum', 'Text', 'Betrag', 'Referenz']]) {
      for (const [label, value] of [['Statement currency', 'Swiss francs'], ['Reporting currency code', '人民幣']]) {
        for (const [description, reference] of [[label, value], [value, label]]) {
          const notice = ['2026-12-19', description, '1234', reference];
          for (const rows of [[headings, notice], [[...headings, 'Notes'], [...notice, '--']]]) {
            const text = rows.map((row) => row.join(delimiter)).join('\n');
            assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency and pending status/, text);
          }
        }
      }
      const receipt = [headings, ['2026-12-19', 'Bookshop', '-7.99', 'Statement currency']]
        .map((row) => row.join(delimiter)).join('\n');
      assert.deepEqual(parseTransactionCsvForReview(receipt).lines, [1, 2]);
    }
    const purchases = [
      ['Date', 'Description', 'Amount', 'Reference', 'Currency'],
      ['2026-12-19', 'Bookshop', '-7.99', 'Statement currency', 'USD'],
      ['2026-12-20', 'Statement currency', '-4.50', 'Receipt 1', 'USD'],
      ['2026-12-21', 'Statement currency', '-5.50', 'Receipt 2', 'CHF'],
    ].map((row) => row.join(delimiter)).join('\n');
    const file = parseTransactionCsvForReview(purchases);
    const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
    assert.deepEqual(result.rows.map(({ amountCents }) => amountCents), [-799, -450]);
    assert.match(result.problems[0].reason, /CHF/);
  }
});

test('split statement declarations are caught after dates, amounts, or references with recognized and custom headings', () => {
  for (const [headings, notice, purchase] of [
    [['Datum', 'Betrag', 'Text', 'Referenz'], ['2026-12-19', '1234', 'Account currency', 'Swiss francs'], ['2026-12-21', '-8.00', 'Rail', 'receipt']],
    [['Description', 'Date', 'Amount', 'Currency'], ['Statement currency', '2026-12-20', '', 'EUR'], ['Rail', '2026-12-21', '-8.00', '']],
    [['Currency', 'Description', 'Date', 'Amount'], ['EUR', 'Account currency', '2026-12-20', '0.00'], ['', 'Rail', '2026-12-21', '-8.00']],
    [['Date', 'Description', 'Amount'], ['2026-12-21', 'Posting status: Pending transactions only', '1234'], ['2026-12-22', 'Rail', '-8.00']],
    [['Date', 'Reference', 'Description', 'Amount'], ['2026-12-21', '1234', 'Posting status', 'Pending'], ['2026-12-22', 'receipt', 'Rail', '-8.00']],
    [['Date', 'Reference', 'Description', 'Amount', 'Notes'], ['2026-12-21', '1234', '', 'Posting status', 'Pending'], ['2026-12-22', 'receipt', 'Rail', '-8.00', '']],
    [['Date', 'Description', 'Amount', 'Status'], ['2026-12-21', 'Posting status', '1234', 'Pending transactions only'], ['2026-12-22', 'Rail', '-8.00', '']],
    [['Reference', 'Text', 'Betrag', 'Datum', 'Notiz'], ['receipt', 'Reporting currency code', '1234', '', '人民幣'], ['receipt', 'Rail', '-8.00', '2026-12-21', '']],
  ]) {
    for (const delimiter of [',', ';', '\t']) {
      const source = [headings, notice, purchase].map(row => row.join(delimiter)).join('\r\n');
      assert.throws(() => parseTransactionCsvForReview(source), /details on line 2.*Keep currency and pending status/, source);
    }
  }
});

test('reference columns cannot hide a split status or a currency notice with a numeric reference', () => {
  for (const [heading, notice, purchase] of [
    ['Date,Description,Amount,Reference,Notes', '2026-12-21,Posting status,1234,REF-123,Pending', '2026-12-22,Tea,-3.50,REF-124,'],
    ['Date,Description,Amount,Reference number,Notes', '2026-12-21,Transaction status,1234,AB12,Authorised', '2026-12-22,Tea,-3.50,AB13,'],
    ['Date,Description,Amount,Currency', '2026-12-21,Account currency,1234,EUR', '2026-12-22,Tea,-3.50,'],
    ['Currency,Date,Amount,Description', 'CAD,2026-12-21,1234,Statement currency', ',2026-12-22,-3.50,Tea'],
  ]) {
    for (const delimiter of [',', ';', '\t']) {
      const text = [heading, notice, purchase].map(line => line.replaceAll(',', delimiter)).join('\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency/, text);
      assert.equal(recoverTransactionCsvHeader('Statement\n' + text), null, text);
    }
  }
  const csv = parseTransactionCsvForReview([
    'Date,Description,Amount,Reference,Notes,Tags',
    '2026-12-21,Tea,-3.50,REF-123,Posting status,Pending',
    '2026-12-22,Posting status,-4.50,REF-124,See receipt,Pending',
  ].join('\n'));
  assert.equal(buildImportRows(csv.grid, detectColumns(csv.grid[0]), { currency: 'USD' }).rows.length, 2);
});

test('a leading currency label with a written-out value cannot become a mapped purchase', () => {
  for (const title of ['', 'Account statement\n']) {
    const notice = title + 'Reference,Date,Description,Amount\nCurrency,2026-12-21,Swiss francs,1234';
    assert.throws(() => parseTransactionCsvForReview(notice), /Keep currency and pending status/);
    assert.equal(recoverTransactionCsvHeader(notice), null);

    const file = parseTransactionCsvForReview(title +
      'Description,Date,Reference,Amount\nCurrency,2026-12-21,Invoice 123,-7.60');
    const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
    assert.deepEqual(result.rows.map(row => row.description), ['Currency']);
    assert.deepEqual(result.problems, []);
  }
});

test('notes and references remain separate from complete purchase fields', () => {
  const inputs = [
    ['Notes,Reference,Date,Description,Amount', 'Currency,CAD,2026-12-21,Bookshop,-7.99'],
    ['Notes,Date,Description,Amount,Reference', 'Currency,2026-12-21,Bookshop,-7.99,CAD'],
    ['Date,Description,Amount,Notes,Tags', '2026-12-21,Bookshop,-7.99,Status,Pending'],
    ['Notes,Date,Description,Amount', 'Statement currency: Swiss francs,2026-12-19,Bookshop,-7.99'],
  ];
  for (const [heading, purchase] of inputs) {
    for (const title of ['', 'Account statement\n']) {
      const file = parseTransactionCsvForReview(title + heading + '\n' + purchase);
      const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
      assert.deepEqual(result.rows.map(row => [row.description, row.amountCents]), [['Bookshop', -799]]);
      assert.deepEqual(result.problems, []);
    }
  }
});

test('statement-prefixed declarations still block a dated mapped description', () => {
  for (const declaration of ['Statement: Currency: EUR', 'Statement: Pending only']) {
    for (const title of ['', 'Account statement\n']) {
      const text = title + 'Date,Description,Amount\n2026-12-21,' + declaration + ',1234';
      assert.throws(() => parseTransactionCsvForReview(text), /Keep currency and pending status/);
      assert.equal(recoverTransactionCsvHeader(text), null);
    }
  }
});

test('a missing date on a mapped memo remains a row error', () => {
  const table = 'Date,Description,Amount\n2026-12-19,Tea,-4.50\n';
  const file = parseTransactionCsvForReview(table + ',Status: Pending,-2.00');
  const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
  assert.deepEqual(result.rows.map(row => [row.line, row.description]), [[2, 'Tea']]);
  assert.deepEqual(result.problems.map(problem => problem.line), [3]);
  assert.match(result.problems[0].reason, /date/i);
  for (const declaration of ['Currency: EUR', 'Status: Pending transactions only']) {
    assert.throws(() => parseTransactionCsvForReview(table + ',' + declaration + ',1234'), /Keep currency and pending status/);
  }
});

test('standalone notices in another supported delimiter block files while memos with missing dates stay in row review', () => {
  for (const tableDelimiter of [',', ';', '\t']) {
    for (const noticeDelimiter of [',', ';', '\t'].filter(delimiter => delimiter !== tableDelimiter)) {
      const heading = ['Date', 'Description', 'Amount'].join(tableDelimiter);
      const noticeRows = [['Status', 'Pending', '2026-12-21', '1234'], ['Account currency', '2026-12-21', 'EUR'], ['Account currency', 'Swiss francs']];
      const purchase = (memo) => ['2026-12-22', memo, '-8.00'].join(tableDelimiter);
      for (const cells of noticeRows) {
        const notice = cells.join(noticeDelimiter);
        const memo = purchase(notice);
        assert.throws(() => parseTransactionCsvForReview([heading, purchase('Rail'), '', notice, memo].join('\n')),
          /details on line 4.*Keep currency and pending status/);
        const parsed = parseTransactionCsvForReview([heading, memo, purchase(`"Train\n${notice}"`)].join('\n'));
        assert.deepEqual(parsed.lines, [1, 2, 3]);
        const result = buildImportRows(parsed.grid, detectColumns(parsed.grid[0]), { lines: parsed.lines, currency: 'USD' });
        assert.deepEqual(result.rows.map(row => row.description), [notice, `Train\n${notice}`]);
      }
      const missingDate = ['', ['Train', 'Status', 'Pending', 'itinerary'].join(noticeDelimiter), '-8.00'].join(tableDelimiter);
      const file = parseTransactionCsvForReview([heading, missingDate, purchase('Rail')].join('\n'));
      assert.deepEqual(file.lines, [1, 2, 3]);
      const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
      assert.deepEqual(result.rows.map(({ line, description, amountCents }) => [line, description, amountCents]), [[3, 'Rail', -800]]);
      assert.deepEqual(result.problems.map(({ line }) => line), [2]);
      assert.match(result.problems[0].reason, /date/i);

      for (const notice of [['Posting status:', 'Only-pending.'], ['Status', 'Only_pending:'], ['Pending:', '', '']]) {
        const text = [heading, missingDate, notice.join(noticeDelimiter), purchase('Rail')].join('\n');
        assert.throws(() => parseTransactionCsvForReview(text), /details on line 3.*Keep currency and pending status/, text);
      }
    }
  }
});

test('a receipt-shaped pending declaration in another delimiter blocks the file when it occupies the date column', () => {
  const header = 'Date,Description,Amount';
  const purchase = '2026-12-19,Rail,-8.00';
  for (const delimiter of [';', '\t']) {
    const notice = `Posting status${delimiter}Pending`;
    for (const description of ['December', '2026-12-18']) {
      const text = [header, `${notice},${description},1234`, purchase].join('\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency and pending status/);
    }

    const text = [header, `,${notice},-8.00`, `2026-12-20,${notice},-9.00`, purchase].join('\n');
    const file = parseTransactionCsvForReview(text);
    assert.equal(file.grid[1][1], notice);
    const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
    assert.deepEqual(result.rows.map(({ line, description }) => [line, description]), [[3, notice], [4, 'Rail']]);
    assert.deepEqual(result.problems.map(({ line }) => line), [2]);
    assert.match(result.problems[0].reason, /date/i);
  }
});

test('dates and mapped transaction details keep ordinary purchase memos distinct from file declarations', () => {
  const file = parseTransactionCsvForReview([
    'Date,Reference,Description,Amount,Currency,Posting status,Notes',
    '2026-12-19,1234,Currency,-4.50,USD,Posted,Statement currency: EUR',
    '2026-12-20,1235,Statement currency,-5.60,USD,Posted,Posting status: Pending transactions only',
    '2026-12-21,1236,Posting status,-6.70,USD,Posted,For review',
    '2026-12-22,1237,Status: Pending,-7.80,USD,Posted,For review',
  ].join('\n'));
  const result = buildImportRows(file.grid, detectColumns(file.grid[0]), { lines: file.lines, currency: 'USD' });
  assert.deepEqual(result.rows.map(row => row.description), ['Currency', 'Statement currency', 'Posting status', 'Status: Pending']);
  assert.deepEqual(result.problems, []);
});

test('mapped descriptions and per-row fields survive missing amounts without changing the rest of the file', () => {
  for (const [header, bad, valid] of [
    ['Description,Date,Amount', 'Status: Pending,2026-12-20', 'Rail,2026-12-21,-8.00'],
    ['Description,Date,Amount', 'Currency: EUR,2026-12-20,', 'Rail,2026-12-21,-8.00'],
    ['Description,Status,Date,Amount', 'Status,Pending,2026-12-20,', 'Rail,Posted,2026-12-21,-8.00'],
    ['Description,Date,Pending,Amount', 'Status,2026-12-20,Pending,', 'Rail,2026-12-21,No,-8.00'],
    ['Description,Date,Currency,Amount', 'Currency,2026-12-20,EUR,', 'Rail,2026-12-21,USD,-8.00'],
    ['Date,Description,Currency,Amount', '2026-12-20,Currency,USD,oops', '2026-12-21,Rail,USD,-8.00'],
    ['Description,Date,Debit,Credit', 'Status: Pending,2026-12-20,,', 'Rail,2026-12-21,8.00,'],
  ]) {
    for (const title of ['', ...(header.split(',').length === bad.split(',').length ? ['Account statement\n'] : [])]) {
      const file = parseTransactionCsvForReview(title + [header, bad, valid].join('\n'));
      const result = buildImportRows(file.grid, detectColumns(file.grid[0]),
        { lines: file.lines, currency: 'USD', amountSign: 'positive-inflow' });
      assert.deepEqual(result.rows.map(row => [row.line, row.amountCents]), [[title ? 4 : 3, -800]], bad);
      assert.deepEqual(result.problems.map(problem => problem.line), [title ? 3 : 2], bad);
    }
  }
});

test('scoped pending declarations cannot inherit a dated row’s status or disappear as missing amounts', () => {
  for (const delimiter of [',', ';', '\t']) {
    for (const [header, notice, purchase] of [
      [['Description', 'Date', 'Amount', 'Status'], ['Posting status', '2026-12-20', '', 'Pending'], ['Rail', '2026-12-21', '-8.00', '']],
      [['Status', 'Date', 'Description', 'Amount'], ['Unposted', '2026-12-20', 'Transaction status', ''], ['Posted', '2026-12-21', 'Rail', '-8.00']],
      ...['Account: Pending only', 'ACCOUNT NAME = Unposted transactions only', 'Statement: Unposted transactions only'].map(label => [
        ['Description', 'Date', 'Amount'], [label, '2026-12-20', ''], ['Rail', '2026-12-21', '-8.00'],
      ]),
    ]) {
      const text = [header, notice, purchase].map(row => row.join(delimiter)).join('\r\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 2.*Keep currency and pending status/, text);
      assert.equal(recoverTransactionCsvHeader('Account statement\r\n' + text), null);
    }
    const ordinary = [
      ['Description', 'Date', 'Amount'], ['Status: Pending', '2026-12-20', ''], ['Rail', '2026-12-21', '-8.00'],
    ].map(row => row.join(delimiter)).join('\n');
    const csv = parseTransactionCsvForReview(ordinary);
    const result = buildImportRows(csv.grid, detectColumns(csv.grid[0]), { lines: csv.lines });
    assert.deepEqual(result.rows.map(({ line, description }) => [line, description]), [[3, 'Rail']]);
    assert.deepEqual(result.problems.map(({ line }) => line), [2]);
  }
});

test('dated first records with split notices cannot be manually mapped as a custom header', () => {
  for (const delimiter of [',', ';', '\t']) {
    const header = ['Datum', 'Text', 'Betrag', 'Reference', 'Notiz'];
    const purchase = ['2026-12-22', 'Rail', '-8.00', 'ABC', ''];
    for (const notice of [
      ['2026-12-21', 'Posting status', 'Pending', '1234', 'Notiz'],
      ['1234', 'Transaction status', '2026-12-21', '', 'Unposted'],
    ]) {
      const text = [notice, header, purchase].map(row => row.join(delimiter)).join('\n');
      assert.throws(() => parseTransactionCsvForReview(text), /details on line 1.*Keep currency and pending status/, text);
    }
    const customHeader = ['Posting status', 'Pending', ...header];
    const custom = [customHeader, ['Posted', 'No', ...purchase]].map(row => row.join(delimiter)).join('\n');
    const csv = parseTransactionCsvForReview(custom);
    assert.equal(csv.headerLine, undefined);
    assert.deepEqual(csv.grid[0], customHeader);
  }
});

test('wide records preserve ordinary references and still detect a distant scoped status', () => {
  const references = Array(1024).fill('Posting status');
  const header = ['Date', 'Description', 'Amount', ...references.map(() => 'Reference'), 'Notes'].join(',');
  const purchase = ['2026-12-21', 'Rail', '-8.00', ...references, 'Posted'].join(',');
  const csv = parseTransactionCsvForReview([header, purchase].join('\n'));
  const reviewed = buildImportRows(csv.grid, detectColumns(csv.grid[0]), { lines: csv.lines });
  assert.deepEqual(reviewed.rows.map(({ description, amountCents }) => [description, amountCents]), [['Rail', -800]]);
  const notice = ['2026-12-21', 'Posting status', '', ...references, 'Pending'].join(',');
  assert.throws(() => parseTransactionCsvForReview([header, purchase, notice].join('\n')),
    /details on line 3.*Keep currency and pending status/);
});

test('an omitted amount does not turn a dated memo into a header in a different delimiter', () => {
  for (const delimiter of [';', '\t']) {
    for (const header of [['Date', 'Description', 'Amount'], ['Datum', 'Text', 'Betrag']]) {
      const text = [
        header, ['2026-12-19', 'Tea', '-4.50'],
        ['2026-12-20', 'Date night,Description from receipt,Outstanding amount'],
        ['2026-12-21', 'Status: Pending,Description,Amount'],
        ['2026-12-22', 'Rail', '-10.00'],
      ].map(row => row.join(delimiter)).join('\n');
      const file = parseTransactionCsvForReview(text);
      const result = buildImportRows(file.grid, { date: 0, description: 1, amount: 2 },
        { lines: file.lines, currency: 'USD', amountSign: 'positive-inflow' });
      assert.deepEqual(result.rows.map(row => [row.line, row.amountCents]), [[2, -450], [5, -1000]]);
      assert.deepEqual(result.problems.map(problem => problem.line), [3, 4]);
      assert.ok(result.problems.every(problem => /different number of columns/.test(problem.reason)));
      assert.throws(() => parseTransactionCsvForReview(text + '\nDate,Description,Amount (EUR)'), /statement header on line 6/);
    }
  }
});

test('a dated first purchase with a missing amount keeps the custom currency column and later rows', () => {
  for (const name of ['Currency', 'Currency code', 'Account currency code']) {
    const file = parseTransactionCsvForReview([
      name + ',Datum,Text,Betrag', 'USD,2026-12-19,Tea,', 'USD,2026-12-20,Market,-5.00', 'EUR,2026-12-21,Train,-9.40',
    ].join('\n'));
    assert.equal(file.headerLine, undefined);
    const mapping = { ...detectColumns(file.grid[0]), date: 1, description: 2, amount: 3 };
    assert.equal(mapping.currency, 0);
    const result = buildImportRows(file.grid, mapping, { lines: file.lines, currency: 'USD', amountSign: 'positive-inflow' });
    assert.deepEqual(result.rows.map(row => [row.line, row.amountCents]), [[3, -500]]);
    assert.deepEqual(result.problems.map(problem => problem.line), [2, 4]);
  }
});

test('CSV intake keeps a custom header and the physical lines of quoted multiline entries', () => {
  const file = parseTransactionCsvForReview([
    '',
    'Datum;Bezeichnung;Betrag',
    '2026-12-19;"Train ticket',
    'Date;Description;Amount',
    'Zone 1";-12,80',
    '2026-12-20;Bookstore;-5,40',
  ].join('\r\n'));
  assert.equal(file.headerLine, undefined);
  assert.equal(file.delimiter, ';');
  assert.deepEqual(file.grid[0], ['Datum', 'Bezeichnung', 'Betrag']);
  assert.deepEqual(file.lines, [2, 3, 6]);
  const { rows } = buildImportRows(file.grid, { date: 0, description: 1, amount: 2 }, {
    lines: file.lines, currency: 'EUR', amountSign: 'positive-inflow',
  });
  assert.deepEqual(rows.map(({ line, amountCents }) => [line, amountCents]), [[3, -1280], [6, -540]]);
});

test('synthetic Mint and Rocket Money-style exports retain account scope, refund direction and reviewed dates', () => {
  const mint = parseCsv([
    'Date,Description,Original Description,Amount,Transaction Type,Category,Account Name,Labels,Notes',
    '12/16/2026,Friday market,POS MARKET,29.83,debit,Groceries,House checking,,',
    '12/17/2026,Refunded market,POS MARKET,6.21,credit,Groceries,House checking,,',
    '12/20/2026,Coffee,POS COFFEE,4.00,debit,Dining,Rewards card,,',
  ].join('\n'));
  const cash = buildImportRows(mint, detectColumns(mint[0]), { sourceAccountValue: 'House checking', currency: 'USD', amountSign: 'direction-column' });
  assert.deepEqual(cash.rows.map(({ line, amountCents }) => [line, amountCents]), [[2, -2983], [3, 621]]);
  assert.deepEqual(cash.sourceScope, { selected: 2, otherAccounts: 1, unassigned: 0 });

  const rocket = parseCsv('Date,Name,Amount,Category,Account\n12/05/2026,Fictional Cafe,-4.00,Dining,Sample card');
  const card = buildImportRows(rocket, detectColumns(rocket[0]), {
    sourceAccountValue: 'Sample card', dateOrder: 'mdy', currency: 'USD', amountSign: 'positive-inflow',
  });
  assert.deepEqual(card.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-05', -400]]);
});

test('only one source with all rows assigned can be selected automatically', () => {
  const sources = (text) => {
    const grid = parseCsv(text);
    return csvSourceAccounts(grid, detectColumns(grid[0]));
  };
  const header = 'Date,Description,Amount,Account\n2026-12-19,Coffee,-4.00,Sample card';
  assert.equal(defaultCsvSourceAccount(sources(header)), 'Sample card');
  assert.equal(defaultCsvSourceAccount(sources(header + '\n2026-12-20,Tea,-2.25,')), undefined);
  assert.equal(defaultCsvSourceAccount(sources(header + '\n2026-12-20,Tea,-2.25,Sample cash')), undefined);
  assert.equal(defaultCsvSourceAccount(sources('Date,Description,Amount\n2026-12-19,Coffee,-4.00')), undefined);
});

test('a detailed Rocket Money-shaped export keeps renamed merchants and bank statement evidence', () => {
  const grid = parseCsv([
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note',
    '12/05/2026,12/02/2026,checking,Main checking,9981,Example Bank,Market,Saturday groceries,19.27,POS CORNER MARKET,Groceries,',
    '12/16/2026,12/14/2026,checking,Main checking,9981,Example Bank,Market,,-4.70,POS CORNER MARKET REFUND,Groceries,',
    '12/17/2026,12/16/2026,checking,Main checking,9981,Example Bank,,,31.00,ONLINE CARD PAYMENT,Credit Card Payment,',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const scope = csvSourceAccounts(grid, columns);
  assert.equal(scope.groups.length, 1);
  assert.equal(defaultCsvSourceAccount(scope), scope.groups[0].value);
  const result = buildImportRows(grid, columns, { currency: 'USD', amountSign: 'positive-outflow' });
  assert.equal(result.dateOrder, 'mdy');
  assert.deepEqual(result.rows.map(({ date, amountCents, description, originalDescription, transferCandidate }) =>
    [date, amountCents, description, originalDescription, transferCandidate ?? false]), [
    ['2026-12-05', -1927, 'Saturday groceries', 'POS CORNER MARKET', false],
    ['2026-12-16', 470, 'Market', 'POS CORNER MARKET REFUND', false],
    ['2026-12-17', -3100, 'ONLINE CARD PAYMENT', 'ONLINE CARD PAYMENT', true],
  ]);
  assert.deepEqual(result.problems, []);
});

test('detailed Rocket Money files distinguish the same account number across institutions before preview', () => {
  const grid = parseCsv([
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note,Ignored From',
    '12/16/2026,12/14/2026,checking,Main checking,9981,Harbor Bank,Market,Groceries,19.27,POS CORNER MARKET,Groceries,source-only memo,Budgets',
    '12/17/2026,12/16/2026,checking,Main checking,9981,Maple Bank,Market,,-4.70,POS CORNER MARKET REFUND,Groceries,,',
    '12/18/2026,12/16/2026,checking,Main checking,9981,,Market,,31.00,UNKNOWN ACCOUNT,Groceries,,',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  assert.equal(suggestedCsvAmountSign(grid[0], columns), undefined);
  const scope = csvSourceAccounts(grid, columns);
  assert.equal(scope.unassigned, 1);
  const [harbor, maple] = scope.groups;
  assert.deepEqual([harbor.institution, maple.institution], ['Harbor Bank', 'Maple Bank']);
  assert.deepEqual([harbor.accountNumber, maple.accountNumber], ['9981', '9981']);
  assert.notEqual(harbor.value, maple.value);
  assert.equal(defaultCsvSourceAccount(scope), undefined);
  const options = { currency: 'USD', amountSign: 'positive-outflow', requireSourceAccount: true };
  const purchase = buildImportRows(grid, columns, { ...options, sourceAccountValue: harbor.value });
  assert.deepEqual(purchase.rows, [{ line: 2, date: '2026-12-16', amountCents: -1927,
    description: 'Groceries', originalDescription: 'POS CORNER MARKET' }]);
  assert.deepEqual(purchase.sourceScope, { selected: 1, otherAccounts: 1, unassigned: 1 });
  const refund = buildImportRows(grid, columns, { ...options, sourceAccountValue: maple.value });
  assert.deepEqual(refund.rows.map(({ date, amountCents }) => [date, amountCents]), [['2026-12-17', 470]]);
});

test('a detailed Rocket Money file keeps incomplete rows separate even when only one source has complete details', () => {
  const { grid, lines } = parseCsvFile([
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note',
    '12/16/2026,12/14/2026,checking,Main checking,9981,Harbor Bank,Market,Groceries,19.27,POS MARKET,Groceries,"first\nsecond"',
    '12/17/2026,12/16/2026,checking,Main checking,9981,,Market,,-4.70,MISSING INSTITUTION,Groceries,',
    '12/18/2026,12/17/2026,checking,Other checking,9981,,Market,,-3.24,ALSO MISSING INSTITUTION,Groceries,',
    '12/19/2026,12/18/2026,checking,,9981,Harbor Bank,Market,,-7.45,MISSING NAME,Groceries,',
    '12/20/2026,12/19/2026,checking,Main checking,,Harbor Bank,Market,,-2.08,MISSING NUMBER,Groceries,',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const options = { currency: 'USD', amountSign: 'positive-outflow', lines };
  const scope = csvSourceAccounts(grid, columns);
  assert.deepEqual(scope.groups.map(({ institution, count }) => [institution, count]), [['Harbor Bank', 1]]);
  assert.equal(scope.unassigned, 4);
  assert.equal(scope.missingAccountDetails, 4);
  assert.equal(defaultCsvSourceAccount(scope), undefined);
  const unselected = buildImportRows(grid, columns, options);
  assert.deepEqual(unselected.rows, []);
  assert.match(unselected.fileProblem, /Choose the source account/);
  assert.deepEqual(unselected.unassignedProblems.map(({ line }) => line), [4, 5, 6, 7]);

  const selected = buildImportRows(grid, columns, { ...options, sourceAccountValue: scope.groups[0].value });
  assert.deepEqual(selected.rows.map(({ line }) => line), [2]);
  assert.deepEqual(selected.sourceScope, { selected: 1, otherAccounts: 0, unassigned: 4 });
  assert.deepEqual(selected.unassignedProblems, unselected.unassignedProblems);

  const alternateColumns = { ...columns, sourceAccount: grid[0].indexOf('Account Name') };
  const alternate = buildImportRows(grid, alternateColumns, { ...options, sourceAccountValue: 'Main checking' });
  assert.deepEqual(alternate.rows.map(({ line }) => line), [2]);
  assert.deepEqual(alternate.sourceScope, selected.sourceScope);

  const incomplete = [grid[0], ...grid.slice(2)];
  assert.deepEqual(csvSourceAccounts(incomplete, columns).groups, []);
  const blocked = buildImportRows(incomplete, columns, { ...options, lines: [lines[0], ...lines.slice(2)] });
  assert.deepEqual(blocked.rows, []);
  assert.match(blocked.fileProblem, /No rows in this Rocket Money file can be assigned/);
  assert.deepEqual(blocked.unassignedProblems, selected.unassignedProblems);
});

test('verified Rocket Money rows keep normal validation and never use ambiguous source evidence', () => {
  const header = 'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Amount,Description,Currency,Status,Split Of,Hidden,Category';
  const complete = '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,19.27,MARKET,USD,Posted,,,Groceries';
  const eligible = '12/17/2026,12/15/2026,checking,Checking,9981,,Refund,-4.70,REFUND,USD,Posted,,,';
  const grid = parseCsv([
    header, complete, eligible,
    eligible.replace(',USD,', ',CAD,'),
    eligible.replace(',Posted,', ',Pending,'),
    eligible.replace(',Posted,,,', ',Posted,parent,,'),
    eligible.replace(',Posted,,,', ',Posted,,true,'),
    eligible + 'Transfer',
    eligible.replace('checking,Checking,', 'credit,Checking,'),
    eligible.replace('checking,Checking,', 'checking,Other,'),
    eligible.replace('Checking,9981,', ',9981,'),
    complete.replace('Harbor Bank', 'Maple Bank').replace('9981', '9920'),
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const { groups } = csvSourceAccounts(grid, columns);
  const options = { currency: 'USD', amountSign: 'positive-outflow', requireSourceAccount: true };
  const scoped = { ...options, sourceAccountValue: groups[0].value };
  const review = buildImportRows(grid, columns, { ...scoped, confirmedRocketLines: new Set() });
  assert.deepEqual(review.rows.map(({ line }) => line), [2]);
  assert.deepEqual(review.recoverableUnassignedRows, [{ line: 3, date: '2026-12-17', amountCents: 470,
    description: 'Refund', originalDescription: 'REFUND' }]);
  const confirmed = buildImportRows(grid, columns, { ...scoped, confirmedRocketLines: new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) });
  assert.deepEqual(confirmed.rows.map(({ line }) => line), [2, 3]);
  assert.deepEqual(confirmed.sourceScope, { selected: 2, unassigned: 8, otherAccounts: 1 });
  assert.deepEqual(confirmed.unassignedProblems.map(({ line }) => line), [4, 5, 6, 7, 8, 9, 10, 11]);
  const sameEnding = [...grid, complete.split(',').map((cell) => cell === 'Harbor Bank' ? 'Maple Bank' : cell)];
  const ambiguous = buildImportRows(sameEnding, columns, { ...scoped, confirmedRocketLines: new Set([3]) });
  assert.equal(ambiguous.recoverableUnassignedRows, undefined);
  assert.deepEqual(ambiguous.rows.map(({ line }) => line), [2]);
  const noCompleteSource = [grid[0], grid[2]];
  assert.deepEqual(buildImportRows(noCompleteSource, columns, { ...scoped, confirmedRocketLines: new Set([2]) }).rows, []);
});

test('conflicting Rocket account types cannot authorize a missing field or merge two sources', () => {
  const header = 'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Amount,Description';
  const complete = '12/16/2026,12/14/2026,checking,Daily,9981,Harbor Bank,Market,19.27,POS MARKET';
  const other = complete.replace('checking', 'savings').replace('19.27', '12.01');
  for (const type of ['checking', 'savings', '']) {
    const missing = `12/17/2026,12/15/2026,${type},Daily,9981,,Refund,-4.70,POS REFUND`;
    const grid = parseCsv([header, complete, other, missing, complete.replace('9981', '7711')].join('\n'));
    const mapping = detectColumns(grid[0]);
    const scope = csvSourceAccounts(grid, mapping);
    assert.equal(scope.groups[0].ambiguous, true);
    assert.equal(scope.rocketReviewSource(grid[3]), undefined);
    const options = { currency: 'USD', amountSign: 'positive-outflow', confirmedRocketLines: new Set([4]) };
    const blocked = buildImportRows(grid, mapping, { ...options, sourceAccountValue: scope.groups[0].value });
    assert.match(blocked.fileProblem, /account types/);
    assert.deepEqual(blocked.rows, []);
    assert.equal(blocked.recoverableUnassignedRows, undefined);
    const valid = buildImportRows(grid, mapping, { ...options, sourceAccountValue: scope.groups[1].value });
    assert.deepEqual(valid.rows.map(({ line }) => line), [5]);
    assert.equal(valid.recoverableUnassignedRows, undefined);
  }
});

test('detailed Rocket Money account aliases split reused numbers and exclude missing details', () => {
  for (const institution of ['Institution', 'Bank Name']) {
    const grid = parseCsv([
      `Date,Original Date,Account Type,Bank Account,Account Number,${institution},Name,Custom Name,Amount,Description`,
      '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,Groceries,19.27,POS MARKET',
      '12/17/2026,12/15/2026,checking,Checking,9981,Maple Bank,Market,,-4.70,POS REFUND',
      '12/18/2026,12/16/2026,checking,Checking,9981,,Market,,31.00,MISSING BANK',
      '12/19/2026,12/17/2026,checking,,9981,Harbor Bank,Market,,31.00,MISSING NAME',
    ].join('\n'));
    const columns = detectColumns(grid[0]);
    const scope = csvSourceAccounts(grid, columns);
    assert.equal(scope.missingAccountDetails, 2);
    assert.deepEqual(scope.groups.map(({ label, institution, count }) => [label, institution, count]), [
      ['Checking', 'Harbor Bank', 1], ['Checking', 'Maple Bank', 1],
    ]);
    assert.equal(defaultCsvSourceAccount(scope), undefined);
    const result = buildImportRows(grid, columns, { sourceAccountValue: scope.groups[0].value, amountSign: 'positive-outflow' });
    assert.deepEqual(result.rows, [{ line: 2, date: '2026-12-16', amountCents: -1927, description: 'Groceries', originalDescription: 'POS MARKET' }]);
    assert.deepEqual(result.unassignedProblems.map(({ line }) => line), [4, 5]);
  }
});

test('detailed Rocket Money identity aliases cannot override a conflicting header or a protected Account ID', () => {
  const grid = parseCsv([
    'Date,Original Date,Account Type,Bank Account,Account Number,Bank Name,Name,Amount,Description',
    '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,19.27,POS MARKET',
    '12/17/2026,12/15/2026,checking,Checking,9981,,Market,-4.70,POS REFUND',
  ].join('\n'));
  for (const [heading, value, field] of [
    ['Financial Account', 'Other checking', 'account name'],
    ['Institution Name', 'Maple Bank', 'institution'],
    ['Bank Name', 'Maple Bank', 'institution'],
    ['Account Mask', '1234', 'account number'],
    ['Account_Type', 'savings', 'account type'],
  ]) {
    const conflicting = grid.map((row, index) => [...row, index ? value : heading]);
    const columns = detectColumns(conflicting[0]);
    assert.deepEqual(csvSourceAccounts(conflicting, columns).groups, []);
    const result = buildImportRows(conflicting, columns, { amountSign: 'positive-outflow' });
    assert.deepEqual(result.rows, []);
    assert.match(result.fileProblem, new RegExp(`multiple ${field} columns`));
  }

  const identified = grid.map((row, index) => [...row, index ? 'account-1' : 'Account ID', index ? 'Secondary Bank' : 'Institution Name']);
  const columns = { ...detectColumns(identified[0]), sourceAccount: 3 };
  const scope = csvSourceAccounts(identified, columns);
  assert.equal(defaultCsvSourceAccount(scope), 'account-1');
  assert.equal(scope.missingAccountDetails, 0);
  assert.deepEqual(buildImportRows(identified, columns, { amountSign: 'positive-outflow' }).rows.map(({ line }) => line), [2, 3]);
});

test('sign suggestions require a recognizable provider heading and an intact nominated amount mapping', () => {
  const monarch = ['Date', 'Merchant', 'Category', 'Account', 'Original Statement', 'Notes', 'Amount', 'Tags'];
  const columns = detectColumns(monarch);
  assert.deepEqual(suggestedCsvAmountSign(monarch, columns), { source: 'Monarch Money', sign: 'positive-inflow' });
  assert.equal(suggestedCsvAmountSign(monarch, { ...columns, amount: 5 }), undefined);
  const mint = ['Date', 'Description', 'Original Description', 'Amount', 'Transaction Type', 'Category', 'Account Name', 'Labels', 'Notes'];
  assert.deepEqual(suggestedCsvAmountSign(mint, detectColumns(mint)), { source: 'Mint', sign: 'direction-column' });
  assert.equal(suggestedCsvAmountSign(mint, { ...detectColumns(mint), direction: undefined }), undefined);
  const generic = ['Date', 'Name', 'Amount', 'Category', 'Account'];
  assert.equal(suggestedCsvAmountSign(generic, detectColumns(generic)), undefined);
});

test('a Monarch-shaped export can fall back to the original statement and flags transfer categories for review', () => {
  const grid = parseCsv([
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-08,,Groceries,Checking,EXAMPLE MARKET,,-18.04,',
    '2026-12-09,Move to savings,Transfer,Checking,ONLINE SAVINGS,,-100.00,',
    '2026-12-09,Move to savings,Transfer,Savings,ONLINE SAVINGS,,100.00,',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]), { sourceAccountValue: 'Checking', currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(result.rows.map(({ line, amountCents, description, transferCandidate }) =>
    [line, amountCents, description, transferCandidate ?? false]), [
    [2, -1804, 'EXAMPLE MARKET', false],
    [3, -10000, 'Move to savings', true],
  ]);
  assert.deepEqual(result.sourceScope, { selected: 2, otherAccounts: 1, unassigned: 0 });
});

test('source field review records only populated field markers for readable rows in the selected account', () => {
  const grid = parseCsv([
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags,Ignored From,Pending,Split of,Currency',
    '2026-12-16,Market,Groceries,Checking,BANK MARKET,private memo,-20.00,Private tag,Budgets,no,,USD',
    '2026-12-17,Market,,Checking,BANK MARKET,,4.70,,None,no,,USD',
    '2026-12-18,Market,Groceries,Savings,BANK MARKET,other memo,-20.00,Other tag,Budgets,no,,USD',
    '2026-12-19,Market,Groceries,Checking,BANK MARKET,,20.00,Pending tag,Budgets,yes,,USD',
    '2026-12-20,Market,Groceries,Checking,BANK MARKET,,20.00,Split tag,Budgets,no,parent,USD',
    '2026-12-21,Market,Groceries,Checking,BANK MARKET,,20.00,Foreign tag,Budgets,no,,CAD',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]), { sourceAccountValue: 'Checking', currency: 'USD' });
  assert.deepEqual(result.sourceReview, {
    fieldsByLine: new Map([[2, new Set(['category', 'note', 'tag', 'reportExclusion'])]]), skippedAllocations: 1,
    categoryByLine: new Map([[2, 'Groceries']]),
  });
  assert.deepEqual(result.rows.map(({ line }) => line), [2, 3]);
  assert.doesNotMatch(JSON.stringify(result.rows), /private memo|Private tag|Groceries|Budgets/);

  const generic = parseCsv('Date,Memo,Amount\n2026-12-16,Kept as the description,-20.00');
  const preservedMemo = buildImportRows(generic, detectColumns(generic[0]));
  assert.equal(preservedMemo.rows[0].description, 'Kept as the description');
  assert.equal(preservedMemo.sourceReview, undefined);
});

test('a single unmapped Category or Transaction Category column supplies review labels', () => {
  for (const heading of ['Category', ' Transaction_Category ']) {
    const grid = [['Date', 'Description', 'Amount', heading], ['2026-12-16', 'Market', '-20.00', '  Food  & drink ']];
    const result = buildImportRows(grid, detectColumns(grid[0]));
    assert.deepEqual(result.sourceReview.categoryByLine, new Map([[2, 'Food  & drink']]));
    assert.deepEqual(result.rows, [{ line: 2, date: '2026-12-16', description: 'Market', amountCents: -2000 }]);
  }
  for (const headings of [['Category', 'Category'], ['Category', 'Transaction Category'], ['Category name', 'Labels']]) {
    const grid = [['Date', 'Description', 'Amount', ...headings], ['2026-12-16', 'Market', '-20.00', 'Food', 'Food']];
    const result = buildImportRows(grid, detectColumns(grid[0]));
    assert.equal(result.rows.length, 1);
    assert.equal(result.sourceReview?.categoryByLine, undefined);
  }
  for (const [role, value] of [['description', 'Food'], ['amount', '-20.00'], ['sourceAccount', 'Checking'], ['currency', 'USD']]) {
    const grid = [['Date', 'Description', 'Amount', 'Category'], ['2026-12-16', 'Market', '-20.00', value]];
    const result = buildImportRows(grid, { ...detectColumns(grid[0]), [role]: 3 });
    assert.equal(result.rows.length, 1);
    assert.equal(result.sourceReview?.categoryByLine, undefined);
  }
});

test('review labels exclude invalid rows, transfers, formulas, and both parts of a split', () => {
  const grid = parseCsv([
    'Date,Description,Category,Amount,Ledger amount,Account ID,Hidden,Split of,ID,Linked transfer',
    '2026-12-16,Market,Groceries,-4.20,-4.20,checking,no,,charge,no',
    '2026-12-16,Parent,Groceries,-20,-20,checking,no,,parent,no',
    '2026-12-16,Part,Groceries,-2.00,,checking,no,parent,part,no',
    '2026-12-16,Savings,Groceries,-20,-20,checking,no,,transfer,yes',
    '2026-12-16,Card, Credit   Card Payment ,-20,-20,checking,no,,card,no',
    '2026-12-46,Market,Groceries,-20,-20,checking,no,,broken,no',
    '2026-12-16,Market,=UPPER(Groceries),-4.20,-4.20,checking,no,,formula,no',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]));
  assert.deepEqual(result.sourceReview.categoryByLine, new Map([[2, 'Groceries']]));
  assert.equal(result.sourceReview.skippedAllocations, 1);
  assert.deepEqual(result.rows.filter(({ transferCandidate }) => transferCandidate).map(({ line }) => line), [5, 6]);
  assert.deepEqual(result.problems.map(({ line }) => line), [4, 7]);
});

test('category suggestions match only approved rows against unique current household categories', () => {
  const expense = { id: 'expense', household_id: 'home', type: 'expense' };
  const income = { id: 'income', household_id: 'home', type: 'income' };
  const transfer = { id: 'transfer', household_id: 'home', type: 'transfer' };
  const foreignGroup = { id: 'foreign', household_id: 'foreign', type: 'expense' };
  const category = (id, name, group, extra = {}) => ({
    id, name, household_id: 'home', group_id: group.id, system_key: null, ...extra,
  });
  const groceries = category('groceries', 'Food & Drink', expense);
  const wages = category('wages', 'Wages', income);
  const categories = [
    groceries, wages, category('duplicate-food-abroad', 'Food & Drink', expense, { household_id: 'foreign' }),
    category('duplicate-1', 'Duplicate', expense), category('duplicate-2', 'duplicate', income),
    category('uncategorized', 'Uncategorized', expense, { system_key: 'uncategorized' }),
    category('move', 'Move', transfer), category('foreign', 'Foreign', foreignGroup),
    category('formula', '=Wages', income), category('spelling', 'Food & Drinks', expense),
  ];
  const categoryByLine = new Map([
    [2, ' food   & drink '], [3, 'FOOD & DRINK'], [4, 'Wages'], [5, 'Duplicate'],
    [6, 'Uncategorized'], [7, 'Move'], [8, 'Foreign'], [9, 'Wage'], [10, '=Wages'],
    [11, 'Wages'], [12, 'Food & Drinks'],
  ]);
  const row = (line) => ({ line, date: '2026-12-16', description: 'Transaction', amountCents: line === 3 ? 100 : -100 });
  const approvedRows = [...Array.from({ length: 9 }, (_, index) => row(index + 2)), { ...row(11), transferCandidate: true }];
  assert.deepEqual(csvCategorySuggestions({
    approvedRows, categoryByLine, householdId: 'home', categories, groups: [expense, income, transfer, foreignGroup],
  }), [
    { source: 'food   & drink', lines: [2, 3], category: groceries, group: expense },
    { source: 'Wages', lines: [4], category: wages, group: income },
  ]);
});

test('category suggestions retain physical line numbers after duplicate review', () => {
  const { grid, lines } = parseTransactionCsvFile(
    'Date,Description,Amount,Category\n2026-12-16,"Market\nreceipt",-20.00,Food\n2026-12-17,Grocery,-13.99,Food\n',
  );
  const parsed = buildImportRows(grid, detectColumns(grid[0]), { lines });
  assert.deepEqual(parsed.sourceReview.categoryByLine, new Map([[2, 'Food'], [4, 'Food']]));
  const plan = planImport(parsed.rows, [{ date: '2026-12-16', amountCents: -2000 }]);
  const group = { id: 'expense', type: 'expense', household_id: 'home' };
  const category = { id: 'food', name: 'Food', group_id: group.id, system_key: null, household_id: 'home' };
  assert.deepEqual(csvCategorySuggestions({
    approvedRows: plan.toImport, categoryByLine: parsed.sourceReview.categoryByLine,
    householdId: 'home', categories: [category], groups: [group],
  }), [{ source: 'Food', lines: [4], category, group }]);
});

test('matching names and last four digits at different institutions never collapse into one inferred account', () => {
  const grid = parseCsv([
    'Date,Account Name,Account Number,Institution Name,Name,Description,Amount',
    '12/01/2026,Checking,1234,Harbor Bank,Coffee,POS COFFEE,-7.15',
    '12/02/2026,Checking,1234,Maple Bank,Tea,POS TEA,-3.10',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const scope = csvSourceAccounts(grid, columns);
  assert.equal(scope.groups[0].ambiguous, true);
  assert.equal(defaultCsvSourceAccount(scope), undefined);
  assert.deepEqual(buildImportRows(grid, columns, { sourceAccountValue: '1234' }).rows, []);
  const separated = { ...columns, sourceAccount: 3 };
  assert.deepEqual(buildImportRows(grid, separated, { sourceAccountValue: 'Maple Bank', dateOrder: 'mdy' }).rows.map(({ line }) => line), [3]);

  const differentName = grid.map((row) => [...row]);
  differentName[2][1] = 'Savings';
  differentName[2][3] = 'Harbor Bank';
  assert.equal(csvSourceAccounts(differentName, separated).groups[0].ambiguous, true, 'institution alone cannot identify two accounts');
});

test('explicit posting status keeps pending, void, and unknown rows out of both import and format inference', () => {
  const grid = parseCsv([
    'Date,Name,Amount,Account,Transaction Status',
    '03/04/2026,Eligible purchase,-5.35,Checking,Cleared',
    '16/04/2026,Authorization,"18,90",Checking,Pending',
    '17/04/2026,Voided authorization,"10,00",Checking,Voided',
    '18/04/2026,Unrecognized export state,"10,00",Checking,Partially imported',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const result = buildImportRows(grid, columns);
  assert.equal(result.dateOrderAssumed, true);
  assert.equal(result.amountFormatAssumed, false);
  assert.deepEqual(result.rows.map(({ line }) => line), [2]);
  assert.match(result.problems[0].reason, /Pending transaction skipped/);
  assert.match(result.problems[1].reason, /Voided.*skipped/i);
  assert.match(result.problems[2].reason, /Unrecognized transaction status.*Partially imported/);

  const flags = parseCsv('Date,Name,Amount,Pending,Posting Status\n'
    + '2026-04-03,Settled payment,-5.35,Posted,Settled\n'
    + '2026-04-04,Unresolved status,-10.00,Pending,Cleared');
  const flagResult = buildImportRows(flags, detectColumns(flags[0]));
  assert.deepEqual(flagResult.rows.map(({ line }) => line), [2]);
  assert.match(flagResult.problems[0].reason, /Pending transaction skipped/);
});

test('a currency symbol before a leading sign preserves direction without accepting extra symbols or signs', () => {
  assert.equal(parseCsvAmount('$-19.27'), -1927);
  assert.equal(parseCsvAmount('€+4,70', 'decimal-comma'), 470);
  assert.equal(parseCsvAmount('$19.27$'), null);
  assert.equal(parseCsvAmount('$-19.27-'), null);
});

test('a generic status or Is Pending column cannot be dropped when changing mappings', () => {
  const grid = parseCsv('Date,Name,Amount,Status,Is_Pending\n'
    + '2026-02-04,A,-12,Pending,false\n2026-02-04,B,-18,Posted,true\n2026-02-04,C,-10,Settled,false');
  const manual = { date: 0, description: 1, amount: 2 };
  const result = buildImportRows(grid, manual);
  assert.deepEqual(result.rows.map(({ description }) => description), ['C']);
  assert.equal(result.problems.length, 2);
  for (const column of ['Transaction Status', 'Posting Status', 'Pending']) {
    const ambiguous = grid.map((row, index) => [...row, index === 0 ? column : 'Pending']);
    const check = buildImportRows(ambiguous, manual);
    assert.equal(check.rows.length, 0);
    assert.match(check.fileProblem, /multiple (status|pending) columns/);
  }
});

test('a foreign-currency row cannot settle the date or decimal format for the destination account', () => {
  const { grid, lines } = parseTransactionCsvFile([
    'Date;Description;Account;Amount;Currency',
    '03/04/2026;Purchase at home;Travel card;-54.05;USD',
    '21/04/2026;Foreign debit;Travel card;-19,80;EUR',
  ].join('\r\n'));
  const columns = detectColumns(grid[0]);
  const options = { sourceAccountValue: 'Travel card', amountSign: 'positive-inflow', lines };
  const usd = buildImportRows(grid, columns, { ...options, currency: 'USD' });
  assert.equal(usd.dateOrderAssumed, true);
  assert.equal(usd.amountFormatAssumed, false);
  assert.equal(usd.amountFormat, 'decimal-point');
  assert.deepEqual(usd.problems, [{ line: 3, reason: 'Currency EUR does not match the destination account (USD)' }]);
  const confirmed = buildImportRows(grid, columns, { ...options, currency: 'USD', dateOrder: 'mdy' });
  assert.deepEqual(confirmed.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [[2, '2026-03-04', -5405]]);
  const eur = buildImportRows(grid, columns, { ...options, currency: 'EUR' });
  assert.equal(eur.dateOrderAssumed, false);
  assert.equal(eur.amountFormat, 'decimal-comma');
  assert.deepEqual(eur.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [[3, '2026-04-21', -1980]]);
});

test('subtotals, zero amounts, missing descriptions and invalid dates cannot establish a statement format', () => {
  const grid = parseCsv([
    'Date,Description,Amount',
    '03/04/2026,Purchase,-54.05',
    '21/04/2026,Statement subtotal,N/A',
    '22/04/2026,Verification entry,0.00',
    '23/04/2026,,-9.05',
    '31/02/2026,Invalid calendar date,"8,25"',
  ].join('\n'));
  const result = buildImportRows(grid, detectColumns(grid[0]), { amountSign: 'positive-inflow', currency: 'USD' });
  assert.equal(result.dateOrderAssumed, true);
  assert.equal(result.amountFormatAssumed, false);
  assert.equal(result.amountFormat, 'decimal-point');
  assert.deepEqual(result.rows.map(({ line, amountCents }) => [line, amountCents]), [[2, -5405]]);
  assert.deepEqual(result.problems.map(({ line }) => line), [3, 4, 5, 6]);
});

test('the importer blocks multiple explicit currency columns instead of relabeling a conflicting amount', () => {
  const grid = parseCsv('Date,Description,Amount,Currency,Currency Code\n2026-04-03,Foreign debit,-54.00,USD,EUR');
  const manual = { date: 0, description: 1, amount: 2 };
  for (const columns of [detectColumns(grid[0]), manual]) {
    assert.match(importColumnProblem(columns, grid[0]), /multiple currency columns/);
    const result = buildImportRows(grid, columns, { currency: 'USD' });
    assert.deepEqual(result.rows, []);
    assert.match(result.fileProblem, /multiple currency columns/);
  }
});

test('bank statements default to the posted date when both transaction and post dates are present', () => {
  const grid = parseCsv([
    'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
    '12/19/2026,12/21/2026,NEIGHBORHOOD MARKET,Groceries,Sale,-38.19,',
    '12/20/2026,12/22/2026,NEIGHBORHOOD MARKET,Groceries,Return,7.45,',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const imported = buildImportRows(grid, columns, { currency: 'USD', amountSign: 'positive-inflow' });
  assert.deepEqual(imported.rows.map(({ date, amountCents }) => [date, amountCents]), [
    ['2026-12-21', -3819], ['2026-12-22', 745],
  ]);
  const withReviewedDateColumn = buildImportRows(grid, { ...columns, date: 0 }, { currency: 'USD', amountSign: 'positive-inflow' });
  assert.equal(withReviewedDateColumn.rows[0].date, '2026-12-19');
});

test('statement posting timestamps preserve the calendar date and keep pending rows out of totals', () => {
  const file = [
    'Statement period: 2026-07-01 to 2026-08-31',
    'Transaction Date,Posted Date,Description,Amount,Currency,Status',
    '2026-07-30,2026-07-31T23:45:00-07:00,Fixture kiosk,-12.30,USD,Posted',
    '2026-07-31,2026-08-01 00:15:00.12+02:00,Fixture refund,6.00,USD,Posted',
    '2026-08-01T10:11:12Z,,Fixture authorization,-500.00,USD,Pending',
  ].join('\n');
  const { grid, lines, headerLine } = parseTransactionCsvForReview(file);
  assert.equal(headerLine, 2);
  const result = buildImportRows(grid, detectColumns(grid[0]), { lines, currency: 'USD', amountSign: 'positive-inflow' });
  assert.equal(result.dateOrder, 'iso');
  assert.equal(result.dateOrderAssumed, false);
  assert.deepEqual(result.rows.map(({ line, date, amountCents }) => [line, date, amountCents]), [
    [3, '2026-07-31', -1230], [4, '2026-08-01', 600],
  ]);
  assert.deepEqual(sumImportAmounts(result.rows), { inflow: 600n, outflow: 1230n, net: -630n });
  assert.deepEqual(result.problems.map(({ line }) => line), [5]);
  assert.match(result.problems[0].reason, /Pending transaction/);

  for (const timestamp of ['2026-02-30T13:00:00Z', '2026-07-31T24:00:00Z', '2026-07-31T13:00:00+14:01',
    '2026-07-31T13:00:00Z trailing text', '07/31/2026 13:00:00']) {
    assert.equal(parseCsvDate(timestamp, 'mdy'), null, timestamp);
  }
});

test('card numbers printed in bank exports separate cards before any rows can import', () => {
  const capitalOne = parseCsv([
    'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit',
    '12/18/2026,12/19/2026,7780,Market,Groceries,38.19,',
    '12/19/2026,12/20/2026,3241,Market refund,Groceries,,7.45',
  ].join('\n'));
  const amex = parseCsv([
    'Date,Description,Card Member,Account #,Amount',
    '12/19/2026,Market,One,7780,38.19',
    '12/20/2026,Market refund,Two,3241,-7.45',
  ].join('\n'));
  for (const grid of [capitalOne, amex]) {
    const columns = detectColumns(grid[0]);
    const scope = csvSourceAccounts(grid, columns);
    assert.equal(defaultCsvSourceAccount(scope), undefined);
    assert.deepEqual(scope.groups.map(({ label, count }) => [label, count]), [['7780', 1], ['3241', 1]]);
    const options = { amountSign: 'positive-outflow', currency: 'USD' };
    assert.match(buildImportRows(grid, columns, options).fileProblem, /more than one account/);
    for (const [sourceAccountValue, date, cents] of [['7780', '2026-12-19', -3819], ['3241', '2026-12-20', 745]]) {
      const parsed = buildImportRows(grid, columns, { ...options, sourceAccountValue });
      assert.deepEqual(parsed.rows.map(({ date, amountCents }) => [date, amountCents]), [[date, cents]]);
      assert.equal(parsed.sourceScope.otherAccounts, 1);
    }
  }
});

test('CSV account labels mask repeated identifiers while preserving normalized last four and natural names', () => {
  const grid = parseCsv([
    'Date,Description,Account Name,Institution,Credit Card Number,Amount',
    '2026-12-19,Market,My 360 Card 1234\u202f5678\u00a09981,Example Bank 123456789981,1234-5678-9981,-38.19',
    '2026-12-20,Refund,My 360 Card 6481 01,Example Bank,648-101,7.45',
    '2026-12-21,Purchase,Primary checking,Example Bank,2200 3300 9981,-18.15',
  ].join('\n'));
  const { groups } = csvSourceAccounts(grid, { ...detectColumns(grid[0]), sourceAccount: 4 });
  assert.deepEqual(groups.map(({ value }) => value), ['1234-5678-9981', '648-101', '2200 3300 9981']);
  assert.deepEqual(groups.map(csvSourceAccountLabel), [
    'My 360 Card •••• 9981 · Example Bank •••• 9981',
    'My 360 Card •••• 8101 · Example Bank',
    'Primary checking · •••• 9981 · Example Bank',
  ]);
  assert.equal(maskCsvAccountText('Paid 2026-12-21 at Corner 360 from 1122\t33\u200b4455'), 'Paid 2026-12-21 at Corner 360 from •••• 4455');
  assert.equal(maskCsvAccountText('Account 12-34-56-78'), 'Account •••• 5678');
  assert.equal(maskCsvAccountText('Card 1234.5678.9012.3456'), 'Card •••• 3456');
  assert.equal(maskCsvAccountText('Account 64/81/01', '648-101'), 'Account •••• 8101');
  assert.equal(maskCsvAccountText('Paid 123456.78 for a 12/21/2026 reservation'), 'Paid 123456.78 for a 12/21/2026 reservation');
});

test('card metadata leaves blank-card transactions in the ledger and holds conflicting card identities', () => {
  const header = ['Date', 'Description', 'Account Name', 'Debit Card Number', 'Amount'];
  const ledger = [header,
    ['2026-12-16', 'Grocery', 'Checking', '1111222233334444', '-20.00'],
    ['2026-12-17', 'Payroll', 'Checking', '', '200.00']];
  const columns = detectColumns(header);
  assert.equal(columns.sourceAccount, 2);
  const scope = csvSourceAccounts(ledger, columns);
  assert.equal(scope.unassigned, 0);
  assert.equal(defaultCsvSourceAccount(scope), 'Checking');
  assert.deepEqual(buildImportRows(ledger, columns).rows.map(({ amountCents }) => amountCents), [-2000, 20000]);

  const conflicting = [...ledger, ['2026-12-18', 'Coffee', 'Checking', '5555666677778888', '-4.00']];
  assert.equal(defaultCsvSourceAccount(csvSourceAccounts(conflicting, columns)), undefined);
  assert.match(buildImportRows(conflicting, columns, { sourceAccountValue: 'Checking' }).fileProblem, /multiple account names/);

  const identified = conflicting.map((row, index) => [...row, index ? 'ledger1' : 'Account ID']);
  const identifiedColumns = detectColumns(identified[0]);
  assert.equal(defaultCsvSourceAccount(csvSourceAccounts(identified, identifiedColumns)), 'ledger1');
  assert.deepEqual(buildImportRows(identified, identifiedColumns).rows.map(({ amountCents }) => amountCents), [-2000, 20000, -400]);
});

test('a second recognized account-name column prevents combining distinct source accounts', () => {
  const grid = parseCsv([
    'Date,Description,Amount,Account Name,Account,Institution',
    '2026-12-19,Groceries,-38.19,Checking,Main checking,Harbor Bank',
    '2026-12-20,Refund,7.45,Checking,Bills checking,Harbor Bank',
  ].join('\n'));
  const columns = detectColumns(grid[0]);
  const grouped = csvSourceAccounts(grid, columns);
  assert.equal(grouped.groups[0].ambiguous, true);
  assert.equal(defaultCsvSourceAccount(grouped), undefined);
  const rejected = buildImportRows(grid, columns, { sourceAccountValue: 'Checking', currency: 'USD' });
  assert.match(rejected.fileProblem, /multiple account names/);
  assert.deepEqual(rejected.rows, []);

  const reviewedColumns = { ...columns, sourceAccount: 4 };
  const separated = csvSourceAccounts(grid, reviewedColumns);
  assert.deepEqual(separated.groups.map(({ label, ambiguous }) => [label, ambiguous]), [
    ['Main checking', undefined], ['Bills checking', undefined],
  ]);
  const oneAccount = buildImportRows(grid, reviewedColumns, { sourceAccountValue: 'Bills checking', currency: 'USD' });
  assert.deepEqual(oneAccount.rows.map(({ amountCents }) => amountCents), [745]);
  assert.equal(oneAccount.sourceScope.otherAccounts, 1);
});
