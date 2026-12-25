import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import * as concierge from '../packages/core/src/domain/assistedBills.ts';
import { formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';

const ui = Object.fromEntries(['Button', 'DecorativeIcon', 'ErrorNotice', 'Field', 'Loading'].map((name) => [name, name]));
const directory = new URL('../apps/mintea/components/', import.meta.url);
const provider = { id: 'home-internet', name: 'Example internet', market: 'Canada', url: 'https://support.example.test/billing', channel: 'support' };
const time = new Date().toISOString();
const quote = {
  type: 'quote', monthly_cents: 4000, intro_cents: 2000, intro_months: 3, setup_cents: 1000, exit_cents: 2000,
  commitment_months: 24, renewal: 'month_to_month', service: 'same', expires_on: '2099-01-01', verified_terms: true,
};
const ready = {
  id: 'ready-example', bill_id: 'bill-example', kind: 'negotiate', provider, status: 'ready', currency: 'CAD', revision: 4,
  baseline_monthly_cents: 4500, authorized: true, reference: 'MT-1234', created_at: time, expires_at: '2099-01-01T14:30:00Z',
  result: quote, resolution: null, history: [{ revision: 4, action: 'quote', occurred_at: time }],
};

function harness(file, { platform = 'web', providers = [provider], cases = [ready], openRequestId = null, detailCase = null,
  resolveOutcome, readRequest, prepareSave, openShare, configured = true, readHistory, historyState = {}, followUpState = {},
  olderHistoryState = {} } = {}) {
  const state = [];
  const refs = [];
  const effects = [];
  const layouts = [];
  const blur = new Set();
  const appChanges = new Set();
  const browserWindow = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const fileHandoff = {};
  const handoffSource = readFileSync(new URL('../lib/fileHandoff.ts', directory), 'utf8');
  const fileHandoffJs = ts.transpileModule(handoffSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  new Function('require', 'exports', 'window', 'document', fileHandoffJs)(name => {
    assert.equal(name, './requestDeadline');
    return { withRequestDeadline };
  }, fileHandoff, browserWindow, browserDocument);
  const appState = { currentState: 'active', addEventListener(event, listener) {
    assert.equal(event, 'change');
    appChanges.add(listener);
    return { remove: () => appChanges.delete(listener) };
  } };
  const viewer = { session: { user: { id: 'private-user' } }, id: 'private-user', mfaStatus: 'ready', scope: {}, current: true, focused: true };
  const navigation = {
    isFocused: () => viewer.focused,
    addListener(event, listener) {
      assert.equal(event, 'blur');
      blur.add(listener);
      return () => blur.delete(listener);
    },
  };
  let index = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let layoutIndex = 0;
  let commitEffects = [];
  const calls = { submits: [], writes: [], reads: [], copies: [], saves: [], links: [], view: [], queryOptions: [], invalidations: [] };
  const detailCache = new Map();
  const node = (type, props) => ({ type, props });
  const refetch = async () => undefined;
  const modules = {
    react: {
      useState(initial) {
        const position = index++;
        if (!(position in state)) state[position] = initial;
        return [state[position], (value) => { state[position] = value; }];
      },
      useRef(initial) {
        const position = refIndex++;
        return (refs[position] ??= { current: initial });
      },
      useEffect(callback, deps) {
        const slot = effectIndex++;
        const previous = effects[slot];
        if (previous?.deps && deps?.every((value, i) => value === previous.deps[i])) return;
        commitEffects.push(() => {
          previous?.clean?.();
          effects[slot] = { deps, clean: callback() };
        });
      },
      useLayoutEffect(callback, deps) {
        const slot = layoutIndex++;
        const previous = layouts[slot];
        if (previous?.deps && deps.every((value, i) => value === previous.deps[i])) return;
        previous?.clean?.();
        layouts[slot] = { deps, clean: callback() };
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, AppState: appState, Pressable: 'Pressable', Text: 'Text', View: 'View',
      Linking: { openURL: async (url) => { calls.links.push(url); } } },
    '@tanstack/react-query': {
      useQuery: (options) => {
        const { queryKey } = options;
        if (queryKey[2] === 'follow-up') {
          calls.queryOptions.push(options);
          return { refetch, ...followUpState };
        }
        if (queryKey[2] === 'older-follow-up') {
          calls.queryOptions.push(options);
          return { refetch, ...olderHistoryState };
        }
        return { data: queryKey[0] === 'assisted-bill-detail'
          ? detailCache.get(queryKey[2]) ?? detailCase : { providers, openRequestId }, isSuccess: true, refetch };
      },
      useInfiniteQuery: (options) => {
        calls.queryOptions.push(options);
        return { data: { pages: [cases] }, isSuccess: true, isFetchedAfterMount: true, refetch, ...historyState };
      },
      useQueryClient: () => ({
        cancelQueries: async () => {},
        isFetching: () => historyState.isFetching ? 1 : 0,
        setQueryData(key, update) {
          if (key.length === 2 && key[0] === 'assisted-bill-history') {
            if (historyState.data) historyState.data = update(historyState.data);
          } else detailCache.set(key[2], update(detailCache.get(key[2])));
        },
        invalidateQueries: (options) => { calls.invalidations.push(options); },
      }),
    },
    'expo-crypto': { randomUUID: () => 'fixture-request-id' },
    'expo-router': { useNavigation: () => navigation },
    '@mintea/core': {
      ...concierge,
      addBillDays: () => '2099-01-01',
      formatExactMoney: (amount) => `$${(amount / 100).toFixed(2)}`,
      formatFullDate,
      isValidIsoDate,
      submitAssistedBill: async (_client, ...args) => { calls.submits.push(args); return 'new-case'; },
      resolveAssistedBill: async (_client, ...args) => {
        assert.ok(args.at(-1) instanceof AbortSignal);
        calls.writes.push(args.slice(0, -1));
        await resolveOutcome?.(...args);
      },
      assistedBillRequestDetail: async (_client, id, signal) => {
        calls.reads.push(id);
        return readRequest?.(id, signal);
      },
      assistedBillHistory: async (_client, cursor, signal) => readHistory?.(cursor, signal) ?? cases,
    },
    '../lib/auth': { useAuth: () => {
      assert.ok(configured, 'The demo has no AuthProvider');
      return { client: {}, session: viewer.session, queryViewer: viewer.id, mfaStatus: viewer.mfaStatus,
        sessionScope: viewer.scope, isCurrentSession: () => viewer.current };
    } },
    '../lib/fileHandoff': fileHandoff,
    '../lib/supabase': { isSupabaseConfigured: configured },
    '../lib/requestDeadline': { withQueryDeadline, withRequestDeadline },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/copyBillRequest': { copyBillRequest: async (value) => { calls.copies.push(value); } },
    '../lib/saveFile': { saveTextFile: async (name, contents, mime, current, _verify, handoff) => {
      await prepareSave?.(handoff);
      if (current && !current()) return false;
      handoff?.onHandoff();
      calls.saves.push([name, contents, mime]);
      await openShare?.();
      return true;
    } },
    './BillPrivateRequest': { BillPrivateRequest: 'BillPrivateRequest' },
    './BillProviderDirectory': { BillProviderDirectory: 'BillProviderDirectory' },
    './BillDateInput': { BillDateInput: 'BillDateInput' },
    './budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    './ui': ui,
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL(file + '.tsx', directory), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'setInterval', 'document', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, (...args) => setInterval(...args).unref(), browserDocument);

  function render(component, props) {
    index = 0;
    refIndex = 0;
    effectIndex = 0;
    layoutIndex = 0;
    commitEffects = [];
    const elements = [];
    const strings = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string' || typeof element === 'number') { strings.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports[component](props));
    commitEffects.forEach((commit) => commit());
    return {
      text: strings.join(' '),
      get: (type, label) => elements.find((element) => element.type === type && (!label ||
        element.props.label === label || element.props.accessibilityRole === label || element.props.accessibilityLabel === label))?.props,
      getAll: (type, role) => elements.filter((element) => element.type === type && (!role || element.props.accessibilityRole === role)).map(({ props }) => props),
    };
  }

  return { render, calls, viewer, followUp: exports.useAssistedBillFollowUp, blur: () => {
    viewer.focused = false;
    blur.forEach(listener => listener());
  }, browserBlur() { browserWindow.dispatchEvent(new Event('blur')); }, changeVisibility(state) {
    browserDocument.visibilityState = state;
    browserDocument.dispatchEvent(new Event('visibilitychange'));
  }, appChanges, changeAppState(state) {
    appState.currentState = state;
    appChanges.forEach(listener => listener(state));
  }, unmount() { [...effects, ...layouts].forEach(effect => effect.clean?.()); } };
}

const target = { billId: 'own-plan', revision: 'current', kind: 'negotiate' };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('empty private bill history offers a route to check tracked bills without starting a request', () => {
  const history = harness('AssistedBillHistory', { cases: [] });
  const screen = history.render('AssistedBillHistory', {
    close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
    browseBills: () => history.calls.view.push('tracked bills'),
  });
  assert.match(screen.text, /Check a tracked bill for cancellation or price options/);
  assert.match(screen.text, /Contact your provider yourself.*Concierge requests/);
  assert.deepEqual(screen.getAll('BillPrivateRequest').map(({ kind }) => kind), ['cancel', 'negotiate']);
  screen.get('Button', 'Browse tracked bills').onPress();
  assert.deepEqual(history.calls.view, ['tracked bills']);
  assert.deepEqual(history.calls.submits, []);
  assert.deepEqual(history.calls.writes, []);
});

test('the Bills cue checks the current owner, returns a boolean, and hides stale or unverified results', async () => {
  const pending = { ...ready, status: 'working', result: null };
  const followUpState = { data: true, isSuccess: true, isFetchedAfterMount: true, fetchStatus: 'idle' };
  let recent = [ready];
  let release;
  const fixture = harness('AssistedBillHistory', {
    followUpState,
    readHistory(cursor, signal) {
      assert.equal(cursor, undefined);
      assert.ok(signal instanceof AbortSignal);
      return release ?? recent;
    },
  });
  const cue = (active = true) => fixture.followUp(active).hasFollowUp;
  assert.equal(cue(), true);
  const options = fixture.calls.queryOptions.at(-1);
  assert.deepEqual(options.queryKey, ['assisted-bill-history', 'private-user', 'follow-up']);
  assert.equal(options.enabled, true);
  assert.equal(options.refetchInterval, undefined);
  assert.equal(options.gcTime, 0);
  const read = () => options.queryFn({ signal: new AbortController().signal });
  assert.equal(await read(), true);
  recent = [pending, { ...ready, status: 'withdrawn' }, { ...ready, status: 'closed', service_paused: true }];
  assert.equal(await read(), false);
  recent = [{ ...pending, service_paused: true }];
  assert.equal(await read(), true);
  recent = [{ ...pending, authorized: false }];
  assert.equal(await read(), true);
  recent = [{ ...pending, expires_at: '2000-01-01T00:00:00Z' }];
  assert.equal(await read(), true);

  assert.equal(cue(false), false);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
  assert.deepEqual(fixture.calls.queryOptions.at(-1).queryKey, ['assisted-bill-history', null, 'follow-up']);
  followUpState.fetchStatus = 'paused';
  assert.equal(cue(), false);
  followUpState.fetchStatus = 'idle';
  followUpState.isSuccess = false;
  assert.equal(cue(), false);
  followUpState.isSuccess = true;
  followUpState.isFetchedAfterMount = false;
  assert.equal(cue(), false);
  followUpState.isFetchedAfterMount = true;
  followUpState.isPlaceholderData = true;
  assert.equal(cue(), false);
  followUpState.isPlaceholderData = false;
  let finish;
  release = new Promise((resolve) => { finish = resolve; });
  const previousOwner = read();
  fixture.viewer.current = false;
  finish([ready]);
  await assert.rejects(previousOwner, /Could not check your private bill requests/);
  assert.equal(cue(), false);
  fixture.viewer.id = 'another-user';
  assert.equal(cue(), false);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
});

test('the Bills cue finds older actionable cases and stops on a repeated cursor', async () => {
  const closed = Array.from({ length: 20 }, (_, index) => ({ ...ready, id: `closed-${index}`, status: 'closed' }));
  const cursors = [];
  let repeat = false;
  const fixture = harness('AssistedBillHistory', { readHistory(cursor) {
    cursors.push(cursor);
    return cursor && !repeat ? [ready] : closed;
  } });
  fixture.followUp(true);
  const { queryFn } = fixture.calls.queryOptions.at(-1);
  assert.equal(await queryFn({ signal: new AbortController().signal }), true);
  assert.deepEqual(cursors, [undefined, 'closed-19']);
  repeat = true;
  cursors.length = 0;
  await assert.rejects(queryFn({ signal: new AbortController().signal }), /Could not check your private bill requests/);
  assert.deepEqual(cursors, [undefined, 'closed-19']);
});

test('follow-up history filters loaded pages in server order and retains the original cursor', () => {
  const queued = { ...ready, status: 'working', result: null };
  const withName = (item, id) => ({ ...item, id, provider: { ...provider, name: id } });
  const firstPage = [withName(queued, 'Still in progress'), withName(ready, 'Ready now'),
    ...Array.from({ length: 18 }, (_, i) => withName({ ...ready, status: 'closed' }, `Closed ${i}`))];
  const secondPage = [withName({ ...queued, service_paused: true }, 'Older handoff')];
  let loaded = 0;
  const historyState = { data: { pages: [firstPage] }, hasNextPage: true, fetchNextPage() {
    loaded++;
    historyState.data = { pages: [firstPage, secondPage] };
    historyState.hasNextPage = false;
  } };
  const history = harness('AssistedBillHistory', { historyState });
  const render = () => history.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  const labels = (screen) => screen.getAll('Pressable', 'button').map(({ accessibilityLabel }) => accessibilityLabel.split(' · ')[0]);
  const initial = render();
  assert.equal(initial.get('BudgetDialog').title, 'Bill requests needing review');
  assert.deepEqual(labels(initial), ['Ready now']);
  assert.equal(history.calls.queryOptions.find(({ getNextPageParam }) => getNextPageParam).getNextPageParam(firstPage), firstPage.at(-1).id);
  assert.equal(history.calls.queryOptions.at(-1).enabled, false);
  initial.get('Button', 'Load older requests').onPress();
  const older = render();
  assert.equal(loaded, 1);
  assert.deepEqual(labels(older), ['Ready now', 'Older handoff']);
  older.get('Pressable', 'button').onPress();
  assert.equal(render().get('BudgetDialog').title, 'Negotiation request');
  render().get('Button', 'Back to requests needing review').onPress();
  assert.deepEqual(labels(render()), ['Ready now', 'Older handoff']);
  render().getAll('Pressable', 'button')[1].onPress();
  assert.match(render().text, /The concierge desk is paused/);
  assert.equal(render().get('BillPrivateRequest').kind, 'negotiate');
  render().get('Button', 'Back to requests needing review').onPress();
  render().get('Button', 'Show all requests').onPress();
  assert.deepEqual(labels(render()), [...firstPage, ...secondPage].map(({ provider }) => provider.name));
  assert.deepEqual(history.calls.writes, []);
});

test('opening follow-up history loads up to the first older match and preserves manual pagination', async () => {
  const closedPage = (number) => Array.from({ length: 20 }, (_, i) => ({
    ...ready, status: 'closed', id: `closed-${number}-${i}`, provider: { ...provider, name: `Closed ${number}-${i}` },
  }));
  const firstPage = closedPage(1);
  const secondPage = closedPage(2);
  const match = { ...ready, provider: { ...provider, name: 'Older offer' } };
  const paused = { ...ready, id: 'older-paused', status: 'working', service_paused: true,
    provider: { ...provider, name: 'Older handoff' } };
  const thirdPage = [match, ...closedPage(3).slice(1, 19), paused];
  const fourthPage = [{ ...ready, id: 'manual', provider: { ...provider, name: 'Manual follow-up' } }];
  const cursors = [];
  const olderHistoryState = {};
  const historyState = {
    data: { pages: [firstPage], pageParams: [null] }, hasNextPage: true,
    fetchNextPage() {
      const { pages, pageParams } = historyState.data;
      assert.equal(pages.at(-1).at(-1).id, paused.id);
      historyState.data = { pages: [...pages, fourthPage], pageParams: [...pageParams, paused.id] };
      historyState.hasNextPage = false;
    },
  };
  const fixture = harness('AssistedBillHistory', { historyState, olderHistoryState, readHistory(cursor, signal) {
    assert.ok(signal instanceof AbortSignal);
    cursors.push(cursor);
    if (cursor === 'closed-1-19') return secondPage;
    assert.equal(cursor, 'closed-2-19');
    return thirdPage;
  } });
  const render = () => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  const labels = (screen) => screen.getAll('Pressable', 'button').map(({ accessibilityLabel }) => accessibilityLabel.split(' · ')[0]);
  const initial = render();
  assert.equal(initial.get('Loading').label, 'Checking older private bill requests…');
  assert.doesNotMatch(initial.text, /No requests currently need review/);
  const lookup = fixture.calls.queryOptions.at(-1);
  assert.equal(lookup.enabled, true);
  assert.deepEqual(lookup.queryKey, ['assisted-bill-history', 'private-user', 'older-follow-up', 'closed-1-19']);
  olderHistoryState.data = await lookup.queryFn({ signal: new AbortController().signal });
  olderHistoryState.isSuccess = true;
  assert.deepEqual(cursors, ['closed-1-19', 'closed-2-19']);

  historyState.isFetching = true;
  render();
  assert.deepEqual(historyState.data.pages, [firstPage]);
  historyState.isFetching = false;
  render();
  assert.deepEqual(historyState.data, { pages: [firstPage, secondPage, thirdPage], pageParams: [null, ...cursors] });
  const found = render();
  assert.deepEqual(labels(found), ['Older offer', 'Older handoff']);
  assert.equal(found.get('Loading'), undefined);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
  found.get('Button', 'Load older requests').onPress();
  assert.deepEqual(labels(render()), ['Older offer', 'Older handoff', 'Manual follow-up']);
  render().get('Button', 'Show all requests').onPress();
  const all = render();
  assert.deepEqual(labels(all), [firstPage, secondPage, thirdPage, fourthPage].flat().map((item) => item.provider.name));
  assert.deepEqual(all.getAll('BillPrivateRequest').map(({ kind }) => kind), ['cancel', 'negotiate']);
});

test('an older lookup error leaves manual loading available and exhaustion confirms an empty result', async () => {
  const page = Array.from({ length: 20 }, (_, i) => ({ ...ready, status: 'closed', id: `closed-${i}` }));
  const historyState = { data: { pages: [page], pageParams: [null] }, hasNextPage: true };
  const olderHistoryState = {};
  let older = page;
  const fixture = harness('AssistedBillHistory', { historyState, olderHistoryState, readHistory: () => older });
  const render = () => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  render();
  const { queryFn } = fixture.calls.queryOptions.at(-1);
  const read = () => queryFn({ signal: new AbortController().signal });
  await assert.rejects(read(), /Could not check older private bill requests/);
  olderHistoryState.isError = true;
  const error = render();
  assert.ok(error.get('ErrorNotice'));
  assert.ok(error.get('Button', 'Load older requests'));
  assert.doesNotMatch(error.text, /No requests currently need review/);

  older = [];
  olderHistoryState.data = await read();
  olderHistoryState.isSuccess = true;
  olderHistoryState.isError = false;
  render();
  assert.deepEqual(historyState.data, { pages: [page, []], pageParams: [null, 'closed-19'] });
  historyState.hasNextPage = false;
  assert.match(render().text, /No requests currently need review/);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
});

test('an older lookup stops on abort and discards results from a departed owner', async () => {
  const page = Array.from({ length: 20 }, (_, i) => ({ ...ready, status: 'closed', id: `closed-${i}` }));
  const data = { pages: [page], pageParams: [null] };
  const historyState = { data, hasNextPage: true };
  const olderHistoryState = {};
  let finish;
  let transportSignal;
  const fixture = harness('AssistedBillHistory', { historyState, olderHistoryState, readHistory(_cursor, signal) {
    transportSignal = signal;
    return new Promise((resolve) => { finish = resolve; });
  } });
  const render = (visible = true) => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, visible, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  render();
  const { queryFn } = fixture.calls.queryOptions.at(-1);
  const controller = new AbortController();
  const hidden = queryFn({ signal: controller.signal });
  render(false);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
  assert.deepEqual(fixture.calls.queryOptions.at(-1).queryKey, ['assisted-bill-history', null, 'older-follow-up', undefined]);
  controller.abort();
  assert.equal(transportSignal.aborted, true);
  await assert.rejects(hidden, /Could not check older private bill requests/);
  finish([ready]);

  render();
  const departed = queryFn({ signal: new AbortController().signal });
  fixture.viewer.current = false;
  finish([ready]);
  await assert.rejects(departed, /Could not check older private bill requests/);
  olderHistoryState.data = { pages: [[ready]], pageParams: ['closed-19'] };
  olderHistoryState.isSuccess = true;
  assert.equal(render().getAll('Pressable', 'button').length, 0);
  assert.equal(fixture.calls.queryOptions.at(-1).enabled, false);
  assert.equal(historyState.data, data);
});

test('follow-up history with an incomplete or failed read does not show a clear status', () => {
  const queued = { ...ready, status: 'queued', result: null };
  const historyState = { hasNextPage: true, isSuccess: true };
  const history = harness('AssistedBillHistory', { cases: [queued], historyState });
  const render = () => history.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  assert.match(render().text, /Load older requests to keep checking for follow-ups/);
  assert.doesNotMatch(render().text, /No requests currently need review/);
  historyState.hasNextPage = false;
  historyState.isPaused = true;
  assert.ok(render().get('ErrorNotice'));
  assert.doesNotMatch(render().text, /No requests currently need review/);
  historyState.isPaused = false;
  historyState.isError = true;
  historyState.isSuccess = false;
  assert.ok(render().get('ErrorNotice'));
  assert.doesNotMatch(render().text, /No requests currently need review/);
  historyState.isError = false;
  historyState.isSuccess = true;
  assert.match(render().text, /No requests currently need review/);
});

test('an independently verified close leaves the filtered list even before the history refresh', async () => {
  const closed = { ...ready, revision: ready.revision + 1, status: 'closed',
    resolution: { action: 'closed_without_change', date: null } };
  const historyState = { data: { pages: [[ready]], pageParams: [null] } };
  const fixture = harness('AssistedBillHistory', { historyState, readRequest: () => closed });
  const render = () => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  render().get('Pressable', 'button').onPress();
  render().get('Button', 'Close without a provider outcome').onPress();
  render().get('Button', 'Confirm close request').onPress();
  await flush();
  assert.equal(historyState.data.pages[0][0], closed);
  render().get('Button', 'Back to requests needing review').onPress();
  assert.match(render().text, /No requests currently need review/);
  assert.doesNotMatch(render().text, /Ready for your review/);
});

test('intake requires explicit action-specific consent and keeps the self-service path when concierge is off', async () => {
  const off = harness('AssistedBillIntake', { providers: [] });
  const props = { target, name: 'Private schedule label', currency: 'CAD', current: true, close() {}, history() {} };
  const fallback = off.render('AssistedBillIntake', props);
  assert.equal(fallback.get('BudgetDialog').title, 'Check concierge availability');
  assert.match(fallback.text, /Concierge help is unavailable/);
  assert.equal(fallback.get('BillProviderDirectory').kind, 'negotiate');
  assert.ok(fallback.get('BillPrivateRequest'));
  const cancel = harness('AssistedBillIntake', { providers: [] }).render('AssistedBillIntake', { ...props, target: { ...target, kind: 'cancel' } });
  assert.equal(cancel.get('BudgetDialog').title, 'Check concierge availability');
  assert.equal(cancel.get('BillProviderDirectory').kind, 'cancel');
  assert.equal(cancel.get('BillPrivateRequest').kind, 'cancel');

  const available = harness('AssistedBillIntake');
  const screen = () => available.render('AssistedBillIntake', { ...props, history: (id) => available.calls.view.push(id) });
  screen().get('Button', 'Example internet · Canada').onPress();
  const consent = screen();
  assert.match(consent.text, /I manage this account and authorize Mintea concierge to\s+ask for a lower price/);
  assert.match(consent.text, /ends after 14 days/);
  assert.equal(consent.get('Button', 'Send private request').disabled, true);
  consent.get('Button', 'Send private request').onPress();
  assert.deepEqual(available.calls.submits, []);
  consent.get('Pressable', 'checkbox').onPress();
  const submit = screen().get('Button', 'Send private request');
  assert.equal(submit.disabled, false);
  submit.onPress();
  submit.onPress();
  await flush();
  assert.deepEqual(available.calls.submits, [[target, provider, 'fixture-request-id']]);
  assert.deepEqual(available.calls.view, ['new-case']);
});

test('review Back targets the provider or request row that opened the detail', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const intake = harness('AssistedBillIntake', { platform });
    const renderIntake = () => intake.render('AssistedBillIntake', {
      target, name: 'Private bill', currency: 'CAD', current: true, close() {}, history() {},
    });
    renderIntake().get('Button', 'Example internet · Canada').onPress();
    const consent = renderIntake();
    assert.equal(consent.get('BudgetDialog').focusTarget, undefined);
    assert.doesNotMatch(consent.text, /Ask a concierge for a quote/);
    consent.get('Button', 'Back to providers').onPress();
    const providerList = renderIntake();
    const providerButton = providerList.get('Button', 'Example internet · Canada');
    assert.ok(providerButton.ref);
    assert.equal(providerList.get('BudgetDialog').focusTarget, providerButton.ref);

    const history = harness('AssistedBillHistory', { platform });
    const renderHistory = () => history.render('AssistedBillHistory', {
      close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
    });
    renderHistory().get('Pressable', 'button').onPress();
    assert.equal(renderHistory().get('BudgetDialog').title, 'Negotiation request');
    renderHistory().get('Button', 'Back to all requests').onPress();
    const requestList = renderHistory();
    const requestRow = requestList.get('Pressable', 'button');
    assert.ok(requestRow.ref);
    assert.equal(requestList.get('BudgetDialog').focusTarget, requestRow.ref);
  }
});

test('only repeated history labels show UTC time, with a numbered distinction for identical times', () => {
  const withdrawn = { ...ready, kind: 'cancel', status: 'withdrawn', result: null, authorized: false,
    resolution: { action: 'withdrawn', date: null }, history: [] };
  const cases = [
    { ...withdrawn, id: 'opaque-later', created_at: '2026-12-22T23:30:00Z' },
    { ...withdrawn, id: 'opaque-first', created_at: '2026-12-23T00:10:43.900+01:00' },
    { ...withdrawn, id: 'opaque-second', created_at: '2026-12-22T23:10:43.121Z' },
    { ...withdrawn, id: 'opaque-older', created_at: '2026-12-21T20:00:00Z' },
    { ...withdrawn, id: 'opaque-other', bill_id: 'cottage', created_at: '2026-12-22T19:00:00Z' },
  ];
  const label = 'Example internet · Cancellation, Withdrawn, December 22, 2026';
  for (const platform of ['web', 'ios', 'android']) {
    const fixture = harness('AssistedBillHistory', { platform, cases });
    const render = () => fixture.render('AssistedBillHistory', {
      close() {}, titleFor: (id) => id === 'cottage' ? 'Cottage connection' : undefined,
      canReviewSchedule: () => false, reviewSchedule() {},
    });
    const screen = render();
    assert.deepEqual(screen.getAll('Pressable', 'button').map(({ accessibilityLabel }) => accessibilityLabel), [
      `${label}, 23:30:00 UTC`, `${label}, 23:10:43 UTC · Request 1 of 2`, `${label}, 23:10:43 UTC · Request 2 of 2`,
      'Example internet · Cancellation, Withdrawn, December 21, 2026',
      'Example internet · Cancellation, Cottage connection, Withdrawn, December 22, 2026',
    ]);
    assert.match(screen.text, /Withdrawn · December 22, 2026 · 23:10:43 UTC · Request 2 of 2/);
    assert.doesNotMatch(screen.text, /opaque-|MT-1234|20:00:00|19:00:00/);
    const second = `${label}, 23:10:43 UTC · Request 2 of 2`;
    screen.get('Pressable', second).onPress();
    const detail = render();
    assert.equal(detail.get('BudgetDialog').focusKey, 'opaque-second');
    assert.match(detail.text, /23:10:43 UTC · Request 2 of 2/);
    detail.get('Button', 'Back to all requests').onPress();
    const returned = render();
    assert.ok(returned.get('BudgetDialog').focusTarget);
    assert.equal(returned.get('BudgetDialog').focusTarget, returned.get('Pressable', second).ref);
  }
});

test('repeated requests with unavailable timestamps get distinguishable labels without invented times', () => {
  const fixture = harness('AssistedBillHistory', { cases: [
    { ...ready, id: 'opaque-one', created_at: 'unavailable' },
    { ...ready, id: 'opaque-two', created_at: 'unavailable' },
    { ...ready, id: 'opaque-three', created_at: '2026-12-22' },
    { ...ready, id: 'opaque-four', created_at: '2026-12-22' },
  ] });
  const screen = fixture.render('AssistedBillHistory', { close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {} });
  const labels = screen.getAll('Pressable', 'button').map(({ accessibilityLabel }) => accessibilityLabel);
  assert.match(labels[0], /Date unavailable, Request 1 of 2$/);
  assert.match(labels[1], /Date unavailable, Request 2 of 2$/);
  assert.match(labels[2], /December 22, 2026, Request 1 of 2$/);
  assert.match(labels[3], /December 22, 2026, Request 2 of 2$/);
  assert.doesNotMatch(screen.text, /\bUTC\b|opaque-/);
});

test('closing a private bill request confirms that no provider outcome was recorded', async () => {
  const fixture = harness('AssistedBillHistory');
  const screen = () => fixture.render('AssistedBillHistory', {
    initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  screen().get('Button', 'Close without a provider outcome').onPress();
  screen().get('Button', 'Confirm close request').onPress();
  await flush();
  assert.deepEqual(fixture.calls.writes, [[ready, 'fixture-request-id', 'closed_without_change', null]]);
  assert.deepEqual(fixture.calls.invalidations, [{ queryKey: ['assisted-bill-history', 'private-user', 'follow-up'], exact: true }]);
  assert.match(screen().text, /Request closed without recording a provider outcome\./);
  assert.match(screen().text, /Your change is saved/);
  assert.doesNotMatch(screen().text, /permission ends at|Could not confirm/);
  assert.equal(screen().get('Button', 'Withdraw permission'), undefined);
  screen().get('Button', 'Check status').onPress();
  await flush();
  assert.equal(fixture.calls.writes.length, 1);
  assert.deepEqual(fixture.calls.reads, [ready.id, ready.id]);
});

test('web and native copy or save only the generated request and private evidence checklist', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const [kind, label, filename] of [
      ['cancel', 'Cancellation request template', 'mintea-cancellation-request.txt'],
      ['negotiate', 'Lower-price request template', 'mintea-lower-price-request.txt'],
    ]) {
      const fixture = harness('BillPrivateRequest', { platform });
      const render = () => fixture.render('BillPrivateRequest', { kind });
      assert.ok(render().text.includes(label));
      render().get('Pressable', 'button').onPress();
      render().get('Button', 'Copy request').onPress();
      await flush();
      assert.deepEqual(fixture.calls.copies, [concierge.assistedBillRequest(kind)]);
      render().get('Button', 'Save request file').onPress();
      await flush();
      assert.deepEqual(fixture.calls.saves, [[filename, concierge.assistedBillRequestFile(kind), 'text/plain']]);
      assert.match(render().text, platform === 'web' ? /Download started/ : /device’s share sheet/);
    }
  }
});

test('a pending bill file has a preparation deadline and stops on blur or a new sign-in', async () => {
  for (const replacement of [false, true]) {
    let finish;
    let handoff;
    const preparation = new Promise(resolve => { finish = resolve; });
    const fixture = harness('BillPrivateRequest', { platform: 'ios', prepareSave: (value) => {
      handoff = value;
      return preparation;
    } });
    const render = () => fixture.render('BillPrivateRequest', { kind: 'cancel' });
    render().get('Pressable', 'button').onPress();
    render().get('Button', 'Save request file').onPress();
    assert.equal(handoff.timeoutMs, 15_000);
    assert.equal(handoff.signal.aborted, false);
    if (replacement) {
      fixture.viewer.scope = {};
      render();
    } else fixture.blur();
    assert.equal(handoff.signal.aborted, true);
    finish();
    await flush();
    assert.deepEqual(fixture.calls.saves, []);
  }
});

test('a signed-out reader can still save the public request template', async () => {
  const fixture = harness('BillPrivateRequest', { platform: 'android' });
  fixture.viewer.session = null;
  fixture.viewer.current = false;
  const render = () => fixture.render('BillPrivateRequest', { kind: 'negotiate' });
  render().get('Pressable', 'button').onPress();
  render().get('Button', 'Save request file').onPress();
  await flush();
  assert.deepEqual(fixture.calls.saves, [['mintea-lower-price-request.txt', concierge.assistedBillRequestFile('negotiate'), 'text/plain']]);
});

test('public Help templates open and save without AuthProvider on web and native', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const [kind, filename] of [['cancel', 'mintea-cancellation-request.txt'], ['negotiate', 'mintea-lower-price-request.txt']]) {
      const fixture = harness('BillPrivateRequest', { platform, configured: false });
      const render = () => fixture.render('BillPrivateRequest', { kind });
      render().get('Pressable', 'button').onPress();
      assert.ok(render().text.includes(concierge.assistedBillRequest(kind)));
      render().get('Button', 'Save request file').onPress();
      await flush();
      assert.deepEqual(fixture.calls.saves, [[filename, concierge.assistedBillRequestFile(kind), 'text/plain']]);
      fixture.unmount();
    }
  }
});

test('a browser blur or brief hide cancels a pending bill file without canceling a fresh handoff', async () => {
  for (const event of ['blur', 'visibilitychange']) {
    const preparation = Promise.withResolvers();
    const completion = Promise.withResolvers();
    const handoffs = [];
    const fixture = harness('BillPrivateRequest', { prepareSave: options => {
      handoffs.push(options);
      if (handoffs.length === 1) return preparation.promise;
    }, openShare: () => completion.promise });
    const interrupt = () => {
      if (event === 'blur') fixture.browserBlur();
      else {
        fixture.changeVisibility('hidden');
        fixture.changeVisibility('visible');
      }
    };
    const render = () => fixture.render('BillPrivateRequest', { kind: 'cancel' });
    render().get('Pressable', 'button').onPress();
    render().get('Button', 'Save request file').onPress();
    assert.equal(handoffs[0].signal.aborted, false);
    interrupt();
    assert.equal(handoffs[0].signal.aborted, true);
    assert.equal(fixture.viewer.focused, true);
    preparation.resolve();
    await flush();
    assert.deepEqual(fixture.calls.saves, []);

    render().get('Button', 'Save request file').onPress();
    await flush();
    assert.equal(fixture.calls.saves.length, 1);
    interrupt();
    fixture.unmount();
    assert.equal(handoffs[1].signal.aborted, false);
    completion.resolve();
    await flush();
  }
});

test('a signed-out native bill share retires on backgrounding and a fresh attempt survives the chooser', async () => {
  const preparation = Promise.withResolvers();
  const chooser = Promise.withResolvers();
  const handoffs = [];
  const fixture = harness('BillPrivateRequest', { platform: 'ios', prepareSave: options => {
    handoffs.push(options);
    if (handoffs.length === 1) return preparation.promise;
  }, openShare: () => chooser.promise });
  fixture.viewer.session = null;
  fixture.viewer.current = false;
  const render = () => fixture.render('BillPrivateRequest', { kind: 'cancel' });
  render().get('Pressable', 'button').onPress();
  render().get('Button', 'Save request file').onPress();
  fixture.changeAppState('inactive');
  fixture.changeAppState('background');
  fixture.changeAppState('active');
  assert.equal(fixture.viewer.focused, true);
  assert.equal(handoffs[0].signal.aborted, true);
  preparation.resolve();
  await flush();
  assert.deepEqual(fixture.calls.saves, []);

  render().get('Button', 'Save request file').onPress();
  await flush();
  assert.equal(fixture.calls.saves.length, 1);
  fixture.changeAppState('background');
  fixture.blur();
  fixture.unmount();
  assert.equal(fixture.appChanges.size, 0);
  assert.equal(handoffs[1].signal.aborted, false);
  chooser.resolve();
  await flush();
});

test('offer review includes total cost and material terms without accepting or saving a schedule', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const fixture = harness('AssistedBillHistory', { platform });
    const screen = () => fixture.render('AssistedBillHistory', { initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {} });
    const view = screen();
    assert.match(view.text, /\$910\.00/);
    assert.match(view.text, /Total over\s+24\s+months/);
    assert.match(view.text, /One-time charges.*\$10\.00/);
    assert.match(view.text, /Maximum early exit fee.*\$20\.00/);
    assert.match(view.text, /24-month commitment/);
    assert.match(view.text, /same period.*\$1080\.00/);
    assert.deepEqual(fixture.calls.writes, []);

    const url = view.get('Pressable', 'link');
    if (platform === 'web') {
      assert.equal(url.href, provider.url);
      assert.deepEqual(url.hrefAttrs, { target: '_blank', rel: 'noopener noreferrer' });
    } else {
      url.onPress();
      assert.deepEqual(fixture.calls.links, [provider.url]);
    }
    view.get('Button', 'I accepted with the provider').onPress();
    const decision = screen();
    decision.get('BillDateInput').onChange(time.slice(0, 10));
    assert.equal(screen().get('Button', 'Record offer acceptance').disabled, true);
    screen().get('Pressable', 'checkbox').onPress();
    screen().get('Button', 'Record offer acceptance').onPress();
    await flush();
    assert.deepEqual(fixture.calls.writes.map(([, , action, date]) => [action, date]), [['confirmed_offer', time.slice(0, 10)]]);
  }
});

const resolutionCases = [
  ['confirmed_cancelled', 'cancel', 'I have cancellation confirmation', 'Record confirmed cancellation', time.slice(0, 10), 'Request outcome recorded.'],
  ['confirmed_offer', 'negotiate', 'I accepted with the provider', 'Record offer acceptance', time.slice(0, 10), 'Request outcome recorded.'],
  ['withdrawn', 'negotiate', 'Withdraw permission', 'Confirm withdrawal', null, 'Permission withdrawn.'],
  ['closed_without_change', 'negotiate', 'Close without a provider outcome', 'Confirm close request', null, 'Request closed without recording a provider outcome.'],
];

for (const [action, kind, start, confirm, date, feedback] of resolutionCases) {
  test(`a lost ${action} response uses the exact recorded outcome`, async () => {
    const item = { ...ready, kind, result: kind === 'cancel' ? null : quote };
    let saved = item;
    const fixture = harness('AssistedBillHistory', {
      cases: [item],
      resolveOutcome: (_item, _key, recordedAction, recordedDate) => {
        saved = { ...item, revision: item.revision + 1, status: action === 'withdrawn' ? 'withdrawn' : 'closed',
          resolution: { action: recordedAction, date: recordedDate } };
        throw new Error('Could not confirm this update. Try again to safely check the same update.');
      },
      readRequest: () => saved,
    });
    const screen = () => fixture.render('AssistedBillHistory', {
      initialId: item.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
    });
    screen().get('Button', start).onPress();
    if (date) {
      screen().get('BillDateInput').onChange(date);
      screen().get('Pressable', 'checkbox').onPress();
    }
    screen().get('Button', confirm).onPress();
    await flush();
    const result = screen();
    assert.ok(result.text.includes(feedback));
    assert.match(result.text, action === 'withdrawn' ? /Withdrawn/ : /Closed/);
    assert.equal(result.get('Button', 'Check status'), undefined);
    assert.equal(result.get('Button', start), undefined);
    assert.equal(result.get('ErrorNotice'), undefined);
    assert.deepEqual(fixture.calls.writes.map(([, , outcome, effectiveDate]) => [outcome, effectiveDate]), [[action, date]]);
    assert.deepEqual(fixture.calls.reads, [item.id]);
  });
}

test('the status button reads without resending, ignores another case and distinguishes a different recorded date', async () => {
  const date = time.slice(0, 10);
  const changed = { ...ready, revision: ready.revision + 1, status: 'closed',
    resolution: { action: 'confirmed_offer', date: '2000-01-01' } };
  let latest;
  const fixture = harness('AssistedBillHistory', {
    detailCase: ready,
    cases: [],
    resolveOutcome: () => { throw new Error('Connection lost'); },
    readRequest() {
      if (!latest) throw new Error('Still offline');
      return latest;
    },
  });
  const screen = () => fixture.render('AssistedBillHistory', {
    initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  screen().get('Button', 'I accepted with the provider').onPress();
  screen().get('BillDateInput').onChange(date);
  screen().get('Pressable', 'checkbox').onPress();
  screen().get('Button', 'Record offer acceptance').onPress();
  await flush();
  assert.match(screen().text, /Could not confirm your update/);
  assert.equal(screen().get('Button', 'I accepted with the provider'), undefined);

  latest = { ...changed, id: 'another-case', resolution: { action: 'confirmed_offer', date } };
  screen().get('Button', 'Check status').onPress();
  await flush();
  assert.match(screen().text, /Could not confirm your update/);
  assert.doesNotMatch(screen().text, /Request outcome recorded/);

  latest = ready;
  screen().get('Button', 'Check status').onPress();
  await flush();
  assert.match(screen().text, /The request is still open/);
  assert.ok(screen().get('Button', 'I accepted with the provider'));

  latest = changed;
  screen().get('Button', 'Check status').onPress();
  await flush();
  assert.match(screen().get('ErrorNotice').message, /different recorded outcome/);
  assert.match(screen().text, /Closed/);
  assert.doesNotMatch(screen().text, /Request outcome recorded/);
  assert.equal(screen().get('Button', 'Check status'), undefined);
  assert.equal(screen().get('Button', 'I accepted with the provider'), undefined);
  assert.equal(fixture.calls.writes.length, 1);
  assert.deepEqual(fixture.calls.reads, Array(4).fill(ready.id));
});

test('a later history refresh can confirm the outcome when the direct check fails', async () => {
  const cases = [ready];
  const fixture = harness('AssistedBillHistory', { cases,
    resolveOutcome: () => { throw new Error('Connection lost'); },
    readRequest: () => { throw new Error('Could not load this private request'); },
  });
  const screen = () => fixture.render('AssistedBillHistory', {
    initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
  screen().get('Button', 'Close without a provider outcome').onPress();
  screen().get('Button', 'Confirm close request').onPress();
  await flush();
  assert.ok(screen().get('Button', 'Check status'));

  cases[0] = { ...ready, revision: ready.revision + 1, status: 'closed',
    resolution: { action: 'closed_without_change', date: null } };
  const verified = screen();
  assert.match(verified.text, /Request closed without recording a provider outcome/);
  assert.equal(verified.get('Button', 'Check status'), undefined);
  assert.equal(fixture.calls.writes.length, 1);
  assert.deepEqual(fixture.calls.reads, [ready.id]);
});

test('offer total uses the exact service period and keeps the baseline out of unlike comparisons', () => {
  const cost = concierge.assistedQuoteCost({ ...quote, commitment_months: 6, renewal: 'ends', service: 'bundle' }, 4500);
  assert.deepEqual(cost, { months: 6, totalCents: 19000, baselineCents: null, differenceCents: null });
});

test('a current bill request redirects to the exact case and the case opens even when it is outside the listed page', () => {
  const intake = harness('AssistedBillIntake', { providers: [], openRequestId: ready.id });
  const screen = intake.render('AssistedBillIntake', { target, name: 'Private bill', currency: 'CAD', current: true,
    close() {}, history: (id) => intake.calls.view.push(id) });
  assert.match(screen.text, /already has a private concierge request/);
  assert.doesNotMatch(screen.text, /Concierge help is unavailable/);
  assert.equal(screen.get('Button', 'Send private request'), undefined);
  assert.ok(screen.get('BillProviderDirectory'));
  screen.get('Button', 'View existing request').onPress();
  assert.deepEqual(intake.calls.view, [ready.id]);

  const history = harness('AssistedBillHistory', { cases: [], detailCase: ready });
  const item = history.render('AssistedBillHistory', { initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {} });
  assert.match(item.text, /Provider offer/);
  assert.match(item.text, /Recorded schedule at intake/);
});

test('an expired cached case preserves the historical offer and disables its scoped provider link', () => {
  const expired = { ...ready, authorized: true, expires_at: '2000-01-01T00:00:00Z' };
  const history = harness('AssistedBillHistory', { cases: [expired] });
  const item = history.render('AssistedBillHistory', { initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {} });
  assert.match(item.text, /Concierge permission has ended/);
  assert.match(item.text, /Provider offer/);
  assert.equal(item.get('Pressable', 'link'), undefined);
});
