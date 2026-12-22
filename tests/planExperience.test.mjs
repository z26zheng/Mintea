import assert from 'node:assert/strict';
import test from 'node:test';

import { initialGoalLocation, savingsProgressLabel } from '../apps/mintea/components/planning/planNavigation.ts';
import { compareCompletedPayoffs, totalEnteredMinimums } from '../apps/mintea/components/planning/debtComparison.ts';
import { scopedBillPayments, scopedPlanEntries, visiblePlanAccounts } from '../apps/mintea/components/planning/planDataScope.ts';
import { forecastCashAccountKey, forecastCashDrafts, forecastScope, readAccountCashDraft, retainAccountCashDrafts,
  retainForecastCashDrafts } from '../apps/mintea/components/planning/forecastScope.ts';

const goalDefaults = { syncLoading: false, syncAvailable: true, syncedCount: 0, hasLocalPlan: false };

test('Savings starts synced except when an existing local plan would be hidden behind an empty synced list', () => {
  assert.equal(initialGoalLocation(goalDefaults), 'synced');
  assert.equal(initialGoalLocation({ ...goalDefaults, hasLocalPlan: true }), 'local');
  assert.equal(initialGoalLocation({ ...goalDefaults, hasLocalPlan: true, syncedCount: 1 }), 'synced');
});

test('the automatic goal view waits for availability, falls back locally, and honors explicit links', () => {
  assert.equal(initialGoalLocation({ ...goalDefaults, syncLoading: true }), null);
  assert.equal(initialGoalLocation({ ...goalDefaults, syncAvailable: false, syncedCount: 1 }), 'local');
  assert.equal(initialGoalLocation({ ...goalDefaults, syncLoading: true, selected: 'local' }), 'local');
  assert.equal(initialGoalLocation({ ...goalDefaults, syncAvailable: false, selected: 'synced' }), 'synced');
});

function account(id, overrides = {}) {
  return { id, household_id: 'family', owner_user_id: 'reader', visibility: 'private', deleted_at: null, merged_into_account_id: null, ...overrides };
}

test('the planning account scope retains your private accounts and excludes inaccessible and retired ones', () => {
  const accounts = [
    account('mine'),
    account('family', { owner_user_id: 'partner', visibility: 'family' }),
    account('partner-private', { owner_user_id: 'partner' }),
    account('other-family', { household_id: 'other' }),
    account('deleted', { deleted_at: '2026-09-12' }),
    account('archived', { merged_into_account_id: 'mine' }),
  ];
  assert.deepEqual(visiblePlanAccounts(accounts, { userId: 'reader', householdId: 'family' }).map(({ id }) => id), ['mine', 'family']);
});

test('cached monthly history cannot contribute outside the verified household, account or currency', () => {
  const rows = [
    { id: 'allowed', household_id: 'family', account_id: 'mine', currency: 'usd' },
    { id: 'revoked', household_id: 'family', account_id: 'removed', currency: 'USD' },
    { id: 'other-family', household_id: 'other', account_id: 'mine', currency: 'USD' },
    { id: 'other-currency', household_id: 'family', account_id: 'mine', currency: 'CAD' },
  ];
  const scope = { householdId: 'family', accountIds: new Set(['mine']), currency: 'USD' };
  assert.deepEqual(scopedPlanEntries(rows, scope).map(({ id }) => id), ['allowed']);
});

test('cached bill payments can match only an account still in scope and in the forecast currency', () => {
  const rows = [
    { id: 'allowed', accountId: 'cash', currency: 'usd' },
    { id: 'revoked', accountId: 'old', currency: 'USD' },
    { id: 'other-currency', accountId: 'cash', currency: 'CAD' },
  ];
  assert.deepEqual(scopedBillPayments(rows, new Set(['cash']), 'USD'), [{ ...rows[0], currency: 'USD' }]);
});

test('daily forecast can scope to a zero-balance account in its own currency', () => {
  const eligible = [
    { id: 'checking', currency: 'USD', cents: 3200 },
    { id: 'empty-cad', currency: 'CAD', cents: 0 },
    { id: 'savings-cad', currency: 'CAD', cents: 9900 },
    { id: 'unverified-usd', currency: 'USD', cents: null },
  ];
  const selected = forecastScope(eligible, 'empty-cad', 'USD');
  assert.equal(selected.currency, 'CAD');
  assert.deepEqual(selected.scopedAccounts, [eligible[1]]);
  assert.deepEqual(selected.currencyAccounts, eligible.slice(1, 3));
  assert.deepEqual(forecastScope(eligible, null, 'USD').scopedAccounts, [eligible[0], eligible[3]]);
  assert.deepEqual(forecastScope([], null, 'USD').scopedAccounts, []);
});

test('accounts that lose access or change currency cannot reuse an account draft', () => {
  const checking = { id: 'checking', currency: 'USD' };
  const savings = { id: 'savings', currency: 'USD' };
  const changedCurrency = { ...checking, currency: 'CAD' };
  const drafts = { checking: { currency: 'USD', value: '40' }, savings: { currency: 'USD', value: '22' } };
  const afterRevocation = forecastScope([savings], checking.id, 'USD');
  assert.equal(afterRevocation.account, undefined);
  assert.deepEqual(afterRevocation.scopedAccounts, []);
  assert.equal(readAccountCashDraft(drafts, afterRevocation.account), '');
  assert.equal(readAccountCashDraft(drafts, changedCurrency), '');
  assert.equal(readAccountCashDraft(drafts, savings), '22');
  assert.deepEqual(retainAccountCashDrafts(drafts, [savings]), { savings: drafts.savings });
  assert.deepEqual(retainAccountCashDrafts(drafts, [changedCurrency]), {});
});

test('entered opening cash expires at the next reporting day or after a zone change', () => {
  const current = '2026-12-31:America/New_York';
  const amounts = { ...forecastCashDrafts(current), pooled: { USD: { accountKey: forecastCashAccountKey([{ id: 'checking' }]), value: '1000.00' } }, accounts: {
    checking: { currency: 'USD', value: '0.00' },
  } };
  assert.equal(forecastCashDrafts(current, amounts), amounts);
  for (const calendar of ['2027-01-03:America/New_York', '2026-12-31:America/Chicago']) {
    const next = forecastCashDrafts(calendar, amounts);
    assert.deepEqual(next, { calendar, pooled: {}, accounts: {}, expired: true });
    assert.deepEqual(forecastCashDrafts(current, next), { calendar: current, pooled: {}, accounts: {}, expired: true });
  }
  assert.equal(forecastCashDrafts('2027-01-01:America/New_York', forecastCashDrafts(current)).expired, false);
});

test('verified forecast accounts preserve unchanged manual drafts in other currencies', () => {
  const checking = { id: 'checking', currency: 'USD', cents: 20000 };
  const cad = { id: 'cad', currency: 'CAD', cents: 30000 };
  const drafts = { ...forecastCashDrafts('2026-12-31:UTC'), pooled: {
    USD: { accountKey: forecastCashAccountKey([checking]), value: '200.00' },
    CAD: { accountKey: forecastCashAccountKey([cad]), value: '300.00' },
    EUR: { accountKey: forecastCashAccountKey([]), value: '123.00' },
  } };
  assert.equal(retainForecastCashDrafts(drafts, [cad, { ...checking, cents: 21000 }]), drafts);
  const next = retainForecastCashDrafts(drafts, [cad, { ...checking, currency: 'EUR' }]);
  assert.deepEqual(next.pooled, { CAD: drafts.pooled.CAD });
  assert.equal(next.expired, true);
});

test('goal progress shows small contributions and never rounds an unfinished goal to 100%', () => {
  assert.equal(savingsProgressLabel(0), '0%');
  assert.equal(savingsProgressLabel(0.0001), '<1%');
  assert.equal(savingsProgressLabel(0.25), '25%');
  assert.equal(savingsProgressLabel(0.99999), '99%');
  assert.equal(savingsProgressLabel(1), '100%');
});

test('combined minimums distinguish a missing debt or incomplete entry from a zero payment', () => {
  assert.equal(totalEnteredMinimums([1200]), null);
  assert.equal(totalEnteredMinimums([1200, null]), null);
  assert.equal(totalEnteredMinimums([0, 0]), 0);
  assert.equal(totalEnteredMinimums([1201, 203, 0]), 1404);
  assert.equal(totalEnteredMinimums([Number.MAX_SAFE_INTEGER, 1]), null);
});

test('payoff highlights distinguish cost and duration and require both strategies to finish', () => {
  const outcome = (interestCents, months, status = 'paid') => ({ status, interestCents, payments: Array(months).fill(null) });
  assert.deepEqual(compareCompletedPayoffs(outcome(4321, 13), outcome(5555, 12)), {
    interest: { strategy: 'Avalanche', difference: 1234 },
    time: { strategy: 'Snowball', difference: 1 },
  });
  assert.deepEqual(compareCompletedPayoffs(outcome(0, 2), outcome(0, 2)), { interest: null, time: null });
  assert.equal(compareCompletedPayoffs(outcome(4321, 13), outcome(0, 0, 'under-minimum')), null);
});
