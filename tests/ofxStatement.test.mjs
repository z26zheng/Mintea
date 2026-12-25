import assert from 'node:assert/strict';
import test from 'node:test';

import { buildImportRows, detectColumns } from '../packages/core/src/domain/csvImport.ts';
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
  assert.deepEqual(result.grid[1], ['2026-12-23', 'Café', '-12.34', 'CAD', 'Acct [removed] routing [removed]']);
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

test('incomplete, multi-account, unsupported and contradictory statements fail atomically', () => {
  for (const [text, message] of [
    [statement().replace('</STMTTRN>', ''), /incomplete or malformed/],
    [credit.replace('</OFX>', ''), /incomplete or malformed/],
    [statement(bank + bank), /one account at a time/],
    [statement().replace('CHECKING', 'CREDITLINE'), /unsupported/],
    [statement().replace('20261223160000', '20260230160000'), /incomplete or malformed/],
    [statement().replace('-12.34', '-12.341'), /incomplete or malformed/],
    [statement().replace('<CODE>0', '<CODE>15500'), /bank returned an error/],
    [statement().replace('<FITID>', '<CORRECTACTION>DELETE<FITID>'), /unsupported/],
    [statement().replace('<OFX>', '<!DOCTYPE OFX><OFX>'), /incomplete or malformed/],
    [credit.replace('<NAME>', '<NAME xmlns="urn:fixture">'), /incomplete or malformed/],
  ]) assert.throws(() => parseOfxStatement(text, 20_000), message);
  assert.throws(() => parseOfxStatement(credit, 1), /shorter date range/);
});
