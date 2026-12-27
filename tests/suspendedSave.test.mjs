import assert from 'node:assert/strict';
import test from 'node:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';

// The privacy and revalidation screens use React Activity. Hiding an editor
// drops useSyncExternalStore's subscription but preserves its observer.
for (const settleWhileHidden of [true, false]) {
  for (const success of [true, false]) {
    test(`a suspended editor sees a ${success ? 'saved' : 'rejected'} mutation that settles ${settleWhileHidden ? 'before' : 'after'} returning`, async (t) => {
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false, gcTime: 0 } } });
      const calls = [];
      const pending = Promise.withResolvers();
      const save = new MutationObserver(client, {
        mutationFn: (request) => {
          calls.push(request);
          return calls.length === 1 ? pending.promise : Promise.resolve('second receipt');
        },
      });
      let unsubscribe = save.subscribe(() => {});
      t.after(() => { unsubscribe(); client.clear(); });
      const request = { requestId: 'original request' };
      const response = save.mutate(request);
      assert.ok(save.getCurrentResult().isPending);
      unsubscribe();
      if (!settleWhileHidden) unsubscribe = save.subscribe(() => {});
      const failure = new Error('Could not record the transaction.');
      if (success) {
        pending.resolve('receipt');
        assert.equal(await response, 'receipt');
      } else {
        pending.reject(failure);
        await assert.rejects(response, failure);
      }
      if (settleWhileHidden) unsubscribe = save.subscribe(() => {});
      const result = save.getCurrentResult();
      assert.equal(result.status, success ? 'success' : 'error');
      assert.equal(result.variables, request);
      assert.equal(result.data, success ? 'receipt' : undefined);
      assert.equal(result.error, success ? null : failure);
      assert.deepEqual(calls, [request]);
      result.reset();
      assert.ok(save.getCurrentResult().isIdle);
      const next = success ? { requestId: 'second purchase' } : request;
      await save.mutate(next);
      assert.deepEqual(calls, [request, next]);
      assert.equal(save.getCurrentResult().data, 'second receipt');
    });
  }
}
