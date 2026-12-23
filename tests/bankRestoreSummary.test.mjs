import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { formatCompactDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

const file = new URL('../apps/mintea/components/BankRestoreSummary.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const exports = {};
const element = (_, { children }) => Array.isArray(children) ? children.join('') : children;
const modules = {
  '@mintea/core': { formatCompactDate, formatMoney },
  'react/jsx-runtime': { jsx: element, jsxs: element },
  'react-native': { Text: 'Text', View: 'View' },
};
new Function('require', 'exports', outputText)((specifier) => modules[specifier], exports);
const { bankComparison, BankRestoreSummary } = exports;

test('bank review describes the exact difference in spending and identifies the currency and account', () => {
  const original = { field: 'amount', currency: 'USD', savedAmountCents: -1925, bankAmountCents: -1843,
    baseline: { transaction: { description: 'Market' } } };
  assert.deepEqual(bankComparison(original), {
    saved: '$19.25', bank: '$18.43', impact: 'This records $0.82 less money out.',
  });
  assert.match(bankComparison({ ...original, bankAmountCents: -1926 }).impact, /\$0\.01 more/);
  assert.match(bankComparison({ ...original, bankAmountCents: -1925 }).impact, /already match/);
  const view = BankRestoreSummary({ preview: original, accountName: 'Checking · Account 2' });
  assert.match(view, /Market.*Checking · Account 2.*Amount out · USD.*Saved.*\$19\.25.*From bank.*\$18\.43/);
  assert.match(view, /resumes bank updates for the amount/);
  assert.match(view, /No money moves/);
});

test('bank date review distinguishes day, month, and effective sync-only changes', () => {
  const original = { field: 'date', savedDate: '2026-12-31', bankDate: '2027-01-01' };
  const review = bankComparison(original);
  assert.equal(review.saved, 'Dec 31, 2026');
  assert.equal(review.bank, 'Jan 1, 2027');
  assert.match(review.impact, /different month/);
  assert.match(bankComparison({ ...original, bankDate: '2026-12-02' }).impact, /same month/);
  assert.match(bankComparison({ ...original, bankDate: original.savedDate }).impact, /already match/);
});
