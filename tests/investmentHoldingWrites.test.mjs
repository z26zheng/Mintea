import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const loader = new URL('../packages/core/src/db/holdings.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === loader && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { saveInvestmentHolding } = await import(loader);
hooks.deregister();

const input = {
  accountId: 'brokerage', currency: 'USD', requestId: 'holding-create-request-01',
  fields: { name: 'Index fund', ticker: null, asset_class: 'fund', quantity_micros: 1_000_000,
    unit_price_micros: 2_000_000, price_as_of: '2026-12-21', cost_basis_cents: null },
};
const saved = { ...input.fields, account_id: input.accountId, currency: input.currency, create_request_id: input.requestId };
const mismatch = { code: 'MTH01', message: 'The account currency changed. Reopen the holding editor and review the amounts.' };

function client(write, previous) {
  const requests = [];
  return {
    requests,
    from(table) {
      assert.equal(table, 'investment_holdings');
      const filters = [];
      let result = previous;
      const request = {
        upsert(payload, options) {
          requests.push({ payload, options });
          result = write;
          return request;
        },
        select() { return request; },
        eq(key, value) { filters.push([key, value]); return request; },
        async maybeSingle() {
          if (filters.length) requests.push(filters);
          return { error: null, data: null, ...result };
        },
      };
      return request;
    },
  };
}

test('manual holding creation passes the reviewed denomination into the insert', async () => {
  const service = client({ data: saved });
  assert.equal(await saveInvestmentHolding(service, input), saved);
  assert.deepEqual(service.requests, [{ payload: saved,
    options: { onConflict: 'account_id,create_request_id', ignoreDuplicates: true } }]);
});

test('a currency change permits only an exact replay of a previously saved holding', async () => {
  const service = client({ error: mismatch }, { data: saved });
  assert.equal(await saveInvestmentHolding(service, input), saved);
  assert.deepEqual(service.requests[1], [['account_id', input.accountId], ['create_request_id', input.requestId]]);
  await assert.rejects(saveInvestmentHolding(client({ error: mismatch }), input), { code: mismatch.code, message: mismatch.message });
  await assert.rejects(saveInvestmentHolding(client({ error: mismatch }, { data: { ...saved, currency: 'CAD' } }), input),
    /already saved/);
  await assert.rejects(saveInvestmentHolding(client({ error: mismatch }, { data: { ...saved, name: 'Different fund' } }), input),
    /already saved/);
});
