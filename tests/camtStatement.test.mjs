import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { buildImportRows, detectColumns } from '../packages/core/src/domain/csvImport.ts';

const parserModule = new URL('../packages/core/src/domain/camtStatement.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  const withExtension = context.parentURL === parserModule && specifier === './manualAccounts'
    ? specifier + '.ts'
    : specifier;
  return nextResolve(withExtension, context);
} });
const { parseCamtStatement } = await import(parserModule);
hook.deregister();

const namespace = 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08';
const account = '<Acct><Id><IBAN>ZZ12345678901234567890</IBAN></Id><Tp><Cd>CACC</Cd></Tp><Ccy>EUR</Ccy><Nm>Fixture Account Owner</Nm><Svcr><FinInstnId><ClrSysMmbId><MmbId>11001234</MmbId></ClrSysMmbId></FinInstnId></Svcr></Acct>';
const debit = '<Ntry><NtryRef>fixture-debit-ref</NtryRef><Amt Ccy="EUR">12.75000</Amt><CdtDbtInd>DBIT</CdtDbtInd><RvslInd>false</RvslInd><Sts><Cd>BOOK</Cd></Sts>' +
  '<BookgDt><DtTm>2026-02-28T23:30:00-08:00</DtTm></BookgDt><ValDt><Dt>2026-03-01</Dt></ValDt>' +
  '<NtryDtls><TxDtls><Refs><AcctSvcrRef>fixture-servicer-ref</AcctSvcrRef><EndToEndId>private-trace</EndToEndId></Refs>' +
  '<AmtDtls><TxAmt><Amt Ccy="EUR">12.75</Amt></TxAmt></AmtDtls>' +
  '<RltdPties><Dbtr><Pty><Nm>Fixture Account Owner</Nm></Pty></Dbtr><Cdtr><Pty><Nm>Garden &amp; Tea</Nm><PstlAdr><AdrLine>Private Avenue</AdrLine></PstlAdr></Pty></Cdtr>' +
  '<CdtrAcct><Id><Othr><Id>recipient-account</Id></Othr></Id></CdtrAcct></RltdPties>' +
  '<RmtInf><Ustrd>Private Avenue ZZ12345678901234567890 recipient-account</Ustrd></RmtInf><AddtlTxInf>Tea shop</AddtlTxInf></TxDtls></NtryDtls>' +
  '<AddtlNtryInf>Garden &amp; Tea PRIVATE TRACE</AddtlNtryInf></Ntry>';
const credit = '<Ntry><AcctSvcrRef>fixture-credit-ref</AcctSvcrRef><Amt Ccy="EUR">4.5</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-03-01</Dt></BookgDt><AddtlNtryInf>Neighborhood Market</AddtlNtryInf></Ntry>';

function statement(entries = debit + '\n' + credit, bankAccount = account) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Document xmlns="' + namespace + '"><BkToCstmrStmt><GrpHdr><MsgId>private-message</MsgId></GrpHdr><Stmt><Id>private-statement</Id>\n' +
    bankAccount + '\n<Bal><Amt Ccy="EUR">99.50</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-03-01</Dt></Dt></Bal>\n' +
    entries + '\n</Stmt></BkToCstmrStmt></Document>';
}

const read = (text) => parseCamtStatement(text, 20_000);

test('CAMT.053.001.08 maps booked entries to the ledger with local posting dates and signed cents', () => {
  const { accountType, currency, grid, lines } = read(statement());
  assert.equal(accountType, 'bank');
  assert.equal(currency, 'EUR');
  assert.deepEqual(lines, [1, 5, 6]);
  assert.deepEqual(grid.slice(1), [
    ['2026-02-28', 'Garden & Tea', '-12.75', 'EUR'],
    ['2026-03-01', 'Neighborhood Market', '4.50', 'EUR'],
  ]);
  const review = buildImportRows(grid, detectColumns(grid[0]), {
    lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.deepEqual(review.problems, []);
  assert.deepEqual(review.rows.map(({ date, description, amountCents }) => [date, description, amountCents]), [
    ['2026-02-28', 'Garden & Tea', -1275],
    ['2026-03-01', 'Neighborhood Market', 450],
  ]);
  assert.doesNotMatch(JSON.stringify(review), /private|recipient-account|fixture-.*-ref|Fixture Account Owner|ZZ12345678901234567890|11001234/iu);
});

test('CAMT keeps only the displayed payee even when transaction and entry memos are readable', () => {
  const entry = debit.replace('Garden &amp; Tea', 'SQ * GARDEN SHOP')
    .replace('Tea shop', 'On behalf of Alex Example').replace('Garden &amp; Tea PRIVATE TRACE', 'Additional private note');
  const { grid, lines, currency } = read(statement(entry));
  assert.deepEqual(grid[1], ['2026-02-28', 'SQ GARDEN SHOP', '-12.75', 'EUR']);
  const parsed = buildImportRows(grid, detectColumns(grid[0]), {
    lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.equal(parsed.rows[0].description, 'SQ GARDEN SHOP');
  assert.equal(parsed.rows[0].originalDescription, undefined);
  assert.doesNotMatch(JSON.stringify([grid, parsed]), /Alex Example|Additional private note/);
  const fallback = entry.replace('SQ * GARDEN SHOP', 'Not provided');
  assert.deepEqual(read(statement(fallback)).grid[1], ['2026-02-28', 'On behalf of Alex Example', '-12.75', 'EUR']);
});

test('CAMT.053.001.10 accepts consistently prefixed XML and a single complete page', () => {
  const text = statement(credit.replace('Neighborhood Market', 'Caf&#233; <!-- note -->Brio'),
    account.replace('<IBAN>ZZ12345678901234567890</IBAN>', '<Othr><Id>fixture-bank-account</Id></Othr>')
      .replace('<Ccy>EUR</Ccy>', '').replace('<Cd>CACC</Cd>', '<Cd>SVGS</Cd>'))
    .replaceAll('\n', '\r\n').replaceAll(/<(\/?)([A-Z][A-Za-z0-9]*)/g, '<$1c:$2')
    .replace('xmlns="', 'xmlns:c="').replace(namespace, namespace.replace('08', '10'))
    .replace('<c:Document ', '<c:Document xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="' +
      namespace.replace('08', '10') + ' urn:inert-schema-hint" ')
    .replace('</c:GrpHdr>', '<c:MsgPgntn><c:PgNb>1</c:PgNb><c:LastPgInd>true</c:LastPgInd></c:MsgPgntn></c:GrpHdr>');
  assert.deepEqual(read('\uFEFF' + text).grid[1], ['2026-03-01', 'Café Brio', '4.50', 'EUR']);
  assert.deepEqual(read(statement().replaceAll('\n', '')).lines, [1, 2, 3]);
});

test('account and transaction identifiers stay out of rows even if repeated in narration', () => {
  const fallback = credit.replace('<AddtlNtryInf>Neighborhood Market</AddtlNtryInf>',
    '<NtryDtls><TxDtls><RltdPties><Dbtr><Pty><Nm>Orchard Seeds</Nm></Pty></Dbtr></RltdPties>' +
    '<AddtlTxInf>Merchant Recipient Account</AddtlTxInf><Refs><EndToEndId>recipient-account</EndToEndId></Refs>' +
    '</TxDtls></NtryDtls><AddtlNtryInf>Fixture Account Owner</AddtlNtryInf>');
  assert.deepEqual(read(statement(fallback)).grid[1], ['2026-03-01', 'Orchard Seeds', '4.50', 'EUR']);
  assert.throws(() => read(statement(credit.replace('Neighborhood Market', 'Private Statement'))), /no usable transaction description/);
  assert.throws(() => read(statement(credit.replace('fixture-credit-ref', '007').replace('Neighborhood Market', 'Market 007'))),
    /no usable transaction description/);
  for (const unsafe of ['ZZ12 3456 7890 1234 5678 90', 'Routing 11-001-234', 'Fixture Account Owner', 'fixture CREDIT REF']) {
    assert.throws(() => read(statement(credit.replace('Neighborhood Market', unsafe))), /no usable transaction description/);
  }
  const remittanceOnly = credit.replace('<AddtlNtryInf>Neighborhood Market</AddtlNtryInf>',
    '<NtryDtls><TxDtls><RmtInf><Ustrd>Private remittance</Ustrd></RmtInf></TxDtls></NtryDtls>');
  assert.throws(() => read(statement(remittanceOnly)), /no usable transaction description/);
});

test('CAMT checks identifiers across entries in either order without confusing reference issuers', () => {
  const original = debit.replace('recipient-account', 'XAB-7-Vent');
  const exposed = credit.replace('Neighborhood Market', 'Shop Xab 7VENT Fee');
  for (const rows of [original + exposed, exposed + original]) {
    assert.throws(() => read(statement(rows)), /no usable transaction description/);
  }
  // Both private IDs share a prefix. The shorter is still protected.
  const more = original.replace('private-trace', 'XAB7VentPlus');
  assert.throws(() => read(statement(exposed + more)), /no usable transaction description/);
  const fallback = original.replace('Tea shop', 'Tea fixture credit ref shop');
  assert.deepEqual(read(statement(fallback + credit)).grid[1].slice(1), ['Garden & Tea', '-12.75', 'EUR']);
  const crossed = credit.replace('fixture-credit-ref', 'fixture-debit-ref');
  assert.equal(read(statement(original + crossed)).grid.length, 3);
  assert.throws(() => read(statement(original + crossed.replaceAll('AcctSvcrRef', 'NtryRef'))), /malformed/);
  assert.throws(() => read(statement(original + credit.replace('fixture-credit-ref', 'fixture-servicer-ref'))), /malformed/);
});

test('short numeric CAMT references cannot pass into a description attached to a word', () => {
  for (const tag of ['AcctSvcrRef', 'NtryRef']) {
    const entry = credit.replace('<AcctSvcrRef>fixture-credit-ref</AcctSvcrRef>', `<${tag}>007</${tag}>`);
    for (const narration of ['Market007', '007Market', 'Market007Foods', 'Marché００７', 'Market0.0–7', 'Market00\u202f7']) {
      assert.throws(() => read(statement(entry.replace('Neighborhood Market', narration))), /no usable transaction description/);
    }
  }
  const otherScript = credit.replace('fixture-credit-ref', '٠٠٧').replace('Neighborhood Market', 'Marché٠٠٧');
  assert.throws(() => read(statement(otherScript)), /no usable transaction description/);
  const original = debit.replace('fixture-debit-ref', '007');
  const exposed = credit.replace('Neighborhood Market', 'Market007');
  assert.throws(() => read(statement(original + exposed)), /no usable transaction description/);
  assert.throws(() => read(statement(exposed + original)), /no usable transaction description/);
  const exact = credit.replace('fixture-credit-ref', '07');
  assert.throws(() => read(statement(exact.replace('Neighborhood Market', 'Market07 - 1'))), /no usable transaction description/);
  assert.deepEqual(read(statement(exact.replace('Neighborhood Market', 'Market107'))).grid[1],
    ['2026-03-01', 'Market107', '4.50', 'EUR']);
});

test('one-digit CAMT references match whole numeric runs, including across entries', () => {
  for (const tag of ['NtryRef', 'AcctSvcrRef']) {
    const row = credit.replace('<AcctSvcrRef>fixture-credit-ref</AcctSvcrRef>', `<${tag}>7</${tag}>`);
    for (const label of ['Market7', '7Market', 'Café７', 'Market7 Foods', 'Market7 - 1']) {
      assert.throws(() => read(statement(row.replace('Neighborhood Market', label))), /no usable transaction description/);
    }
    assert.equal(read(statement(row.replace('Neighborhood Market', 'Market107'))).grid[1][1], 'Market107');
  }
  assert.throws(() => read(statement(credit.replace('Neighborhood Market', 'Market7') +
    debit.replace('private-trace', '7'))), /no usable transaction description/);
});

test('short CAMT references embedded in a merchant name never become the preview label', () => {
  for (const [reference, narration] of [
    ['AB7', 'MarketAB7'], ['AB7', 'Market A-B7'], ['A7', 'MARKETa７'], ['7B', '7-B Market'],
    ['7B2', 'Market 7b2 Grocer'], ['Å7', 'Cafe A\u030a-7'], ['AB7', 'Shop AB7 Spring'],
    ['YZ', 'MarketYZ'], ['XYZ', 'Market X-Y-Z'],
  ]) {
    const row = credit.replace('<AcctSvcrRef>fixture-credit-ref</AcctSvcrRef>', `<NtryRef>${reference}</NtryRef>`)
      .replace('Neighborhood Market', narration);
    assert.throws(() => read(statement(row)), /no usable transaction description/);
  }
  // Do not let a numeric prefix displace a mixed reference in the index.
  const row = debit.replace('fixture-debit-ref', '7').replace('private-trace', '7B')
    .replace('Garden &amp; Tea', 'MARKET17B').replace('Tea shop', 'Orchard House');
  assert.equal(read(statement(row)).grid[1][1], 'Orchard House');
  const later = debit.replace('fixture-debit-ref', 'AB7');
  const earlier = credit.replace('Neighborhood Market', 'Market AB-7');
  assert.throws(() => read(statement(earlier + later)), /no usable transaction description/);
  assert.throws(() => read(statement(later + earlier)), /no usable transaction description/);
});

test('CAMT previews a safe fallback when a short reference appears in the payee and transaction memo', () => {
  const entry = debit.replace('fixture-debit-ref', '007')
    .replace('Garden &amp; Tea', 'Market007').replace('Tea shop', 'Market0.07')
    .replace('Garden &amp; Tea PRIVATE TRACE', 'Orchard House');
  const { grid, lines, currency } = read(statement(entry));
  assert.deepEqual(grid[1], ['2026-02-28', 'Orchard House', '-12.75', 'EUR']);
  const review = buildImportRows(grid, detectColumns(grid[0]), {
    lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.deepEqual(review.problems, []);
  assert.equal(review.rows[0].description, 'Orchard House');
  assert.equal(review.rows[0].originalDescription, undefined);
  assert.doesNotMatch(JSON.stringify([grid, review]), /Market|007/);
});

test('ordinary merchant names survive country codes and branch numbers without revealing reference fragments', () => {
  for (const name of ['Café de Paris #2145', 'Café de Paris Store 2145', 'Café de Paris Branch #2145']) {
    const transaction = debit.replace('Garden &amp; Tea', name).replace('</PstlAdr>', '<Ctry>DE</Ctry></PstlAdr>');
    const [, row] = read(statement(transaction)).grid;
    assert.equal(row[1], 'Café de Paris');
    assert.equal(row.length, 4);
  }
  const fragments = debit.replace('recipient-account', 'NorthStar')
    .replace('Garden &amp; Tea', 'North').replace('Tea shop', 'Star');
  assert.deepEqual(read(statement(fragments)).grid[1], ['2026-02-28', 'North', '-12.75', 'EUR']);
  assert.throws(() => read(statement(credit.replace('Neighborhood Market', 'Shop #2145'))), /no usable transaction description/);
});

test('a single pair of booked balances must reconcile, even when the bank omits the summary', () => {
  const balance = (kind, amount, day, direction = 'CRDT') =>
    `<Bal><Tp><CdOrPrtry><Cd>${kind}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt>` +
    `<CdtDbtInd>${direction}</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal>`;
  const opening = balance('OPBD', '100.00', '2026-02-28');
  const closing = balance('CLBD', '91.75', '2026-03-01');
  const activity = debit + credit;
  assert.equal(read(statement(opening + closing + activity)).grid.length, 3);
  assert.equal(read(statement(balance('OPBD', '2', '2026-02-28') + balance('CLBD', '6.25', '2026-03-01', 'DBIT') + activity)).grid.length, 3);
  for (const broken of [closing.replace('91.75', '91.74'), closing.replace('CRDT', 'DBIT'),
    closing.replace('2026-03-01', '2026-02-28')]) {
    assert.throws(() => read(statement(opening + broken + activity)), /booked balances do not match/);
  }
  assert.throws(() => read(statement(opening + closing + debit)), /complete statement/);
  for (const other of ['CLAV', 'ITBD', 'FWAV']) {
    assert.equal(read(statement(opening + closing.replace('CLBD', other) + debit)).grid.length, 2);
  }
});

test('CAMT checks reported counts and gross, net, debit and credit sums before preview', () => {
  const totals = '<TxsSummry><TtlNtries><NbOfNtries>2</NbOfNtries><Sum>17.25</Sum>' +
    '<TtlNetNtry><Amt>8.25</Amt><CdtDbtInd>DBIT</CdtDbtInd></TtlNetNtry></TtlNtries>' +
    '<TtlCdtNtries><NbOfNtries>1</NbOfNtries><Sum>4.50</Sum></TtlCdtNtries>' +
    '<TtlDbtNtries><NbOfNtries>1</NbOfNtries><Sum>12.75</Sum></TtlDbtNtries></TxsSummry>';
  assert.deepEqual(read(statement(totals + debit + credit)).grid, read(statement()).grid);
  for (const broken of [totals.replace('>2<', '>3<'), totals.replace('17.25', '17.26'),
    totals.replace('>1<', '>0<'), totals.replace('4.50', '4.51'), totals.replace('12.75', '12.74'),
    totals.replace('DBIT', 'CRDT'), totals.replace('8.25', '9.25')]) {
    assert.throws(() => read(statement(broken + debit + credit)), /totals do not match/);
  }
  const countOnly = '<TxsSummry><TtlNtries><NbOfNtries>2</NbOfNtries></TtlNtries></TxsSummry>';
  assert.throws(() => read(statement(countOnly + credit)), /complete statement/);
  assert.throws(() => read(statement(countOnly.replace('>2<', '>1e0<') + credit)), /complete statement/);
  assert.equal(read(statement(countOnly + debit + credit)).grid.length, 3);
});

test('rejects invalid XML, unrecognized namespaces, declarations and conflicting content', () => {
  const text = statement();
  for (const broken of [
    text.replace(namespace, 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.02'),
    text.replace(' xmlns="' + namespace + '"', ''),
    text.replace('<Ntry>', '<Ntry xmlns="urn:foreign">'),
    text.replace('<Ntry>', '<x:Ntry>'),
    text.replace('<Ntry>', '<Ntry><Stmt/>'),
    text.replace('<Document', '<!DOCTYPE Document SYSTEM "urn:must-not-be-read"><Document'),
    text.replace('<Document', '<?unexpected processor?><Document'),
    text.replace('<Ntry>', '<Ntry><!-- Invalid -- comment -->'),
    text.replace('Garden &amp; Tea', 'Garden &invalid; Tea'),
    text.replace('Garden &amp; Tea', 'Garden & Tea'),
    text.replace('Garden &amp; Tea', 'Garden &#x110000; Tea'),
    text.replace('Garden &amp; Tea', 'Garden &#xD800; Tea'),
    text.replace('Garden &amp; Tea', 'Garden \u0001 Tea'),
    text.replace('<Amt Ccy="EUR">', '<Amt Ccy="EUR" Ccy="EUR">'),
    text.replace('<Sts><Cd>BOOK</Cd>', '<Sts>unexpected<Cd>BOOK</Cd>'),
    text.replace('</Ntry>', ''),
    text + '</ invalid>',
    text + '<Document/>',
  ]) {
    assert.throws(() => read(broken), (error) =>
      /CAMT\.053/.test(error.message) && !/fixture|private|Garden|urn:must-not-be-read/.test(error.message));
  }
});

test('rejects multiple statements/accounts, reversals, unbooked entries, and ambiguous details before returning rows', () => {
  for (const [text, message] of [
    [statement().replace('</Stmt>', '</Stmt><Stmt/>'), /one account at a time/],
    [statement(debit, account + account), /one account at a time/],
    [statement(debit, account.replace('CACC', 'ODFT')), /only booked/iu],
    [statement().replace('<Cd>BOOK</Cd>', '<Cd>PDNG</Cd>'), /only booked/iu],
    [statement().replace('<Cd>BOOK</Cd>', '<Prtry>BOOK</Prtry>'), /only booked/iu],
    [statement().replace('<RvslInd>false', '<RvslInd>true'), /reversals/],
    [statement().replace('<NtryDtls>', '<NtryDtls><Btch><NbOfTxs>1</NbOfTxs></Btch>'), /batches/],
    [statement().replace('</TxDtls>', '</TxDtls><TxDtls/>'), /batches/],
    [statement().replace('</NtryDtls>', '</NtryDtls><NtryDtls/>'), /batches/],
    [statement().replace('</Refs>', '</Refs><CdtDbtInd>CRDT</CdtDbtInd>'), /only booked/iu],
    [statement().replace('<TxAmt><Amt Ccy="EUR">12.75', '<TxAmt><Amt Ccy="EUR">12.76'), /only booked/iu],
    [statement().replace('</Sts>', '</Sts><Sts><Cd>BOOK</Cd></Sts>'), /malformed/],
    [statement().replace('fixture-credit-ref', 'fixture-servicer-ref'), /malformed/],
    [statement().replace('</GrpHdr>', '<MsgPgntn><PgNb>1</PgNb><LastPgInd>false</LastPgInd></MsgPgntn></GrpHdr>'), /only booked/iu],
    [statement(''), /no posted transactions/],
  ]) assert.throws(() => read(text), message);
  assert.throws(() => parseCamtStatement(statement(), 1), /shorter date range/);
});

test('rejects inconsistent or unsupported currencies, invalid dates, and unrepresentable cents', () => {
  for (const text of [
    statement().replace('<Ccy>EUR</Ccy>', '<Ccy>USD</Ccy>'),
    statement().replace('Ccy="EUR">99.50', 'Ccy="USD">99.50'),
    statement().replaceAll('EUR', 'JPY'),
    statement().replaceAll('EUR', 'ZZZ'),
    statement().replace('<Amt Ccy="EUR">12.75000', '<Amt>12.75000'),
  ]) assert.throws(() => read(text), /mixed or unsupported currencies/);

  for (const invalidDate of ['2026-02-29', '2026-04-31', '26-03-01']) {
    assert.throws(() => read(statement(credit.replace('2026-03-01', invalidDate))), /malformed/);
  }
  for (const invalidTime of ['24:00:00-08:00', '05:00:00+14:01', '05:60:00', '05:00:60']) {
    assert.throws(() => read(statement().replace('23:30:00-08:00', invalidTime)), /malformed/);
  }
  assert.throws(() => read(statement().replace('</DtTm>', '</DtTm><Dt>2026-02-28</Dt>')), /malformed/);
  assert.throws(() => read(statement().replace('<ValDt><Dt>2026-03-01', '<ValDt><Dt>2026-02-29')), /malformed/);

  const amount = (value) => statement(credit.replace('4.5', value));
  assert.equal(read(amount('90071992547409.91')).grid[1][2], '90071992547409.91');
  for (const invalid of ['90071992547409.92', '12.75001', '+12.75', '-12.75', '0.00', '1e2', '1,234.56']) {
    assert.throws(() => read(amount(invalid)), /malformed/);
  }
});
