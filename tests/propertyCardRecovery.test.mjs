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

function propertyCard({ estimateError, refetch, monthly = false, externalLookups = true } = {}) {
  const state = [];
  const writes = [];
  const estimates = [];
  const stops = [];
  const property = { data: { address_line: 'Example Street', updated_at: firstRevision,
    rentcast_consent_at: monthly ? firstRevision : null } };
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
      externalPropertyLookupsOpen: externalLookups,
      EdgeFunctionResponseError: EstimateResponseError,
      propertyQuery: () => 'property', profileQuery: () => 'profile', isManualAccountCurrency: () => true,
      equityGain: noop, valuationRange: noop, propertyAddress: (row) => row.address_line,
      manualAccountAmountInput: (value) => String(value / 100), parseManualAccountAmount: (value) => Number(value) * 100,
      refreshPropertyValue: async (_client, selection) => {
        estimateCalls += 1;
        estimates.push(selection);
        assert.equal(selection.expectedRevision, property.data.updated_at);
        if (estimateError) throw estimateError;
        return { refreshed: 1, failed: 0, deferred: 0 };
      },
      disablePropertyAutoValuation: async (_client, scope) => {
        stops.push(scope);
        property.data.rentcast_consent_at = null;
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
    const text = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string') { text.push(element); return; }
      if (!element?.props) return;
      if (element.props.label) controls.set(element.props.label, element.props);
      visit(element.props.children);
    }
    visit(exports.PropertyCard({ account, disabled: false, onState: noop, confirmReset: (run) => run() }));
    controls.text = text.join(' ');
    return controls;
  }
  return { render, writes, estimates, stops, settle: () => mutation, estimateCalls: () => estimateCalls };
}

test('the installed hold keeps the last value, manual edit and existing withdrawal available', async () => {
  const card = propertyCard({ monthly: true, externalLookups: false });
  const view = card.render();
  assert.ok(view.has('Monthly estimates paused'));
  assert.ok(view.has('Set value manually'));
  assert.equal(view.has('Get a RentCast estimate'), false);
  view.get('Turn off monthly estimates').onPress();
  await card.settle();
  assert.deepEqual(card.stops, [{ accountId: account.id, householdId: account.household_id }]);
  assert.equal(card.estimateCalls(), 0);
  assert.equal(card.render().has('Monthly estimates paused'), false);
  assert.match(card.render().text, /Property estimates are paused/);
});

test('an owner without a current grant sees only manual and one-time property values', async () => {
  const card = propertyCard();
  assert.ok(card.render().has('Set value manually'));
  assert.equal(card.render().has('Monthly estimates on'), false);
  card.render().get('Get a RentCast estimate').onPress();
  const review = card.render();
  assert.match(review.text, /Monthly estimates are currently unavailable/);
  assert.equal([...review.keys()].some(label => /monthly/i.test(label)), false);
  review.get('Send address for one estimate').onPress();
  await card.settle();
  assert.deepEqual(card.estimates, [{ accountId: account.id, expectedRevision: firstRevision, monthly: false }]);
  assert.equal(card.render().has('Monthly estimates on'), false);
  assert.deepEqual(card.stops, []);
});

test('an existing monthly grant retains its independent stop action without sending another estimate', async () => {
  const card = propertyCard({ monthly: true });
  assert.ok(card.render().has('Monthly estimates on'));
  card.render().get('Get a RentCast estimate').onPress();
  assert.ok(card.render().has('Send address once and stop monthly estimates'));
  assert.ok(card.render().has('Send address and keep monthly estimates'));
  card.render().get('Cancel RentCast request').onPress();
  card.render().get('Turn off monthly estimates').onPress();
  await card.settle();
  assert.deepEqual(card.stops, [{ accountId: account.id, householdId: account.household_id }]);
  assert.equal(card.estimateCalls(), 0);
  assert.equal(card.render().has('Monthly estimates on'), false);
  assert.equal(card.render().has('Turn off monthly estimates'), false);
});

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
