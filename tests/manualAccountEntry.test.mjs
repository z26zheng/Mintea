import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { parseManualAccountAmount, reviewAccountEdits } from '../packages/core/src/domain/manualAccounts.ts';

const entryModule = new URL('../apps/mintea/lib/manualAccountEntry.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === entryModule && specifier === './formKeyboard' ? './formKeyboard.ts' : specifier, context);
} });
const { accountTypeColumns, normalizeOpeningBalance } = await import(entryModule);
hooks.deregister();

test('account type rows stay balanced on desktop, phone and larger type', () => {
  for (const [width, scale, expected] of [[628, 1, 3], [480, 1, 3], [308, 1, 2], [246, 1, 2],
    [225, 1, 1], [308, 1.5, 1], [540, 1.6, 2], [0, 1, 1]]) {
    assert.equal(accountTypeColumns(width, scale), expected);
  }
});

test('accepts phone decimal commas and preserves whole-amount grouping', () => {
  for (const [input, cents] of [[' 12,5 ', 1250], ['12,34', 1234], [',25', 25], ['1,234', 123400],
    ['1,234.50', 123450], ['0', 0], ['0,00', 0], ['−0,01', -1], ['-2,50', -250], ['−1,234.56', -123456]]) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input)), cents);
  }
});

test('does not guess at unsupported separators or turn empty balances into zero', () => {
  for (const input of ['', ' ', '1,,0', '1.234,50', '1,23.45', '−-12,34', '1-2,00']) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input)), null);
  }
});

const review = (name, balance) => reviewAccountEdits({ name: 'Bayside', balance: '-20.25' }, name, normalizeOpeningBalance(balance));

test('formatting-only edits leave the account unmodified and omit balances from rename requests', () => {
  for (const amount of ['-20.25', ' -020,25 ', '−20,25']) {
    assert.deepEqual(review(' Bayside ', amount), {
      dirty: false, invalidName: false, invalidBalance: false, changes: {},
    });
    assert.deepEqual(review(' Savings ', amount).changes, { name: 'Savings' });
  }
  assert.deepEqual(reviewAccountEdits({ name: 'Linked account', balance: '' }, 'Other name', ''), {
    dirty: true, invalidName: false, invalidBalance: false, changes: { name: 'Other name' },
  });
  assert.deepEqual(review('Bayside', '0').changes, { balanceCents: 0 });
  assert.deepEqual(review('Bay', '−20,26').changes, { name: 'Bay', balanceCents: -2026 });
});

test('a blank, unsafe or unfinished amount still protects an unsaved account draft', () => {
  for (const amount of ['', '  ', '-', '12.345', '90071992547409.92']) {
    assert.deepEqual(review('Bayside', amount), {
      dirty: true, invalidName: false, invalidBalance: true, changes: {},
    });
  }
  assert.deepEqual(review('   ', '-20,25'), { dirty: true, invalidName: true, invalidBalance: false, changes: {} });
});

test('native balances reject ambiguous grouping and preserve decimal-keyboard cents', () => {
  const parse = (value, platform, locale) => parseManualAccountAmount(normalizeOpeningBalance(value, platform, locale));
  for (const platform of ['ios', 'android']) {
    assert.equal(parse('1,234', platform, 'fr-FR'), null);
    assert.equal(parse('−1,23', platform, 'fr-FR'), -123);
    assert.equal(parse('12,', platform, 'fr-FR'), 1200);
    assert.equal(parse('90071992547409,91', platform, 'fr-FR'), Number.MAX_SAFE_INTEGER);
    assert.equal(parse('90071992547409,92', platform, 'fr-FR'), null);
    assert.equal(parse('1,234', platform, 'en-US'), 123400);
  }
  assert.equal(parse('1,234', 'web', 'fr-FR'), 123400);
  assert.deepEqual(reviewAccountEdits({ name: 'Bayside', balance: '10.00' }, 'Bay',
    normalizeOpeningBalance('1,234', 'ios', 'fr-FR')), {
    dirty: true, invalidName: false, invalidBalance: true, changes: { name: 'Bay' },
  });
});
