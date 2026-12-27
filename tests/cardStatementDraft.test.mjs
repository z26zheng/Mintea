import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const location = new URL('../packages/core/src/domain/cardStatementDraft.ts', import.meta.url).href;
const loader = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === location && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const { reviewCardStatement } = await import(location);
loader.deregister();

const draft = { statementDate: '2026-12-20', dueDate: '2027-01-12', amount: '1,313.78', minimum: '39.91',
  planned: '408.82', fundingId: 'checking', cardId: 'card', currency: 'USD' };
const review = (delta, today = '2026-12-21') => reviewCardStatement({ ...draft, ...delta }, today, [{ id: 'checking' }]);

test('the first invalid field follows the order in the card statement editor and shows the relevant range', () => {
  assert.equal(review({ statementDate: '2026-12-22', dueDate: '', amount: '' }).issue.field, 'statementDate');
  assert.equal(review({ statementDate: '1899-12-31' }).issue.field, 'statementDate');
  for (const dueDate of ['', '2027-02-29', '2027-12-22', '2026-12-19']) {
    const { issue } = review({ dueDate, amount: '', fundingId: '' });
    assert.equal(issue.field, 'dueDate');
    assert.match(issue.message, /December 20, 2026 through December 21, 2027/);
  }
  for (const amount of ['-1', '0', '1.234', '10000000000.01', '12,3.00']) {
    assert.equal(review({ amount, minimum: '5000' }).issue.field, 'amount');
  }
  for (const minimum of ['', '-1', '1313.79']) {
    assert.equal(review({ minimum, planned: '9000' }).issue.field, 'minimum');
  }
  for (const planned of ['-1', '0', '20', '39.90', '39.911', '1313.79']) {
    const { issue } = review({ planned, fundingId: 'removed' });
    assert.equal(issue.field, 'planned');
    assert.ok(issue.message.includes('$39.91 to $1,313.78'));
  }
  assert.equal(review({ fundingId: 'removed' }).issue.field, 'fundingId');
});

test('planned payments preserve exact cents, a blank full-balance choice and an inclusive payment range', () => {
  assert.deepEqual(review({}).input, { cardId: 'card', currency: 'USD', statementDate: draft.statementDate,
    dueDate: draft.dueDate, paymentAccountId: 'checking', statementCents: 131378, minimumCents: 3991, plannedCents: 40882 });
  assert.equal(review({ planned: '   ' }).input.plannedCents, null);
  assert.equal(review({ planned: draft.minimum, dueDate: draft.statementDate }).input.plannedCents, 3991);
  assert.equal(review({ planned: draft.amount, dueDate: '2027-12-21' }).input.plannedCents, 131378);
  assert.equal(review({ minimum: '0', planned: '0' }).issue.field, 'planned');
  assert.equal(review({ minimum: '0', planned: '.01' }).input.plannedCents, 1);
  assert.equal(review({ minimum: draft.amount, planned: '0' }).issue.message, 'Enter $1,313.78 or leave blank for the full balance.');
  assert.equal(review({ amount: '10000000000' }).input.statementCents, 1_000_000_000_000);
  assert.equal(review({ statementDate: '2028-02-29', dueDate: '2029-02-28' }, '2028-02-29').input.dueDate, '2029-02-28');
});
