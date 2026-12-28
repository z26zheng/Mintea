import assert from 'node:assert/strict';
import test from 'node:test';

import { refreshNotificationConditions } from '../supabase/functions/_shared/notificationEvaluation.ts';
import { resolveMissingConditions } from '../supabase/functions/_shared/notificationStore.ts';

const now = new Date('2026-12-21T15:00:00Z');
const scope = { userId: 'viewer', householdId: 'household' };

test('email-only budgets refresh and the server evaluates bank preferences with current bank health', async () => {
  for (const emailEnabled of [true, false]) {
    const calls = [];
    const preference = (kind) => ({ notification_kind: kind, in_app_enabled: false, email_enabled: emailEnabled });
    const budget = { month: '2026-12-01', upserted: 1, resolved: 0 };
    const client = {
      from(table) {
        calls.push(table);
        if (table === 'notification_preferences') return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: [preference('budget'), preference('connection-health')], error: null }),
            }),
          }),
        };
        if (table === 'households') return {
          select: () => ({ eq: () => ({ single: async () => ({ data: { timezone: 'UTC' }, error: null }) }) }),
        };
        if (table === 'notifications') {
          const query = { eq: () => query, is: () => query, order: () => query, limit: () => ({ data: [], error: null }) };
          return { select: () => query, upsert: async (payload) => { calls.push(payload); return { error: null }; } };
        }
        assert.fail(`Unexpected data source: ${table}`);
      },
      rpc(name, args) {
        calls.push(name);
        if (name === 'refresh_budget_notifications') return { single: async () => ({ data: budget, error: null }) };
        if (name === 'refresh_connection_notifications') {
          assert.deepEqual(args, { p_user_id: scope.userId, p_household_id: scope.householdId });
          return { data: { upserted: emailEnabled ? 2 : 0, resolved: emailEnabled ? 0 : 1 }, error: null };
        }
        if (name === 'refresh_weekly_review_notification') return Promise.resolve({ data: 0, error: null });
        assert.fail(`Unexpected RPC: ${name}`);
      },
    };

    const result = await refreshNotificationConditions({ admin: client, ...scope }, now);
    assert.equal(result.month, budget.month);
    assert.equal(result.notificationsUpserted, emailEnabled ? 3 : 0);
    assert.equal(calls.includes('refresh_budget_notifications'), emailEnabled);
    assert.equal(result.conditionsResolved, emailEnabled ? 0 : 1);
    assert.equal(calls.filter(value => value === 'refresh_connection_notifications').length, 1);
    assert.deepEqual(calls.filter(value => typeof value === 'object'), [], 'no independent worker upserts');
  }
});

test('condition resolution scans beyond short pages and changes only the missing scoped version', async () => {
  const pages = [
    { id: 'a', notification_key: 'condition:weekly-example', version: 1, updated_at: 'earlier' },
    { id: 'b', notification_key: 'condition:budget-over:first', version: 2, updated_at: 'later' },
    { id: 'c', notification_key: 'condition:budget-over:second', version: 3, updated_at: 'latest' },
  ];
  const cursors = [];
  const mutations = [];
  const client = {
    from(table) {
      if (table === 'notification_deliveries') {
        const query = { eq: (key, value) => { mutations.push([key, value]); return query; }, in: () => ({ error: null }) };
        return { update: () => query };
      }
      assert.equal(table, 'notifications');
      return {
        select() {
          let cursor;
          const page = {
            eq: () => page, is: () => page, order: (column) => { assert.equal(column, 'id'); return page; },
            limit: () => page, gt: (column, id) => { assert.equal(column, 'id'); cursor = id; return page; },
            then(resolve) {
              cursors.push(cursor);
              const current = pages.find((row) => cursor === undefined || row.id > cursor);
              resolve({ data: current ? [current] : [], error: null });
            },
          };
          return page;
        },
        update(payload) {
          assert.deepEqual(payload, { resolved_at: now.toISOString() });
          const query = {
            eq: (key, value) => { mutations.push([key, value]); return query; },
            is: () => query, select: () => query, maybeSingle: async () => ({ data: { id: 'b' }, error: null }),
          };
          return query;
        },
      };
    },
  };
  const count = await resolveMissingConditions(client, scope.householdId, scope.userId,
    ['condition:budget-'], new Set([pages[2].notification_key]), now.toISOString());
  assert.equal(count, 1);
  assert.deepEqual(cursors, [undefined, 'a', 'b', 'c']);
  assert.deepEqual(mutations, [['id', 'b'], ['version', 2], ['updated_at', 'later'],
    ['notification_id', 'b'], ['notification_version', 2], ['channel', 'email']]);
});
