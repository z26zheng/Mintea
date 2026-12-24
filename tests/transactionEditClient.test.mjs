import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const root = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(context.parentURL?.startsWith(root) && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { fetchTransactionEditorContext, fetchTransactionEditorSnapshot, saveTransactionEdit } =
  await import(new URL('db/transactionEditor.ts', root));
hooks.deregister();

const entry = { id: 'entry', updated_at: 'reviewed-revision' };
const context = { audience_stamp: 'a'.repeat(64), tag_ids: ['tag'], counterpart_updated_at: 'other-revision' };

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
