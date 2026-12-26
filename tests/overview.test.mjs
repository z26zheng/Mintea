import assert from 'node:assert/strict';
import test from 'node:test';
import { overviewState, overviewAccountsMatch, overviewPageMatches, unavailableRead, accountCurrencies, activeCurrency, cashFlowBars } from '../apps/mintea/lib/overview.ts';

test('only a successful empty read can show first-account setup', () => {
  assert.equal(overviewState({ pending: true, unavailable: false }), 'loading');
  assert.equal(overviewState({ pending: false, unavailable: true }), 'failed');
  assert.equal(overviewState({ pending: false, unavailable: true, count: 0 }), 'failed');
  assert.equal(overviewState({ pending: false, unavailable: true, count: 3 }), 'ready');
  assert.equal(overviewState({ pending: false, unavailable: false, count: 0 }), 'welcome');
});

test('show only a currency that still has accounts and never invent a conversion', () => {
  const list = accountCurrencies(['EUR', 'GBP', 'USD', 'EUR'].map(currency => ({ currency })));
  assert.deepEqual(list, ['USD', 'EUR', 'GBP']);
  assert.equal(activeCurrency(list, 'GBP', 'EUR'), 'GBP');
  assert.equal(activeCurrency(list, 'CAD', 'EUR'), 'EUR');
  assert.equal(activeCurrency(['EUR'], null, 'USD'), 'EUR');
  assert.equal(activeCurrency(list, null, 'AUD'), 'USD');
});

test('legacy lowercase codes resolve to the same currency as reports and weekly review', () => {
  const list = accountCurrencies(['eur', ' USD', 'usd', 'cad ', 'zzz1', ' ', 'CaD'].map(currency => ({ currency })));
  assert.deepEqual(list, ['USD', 'CAD', 'EUR']);
  assert.equal(activeCurrency(list, null, 'eur'), 'EUR');
  assert.equal(activeCurrency(list, 'cad', 'usd'), 'CAD');
});

test('cash flow bars preserve negative amounts and give their magnitudes the same scale as positive values', () => {
  assert.deepEqual(cashFlowBars({ incomeCents: -500, spendingCents: 2_000 }), [
    { kind: 'income', label: 'Net income reversals', amount: -500, width: 25 },
    { kind: 'spending', label: 'Spending', amount: 2_000, width: 100 },
  ]);
  assert.deepEqual(cashFlowBars({ incomeCents: 0, spendingCents: -1_500 }).map(({ label, width }) => [label, width]),
    [['Income', 0], ['Net expense credits', 100]]);
  assert.ok(cashFlowBars({ incomeCents: Number.MAX_SAFE_INTEGER + 1, spendingCents: 20 }).every(({ width }) => width === null));
});

test('offline reads never look like an empty account or a ready monthly summary', () => {
  assert.equal(overviewState({ pending: true, paused: true, unavailable: false }), 'failed');
  assert.equal(overviewState({ pending: false, paused: true, count: 0, unavailable: false }), 'failed');
  assert.equal(overviewState({ pending: false, paused: true, count: 1, unavailable: false }), 'ready');
  for (const isError of [true, false]) for (const isPaused of [true, false]) {
    assert.equal(unavailableRead({ isError, isPaused }), isError || isPaused);
  }
});

test('Overview rejects mismatched household, membership and account reads before choosing the welcome or summary screen', () => {
  const account = { id: 'a', household_id: 'h', owner_user_id: 'self', visibility: 'private', is_hidden: true };
  const profile = { id: 'self', household_id: 'h' };
  assert.equal(overviewAccountsMatch('self', profile, [account, { ...account, owner_user_id: 'other', visibility: 'family' }]), true);
  for (const viewer of ['other', null]) assert.equal(overviewAccountsMatch(viewer, profile, []), false);
  for (const change of [{ household_id: 'old' }, { merged_into_account_id: 'b' }, { deleted_at: 'today' }, { owner_user_id: 'other' }]) {
    assert.equal(overviewAccountsMatch('self', profile, [account, { ...account, ...change }]), false);
  }
});

test('recent activity and review counts do not include a stale card or imply no results after an access change', () => {
  const ids = new Set(['active']);
  const entry = { account_id: 'active', household_id: 'h', needs_review: true, is_hidden: false, parent_id: null, deleted_at: null };
  for (const review of [true, false]) {
    assert.equal(overviewPageMatches('h', ids, [], review), true);
    assert.equal(overviewPageMatches('h', ids, [entry, { ...entry, needs_review: false }], review), !review);
    for (const change of [{ household_id: 'old' }, { account_id: 'revoked' }, { parent_id: 'split' }, { is_hidden: true }, { deleted_at: 'today' }]) {
      assert.equal(overviewPageMatches('h', ids, [entry, { ...entry, ...change }], review), false);
    }
  }
});
