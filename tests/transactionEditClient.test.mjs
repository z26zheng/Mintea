import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const root = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(context.parentURL?.startsWith(root) && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { fetchTransactionEditorContext, fetchTransactionEditorSnapshot, saveTransactionEdit, moveManualTransaction, prepareManualTransactionMove } =
  await import(new URL('db/transactionEditor.ts', root));
hooks.deregister();

const entry = { id: 'entry', updated_at: 'reviewed-revision' };
const context = { audience_stamp: 'a'.repeat(64), tag_ids: ['tag'], counterpart_updated_at: 'other-revision' };

test('moving a transaction passes the write deadline to the reviewed request', async () => {
  const { signal } = new AbortController();
  const move = { id: entry.id, revision: entry.updated_at, requestId: 'original-request',
    target: { source_id: 'from', source_revision: 'old-source', destination_id: 'to', destination_revision: 'old-destination' } };
  const client = { rpc(name, args) {
    assert.equal(name, 'move_manual_transaction_v2');
    assert.deepEqual(args, {
      p_id: entry.id, p_revision: entry.updated_at, p_request_id: move.requestId, p_source_id: 'from',
      p_source_revision: 'old-source', p_destination_id: 'to', p_destination_revision: 'old-destination',
    });
    return { abortSignal(current) {
      assert.equal(current, signal);
      return Promise.resolve({ data: entry.id, error: null });
    } };
  } };
  assert.equal(await moveManualTransaction(client, move, signal), entry.id);
});

test('move review requests a server ID for exactly the selected transaction and account versions', async () => {
  const { signal } = new AbortController();
  const selection = { id: entry.id, revision: entry.updated_at,
    target: { review_generation: 3, source_id: 'from', source_revision: 'old-source', destination_id: 'to', destination_revision: 'old-destination' } };
  const client = { rpc(name, args) {
    assert.equal(name, 'prepare_manual_transaction_move');
    assert.deepEqual(args, { p_review_generation: 3,
      p_id: entry.id, p_revision: entry.updated_at, p_source_id: 'from', p_source_revision: 'old-source',
      p_destination_id: 'to', p_destination_revision: 'old-destination',
    });
    return { abortSignal(current) {
      assert.equal(current, signal);
      return Promise.resolve({ data: 'issued-by-server', error: null });
    } };
  } };
  assert.deepEqual(await prepareManualTransactionMove(client, selection, signal), { ...selection, requestId: 'issued-by-server' });
  for (const review_generation of [undefined, null, '3', -1, 1.5, 2_147_483_647, 2_147_483_648]) {
    await assert.rejects(prepareManualTransactionMove(client,
      { ...selection, target: { ...selection.target, review_generation } }, signal), { code: '40001' });
  }
});

test('retired moves require a new review and an unexpected returned transaction is never a success', async () => {
  const { signal } = new AbortController();
  const review = { id: entry.id, revision: entry.updated_at, requestId: 'issued-by-server',
    target: { review_generation: 0, source_id: 'from', source_revision: 'old-source', destination_id: 'to', destination_revision: 'old-destination' } };
  const client = (data, error = null) => ({ rpc: () => ({ abortSignal: async () => ({ data, error }) }) });
  for (const run of [prepareManualTransactionMove, moveManualTransaction]) {
    await assert.rejects(run(client(null), review, signal), { code: '40001' });
    await assert.rejects(run(client(null, { message: 'Denied', code: '42501' }), review, signal), { code: '42501' });
  }
  await assert.rejects(moveManualTransaction(client('other-entry'), review, signal), /Could not confirm/);
});

function fixture() {
  const calls = [];
  return { calls, rpc(name, args) {
    const call = { name, args };
    calls.push(call);
    return {
      abortSignal(signal) { call.signal = signal; return this; },
      async single() {
        if (name === 'transaction_editor_context') return { data: { tag_ids: context.tag_ids }, error: null };
        return { data: { transaction: entry, context }, error: null };
      },
    };
  } };
}

test('context-only readers get the reviewed audience required by the editor, including on bank transactions', async () => {
  const client = fixture();
  const reviewed = await fetchTransactionEditorContext(client, entry.id);
  assert.deepEqual(reviewed, context);
  await saveTransactionEdit(client, entry, reviewed, { notes: 'Groceries' });
  assert.deepEqual(client.calls.map(({ name }) => name), ['read_reviewed_transaction_edit_snapshot', 'save_reviewed_transaction_edit']);
  assert.deepEqual(client.calls[0].args, { p_transaction_id: entry.id });
  assert.equal(client.calls[1].args.p_expected_audience_stamp, context.audience_stamp);
  assert.equal(client.calls[1].args.p_expected_counterpart_updated_at, context.counterpart_updated_at);
  assert.equal(client.calls[1].args.p_expected_updated_at, entry.updated_at);
});

test('full reads forward cancellation and saves never fetch a replacement audience for an old review', async () => {
  const client = fixture();
  const signal = new AbortController().signal;
  assert.deepEqual(await fetchTransactionEditorSnapshot(client, entry.id, signal), { transaction: entry, context });
  assert.equal(client.calls[0].signal, signal);
  for (const audience_stamp of [undefined, '', 'invalid']) {
    await assert.rejects(saveTransactionEdit(client, entry, { ...context, audience_stamp }, { notes: 'Private' }), { code: '22023' });
  }
  assert.equal(client.calls.length, 1);
});
