import assert from 'node:assert/strict';
import test from 'node:test';

import { buildImportRows, detectColumns } from '../packages/core/src/domain/csvImport.ts';
import { spreadsheetCell } from '../packages/core/src/domain/csv.ts';
import { parseOfxStatement } from '../packages/core/src/domain/ofxStatement.ts';
import { readOfxText } from '../apps/mintea/lib/filePolicy.ts';

const sgmlHeader = 'OFXHEADER:100\r\nDATA:OFXSGML\r\nVERSION:102\r\nSECURITY:NONE\r\nENCODING:USASCII\r\nCHARSET:1252\r\nCOMPRESSION:NONE\r\n\r\n';
const bank = `<BANKMSGSRSV1><STMTTRNRS><STATUS><CODE>0</STATUS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>001122334<ACCTID>004455667788<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261224
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261223160000.000[-8:PST]<TRNAMT>-12.34<FITID>fixture-1<NAME>Market<MEMO>Acct 0044-5566-7788 routing 001122334</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>99.50<DTASOF>20261224</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1>`;
const credit = `<?xml version="1.0" encoding="UTF-8"?>\n<?OFX OFXHEADER="200" VERSION="203" SECURITY="NONE"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><STATUS><CODE>0</CODE></STATUS><CCSTMTRS>
  <CURDEF>USD</CURDEF><CCACCTFROM><ACCTID>fixture-credit</ACCTID></CCACCTFROM><BANKTRANLIST>
    <STMTTRN><DTPOSTED>20260228233000[-8:PST]</DTPOSTED><TRNAMT>-12.75</TRNAMT><FITID>fixture-charge</FITID><NAME>Garden &amp; Tea</NAME></STMTTRN>
    <STMTTRN><DTPOSTED>20260301</DTPOSTED><TRNAMT>+4.5000</TRNAMT><FITID>fixture-return</FITID><MEMO>Returned &lt;item&gt;</MEMO></STMTTRN>
  </BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
const statement = (body = bank) => `${sgmlHeader}<OFX>${body}</OFX>`;

test('legacy bank statements decode Windows-1252 and remove account references before review', () => {
  const bytes = Uint8Array.from(statement().replace('Market', 'Café'), (character) => character.charCodeAt(0));
  const result = parseOfxStatement(readOfxText(bytes), 20_000);
  assert.equal(result.currency, 'CAD');
  assert.equal(result.accountType, 'bank');
  assert.deepEqual(result.grid[1], ['2026-12-23', 'Café', '-12.34', 'CAD', 'Café · Acct [removed] routing [removed]']);
  assert.doesNotMatch(JSON.stringify(result), /001122334|004455667788|fixture-1/);
});

test('XML card statements retain local posting dates and original charge and refund signs through the ledger parser', () => {
  const { grid, lines, currency, accountType } = parseOfxStatement(credit.replaceAll('\n', ''), 20_000);
  assert.equal(accountType, 'credit-card');
  assert.equal(new Set(lines).size, 3);
  const review = buildImportRows(grid, detectColumns(grid[0]), { lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point' });
  assert.deepEqual(review.problems, []);
  assert.deepEqual(review.rows.map(({ date, description, amountCents }) => [date, description, amountCents]), [
    ['2026-02-28', 'Garden & Tea', -1275], ['2026-03-01', 'Returned <item>', 450],
  ]);
});

test('explicit OFX transfers stay out of the import grid without changing other posting signs or line numbers', () => {
  const transferOut = '<STMTTRN><TRNTYPE>XFER</TRNTYPE><DTPOSTED>20260302</DTPOSTED><TRNAMT>-120.50</TRNAMT><FITID>transfer-out</FITID><NAME>Checking to savings</NAME></STMTTRN>';
  const transferIn = '<STMTTRN><TRNTYPE>xfer</TRNTYPE><DTPOSTED>20260303</DTPOSTED><TRNAMT>120.50</TRNAMT><FITID>transfer-in</FITID></STMTTRN>';
  const mixed = credit.replace('    <STMTTRN><DTPOSTED>20260301', `    ${transferOut}\n    <STMTTRN><DTPOSTED>20260301`)
    .replace('  </BANKTRANLIST>', `    ${transferIn}\n  </BANKTRANLIST>`);
  const result = parseOfxStatement(mixed, 4);
  assert.deepEqual(result.transferLines, [6, 8]);
  assert.deepEqual(result.lines, [1, 5, 7]);
  assert.deepEqual(result.grid.slice(1).map(([, , amount]) => amount), ['-12.75', '4.50']);
  assert.doesNotMatch(JSON.stringify(result), /transfer-out|transfer-in|Checking to savings/);
  assert.throws(() => parseOfxStatement(mixed, 3), /shorter date range/);
  assert.throws(() => parseOfxStatement(mixed.replace('transfer-in', 'fixture-charge'), 4), /malformed/);

  const onlyTransfers = credit.replace(/<BANKTRANLIST>[\s\S]*?<\/BANKTRANLIST>/,
    `<BANKTRANLIST>${transferOut}\n${transferIn}</BANKTRANLIST>`);
  const excluded = parseOfxStatement(onlyTransfers, 2);
  assert.equal(excluded.grid.length, 1);
  assert.deepEqual(excluded.transferLines, [4, 5]);
  assert.throws(() => parseOfxStatement(onlyTransfers.replace('120.50', '120.501'), 2), /malformed/);
});

test('explicit OFX counteraccounts identify transfers even when the type says credit or payment', () => {
  const deposit = '<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20260303</DTPOSTED><TRNAMT>50.00</TRNAMT><FITID>deposit</FITID><NAME>Fictional deposit</NAME></STMTTRN>';
  const fromBank = deposit.replace('</STMTTRN>', '<BANKACCTTO><ACCTID>other-bank</ACCTID><ACCTTYPE>SAVINGS</ACCTTYPE></BANKACCTTO></STMTTRN>');
  const cardPayment = deposit.replace('>CREDIT<', '>PAYMENT<').replace('>deposit<', '>payment<')
    .replace('</STMTTRN>', '<CCACCTTO><ACCTID>other-card</ACCTID></CCACCTTO></STMTTRN>');
  const text = credit.replace('  </BANKTRANLIST>', `    ${fromBank}\n    ${cardPayment}\n  </BANKTRANLIST>`);
  const result = parseOfxStatement(text, 4);
  assert.deepEqual(result.transferLines, [7, 8]);
  assert.deepEqual(result.grid, parseOfxStatement(credit, 2).grid);
  assert.doesNotMatch(JSON.stringify(result), /other-bank|other-card|Fictional deposit/);
  assert.equal(parseOfxStatement(text.replace(/<BANKACCTTO>.*?<\/BANKACCTTO>/, ''), 4).grid.at(-1)?.[2], '50.00');
});

test('XML comments preserve the statement, leaf whitespace and physical posting lines', () => {
  const text = credit
    .replace('\n<?OFX', '\r\n<!-- Fake <OFX> and <STMTTRN> -->\r\n<?OFX')
    .replace('\n<OFX>', '\n<!-- First\rsecond -->\n<OFX>')
    .replace('Garden &amp; Tea', 'Garden<!-- private &fixture; --> &amp; <!-- ignored -->Tea')
    .replace('<STMTTRN><DTPOSTED>20260301', '<!-- two\r\nlines -->\n    <STMTTRN><DTPOSTED>20260301') +
    '\n<!-- after the root -->';
  const result = parseOfxStatement(text, 2);
  assert.deepEqual(result.grid, parseOfxStatement(credit, 2).grid);
  assert.deepEqual(result.lines, [1, 8, 11]);
  assert.throws(() => parseOfxStatement(text, 1), /shorter date range/);

  const bare = credit.slice(credit.indexOf('<OFX>'));
  const boundaryComment = `<!--${'x'.repeat(4089)}-->`;
  assert.deepEqual(parseOfxStatement(boundaryComment + bare, 2).grid, result.grid);
  assert.throws(() => parseOfxStatement(boundaryComment + '\n' + bare, 2), /incomplete or malformed/);
});

test('XML comment support keeps malformed comments, other declarations and split entities invalid', () => {
  for (const file of [
    credit.replace('<OFX>', '<!-- unterminated <OFX>'),
    credit.replace('<OFX>', '<!-- interior -- delimiter --><OFX>'),
    credit.replace('<OFX>', '<!-- trailing hyphen ---><OFX>'),
    credit.replace('<OFX>', `<!--${'x'.repeat(4096)}--><OFX>`),
    credit.replace('<OFX>', '<!DOCTYPE OFX [<!ENTITY outside "unexpected">]><OFX>'),
    credit.replace('<OFX>', '<?different fixture="yes"?><OFX>'),
    credit.replace('<BANKTRANLIST>', '<BANKTRANLIST><!-- inner -- delimiter -->'),
    credit.replace('</OFX>', '</OFX><!-- incomplete'),
    credit.replace('</OFX>', '</OFX>&#32;'),
    credit.replace('&amp;', '&am<!-- split -->p;'),
    credit.replace('&amp;', '<!-- before -->&unknown;'),
    credit.replace('&amp;', '<![CDATA[&]]>'),
    statement().replace('<STMTTRN>', '<!-- SGML is unchanged --><STMTTRN>'),
  ]) {
    assert.throws(() => parseOfxStatement(file, 2), /incomplete or malformed/);
  }
});

test('incomplete, multi-account, unsupported and contradictory statements fail atomically', () => {
  for (const [text, message] of [
    [statement().replace('</STMTTRN>', ''), /incomplete or malformed/],
    [credit.replace('</OFX>', ''), /incomplete or malformed/],
    [statement(bank + bank), /one account at a time/],
    [credit.replace('</CCSTMTRS>', '</CCSTMTRS><STMTRS/>'), /one account at a time/],
    [statement().replace('CHECKING', 'CREDITLINE'), /unsupported/],
    [statement().replace('20261223160000', '20260230160000'), /incomplete or malformed/],
    [statement().replace('-12.34', '-12.341'), /incomplete or malformed/],
    [statement().replace('<CODE>0', '<CODE>15500'), /bank returned an error/],
    [statement().replace('<FITID>', '<CORRECTACTION>DELETE<FITID>'), /unsupported/],
    [statement().replace('<TRNTYPE>DEBIT', '<TRNTYPE>PENDING'), /pending.*unsupported/],
    [credit.replace('<TRNAMT>-12.75', '<TRNSTATUS>AUTHORIZED</TRNSTATUS><TRNAMT>-12.75'), /pending.*unsupported/],
    [credit.replace('<TRNAMT>-12.75', '<PENDING>YES</PENDING><TRNAMT>-12.75'), /pending.*unsupported/],
    [credit.replace('<TRNAMT>-12.75', '<STATUS>VOIDED</STATUS><TRNAMT>-12.75'), /pending.*unsupported/],
    [credit.replace('<TRNAMT>-12.75', '<STATUS><CODE>0</CODE></STATUS><TRNAMT>-12.75'), /pending.*unsupported/],
    [credit.replace('<BANKTRANLIST>', '<BANKTRANLISTP/> <BANKTRANLIST>'), /pending.*unsupported/],
    [credit.replace('[-8:PST]', '[+99:PST]'), /incomplete or malformed/],
    [statement().replace('<OFX>', '<!DOCTYPE OFX><OFX>'), /incomplete or malformed/],
    [credit.replace('<NAME>', '<NAME xmlns="urn:fixture">'), /incomplete or malformed/],
  ]) assert.throws(() => parseOfxStatement(text, 20_000), message);
  assert.throws(() => parseOfxStatement(credit, 1), /shorter date range/);
});

test('valid posted flags, exact whole cents and literal formula-like text survive the review adapter', () => {
  const text = credit.replace('<NAME>Garden &amp; Tea</NAME>', '<NAME>=2+3</NAME><PENDING>0</PENDING><TRNSTATUS>POSTED</TRNSTATUS>')
    .replace('-12.75', '-90071992547409.91');
  const { grid, lines, currency } = parseOfxStatement(text, 20_000);
  const { rows, problems } = buildImportRows(grid, detectColumns(grid[0]), { lines, currency, dateOrder: 'iso',
    amountSign: 'positive-inflow', amountFormat: 'decimal-point' });
  assert.deepEqual(problems, []);
  assert.equal(rows[0].amountCents, -Number.MAX_SAFE_INTEGER);
  assert.equal(rows[0].description, '=2+3');
  assert.equal(spreadsheetCell(rows[0].description), "'=2+3");
  for (const amount of ['-90071992547409.92', '-12.75001', '-1,234.56', '1e2', '-0.00']) {
    assert.throws(() => parseOfxStatement(credit.replace('-12.75', amount), 20_000), /incomplete or malformed/, amount);
  }
});

test('XML comments and content after the OFX root cannot choose a file encoding', () => {
  const utf8 = new TextEncoder();
  const bare = credit.slice(credit.indexOf('<OFX>')).replace('Garden &amp; Tea', 'Café');
  const fakeXml = '<!-- <?xml version="1.0" encoding="ISO-8859-1"?> -->';
  const fakeLegacy = ['<!-- A note about these labels:', 'CHARSET:1251', 'ENCODING:USASCII', '-->'].join('\r\n');
  for (const file of [
    fakeXml + '\n' + bare,
    fakeLegacy + '\r\n<!-- Example root: <OFX> -->\n' + bare,
    bare.replace('<BANKTRANLIST>', '<BANKTRANLIST>' + fakeLegacy),
    bare + '\n' + fakeXml + '\n' + fakeLegacy,
  ]) {
    const decoded = readOfxText(utf8.encode(file));
    assert.equal(decoded, file);
    assert.equal(parseOfxStatement(decoded, 20_000).grid[1][1], 'Café');
  }

  const latin1 = '<?xml version="1.0" encoding="ISO-8859-1"?>\n' + fakeLegacy + '\n' + bare;
  assert.equal(readOfxText(Uint8Array.from(latin1, (letter) => letter.charCodeAt(0))), latin1);
  const lateLegacy = statement()
    .replace('CHARSET:1252', '\r\n'.repeat(550) + 'CHARSET:1252')
    .replace('Market', 'Café\r\nCHARSET:1251');
  assert.equal(readOfxText(Uint8Array.from(lateLegacy, (letter) => letter.charCodeAt(0))), lateLegacy);
});

test('encoding declarations with broken syntax or conflicting values are rejected', () => {
  const bytes = (file) => new TextEncoder().encode(file);
  for (const file of [
    credit.replace('encoding="UTF-8"', 'encoding="UTF-8\''),
    credit.replace('encoding="UTF-8"', 'encoding="UTF-8" encoding="ISO-8859-1"'),
    credit.replace('encoding="UTF-8"', 'encoding="UTF-16"'),
    statement().replace('CHARSET:1252', 'CHARSET:'),
    statement().replace('CHARSET:1252', 'CHARSET:1252\r\nCHARSET:1252'),
    statement().replace('ENCODING:USASCII', 'ENCODING:UNICODE'),
  ]) {
    assert.throws(() => readOfxText(bytes(file)), /Could not read the OFX, QFX or QBO text/);
  }
});

test('declared encodings are honored and unknown or contradictory byte streams are rejected', () => {
  const bytes = (text) => Uint8Array.from(text, (character) => character.charCodeAt(0));
  const utf8 = (text) => new TextEncoder().encode(text);
  const legacy = statement().replace('1252', 'CP1252').replace('Market', 'Caf\xe9 \x80');
  assert.equal(parseOfxStatement(readOfxText(bytes(legacy)), 20_000).grid[1][1], 'Café €');
  const latin1 = credit.replace('UTF-8', 'ISO-8859-1').replace('Garden &amp; Tea', 'Caf\xe9');
  assert.equal(parseOfxStatement(readOfxText(bytes(latin1)), 20_000).grid[1][1], 'Café');
  assert.equal(readOfxText(utf8(`\ufeff${credit}`)), credit);
  const ascii = statement().replace('1252', 'NONE');
  for (const encoded of [
    bytes(statement().replace('1252', '1251')),
    bytes(statement().replace('USASCII', 'UNICODE')),
    utf8(`\ufeff${statement()}`),
    utf8(ascii.replace('Market', 'Café')),
    bytes(statement().replace('Market', 'Caf\x81')),
  ]) assert.throws(() => readOfxText(encoded), /Could not read the OFX, QFX or QBO text/);
});
