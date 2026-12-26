import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const sourceRoot = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { fetchPlaidRestorePreview, restorePlaidField } = await import(new URL('db/plaidRestore.ts', sourceRoot));
hooks.deregister();

const id = (suffix) => `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;
const originalRevision = '2026-12-22T22:00:00.123456+00:00';
const savedRevision = '2026-12-22T22:00:00.123457+00:00';
const before = () => ({
  transaction: {
    id: id(1), household_id: id(2), account_id: id(3), plaid_transaction_id: 'plaid-ref',
    date: '2026-12-20', authorized_date: '2026-12-19', amount_cents: -4200, currency: 'USD',
    merchant_id: id(4), description: 'Saved description', original_description: 'Bank description', category_id: id(5),
    notes: 'Keep this note', is_pending: false, is_hidden: false, needs_review: true, date_overridden: true,
    amount_overridden: true, category_overridden: true, review_overridden: false, merchant_overridden: true,
    deleted_at: null, parent_id: null, has_splits: false, split_position: null, plaid_split_adjustment: false,
    transfer_pair_id: null, plaid_category: { primary: 'FOOD_AND_DRINK', detailed: 'COFFEE' },
    created_at: '2026-12-20T11:30:00Z', updated_at: originalRevision,
  },
  context: {
    tag_ids: [id(6), id(7)], rule_id: null, rule_updated_at: null, rule_enabled: false,
    counterpart_updated_at: null, manually_recorded_pair: false,
  },
});

const date = { transaction_id: id(1), transaction_revision: originalRevision, observation_revision: id(8),
  observed_at: '2026-12-21T10:00:00Z', saved_date: '2026-12-20', bank_date: '2026-12-21' };
const amount = { transaction_id: id(1), transaction_revision: originalRevision, observation_revision: id(8),
  observed_at: date.observed_at, saved_amount_cents: -4200, bank_amount_cents: -6500, currency: 'USD' };

function mock(...responses) {
  const calls = [];
  return { calls, rpc(name, args) {
    const call = { name, args, executions: 0 };
    calls.push(call);
    return {
      retry(enabled) { call.retry = enabled; return this; },
      abortSignal(signal) { call.signal = signal; return this; },
      then(resolve) {
        call.executions++;
        assert.ok(responses.length, 'Unexpected RPC invocation');
        return Promise.resolve(responses.shift()).then(resolve);
      },
    };
  } };
}

const response = (data) => ({ data, error: null });
const argumentsForPreview = { p_transaction_id: id(1), p_expected_updated_at: originalRevision };
const argumentsForRestore = { ...argumentsForPreview, p_expected_observation_revision: id(8) };

test('date and amount restore send only reviewed revisions and return the verified snapshot', async () => {
  for (const [field, row, rpc, patch] of [
    ['date', date, 'plaid_posted_date', { date: date.bank_date, date_overridden: false }],
    ['amount', amount, 'plaid_amount', { amount_cents: amount.bank_amount_cents, amount_overridden: false }],
  ]) {
    const baseline = before();
    const saved = before();
    Object.assign(saved.transaction, patch, { updated_at: savedRevision, plaid_category: { detailed: 'COFFEE', primary: 'FOOD_AND_DRINK' } });
    saved.context.tag_ids.reverse();
    const client = mock(response([row]), response([saved]));
    const { signal } = new AbortController();
    const preview = await fetchPlaidRestorePreview(client, field, baseline, signal);
    assert.equal(preview.field, field);
    assert.equal(preview.transactionRevision, originalRevision);
    assert.notEqual(preview.baseline, baseline);
    if (field === 'date') assert.deepEqual([preview.savedDate, preview.bankDate], [date.saved_date, date.bank_date]);
    else assert.deepEqual([preview.savedAmountCents, preview.bankAmountCents, preview.currency], [-4200, -6500, 'USD']);

    // A mutable editor can continue without changing the saved review evidence.
    baseline.transaction.notes = 'Unsaved note';
    baseline.context.tag_ids.push(id(9));
    assert.deepEqual(await restorePlaidField(client, preview), saved);
    assert.deepEqual(client.calls, [
      { name: `preview_${rpc}_restore`, args: argumentsForPreview, executions: 1, retry: false, signal },
      { name: `restore_${rpc}`, args: argumentsForRestore, executions: 1, retry: false },
    ]);
  }
});

test('a missing or ineligible preview is unavailable and an equal bank value can clear the override', async () => {
  const ordinary = before();
  ordinary.transaction.amount_overridden = false;
  assert.equal(await fetchPlaidRestorePreview(mock(), 'amount', ordinary), null);
  const income = before();
  income.transaction.amount_cents = 4200;
  assert.equal(await fetchPlaidRestorePreview(mock(), 'amount', income), null);
  assert.equal(await fetchPlaidRestorePreview(mock(response([])), 'date', before()), null);
  assert.equal((await fetchPlaidRestorePreview(mock(response([{ ...date, bank_date: date.saved_date }])), 'date', before())).bankDate,
    date.saved_date);
});

test('preview rejects mixed, stale or malformed evidence without retrying', async () => {
  for (const [field, rows] of [
    ['date', [date, date]], ['date', [null]], ['date', { ...date }],
    ['date', [{ ...date, transaction_id: id(10) }]], ['date', [{ ...date, observation_revision: 'missing' }]],
    ['date', [{ ...date, transaction_revision: savedRevision }]], ['date', [{ ...date, observed_at: 'yesterday' }]],
    ['date', [{ ...date, observed_at: '2026-02-31T00:00:00Z' }]], ['date', [{ ...date, saved_date: '2026-12-21' }]],
    ['date', [{ ...date, bank_date: '1899-12-31' }]], ['date', [{ ...date, bank_date: '2026-02-29' }]],
    ['amount', [{ ...amount, saved_amount_cents: -4100 }]], ['amount', [{ ...amount, bank_amount_cents: -0.5 }]],
    ['amount', [{ ...amount, bank_amount_cents: -9007199254740992 }]], ['amount', [{ ...amount, bank_amount_cents: '-6500' }]],
    ['amount', [{ ...amount, bank_amount_cents: 6500 }]], ['amount', [{ ...amount, bank_amount_cents: 0 }]],
    ['amount', [{ ...amount, currency: 'EUR' }]], ['amount', [{ ...amount, currency: 'usd' }]],
  ]) {
    const client = mock(response(rows));
    await assert.rejects(fetchPlaidRestorePreview(client, field, before()), /Could not verify these bank details/);
    assert.equal(client.calls[0].executions, 1);
    assert.equal(client.calls[0].retry, false);
  }
});

test('a restore accepts the current context when automation was created, disabled, or removed independently', async () => {
  const enabled = { rule_id: id(9), rule_updated_at: originalRevision, rule_enabled: true };
  const disabled = { ...enabled, rule_updated_at: savedRevision, rule_enabled: false };
  const absent = { rule_id: null, rule_updated_at: null, rule_enabled: false };

  for (const [field, row, patch] of [
    ['date', date, { date: date.bank_date, date_overridden: false }],
    ['amount', amount, { amount_cents: amount.bank_amount_cents, amount_overridden: false }],
  ]) {
    for (const [originalRule, currentRule] of [[absent, enabled], [enabled, disabled], [enabled, absent]]) {
      const baseline = before();
      Object.assign(baseline.context, originalRule);
      const saved = before();
      Object.assign(saved.transaction, patch, { updated_at: savedRevision });
      Object.assign(saved.context, currentRule);
      const client = mock(response([row]), response([saved]));
      const preview = await fetchPlaidRestorePreview(client, field, baseline);
      assert.deepEqual(await restorePlaidField(client, preview), saved);
    }
  }
});

test('restore rejects an unreviewed request or an uncertain snapshot and exposes stale RPC errors', async () => {
  const preview = await fetchPlaidRestorePreview(mock(response([date])), 'date', before());
  await assert.rejects(restorePlaidField(mock(), { ...preview, savedDate: '2026-12-19' }), /Could not verify these bank details/);

  const valid = before();
  Object.assign(valid.transaction, { date: date.bank_date, date_overridden: false, updated_at: savedRevision });
  for (const returned of [null, [], [valid, valid], [null],
    [{ ...valid, transaction: { ...valid.transaction, date_overridden: true } }],
    [{ ...valid, transaction: { ...valid.transaction, date: date.saved_date } }],
    [{ ...valid, transaction: { ...valid.transaction, amount_cents: -99 } }],
    [{ ...valid, transaction: { ...valid.transaction, account_id: id(99) } }],
    [{ ...valid, transaction: { ...valid.transaction, updated_at: originalRevision } }],
    [{ ...valid, transaction: { ...valid.transaction, updated_at: '2026-12-22T23:00:00.123455+01:00' } }],
    [{ ...valid, transaction: { ...valid.transaction, notes: 'Different note' } }],
    [{ ...valid, transaction: { ...valid.transaction, transfer_pair_id: id(99) } }],
    [{ ...valid, context: { ...valid.context, tag_ids: [id(6)] } }],
    [{ ...valid, context: { ...valid.context, tag_ids: [id(6), id(7), id(7)] } }],
    [{ ...valid, context: { ...valid.context, counterpart_updated_at: savedRevision } }],
    [{ ...valid, context: { ...valid.context, manually_recorded_pair: true } }],
    [{ ...valid, context: { ...valid.context, rule_id: 'invalid', rule_updated_at: savedRevision } }],
    [{ ...valid, context: { ...valid.context, rule_id: id(9), rule_updated_at: 'yesterday' } }],
    [{ ...valid, context: { ...valid.context, rule_id: id(9), rule_updated_at: savedRevision, rule_enabled: 'true' } }],
    [{ ...valid, context: { ...valid.context, rule_id: id(9), rule_updated_at: null } }],
    [{ ...valid, context: { ...valid.context, rule_id: null, rule_updated_at: savedRevision } }],
    [{ ...valid, context: { ...valid.context, rule_id: null, rule_enabled: true } }],
  ]) {
    const client = mock(response(returned));
    await assert.rejects(restorePlaidField(client, preview), /Could not confirm the restored activity/);
    assert.equal(client.calls[0].executions, 1);
    assert.equal(client.calls[0].retry, false);
  }

  const stale = mock({ data: null, error: { code: '40001', message: 'The saved activity or bank date changed.' } });
  await assert.rejects(restorePlaidField(stale, preview), { code: '40001' });
  assert.equal(stale.calls[0].executions, 1);
});
