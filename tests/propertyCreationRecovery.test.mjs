import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as recovery from '../apps/mintea/lib/accountCreationRecovery.ts';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { firstInvalidAddressField } from '../packages/core/src/domain/property.ts';

const scope = { viewerId: 'owner', householdId: 'household' };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function storage() {
  const map = new Map();
  return {
    map,
    async getItem(key) { return map.get(key) ?? null; },
    async updateIfCurrent(key, matches, updates) {
      if (!matches(map.get(key) ?? null)) return false;
      for (const [name, value] of updates) map.set(name, value);
      return true;
    },
    async removeIfCurrent(key, matches) {
      if (!matches(map.get(key) ?? null)) return false;
      map.delete(key);
      return true;
    },
  };
}

test('property recovery stores only an expiring opaque key and cannot replace another pending attempt', async () => {
  const disk = storage();
  let time = Date.now();
  const store = recovery.createAccountRecoveryStore(disk, 'property', () => time);
  const first = recovery.newAccountCreationAttempt('property-for-recovery-001', time);
  const second = recovery.newAccountCreationAttempt('property-for-recovery-002', time);
  assert.deepEqual(await Promise.all([store.reserve(scope, first), store.reserve(scope, second)]), [true, false]);
  assert.deepEqual([...disk.map.values()].map(JSON.parse), [first]);
  const manualStore = recovery.createAccountRecoveryStore(disk, 'manual-account', () => time);
  assert.equal(await manualStore.read(scope), null);
  assert.equal(await manualStore.reserve(scope, second), true);
  assert.deepEqual(await store.read(scope), first);
  assert.deepEqual(await manualStore.read(scope), second);
  assert.equal(await store.read({ ...scope, viewerId: 'other' }), null);
  assert.equal(await store.read({ ...scope, householdId: 'other' }), null);
  assert.equal(await store.forget(scope, second), false);
  assert.deepEqual(await store.read(scope), first);
  time = first.expiresAt + 1;
  assert.equal(await store.read(scope), null);
  const next = recovery.newAccountCreationAttempt(second.requestId, time);
  assert.equal(await store.reserve(scope, next), true);
  assert.equal(await store.forget(scope, first), false);
  assert.equal(await store.forget(scope, next), true);
});

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/app/account/new-property.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const run = new Function('require', 'exports', 'requestAnimationFrame', outputText);

function propertyForm(disk, { capture, read, invalidateQueries, preview, externalLookups = true } = {}) {
  const slots = [];
  const effects = [];
  let nextSlot;
  let nextEffect;
  let pendingRead;
  let work;
  let completed = false;
  let viewer = scope.viewerId;
  let session = {};
  const calls = { saves: [], checks: [], writeSignals: [], previews: [] };
  const action = { isPending: false };
  const metadata = { isPending: true };
  const empty = () => {};
  const node = (type, props) => ({ type, props });
  const client = { from(table) {
    const options = {};
    const query = {
      select(fields) { options.fields = fields; return query; },
      eq(field, value) { options[field] = value; return query; },
      is(field, value) { options[field] = value; return query; },
      filter(field, condition, value) { options[field] = [condition, value]; return query; },
      abortSignal(signal) { options.signal = signal; return query; },
      async maybeSingle() {
        calls.checks.push([table, options]);
        return read ? read(options) : { data: null };
      },
    };
    return query;
  } };
  const modules = {
    react: {
      useState(initial) {
        const index = nextSlot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useRef(initial) { return slots[nextSlot++] ??= { current: initial }; },
      useEffect: empty,
      useLayoutEffect(effect, deps) {
        const at = nextEffect++;
        const previous = effects[at];
        if (previous?.deps.every((value, index) => value === deps[index])) return;
        previous?.dispose?.();
        effects[at] = { deps, dispose: effect() };
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Keyboard: { dismiss: empty }, ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true },
      useQuery: ({ queryKey, queryFn }) => {
        if (queryKey[0] === 'profile') return { isSuccess: true, isFetchedAfterMount: true,
          data: { id: viewer, household_id: scope.householdId, timezone: 'UTC' } };
        pendingRead = async () => {
          try { Object.assign(metadata, { data: await queryFn(), isPending: false, isError: false }); }
          catch { Object.assign(metadata, { isPending: false, isError: true }); }
          return { ...metadata, isSuccess: !metadata.isError };
        };
        return { ...metadata, refetch: pendingRead };
      },
      useQueryClient: () => ({ setQueryData: (_key, data) => { metadata.data = data; }, invalidateQueries: invalidateQueries ?? (async () => {}) }),
      useMutation: (options) => ({ ...action, reset: () => { action.error = undefined; }, mutate(variables) {
        Object.assign(action, { isPending: true, variables, error: undefined });
        work = async () => {
          try { await options.onSuccess(await options.mutationFn(variables), variables); }
          catch (error) { action.error = error; await options.onError(error, variables); }
          finally { action.isPending = false; options.onSettled(); }
        };
      } }),
    },
    '@mintea/core': {
      externalPropertyLookupsOpen: externalLookups,
      profileQuery: () => ({ queryKey: ['profile'] }), firstInvalidAddressField,
      parseManualAccountAmount: (amount) => Number(amount) * 100, parsePropertyMeasurement: () => 0, PROPERTY_TYPES: [],
      async createProperty(_client, input, signal) { calls.saves.push(input); calls.writeSignals.push(signal); return capture?.(input, signal); },
      async previewPropertyValue(_client, input, signal) { calls.previews.push({ input, signal }); return preview(input, signal); },
    },
    '../../lib/auth': { useAuth: () => ({ client, session: { user: { id: viewer } }, queryViewer: viewer, sessionScope: session }) },
    '../../lib/familyLaunchScope': familyLaunchScope,
    '../../lib/accountCreationRecovery': recovery,
    '../../lib/useAccountSaveFocus': { useAccountSaveFocus: () => ({ request: empty }) },
    '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/sessionStorage': { sessionStorage: disk },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-24' },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode: empty },
    '../../lib/manualAccountEntry': { normalizeOpeningBalance: (value) => value },
    '../../lib/accountAccessBoundary': { useAccountFormReceipt: () => ({ completed, finish: () => { completed = true; }, take: empty, takeCreation: empty }) },
    '../../components/family/NewAccountAudience': { NewAccountAudience: 'NewAccountAudience', useNewAccountAudience: () => ({}) },
    '../../components/useDraftExit': { useDraftExit: () => ({}) },
    '../../lib/useDismiss': { useDismiss: () => empty },
  };
  const exports = {};
  const host = new Proxy({}, { get: (_, key) => key });
  run((name) => modules[name] ?? host, exports, (callback) => callback());
  function render() {
    nextSlot = 0;
    nextEffect = 0;
    const elements = [];
    const text = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string') { text.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports.default());
    return { elements, text: text.join(' '), get: (label) => elements.find(({ props }) =>
      props.label === label || props.accessibilityLabel === label)?.props };
  }
  return {
    calls, render, load: () => pendingRead(), settle: () => work(),
    get completed() { return completed; },
    changeViewer(id) { viewer = id; session = {}; metadata.data = undefined; },
  };
}

function fillProperty(form, { state = 'WA', postalCode = '98101' } = {}) {
  const fields = form.render();
  fields.get('Property name').onChangeText('Fictional test home');
  fields.get('Street address').onChangeText('Fictional test street');
  fields.get('City').onChangeText('Fictional test city');
  fields.get('State (two letters)').onChangeText(state);
  fields.get('ZIP code').onChangeText(postalCode);
  fields.get('Property value (USD)').onChangeText('250000');
}

test('property entry explains its U.S. address and USD limits before offering a manual CAD alternative', async () => {
  const form = propertyForm(storage(), { externalLookups: false });
  const initial = form.render();
  assert.equal(initial.elements.find(({ type }) => type === 'ModalHeader').props.subtitle, 'U.S. addresses only · USD values');
  const note = initial.elements.findIndex(({ props }) =>
    typeof props.children === 'string' && props.children.includes('For a Canadian property'));
  const firstField = initial.elements.findIndex(({ type }) => type === 'Field');
  assert.ok(note >= 0 && note < firstField);
  assert.match(initial.text, /Accounts and choose Add manual account\. Choose Other asset and set the currency to CAD/);

  await form.load();
  fillProperty(form, { state: 'ON', postalCode: 'M5V 1A1' });
  form.render().get('Add property').onPress();
  assert.match(form.render().text, /Enter the street, city, valid US state code, and ZIP code/);
  assert.deepEqual(form.calls.saves, []);
  assert.deepEqual(form.calls.previews, []);
});

test('typing and manually saving a property leaves address and estimate providers unused during the hold', async () => {
  const form = propertyForm(storage(), { externalLookups: false });
  form.render();
  await form.load();
  fillProperty(form);
  const view = form.render();
  assert.match(view.text, /Address lookup and property estimates are paused/);
  assert.equal(view.get('Look up address (optional)'), undefined);
  assert.equal(view.get('Send address to RentCast'), undefined);
  assert.match(view.text, /Only you can see this property/);
  view.get('Add property').onPress();
  await form.settle();
  assert.deepEqual(form.calls.previews, []);
  assert.equal(form.calls.saves.length, 1);
  assert.equal(form.calls.saves[0].estimatedValueCents, 25_000_000);
  assert.equal(form.calls.saves[0].estimate, undefined);
  assert.equal(form.calls.saves[0].visibility, 'private');
  assert.equal(form.calls.saves[0].monthly, false);
});

test('a one-time RentCast preview saves its value without offering or requesting monthly access', async () => {
  const estimate = { priceCents: 31_000_000, lowCents: null, highCents: null };
  const form = propertyForm(storage(), { preview: async () => estimate });
  form.render();
  await form.load();
  fillProperty(form);
  form.render().get('Send address to RentCast').onPress();
  await flush();
  form.render().get('Use RentCast estimate').onPress();
  const selected = form.render();
  assert.match(selected.text, /Monthly estimates are unavailable for new properties/);
  assert.equal(selected.get('Allow monthly RentCast estimates'), undefined);
  selected.get('Add property').onPress();
  await form.settle();
  assert.equal(form.calls.previews.length, 1);
  assert.equal(form.calls.saves.length, 1);
  assert.equal(form.calls.saves[0].estimatedValueCents, estimate.priceCents);
  assert.deepEqual(form.calls.saves[0].estimate, estimate);
  assert.equal(form.calls.saves[0].monthly, false);
});

test('an unavailable estimate keeps the typed value and rapid presses use one request', async () => {
  const response = Promise.withResolvers();
  const form = propertyForm(storage(), { preview: () => response.promise });
  form.render();
  await form.load();
  fillProperty(form);
  const start = form.render().get('Send address to RentCast');
  start.onPress();
  start.onPress();
  assert.equal(form.calls.previews.length, 1);
  assert.equal(form.render().get('Add property').disabled, false);
  response.reject(new Error('Enter the property value manually.'));
  await flush();
  const recovered = form.render();
  assert.match(recovered.text, /Enter the property value manually/);
  assert.equal(recovered.get('Property value (USD)').value, '250000');
  recovered.get('Add property').onPress();
  await form.settle();
  assert.equal(form.calls.saves[0].estimatedValueCents, 25_000_000);
  assert.equal(form.calls.saves[0].estimate, undefined);
  assert.equal(form.calls.saves[0].monthly, false);
});

test('saving a manual value retires a pending preview and ignores its late estimate', async () => {
  const response = Promise.withResolvers();
  const form = propertyForm(storage(), { preview: () => response.promise });
  form.render();
  await form.load();
  fillProperty(form);
  form.render().get('Send address to RentCast').onPress();
  const pending = form.render();
  assert.equal(pending.get('Add property').disabled, false);
  pending.get('Add property').onPress();
  assert.equal(form.calls.previews[0].signal.aborted, true);
  response.resolve({ priceCents: 41_000_000 });
  await form.settle();
  await flush();
  assert.equal(form.calls.saves[0].estimatedValueCents, 25_000_000);
  assert.equal(form.calls.saves[0].estimate, undefined);
  assert.equal(form.calls.saves[0].monthly, false);
});

test('changing the address or signed-in reader cancels a preview and discards its late result', async () => {
  for (const switchReader of [false, true]) {
    const response = Promise.withResolvers();
    const form = propertyForm(storage(), { preview: () => response.promise });
    form.render();
    await form.load();
    fillProperty(form);
    const reviewed = form.render();
    const send = reviewed.get('Send address to RentCast');
    send.onPress();
    assert.equal(form.calls.previews[0].signal.aborted, false);
    if (switchReader) form.changeViewer('other');
    else reviewed.get('Street address').onChangeText('Second fictional street');
    form.render();
    assert.equal(form.calls.previews[0].signal.aborted, true);
    response.resolve({ priceCents: 41_000_000 });
    await flush();
    if (switchReader) send.onPress();
    assert.equal(form.calls.previews.length, 1);
    assert.equal(form.render().get('Use RentCast estimate'), undefined);
    assert.equal(form.render().get('Send address to RentCast').loading, false);
  }
});

test('reopening an interrupted property save checks the exact property without posting another write', async () => {
  const disk = storage();
  const first = propertyForm(disk, { capture: () => { throw new Error('Response lost after recording'); } });
  first.render();
  await first.load();
  fillProperty(first);
  first.render().get('Add property').onPress();
  await first.settle();
  assert.equal(first.calls.saves.length, 1);
  const [{ requestId }] = first.calls.saves;
  assert.deepEqual(Object.keys(JSON.parse([...disk.map.values()][0])).sort(), ['expiresAt', 'requestId']);

  const reopened = propertyForm(disk, { read: () => ({ data: { id: 'existing-property' } }) });
  reopened.render();
  await reopened.load();
  const view = reopened.render();
  assert.equal(view.get('Add property').disabled, true);
  assert.deepEqual(reopened.calls.checks, []);
  view.get('Check property save').onPress();
  await flush();
  const [[table, { signal, ...filters }]] = reopened.calls.checks;
  assert.equal(table, 'accounts');
  assert.equal(signal.aborted, false);
  assert.deepEqual(filters, { fields: 'id', household_id: scope.householdId, owner_user_id: scope.viewerId,
    type: 'real_estate', is_manual: true, deleted_at: null, merged_into_account_id: null, property_create_request_id: ['eq', requestId] });
  assert.match(reopened.render().text, /A property from the earlier request was already added/);
  reopened.render().get('Done').onPress();
  await flush();
  assert.equal(reopened.completed, true);
  assert.equal(disk.map.size, 0);
  assert.deepEqual(reopened.calls.saves, []);
});

test('an absent property can be explicitly submitted with the original request ID', async () => {
  const disk = storage();
  const attempt = recovery.newAccountCreationAttempt('property-for-recovery-123');
  await recovery.createAccountRecoveryStore(disk, 'property').reserve(scope, attempt);
  const reopened = propertyForm(disk);
  reopened.render();
  await reopened.load();
  fillProperty(reopened);
  reopened.render().get('Add property').onPress();
  assert.deepEqual(reopened.calls.saves, []);
  reopened.render().get('Check property save').onPress();
  await flush();
  assert.match(reopened.render().text, /No active property was found/);
  assert.deepEqual(reopened.calls.saves, []);
  reopened.render().get('Add property').onPress();
  await reopened.settle();
  assert.equal(reopened.calls.saves[0].requestId, attempt.requestId);
});

test('unavailable property marker writes preserve the draft and require explicit continuation', async () => {
  const disk = storage();
  disk.updateIfCurrent = async () => { throw new Error('Could not write'); };
  const ui = propertyForm(disk);
  ui.render();
  await ui.load();
  fillProperty(ui);
  ui.render().get('Add property').onPress();
  await ui.settle();
  assert.deepEqual(ui.calls.saves, []);
  assert.equal(ui.render().get('Property name').value, 'Fictional test home');
  assert.equal(ui.render().get('Add property').disabled, true);
  ui.render().get('Add property without recovery').onPress();
  await ui.settle();
  assert.equal(ui.calls.saves.length, 1);
  assert.deepEqual([...disk.map], []);
});

test('a storage refresh cannot discard the in-memory key after an interrupted fallback save', async () => {
  const disk = storage();
  disk.updateIfCurrent = async () => { throw new Error('Could not write'); };
  const ui = propertyForm(disk, { capture: () => { throw new Error('Response lost after recording'); } });
  ui.render();
  await ui.load();
  fillProperty(ui);
  ui.render().get('Add property').onPress();
  await ui.settle();
  ui.render().get('Add property without recovery').onPress();
  await ui.settle();
  assert.equal(ui.calls.saves.length, 1);
  await ui.load();
  assert.equal(ui.render().get('Add property').disabled, true);
  ui.render().get('Check property save').onPress();
  await flush();
  assert.deepEqual(ui.calls.checks[0][1].property_create_request_id, ['eq', ui.calls.saves[0].requestId]);
});

test('a pending property from another form prevents a stale form from sending a new request', async () => {
  const disk = storage();
  const form = propertyForm(disk);
  form.render();
  await form.load();
  const earlier = recovery.newAccountCreationAttempt('property-from-another-form');
  await recovery.createAccountRecoveryStore(disk, 'property').reserve(scope, earlier);
  fillProperty(form);
  form.render().get('Add property').onPress();
  await form.settle();
  await flush();
  assert.deepEqual(form.calls.saves, []);
  assert.equal(form.render().get('Add property').disabled, true);
  assert.equal(form.render().get('Add property without recovery'), undefined);
  form.render().get('Check property save').onPress();
  await flush();
  assert.deepEqual(form.calls.checks[0][1].property_create_request_id, ['eq', earlier.requestId]);
});

test('a late result from another viewer cannot complete the property form', async () => {
  const disk = storage();
  const reply = Promise.withResolvers();
  const attempt = recovery.newAccountCreationAttempt('property-for-recovery-123');
  await recovery.createAccountRecoveryStore(disk, 'property').reserve(scope, attempt);
  const ui = propertyForm(disk, { read: () => reply.promise });
  ui.render();
  await ui.load();
  ui.render().get('Check property save').onPress();
  ui.changeViewer('other');
  ui.render();
  await ui.load();
  reply.resolve({ data: { id: 'old-property' } });
  await flush();
  assert.equal(ui.calls.checks[0][1].signal.aborted, true);
  assert.doesNotMatch(ui.render().text, /A property from the earlier request was already added/);
  assert.equal(ui.completed, false);
  assert.equal(disk.map.size, 1);
});

test('a property check times out when the underlying read ignores abort', async (t) => {
  const disk = storage();
  const attempt = recovery.newAccountCreationAttempt('property-for-recovery-123');
  await recovery.createAccountRecoveryStore(disk, 'property').reserve(scope, attempt);
  const reply = Promise.withResolvers();
  const ui = propertyForm(disk, { read: () => reply.promise });
  ui.render();
  await ui.load();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  ui.render().get('Check property save').onPress();
  assert.equal(ui.render().get('Check property save').loading, true);
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(ui.calls.checks[0][1].signal.aborted, true);
  assert.match(ui.render().text, /Could not check the earlier property save/);
  reply.resolve({ data: { id: 'late-property' } });
  await flush();
  assert.doesNotMatch(ui.render().text, /A property from the earlier request was already added/);
  assert.deepEqual(ui.calls.saves, []);
  assert.equal(ui.completed, false);
});

test('a stalled property write becomes checkable and its late result cannot complete the form', async (t) => {
  const disk = storage();
  const reply = Promise.withResolvers();
  const ui = propertyForm(disk, { capture: () => reply.promise, read: () => ({ data: { id: 'late-property' } }) });
  ui.render();
  await ui.load();
  fillProperty(ui);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  ui.render().get('Add property').onPress();
  const settling = ui.settle();
  await flush();
  assert.equal(ui.render().get('Add property').loading, true);
  t.mock.timers.tick(15_000);
  await settling;
  assert.equal(ui.calls.writeSignals[0].aborted, true);
  assert.equal(ui.render().get('Add property').loading, false);
  assert.ok(ui.render().get('Check property save'));
  assert.equal(disk.map.size, 1);

  reply.resolve({ account: { id: 'late-property' } });
  await flush();
  assert.equal(ui.completed, false);
  ui.render().get('Check property save').onPress();
  await flush();
  assert.match(ui.render().text, /A property from the earlier request was already added/);
  assert.equal(ui.calls.saves.length, 1);
});

test('a confirmed property save releases its busy state if refresh never settles', async (t) => {
  const refresh = Promise.withResolvers();
  const ui = propertyForm(storage(), { invalidateQueries: () => refresh.promise });
  ui.render();
  await ui.load();
  fillProperty(ui);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  ui.render().get('Add property').onPress();
  let settled = false;
  const finishing = ui.settle().then(() => { settled = true; });
  await flush();
  assert.equal(ui.completed, true);
  assert.equal(settled, false);
  t.mock.timers.tick(5_000);
  await finishing;
  assert.equal(settled, true);
  refresh.resolve();
});
