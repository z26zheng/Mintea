// Generated fictional inputs stay in memory. Report the case name or index
// and a Boolean only, never the tested statement text.
export const fixtureNumber = String(42).repeat(8);
const groups = fixtureNumber.match(/.{4}/g);
const ordinary = '4' + '2'.repeat(15);

export function statementTextExamples() {
  const checks = [
    ['standalone', fixtureNumber, true],
    ['memo', 'Payment ' + fixtureNumber + ' groceries', true],
    ['next to date', '2026-12-29 ' + groups.join(' ') + ' 2026-12-30', true],
    ['after a longer reference', '1'.repeat(24) + '-' + fixtureNumber, true],
    ['between two references', '31 ' + groups.join('-') + ' 85', true],
    ['different widths', fixtureNumber.slice(0, 4) + '-' + fixtureNumber.slice(4, 10) + ' ' + fixtureNumber.slice(10), true],
    ['both digit widths', groups.join('-').replaceAll('4', '４'), true],
    ['supplementary decimal', groups.join('\u202f').replaceAll('4', '\u{1d7d2}'), true],
    ['unicode 17 decimal', groups.join('\u200b').replaceAll('4', '\u{11de4}'), true],
    ['non-ASCII memo', 'Café \u200e' + groups.join('−') + ' 和菓子店', true],
    ['empty', '', false],
    ['short suffix', 'Coffee •••• 9988', false],
    ['ordinary date', '2026-12-30', false],
    ['date and suffix', 'Receipt 2026-01-05 4242', false],
    ['dated receipt beside a separate order', 'Receipt 2026-01-05 4242 Order 68', false],
    ['separate order beside a dated receipt', 'Order 68 Receipt 2026-01-05\t4242', false],
    ['dated receipt beside flagged label', 'Receipt 2026-01-05 4242 Card ' + groups.join('-'), true],
    ['dated receipts in separate runs', 'Receipt 2026-01-05 4242 Meal 2026-01-19 123.45', false],
    ['two separate flagged runs', 'Shop ' + fixtureNumber + ' and ' + groups.join('\u200b'), true],
    ['date and amount', '2026-01-19 123.45 USD', false],
    ['two dates', '2026-01-01 2026-07-14', false],
    ['date plus ungrouped', '2026-01-05 ' + fixtureNumber, true],
    ['grouped before date', groups.join(' ') + ' 01/05/2026', true],
    ['suffix then date', '5678 05/01/2026', false],
    ['long invoice', 'INV-' + fixtureNumber.repeat(2), false],
    ['ordinary reference', ordinary, false],
    ['ordinary four-by-four', ordinary.match(/.{4}/g).join('-'), false],
    ['two independent numbers', groups.slice(0, 2).join('') + ' ref ' + groups.slice(2).join(''), false],
    ['all repeated', '0'.repeat(16), false],
    ['invalid check digit', fixtureNumber.slice(0, -1) + '3', false],
    ['before the lower bound', '0' + String(42).repeat(5), false],
    ['after the upper bound', String(42).repeat(10), false],
    ['non-numeric text', '東京の喫茶店　Le café de Paris', false],
  ];
  for (let length = 12; length <= 19; length++) {
    checks.push(['length ' + length, (length % 2 ? '0' : '') + String(42).repeat(Math.floor(length / 2)), true]);
  }
  for (const [i, separator] of [' ', '-', '.', '/', '\t', '\n', '\r', ' \t-\n', '\u00a0', '\u2011', '—', '\u200d',
    '\u2060', '\u202e', '\u202f', '\u3000', '\uff0f', '\uff0e', '\u{10ead}', '\u{10d6e}'].entries()) {
    checks.push(['separator ' + i, groups.join(separator), true]);
    checks.push(['ordinary reference ' + i, ordinary.match(/.{4}/g).join(separator), false]);
  }
  return checks;
}
