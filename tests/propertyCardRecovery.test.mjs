import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/PropertyCard.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
);
const load = new Function('require', 'exports', outputText);
const account = { id: 'property', household_id: 'home', owner_user_id: 'owner', currency: 'USD', current_balance_cents: 100000 };
const firstRevision = '2026-12-22T00:00:00.000001Z';
const newRevision = '2026-12-22T00:00:00.000002Z';

class EstimateResponseError extends Error {
  constructor(code, message = 'The estimate allowance is exhausted.') { super(message); this.code = code; }
}

function propertyCard({ estimateError, refetch }) {
  const state = [];
  const writes = [];
  const property = { data: { address_line: 'Example Street', updated_at: firstRevision } };
  let index = 0;
  let estimateCalls = 0;
  let mutation = Promise.resolve();
  const action = { isPending: false, isError: false, error: null };
  const noop = () => {};
  const node = (type, props) => ({ type, props });
  const hosts = new Proxy({}, { get: (_, key) => key });
  const modules = {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (value) => { state[slot] = value; }];
      },
      useRef(value) { return state[index++] ??= { current: value }; },
      useEffect: noop,
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    '@tanstack/react-query': {
      useQuery: (query) => query === 'property' ? property : {},
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => ({ ...action,
        reset() { Object.assign(action, { isError: false, error: null }); },
        mutate(value) {
          action.isPending = true;
          mutation = (async () => {
            try {
              await options.onSuccess(await options.mutationFn(value), value);
            } catch (error) {
              Object.assign(action, { isError: true, error });
              options.onError(error, value);
            } finally {
              action.isPending = false;
              options.onSettled();
            }
          })();
        },
      }),
    },
    '@mintea/core': {
      EdgeFunctionResponseError: EstimateResponseError,
      propertyQuery: () => 'property', profileQuery: () => 'profile', isManualAccountCurrency: () => true,
      equityGain: noop, valuationRange: noop, propertyAddress: (row) => row.address_line,
      manualAccountAmountInput: (value) => String(value / 100), parseManualAccountAmount: (value) => Number(value) * 100,
      refreshPropertyValue: async (_client, { expectedRevision }) => {
        estimateCalls += 1;
        assert.equal(expectedRevision, property.data.updated_at);
        throw estimateError;
      },
      setPropertyValue: async (_client, value) => { writes.push(value); },
    },
    '../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'owner' } } }) },
    '../lib/manualAccountEntry': { normalizeOpeningBalance: (value) => value },
    '../lib/requestDeadline': { withRequestDeadline },
  };
  property.refetch = async (options) => {
    const updatedAt = await refetch(options);
    property.data = { ...property.data, updated_at: updatedAt };
    return { data: property.data };
  };
  const exports = {};
  load((name) => modules[name] ?? hosts, exports);

  function render() {
    index = 0;
    const controls = new Map();
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      if (element.props.label) controls.set(element.props.label, element.props);
      visit(element.props.children);
    }
    visit(exports.PropertyCard({ account, disabled: false, onState: noop, confirmReset: (run) => run() }));
    return controls;
  }
  return { render, writes, settle: () => mutation, estimateCalls: () => estimateCalls };
}

test('an uncertain estimate needs a successful property reload even after closing consent', async () => {
  let reads = 0;
  const card = propertyCard({ estimateError: new Error('Estimate reply was lost.'), refetch: async (options) => {
    assert.equal(options.throwOnError, true);
    if (++reads === 1) throw new Error('Property read failed.');
    return newRevision;
  } });
  card.render().get('Get a RentCast estimate').onPress();
  card.render().get('Send address for one estimate').onPress();
  await card.settle();
  card.render().get('Cancel RentCast request').onPress();
  assert.equal(card.render().get('Get a RentCast estimate').disabled, true);
  assert.equal(card.render().get('Set value manually').disabled, false);

  for (const disabled of [true, false]) {
    card.render().get('Reload property').onPress();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(card.render().get('Get a RentCast estimate').disabled, disabled);
  }
  assert.equal(card.estimateCalls(), 1);
});

test('a confirmed provider pause does not require reloading a saved property', async () => {
  const card = propertyCard({ estimateError: new EstimateResponseError('paused', 'RentCast estimates are unavailable. Enter the property value manually.') });
  card.render().get('Get a RentCast estimate').onPress();
  card.render().get('Send address for one estimate').onPress();
  await card.settle();
  assert.equal(card.render().has('Reload property'), false);
  assert.equal(card.render().get('Set value manually').disabled, false);

  card.render().get('Cancel RentCast request').onPress();
  assert.equal(card.render().get('Get a RentCast estimate').disabled, false);
  assert.equal(card.estimateCalls(), 1);
});

test('a confirmed cost denial allows a manual value without a property reload', async () => {
  const card = propertyCard({ estimateError: new EstimateResponseError('limited') });
  card.render().get('Get a RentCast estimate').onPress();
  card.render().get('Send address for one estimate').onPress();
  await card.settle();
  card.render().get('Set value manually').onPress();
  card.render().get('Property value (USD)').onChangeText('1200');
  card.render().get('Save manual value').onPress();
  await card.settle();
  assert.deepEqual(card.writes, [{ accountId: 'property', householdId: 'home', valueCents: 120000, expectedUpdatedAt: firstRevision }]);
});
