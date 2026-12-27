import assert from 'node:assert/strict';
import test from 'node:test';
import { todayBalanceStatusQuery } from '../apps/mintea/lib/todayBalanceStatus.ts';

const today = '2026-12-24';
const checking = { id: 'checking', updated_at: '1', current_balance_cents: 1200, currency: 'USD' };
const savings = { ...checking, id: 'savings' };
const recorded = { balance_cents: '1200', balance_currency: 'USD' };
const observed = (account, account_balances) => ({ id: account.id, updated_at: account.updated_at, account_balances });

function mockClient(reply) {
  const calls = [];
  const builder = {};
  for (const method of ['from', 'select', 'eq', 'in', 'abortSignal']) {
    builder[method] = (...args) => {
      calls.push([method, ...args]);
      return builder;
    };
  }
  builder.overrideTypes = () => reply;
  return { calls, builder };
}

test('today’s account picker reads the current owner’s selected accounts in one request', async () => {
  const { calls, builder } = mockClient({ data: [observed(savings, []), observed(checking, [recorded])] });
  const signal = new AbortController().signal;
  const query = todayBalanceStatusQuery(builder, 'owner', 'home', today, [savings, checking]);

  assert.equal(query.enabled, true);
  assert.equal(todayBalanceStatusQuery(builder, 'owner', 'home', today, []).enabled, false);
  assert.deepEqual(query.queryKey, todayBalanceStatusQuery(builder, 'owner', 'home', today, [checking, savings]).queryKey);
  assert.notDeepEqual(query.queryKey,
    todayBalanceStatusQuery(builder, 'owner', 'home', today, [{ ...checking, updated_at: '2' }, savings]).queryKey);
  assert.deepEqual(await query.queryFn({ signal }), new Set(['checking']));
  assert.deepEqual(calls, [
    ['from', 'accounts'],
    ['select', 'id,updated_at,account_balances!account_balances_account_id_fkey(balance_cents::text,balance_currency)'],
    ['eq', 'household_id', 'home'], ['eq', 'owner_user_id', 'owner'], ['in', 'id', ['checking', 'savings']],
    ['eq', 'account_balances.household_id', 'home'], ['eq', 'account_balances.date', today], ['abortSignal', signal],
  ]);
});

test('today’s account picker requires the observation to match the current amount and currency', async () => {
  const { builder } = mockClient({ data: [
    observed(checking, [{ ...recorded, balance_cents: '1300' }]),
    observed(savings, [{ ...recorded, balance_currency: null }]),
  ] });
  const query = todayBalanceStatusQuery(builder, 'owner', 'home', today, [checking, savings]);
  assert.deepEqual(await query.queryFn({ signal: new AbortController().signal }), new Set());
});

test('today’s account picker never treats a failed, stale, or incomplete response as unrecorded', async () => {
  const replies = [
    { error: { message: 'Network unavailable' } },
    { data: [observed(checking, [recorded])] },
    { data: [observed({ ...checking, updated_at: '2' }, [recorded]), observed(savings, [])] },
    { data: [observed(checking, [{ ...recorded, balance_cents: 'unknown' }]), observed(savings, [])] },
    { data: [observed(checking, [recorded, recorded]), observed(savings, [])] },
  ];
  for (const reply of replies) {
    const { builder } = mockClient(reply);
    const query = todayBalanceStatusQuery(builder, 'owner', 'home', today, [checking, savings]);
    await assert.rejects(query.queryFn({ signal: new AbortController().signal }), /Could not check today’s balances/);
  }
});
