import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as calendar from '../apps/mintea/lib/creditCheckInCalendar.ts';
import { deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import * as concierge from '../packages/core/src/domain/assistedBills.ts';
import { formatFullDate, isValidIsoDate, tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import { addBillDays, canRecordBillCancellation } from '../packages/core/src/domain/recurring.ts';

const ui = Object.fromEntries(['Button', 'DecorativeIcon', 'ErrorNotice', 'Field', 'Loading', 'SegmentedControl'].map((name) => [name, name]));
const directory = new URL('../apps/mintea/components/', import.meta.url);
const assistedBillDb = {};
const { outputText: assistedBillDbJs } = ts.transpileModule(
  readFileSync(new URL('../packages/core/src/db/assistedBills.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
);
new Function('require', 'exports', assistedBillDbJs)((name) => {
  assert.equal(name, '../domain/assistedBills');
  return concierge;
}, assistedBillDb);

const calendarUid = '2996c72c-9e5a-4d18-804f-1640a97876ee';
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
const closedCancellation = {
  ...ready, id: 'closed-cancellation', kind: 'cancel', status: 'closed', revision: 5, authorized: false,
  schedule_review_revision: 'original-schedule',
  result: { type: 'cancellation_steps', next_step: 'contact_support' },
  resolution: { action: 'confirmed_cancelled', date: '2026-12-24' },
  history: [{ revision: 5, action: 'confirmed_cancelled', occurred_at: time }],
};
const acceptedOffer = {
  ...ready, status: 'closed', authorized: false, revision: 5, schedule_review_revision: 'original-schedule',
  resolution: { action: 'confirmed_offer', date: '2026-12-24' },
};
const currentSchedules = (item, revision = item.schedule_review_revision) => ({
  scope: 'private-user.home', billRevisions: new Map([[item.bill_id, revision]]),
  renewableBillIds: new Set(item.kind === 'cancel' ? [item.bill_id] : []),
});

function harness(file, { platform = 'web', providers = [provider], cases = [ready], openRequestId = null, detailCase = null,
  resolveOutcome, readRequest, prepareSave, openShare, configured = true, readHistory, historyState = {}, followUpState = {},
  olderHistoryState = {}, submitOutcome, readOptions, intakeOptionsState = {}, intakeDeadline, now, timeZone = 'UTC', calendarUUID = () => calendarUid } = {}) {
  const state = [];
  const refs = [];
  const effects = [];
  const layouts = [];
  const callbacks = [];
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
  const device = {
    userId: viewer.id, appState: 'active', preference: 'on', locked: false, privacyReady: true, nativeResumeGeneration: 1,
  };
  const clock = { day: '2026-12-24', instant: now, timeZone };
  const DeviceDate = now ? class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.instant])); }
    static now() { return Date.parse(clock.instant); }
  } : Date;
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
  let callbackIndex = 0;
  let commitEffects = [];
  const calls = { submits: [], writes: [], reads: [], copies: [], saves: [], links: [], view: [], queryOptions: [], invalidations: [], focus: [], uuids: [] };
  const inlineFocus = { request: key => calls.focus.push(key), cancel: () => {}, target: () => undefined };
  const detailCache = new Map();
  const node = (type, props) => ({ type, props });
  const refetch = async () => undefined;
  let nativeChooserOpen = false;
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
      useCallback(callback, deps) {
        const slot = callbackIndex++;
        const previous = callbacks[slot];
        if (previous?.deps.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))) return previous.callback;
        callbacks[slot] = { deps, callback };
        return callback;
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
        if (queryKey[0] === 'assisted-bill-options') {
          calls.queryOptions.push(options);
          return { data: { providers, openRequestId }, isSuccess: true, refetch, ...intakeOptionsState };
        }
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
    'expo-crypto': { randomUUID: () => {
      if (file === 'PersonalCheckInCalendar') return calendarUUID();
      if (file !== 'AssistedBillIntake') return 'fixture-request-id';
      const id = calls.uuids.length ? `fixture-request-id-${calls.uuids.length + 1}` : 'fixture-request-id';
      calls.uuids.push(id);
      return id;
    } },
    'expo-router': { useNavigation: () => navigation },
    '@mintea/core': {
      ...concierge,
      ...assistedBillDb,
      addBillDays,
      canRecordBillCancellation,
      formatExactMoney: (amount) => `$${(amount / 100).toFixed(2)}`,
      formatFullDate,
      getDeviceTimeZone: () => clock.timeZone,
      isValidIsoDate,
      todayIso: () => clock.day,
      tryToIsoDateInTimeZone,
      assistedBillOptions: async (_client, billTarget, signal) => readOptions?.(billTarget, signal) ?? { providers, openRequestId },
      submitAssistedBill: async (_client, billTarget, selected, id, signal) => {
        calls.submits.push([billTarget, selected, id]);
        assert.ok(signal instanceof AbortSignal);
        return submitOutcome ? submitOutcome(id, signal) : id;
      },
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
    '../lib/creditCheckInCalendar': calendar,
    '../lib/deviceLock': { useDeviceLock: () => platform === 'web' || !configured ? null : { ...device, getSnapshot: () => device } },
    '../lib/deviceLockState': { deviceLockCoversSession },
    '../lib/useInlineFocus': { useInlineFocus: () => inlineFocus, inlineEscape: () => ({}) },
    '../lib/supabase': { isSupabaseConfigured: configured },
    '../lib/requestDeadline': { withQueryDeadline, withRequestDeadline: (run, message, time, controller) =>
      withRequestDeadline(run, message, intakeDeadline ?? time, controller) },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/copyBillRequest': { copyBillRequest: async (value) => { calls.copies.push(value); } },
    '../lib/saveFile': { canSaveFiles: true, saveTextFile: async (name, contents, mime, current, _verify, handoff) => {
      if (nativeChooserOpen) throw new Error('Close the current share sheet and try again.');
      await prepareSave?.(handoff);
      if (current && !current()) return false;
      if (nativeChooserOpen) throw new Error('Close the current share sheet and try again.');
      nativeChooserOpen = platform !== 'web';
      handoff?.onHandoff();
      calls.saves.push([name, contents, mime]);
      try {
        await openShare?.();
        return true;
      } finally {
        nativeChooserOpen = false;
      }
    } },
    './BillFollowUpCalendar': { BillFollowUpCalendar: 'BillFollowUpCalendar' },
    './BillPrivateRequest': { BillPrivateRequest: 'BillPrivateRequest' },
    './DateInput': { DateInput: 'DateInput' },
    './BillProviderDirectory': { BillProviderDirectory: 'BillProviderDirectory' },
    './BillDateInput': { BillDateInput: 'BillDateInput' },
    './AssistedBillHistory': { AssistedBillOffer: 'AssistedBillOffer' },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Annual' } },
    './budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    './ui': ui,
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL(file + '.tsx', directory), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'setInterval', 'document', 'Date', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, (...args) => setInterval(...args).unref(), browserDocument, DeviceDate);

  function render(component, props) {
    index = 0;
    refIndex = 0;
    effectIndex = 0;
    layoutIndex = 0;
    callbackIndex = 0;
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

  return { render, calls, viewer, device, clock, followUp: exports.useAssistedBillFollowUp,
    canReviewAssistedCancellation: exports.canReviewAssistedCancellation, blur: () => {
    viewer.focused = false;
    blur.forEach(listener => listener());
  }, browserBlur() { browserWindow.dispatchEvent(new Event('blur')); }, changeVisibility(state) {
    browserDocument.visibilityState = state;
    browserDocument.dispatchEvent(new Event('visibilitychange'));
  }, appChanges, changeAppState(state) {
    appState.currentState = state;
    device.appState = state;
    appChanges.forEach(listener => listener(state));
  }, cover() {
    [...effects, ...layouts].forEach(effect => effect.clean?.());
    effects.length = layouts.length = 0;
  }, unmount() { [...effects, ...layouts].forEach(effect => effect.clean?.()); }, remount() {
    [...effects, ...layouts].forEach(effect => effect.clean?.());
    for (const slots of [state, refs, effects, layouts, callbacks]) slots.length = 0;
  } };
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

test('an older provider-confirmed cancellation contributes to the Bills cue only with a verified renewable schedule', async () => {
  const closed = Array.from({ length: 20 }, (_, index) => ({ ...ready, id: `closed-${index}`, status: 'closed' }));
  let candidates = [closedCancellation];
  const fixture = harness('AssistedBillHistory', { readHistory: (cursor) => cursor ? candidates : closed });
  const current = currentSchedules(closedCancellation);
  const read = (schedules) => {
    fixture.followUp(true, schedules);
    return fixture.calls.queryOptions.at(-1);
  };
  const signal = new AbortController().signal;
  const eligible = read(current);
  assert.equal(await eligible.queryFn({ signal }), true);
  const finished = read({ ...current, renewableBillIds: new Set() });
  const otherHousehold = read({ scope: 'private-user.other', billRevisions: new Map(), renewableBillIds: new Set() });
  assert.notDeepEqual(eligible.queryKey, finished.queryKey);
  assert.notDeepEqual(finished.queryKey, otherHousehold.queryKey);
  for (const unavailable of [finished, otherHousehold, read(undefined)]) {
    assert.equal(await unavailable.queryFn({ signal }), false);
  }
  for (const item of [
    { ...closedCancellation, bill_id: null },
    { ...closedCancellation, schedule_review_revision: null },
    { ...closedCancellation, schedule_review_revision: 'earlier-schedule' },
    { ...closedCancellation, status: 'withdrawn' },
    { ...closedCancellation, status: 'working', authorized: true },
    { ...closedCancellation, resolution: { ...closedCancellation.resolution, date: '2026-02-30' } },
    { ...closedCancellation, resolution: { action: 'closed_without_change', date: null } },
  ]) {
    candidates = [item];
    assert.equal(await eligible.queryFn({ signal }), false);
  }
});

test('only an active subscription with a verified renewal in the current household can follow a cancellation', () => {
  const { canReviewAssistedCancellation: canReview } = harness('AssistedBillHistory');
  const scope = { userId: 'private-user', householdId: 'home' };
  const plan = { user_id: scope.userId, household_id: scope.householdId, state: 'tracked',
    cadence: 'monthly', classification: 'subscription', account_id: 'checking', cancellation_effective_date: null };
  const bill = { plan, accountName: 'Checking', nextTrackedDue: '2026-12-29' };
  assert.equal(canReview(bill, scope), true);
  assert.equal(canReview({ ...bill, nextTrackedDue: undefined, scheduledStartBeyondWindow: '2030-12-29' }, scope), true);
  assert.equal(canReview({ ...bill, nextTrackedDue: undefined }, scope), false);
  assert.equal(canReview({ ...bill, accountName: '' }, scope), false);
  for (const changes of [
    { state: 'hidden' }, { classification: 'bill' }, { cadence: 'once' }, { card_account_id: 'card' },
    { cancellation_effective_date: '2026-12-24' }, { user_id: 'different-reader' }, { household_id: 'other' },
  ]) assert.equal(canReview({ ...bill, plan: { ...plan, ...changes } }, scope), false);
});

test('request history keeps a closed cancellation actionable without recording a schedule outcome', () => {
  const historyState = { isFetching: false };
  const fixture = harness('AssistedBillHistory', { cases: [closedCancellation], historyState });
  let schedules = currentSchedules(closedCancellation);
  let refreshes = 0;
  const render = () => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => true,
    reviewSchedule: (item) => fixture.calls.view.push(item),
    scheduleReviews: schedules, refreshSchedules: () => refreshes++,
  });
  const row = render().get('Pressable', 'button');
  assert.match(row.accessibilityLabel, /Closed.*Provider cancellation recorded. Review the Mintea schedule./);
  row.onPress();
  const request = render();
  assert.match(request.text, /The provider outcome is recorded. Review the effective date/);
  assert.match(request.text, /You recorded provider-confirmed cancellation/);
  assert.equal(request.get('Button', 'I have cancellation confirmation'), undefined);
  const review = request.get('Button', 'Review Mintea subscription schedule');
  review.onPress();
  assert.deepEqual(fixture.calls.view, [closedCancellation]);
  assert.deepEqual(fixture.calls.writes, []);
  historyState.isFetching = true;
  assert.equal(render().get('Button', 'Review Mintea subscription schedule'), undefined);
  review.onPress();
  assert.equal(fixture.calls.view.length, 1);
  historyState.isFetching = false;
  schedules = undefined;
  assert.equal(render().get('Button', 'Review Mintea subscription schedule'), undefined);
  render().get('Button', 'Check tracked schedules').onPress();
  assert.equal(refreshes, 1);
  render().get('Button', 'Back to requests needing review').onPress();
  assert.doesNotMatch(render().text, /No requests currently need review/);
  schedules = { ...currentSchedules(closedCancellation), renewableBillIds: new Set() };
  assert.match(render().text, /No requests currently need review/);
  assert.equal(render().get('Pressable', 'button'), undefined);
});

test('a verified closed negotiation enters accepted-offer review and stops exposing a stale handoff', () => {
  const historyState = { isFetching: false };
  const closed = acceptedOffer;
  const fixture = harness('AssistedBillHistory', { cases: [closed], historyState });
  const render = () => fixture.render('AssistedBillHistory', { initialId: closed.id, close() {}, titleFor() {},
    scheduleReviews: currentSchedules(closed), canReviewSchedule: () => true, reviewSchedule: (item) => fixture.calls.view.push(item) });
  const review = render().get('Button', 'Review accepted offer');
  review.onPress();
  assert.deepEqual(fixture.calls.view, [closed]);
  historyState.isFetching = true;
  assert.equal(render().get('Button', 'Review accepted offer'), undefined);
  review.onPress();
  assert.equal(fixture.calls.view.length, 1);
  assert.deepEqual(fixture.calls.writes, []);
});

test('an accepted offer remains discoverable from Bills until its original schedule changes', async () => {
  const fixture = harness('AssistedBillHistory', { cases: [acceptedOffer] });
  let scheduleReviews = currentSchedules(acceptedOffer);
  const checkCue = () => {
    fixture.followUp(true, scheduleReviews);
    return fixture.calls.queryOptions.at(-1).queryFn({ signal: new AbortController().signal });
  };
  const render = () => fixture.render('AssistedBillHistory', { initialFollowUp: true, close() {}, titleFor() {},
    scheduleReviews, canReviewSchedule: () => true, reviewSchedule: (item) => fixture.calls.view.push(item) });
  assert.equal(await checkCue(), true);
  const row = render().get('Pressable', 'button');
  assert.match(row.accessibilityLabel, /Offer acceptance recorded. Review the Mintea schedule./);
  row.onPress();
  const review = render().get('Button', 'Review accepted offer');
  render().get('Button', 'Back to requests needing review').onPress();
  assert.ok(render().get('Pressable', 'button'));
  render().get('Pressable', 'button').onPress();
  scheduleReviews = currentSchedules(acceptedOffer, 'revised-schedule');
  assert.equal(await checkCue(), false);
  assert.equal(render().get('Button', 'Review accepted offer'), undefined);
  review.onPress();
  assert.deepEqual(fixture.calls.view, []);
  assert.match(render().text, /This provider outcome is in your history/);
  render().get('Button', 'Back to requests needing review').onPress();
  assert.match(render().text, /No requests currently need review/);
  render().get('Button', 'Show all requests').onPress();
  assert.ok(render().get('Pressable', 'button'));
});

test('accepted-offer review separates quote and schedule terms and requires a checked current revision', () => {
  const fixture = harness('AcceptedBillOfferReview');
  let edits = 0;
  let comparisons = 0;
  const props = { quote, provider: 'Lake Internet', acceptedOn: '2026-12-24', currency: 'USD',
    plan: { name: 'Internet', currency: 'USD', amount_cents: 12000, cadence: 'quarterly', updated_at: 'reviewed' },
    nextDue: '2027-01-15', today: '2026-12-26', visible: true, onEdit: () => edits++, onCompare: () => comparisons++, canCompare: true };
  const render = () => fixture.render('AcceptedBillOfferReview', props);
  const initial = render();
  assert.match(initial.text, /Current Mintea schedule.*USD.*Quarterly.*Next scheduled charge.*January 15, 2027/);
  assert.match(initial.text, /Accepted with\s+Lake Internet\s+on\s+December 24, 2026.*first billing date separately/);
  assert.match(initial.text, /A schedule repeats one amount.*one-time fees separately/);
  assert.deepEqual(initial.get('AssistedBillOffer'), { quote, currency: 'USD', baseline: null, today: props.today, accepted: true });
  assert.equal(initial.get('Button', 'Edit Mintea schedule').disabled, true);
  initial.get('Button', 'Edit Mintea schedule').onPress();
  assert.equal(edits, 0);
  initial.get('Button', 'Compare first-year costs').onPress();
  assert.equal(comparisons, 1);
  initial.get('Pressable', 'checkbox').onPress();
  assert.equal(render().get('Pressable', 'checkbox')['aria-checked'], true);
  render().get('Button', 'Edit Mintea schedule').onPress();
  assert.equal(edits, 1);
  props.plan = { ...props.plan, updated_at: 'new' };
  assert.equal(render().get('Button', 'Edit Mintea schedule').disabled, true);
  props.plan = { ...props.plan, currency: 'CAD' };
  const mismatch = render();
  assert.match(mismatch.get('ErrorNotice').message, /quote is in USD and the current schedule uses CAD/);
  assert.equal(mismatch.get('Button', 'Edit Mintea schedule'), undefined);
  assert.equal(mismatch.get('Button', 'Compare first-year costs'), undefined);
});

test('the filtered request history finds an older closed cancellation with a current renewal', async () => {
  const first = Array.from({ length: 20 }, (_, index) => ({ ...ready, id: `closed-${index}`, status: 'closed' }));
  const historyState = { data: { pages: [first], pageParams: [null] }, hasNextPage: true };
  const olderHistoryState = {};
  const cursors = [];
  const fixture = harness('AssistedBillHistory', { historyState, olderHistoryState, readHistory(cursor, signal) {
    assert.ok(signal instanceof AbortSignal);
    cursors.push(cursor);
    return [closedCancellation];
  } });
  const render = () => fixture.render('AssistedBillHistory', {
    initialFollowUp: true, close() {}, titleFor() {}, canReviewSchedule: () => true, reviewSchedule() {},
    scheduleReviews: currentSchedules(closedCancellation),
  });
  assert.equal(render().get('Pressable', 'button'), undefined);
  const lookup = fixture.calls.queryOptions.at(-1);
  assert.equal(lookup.enabled, true);
  olderHistoryState.data = await lookup.queryFn({ signal: new AbortController().signal });
  olderHistoryState.isSuccess = true;
  render();
  assert.deepEqual(cursors, [first.at(-1).id]);
  assert.match(render().get('Pressable', 'button').accessibilityLabel, /Provider cancellation recorded/);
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
  off.render('AssistedBillIntake', { ...props, visible: false });
  assert.equal(off.calls.queryOptions.at(-1).enabled, false);
  const fallback = off.render('AssistedBillIntake', props);
  assert.equal(off.calls.queryOptions.at(-1).enabled, true);
  assert.equal(fallback.get('BudgetDialog').title, 'Bill help and requests');
  assert.match(fallback.text, /New concierge requests are unavailable for this bill.*Contact your provider directly.*ask for a written quote/s);
  assert.equal(fallback.get('BillProviderDirectory').kind, 'negotiate');
  assert.equal(fallback.get('BillPrivateRequest').kind, 'negotiate');
  assert.ok(fallback.get('Button', 'View my bill requests'));
  assert.equal(fallback.get('Button', 'Send private request'), undefined);
  const cancel = harness('AssistedBillIntake', { providers: [] }).render('AssistedBillIntake', { ...props, target: { ...target, kind: 'cancel' } });
  assert.equal(cancel.get('BudgetDialog').title, 'Bill help and requests');
  assert.match(cancel.text, /New concierge requests are unavailable.*Contact your provider directly.*provider or app store account/s);
  assert.equal(cancel.get('BillProviderDirectory').kind, 'cancel');
  assert.equal(cancel.get('BillPrivateRequest').kind, 'cancel');

  const available = harness('AssistedBillIntake');
  const screen = () => available.render('AssistedBillIntake', { ...props, history: (id) => available.calls.view.push(id) });
  screen().get('Button', 'Example internet · Canada').onPress();
  const consent = screen();
  assert.match(consent.text, /I manage this account and authorize Mintea concierge to\s+ask for a lower price/);
  assert.match(consent.text, /lasts up to 14 days/);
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
  assert.deepEqual(available.calls.view, ['fixture-request-id']);
});

test('an unverified availability check keeps self-service and history available without reporting that intake is closed', () => {
  for (const intakeOptionsState of [{ isSuccess: false, isError: true }, { isPaused: true }]) {
    const fixture = harness('AssistedBillIntake', { providers: [], intakeOptionsState });
    const screen = renderIntake(fixture);
    const error = screen.get('ErrorNotice');
    assert.equal(error.message, 'Could not verify concierge availability.');
    assert.equal(typeof error.onRetry, 'function');
    assert.doesNotMatch(screen.text, /New concierge requests are unavailable/);
    assert.equal(screen.get('BillProviderDirectory').kind, target.kind);
    assert.equal(screen.get('BillPrivateRequest').kind, target.kind);
    assert.ok(screen.get('Button', 'View my bill requests'));
    assert.equal(screen.get('Button', 'Send private request'), undefined);
  }

  const fixture = harness('AssistedBillIntake', { providers: [], intakeOptionsState: { isFetching: true } });
  const screen = renderIntake(fixture);
  assert.ok(screen.get('Loading', 'Checking concierge availability…'));
  assert.doesNotMatch(screen.text, /New concierge requests are unavailable/);
});

test('renewed provider scope requires fresh consent even when all public fields match', async () => {
  const oldScope = { ...provider, scope_version: 'old-scope' };
  const newScope = { ...provider, scope_version: 'new-scope' };
  const providers = [oldScope];
  const fixture = harness('AssistedBillIntake', { providers });
  const screen = () => renderIntake(fixture);

  authorizeIntake(screen);
  assert.equal(screen().get('Button', 'Send private request').disabled, false);
  providers[0] = newScope;
  assert.match(screen().get('ErrorNotice').message, /provider or schedule changed/);
  assert.equal(screen().get('Pressable', 'checkbox').disabled, true);
  const staleSend = screen().get('Button', 'Send private request');
  assert.equal(staleSend.disabled, true);
  staleSend.onPress();
  assert.deepEqual(fixture.calls.submits, []);

  screen().get('Button', 'Back to providers').onPress();
  screen().get('Button', 'Example internet · Canada').onPress();
  assert.equal(screen().get('Pressable', 'checkbox').accessibilityState.checked, false);
  screen().get('Pressable', 'checkbox').onPress();
  screen().get('Button', 'Send private request').onPress();
  await flush();
  assert.deepEqual(fixture.calls.submits, [[target, newScope, 'fixture-request-id']]);
});

test('a desk closure during consent disables intake and shows the provider guide in that review', () => {
  const providers = [provider];
  const fixture = harness('AssistedBillIntake', { providers });
  const screen = () => renderIntake(fixture);
  authorizeIntake(screen);
  const staleSend = screen().get('Button', 'Send private request');
  providers.length = 0;

  const paused = screen();
  assert.match(paused.text, /New concierge requests are unavailable/);
  assert.equal(paused.get('Button', 'Send private request').disabled, true);
  assert.equal(paused.get('BillProviderDirectory').kind, target.kind);
  assert.equal(paused.get('BillPrivateRequest').kind, target.kind);
  staleSend.onPress();
  assert.deepEqual(fixture.calls.submits, []);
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
  assert.deepEqual(fixture.calls.writes, [[ready, 'fixture-request-id', 'closed_without_change', null, 'UTC']]);
  assert.deepEqual(fixture.calls.invalidations, [{ queryKey: ['assisted-bill-history', 'private-user', 'follow-up'] }]);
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

test('each guide passes the current session to its calendar control and keeps public Help available', () => {
  for (const kind of ['cancel', 'negotiate']) {
    const fixture = harness('BillPrivateRequest');
    const calendarProps = () => fixture.render('BillPrivateRequest', { kind }).get('BillFollowUpCalendar');
    const signedIn = calendarProps();
    assert.equal(signedIn.viewer, fixture.viewer.id);
    assert.equal(signedIn.sessionScope, fixture.viewer.scope);
    assert.equal(signedIn.isCurrentSession(), true);
    fixture.viewer.current = false;
    assert.equal(signedIn.isCurrentSession(), false);
    fixture.viewer.session = null;
    const signedOut = calendarProps();
    assert.equal(signedOut.viewer, null);
    assert.equal(signedOut.sessionScope, fixture.viewer.scope);
    assert.equal(signedOut.isCurrentSession, undefined);
    fixture.unmount();

    const demo = harness('BillPrivateRequest', { configured: false });
    assert.deepEqual(demo.render('BillPrivateRequest', { kind }).get('BillFollowUpCalendar'), {
      viewer: null, sessionScope: undefined, isCurrentSession: undefined,
    });
    demo.unmount();
  }
});

function calendarView({ platform = 'web', signedIn = true, configured = true, purpose, ...options } = {}) {
  const fixture = harness('PersonalCheckInCalendar', { platform, configured, ...options });
  const nextImport = purpose === 'statement';
  const trigger = nextImport ? 'Plan next import' : 'Plan a calendar follow-up';
  const cancel = nextImport ? 'Cancel check-in' : 'Cancel follow-up';
  let disabled = false;
  const render = () => fixture.render('PersonalCheckInCalendar', {
    viewer: signedIn ? fixture.viewer.id : null,
    sessionScope: configured ? fixture.viewer.scope : undefined,
    isCurrentSession: signedIn ? () => fixture.viewer.current : undefined,
    purpose, disabled,
  });
  const button = label => render().get('Button', label);
  const press = label => {
    const control = button(label);
    assert.ok(control, label);
    assert.equal(Boolean(control.disabled || control.loading), false, label);
    control.onPress();
  };
  const date = () => render().get('DateInput', nextImport ? 'Next import date' : 'Follow-up date');
  const open = () => press(trigger);
  const review = (day = '2027-01-03') => {
    open();
    date().onChange(day);
    press('Review check-in');
  };
  const action = platform === 'web' ? 'Download calendar file' : 'Save or share calendar file';
  return { ...fixture, render, button, press, date, open, review, save: () => press(action), action, trigger, cancel,
    setDisabled(value) { disabled = value; render(); } };
}

test('a public calendar follow-up needs a future date, review, and explicit download', async () => {
  const screen = calendarView({ signedIn: false, configured: false });
  screen.open();
  assert.equal(screen.render().get('SegmentedControl'), undefined);
  assert.equal(screen.date().min, '2026-12-25');
  assert.equal(screen.button('Review check-in').disabled, true);
  for (const invalid of ['2026-12-23', '2026-12-24', '2027-02-29', '2027-01-3']) {
    screen.date().onChange(invalid);
    assert.equal(screen.button('Review check-in').disabled, true, invalid);
    screen.date().onSubmitEditing();
    assert.match(screen.date().error, /Choose a future date/);
    assert.equal(screen.button(screen.action), undefined);
  }
  screen.date().onChange('2027-01-03');
  screen.date().onSubmitEditing();
  assert.match(screen.render().text, /Review calendar event.*Personal check-in.*All day on January 3, 2027/);
  assert.match(screen.render().text, /Anyone with access to the destination calendar/);
  assert.deepEqual(screen.calls.saves, []);
  screen.save();
  await flush();
  assert.equal(screen.calls.saves.length, 1);
  const [filename, contents, mime] = screen.calls.saves[0];
  assert.equal(filename, 'mintea-personal-check-in.ics');
  assert.equal(mime, 'text/calendar');
  const lines = contents.split('\r\n');
  assert.match(lines[6], /^DTSTAMP:\d{8}T\d{6}Z$/);
  assert.deepEqual(lines, [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mintea//Calendar//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
    `UID:${calendarUid}`, lines[6], 'DTSTART;VALUE=DATE:20270103',
    'SUMMARY:Personal check-in', 'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT', 'END:VCALENDAR', '',
  ]);
  assert.match(screen.render().text, /Download started\. Import the file into your calendar/);
  screen.press('Done');
  assert.equal(screen.date(), undefined);
  assert.deepEqual(screen.calls.focus, ['date', 'review', 'trigger']);
  assert.deepEqual(screen.calls.writes, []);
  assert.deepEqual(screen.calls.submits, []);
  screen.unmount();
});

test('a calendar draft can be changed or canceled and must still be in the future at save', async () => {
  const screen = calendarView();
  screen.review();
  const staleSave = screen.button(screen.action).onPress;
  screen.press('Change date');
  assert.equal(screen.date().value, '2027-01-03');
  screen.date().onChange('2027-01-04');
  screen.press('Review check-in');
  staleSave();
  assert.match(screen.render().text, /January 4, 2027/);

  const save = screen.button(screen.action).onPress;
  screen.clock.day = '2027-01-04';
  save();
  assert.equal(screen.date().min, '2027-01-05');
  assert.match(screen.date().error, /Choose a date after today/);
  screen.press('Cancel follow-up');
  screen.open();
  assert.equal(screen.date().value, '');
  await flush();
  assert.deepEqual(screen.calls.saves, []);
  screen.unmount();
});

test('the optional import check-in suggests next month and saves only one generic event after review', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = calendarView({ platform, purpose: 'statement' });
    screen.clock.day = '2027-01-31';
    assert.equal(screen.button(screen.trigger).variant, 'ghost');
    assert.equal(screen.button(screen.trigger).expanded, false);
    assert.equal(screen.date(), undefined);
    assert.deepEqual(screen.calls.focus, []);
    screen.open();
    assert.equal(screen.date().min, '2027-02-01');
    assert.equal(screen.date().value, '2027-02-28');
    assert.equal(screen.render().get('SegmentedControl').value, 'once');
    assert.equal(screen.button(screen.action), undefined);
    screen.date().onChange('2027-03-01');
    screen.press('Review check-in');
    assert.match(screen.render().text, /Review calendar event.*Personal check-in.*All day on March 1, 2027/);
    assert.deepEqual(screen.calls.saves, []);
    screen.press(screen.cancel);
    assert.deepEqual(screen.calls.focus, ['date', 'review', 'trigger']);
    screen.open();
    assert.equal(screen.date().value, '2027-02-28');
    screen.press('Review check-in');
    screen.save();
    await flush();
    const [[filename, contents, mime]] = screen.calls.saves;
    assert.equal(screen.calls.saves.length, 1);
    assert.equal(filename, 'mintea-personal-check-in.ics');
    assert.equal(mime, 'text/calendar');
    assert.deepEqual(contents.split('\r\n').filter((line) => !line.startsWith('DTSTAMP:')), [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mintea//Calendar//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
      `UID:${calendarUid}`, 'DTSTART;VALUE=DATE:20270228', 'SUMMARY:Personal check-in',
      'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT', 'END:VCALENDAR', '',
    ]);
    screen.press('Done');
    screen.unmount();
  }
});

test('statement imports can review six exact all-day dates before exporting the same private file on repeat saves', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    let issued = 0;
    const screen = calendarView({ platform, purpose: 'statement', now: '2026-12-24T12:00:00Z',
      calendarUUID: () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`,
    });
    screen.open();
    const frequency = screen.render().get('SegmentedControl');
    assert.equal(frequency.options.find(({ value }) => value === 'monthly').label, 'Monthly for 6 months');
    frequency.onChange('monthly');
    screen.date().onChange('2027-01-31');
    screen.press('Review check-ins');
    const review = screen.render();
    assert.match(review.text, /Review six calendar check-ins.*Personal check-in · All day/);
    assert.match(review.text, /avoid duplicates.*Download and import each statement yourself/);
    const list = review.get('View', 'Check-in dates');
    assert.equal(list.role, 'list');
    const days = ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30'];
    assert.deepEqual(list.children.map(({ props }) => [props.role, props.children.props.children]),
      days.map((day) => ['listitem', formatFullDate(day)]));
    assert.deepEqual(screen.calls.saves, []);
    screen.save();
    await flush();
    assert.equal(screen.calls.saves.length, 1);
    const [filename, contents, mime] = screen.calls.saves[0];
    assert.equal(filename, 'mintea-personal-check-in.ics');
    assert.equal(mime, 'text/calendar');
    assert.deepEqual(contents.match(/^DTSTART;VALUE=DATE:\d{8}/gm), days.map((day) => `DTSTART;VALUE=DATE:${day.replaceAll('-', '')}`));
    assert.equal(contents.match(/BEGIN:VEVENT/g).length, 6);
    assert.equal(new Set(contents.match(/^UID:.+$/gm)).size, 6);
    assert.equal(contents.match(/SUMMARY:Personal check-in\r\nCLASS:PRIVATE\r\nTRANSP:TRANSPARENT/g).length, 6);
    assert.doesNotMatch(contents, /private-user|statement|account|LOCATION|DESCRIPTION|ATTENDEE|ORGANIZER|RRULE/i);
    screen.clock.instant = '2026-12-24T12:30:00Z';
    screen.save();
    await flush();
    assert.deepEqual(screen.calls.saves[1], screen.calls.saves[0]);
    assert.equal(issued, 6);
    screen.press('Change date or frequency');
    assert.equal(screen.date().value, '2027-01-31');
    assert.equal(screen.render().get('SegmentedControl').value, 'monthly');
    screen.press('Cancel check-in');
    screen.open();
    assert.equal(screen.render().get('SegmentedControl').value, 'once');
    screen.unmount();
  }
});

test('monthly statement check-ins stop at the calendar boundary and expire before file handoff', async () => {
  const outOfRange = calendarView({ purpose: 'statement' });
  outOfRange.open();
  outOfRange.render().get('SegmentedControl').onChange('monthly');
  outOfRange.date().onChange('9999-08-01');
  assert.equal(outOfRange.button('Review check-ins').disabled, true);
  outOfRange.date().onSubmitEditing();
  assert.match(outOfRange.date().error, /all six check-ins fit/);
  assert.equal(outOfRange.button(outOfRange.action), undefined);
  outOfRange.unmount();

  const preparation = Promise.withResolvers();
  const expired = calendarView({ purpose: 'statement', prepareSave: () => preparation.promise,
    calendarUUID: () => globalThis.crypto.randomUUID(),
  });
  expired.open();
  expired.render().get('SegmentedControl').onChange('monthly');
  expired.date().onChange('2027-01-31');
  expired.press('Review check-ins');
  expired.save();
  expired.clock.day = '2027-01-31';
  preparation.resolve();
  await flush();
  assert.deepEqual(expired.calls.saves, []);
  assert.equal(expired.button(expired.action).disabled, true);
  assert.match(expired.render().get('ErrorNotice').message, /Choose a date after today/);
  expired.press('Change date or frequency');
  assert.equal(expired.date().min, '2027-02-01');
  assert.equal(expired.render().get('SegmentedControl').value, 'monthly');
  expired.unmount();
});

test('saving the same calendar review again reuses its file, and a fresh review gets a new event', async () => {
  const scenarios = [['statement', 'web'], ['statement', 'ios'], ['statement', 'android'], ['bill', 'web']];
  for (const [purpose, platform] of scenarios) {
    let issued = 0;
    const screen = calendarView({ platform, purpose, now: '2026-12-24T12:00:00Z',
      calendarUUID: () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`,
    });
    const savedUid = () => screen.calls.saves.at(-1)[1].match(/^UID:[^\r\n]+/m)[0];
    screen.review();
    screen.save();
    await flush();
    const originalUid = savedUid();
    screen.clock.instant = '2026-12-24T12:30:00Z';
    screen.save();
    await flush();
    assert.equal(screen.calls.saves.length, 2);
    assert.deepEqual(screen.calls.saves[1], screen.calls.saves[0]);
    assert.equal(issued, 1);

    const staleSave = screen.button(screen.action).onPress;
    screen.press('Change date');
    screen.date().onChange('2027-01-05');
    screen.press('Review check-in');
    staleSave();
    assert.equal(screen.calls.saves.length, 2);
    screen.save();
    await flush();
    assert.match(screen.calls.saves[2][1], /DTSTART;VALUE=DATE:20270105/);
    const changedUid = savedUid();
    assert.notEqual(changedUid, originalUid);

    screen.press('Done');
    screen.review('2027-01-05');
    screen.save();
    await flush();
    const reopenedUid = savedUid();
    assert.notEqual(reopenedUid, changedUid);

    const previousReaderSave = screen.button(screen.action).onPress;
    screen.viewer.scope = {};
    screen.viewer.id = 'next-reader';
    screen.device.userId = screen.viewer.id;
    screen.render();
    previousReaderSave();
    assert.equal(screen.button(screen.action), undefined);
    assert.equal(screen.calls.saves.length, 4);
    screen.review('2027-01-05');
    screen.save();
    await flush();
    assert.equal(screen.calls.saves.length, 5);
    assert.notEqual(savedUid(), reopenedUid);
    assert.doesNotMatch(screen.calls.saves.at(-1)[1], /private-user|next-reader/);
    screen.unmount();
  }
});

test('an import check-in retires an unfinished handoff when the receipt becomes unavailable', async () => {
  for (const platform of ['web', 'android']) {
    const preparation = Promise.withResolvers();
    let signal;
    const screen = calendarView({ platform, purpose: 'statement', prepareSave: (options) => {
      signal = options.signal;
      return preparation.promise;
    } });
    screen.review();
    screen.save();
    screen.setDisabled(true);
    assert.equal(signal.aborted, true);
    preparation.resolve();
    await flush();
    assert.deepEqual(screen.calls.saves, []);
    assert.equal(screen.button(screen.trigger).disabled, true);
    assert.equal(screen.button(screen.action), undefined);
    screen.unmount();
  }
});

test('a covered native share preserves the review and retries the same event after the chooser closes', async () => {
  for (const platform of ['ios', 'android']) {
    for (const purpose of ['statement', 'bill']) {
      const first = Promise.withResolvers();
      const retry = Promise.withResolvers();
      let shares = 0;
      let issued = 0;
      const screen = calendarView({ platform, purpose,
        calendarUUID: () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`,
        openShare: () => (++shares === 1 ? first : retry).promise,
      });
      screen.review();
      screen.save();
      await flush();
      assert.equal(screen.button(screen.cancel).disabled, true);
      screen.cover();
      assert.equal(screen.appChanges.size, 0);
      assert.match(screen.render().text, /Review calendar event/);
      assert.equal(screen.button(screen.cancel).disabled, false);
      screen.save();
      await flush();
      assert.equal(issued, 1);
      assert.equal(shares, 1);
      assert.equal(screen.calls.saves.length, 1);
      assert.match(screen.render().get('ErrorNotice').message, /share sheet/);
      first.resolve();
      await flush();
      assert.doesNotMatch(screen.render().text, /If you saved a copy/);
      assert.match(screen.render().text, /Review calendar event/);
      screen.save();
      await flush();
      assert.equal(screen.render().get('ErrorNotice'), undefined);
      assert.equal(issued, 1);
      assert.equal(shares, 2);
      assert.deepEqual(screen.calls.saves[1], screen.calls.saves[0]);
      assert.equal(screen.button(screen.cancel).disabled, true);
      retry.resolve();
      await flush();
      screen.press('Done');
      screen.unmount();
    }
  }
});

test('a canceled, blurred, backgrounded, locked, or stale calendar preparation cannot hand off', async () => {
  const interruptions = [
    ['cancel', 'web', screen => screen.press('Cancel follow-up')],
    ['browser blur', 'web', screen => screen.browserBlur()],
    ['browser visibility', 'web', screen => { screen.changeVisibility('hidden'); screen.changeVisibility('visible'); }],
    ['navigation blur', 'web', screen => { screen.blur(); screen.viewer.focused = true; }],
    ['native background', 'ios', screen => { screen.changeAppState('background'); screen.changeAppState('active'); }],
    ['live device lock', 'ios', screen => { screen.device.locked = true; }],
    ['live native resume generation', 'ios', screen => { screen.device.nativeResumeGeneration++; }],
    ['session replacement', 'web', screen => { screen.viewer.scope = {}; screen.render(); }],
    ['live session invalidation', 'web', screen => { screen.viewer.current = false; }],
    ['date rollover', 'web', screen => { screen.clock.day = '2027-01-03'; }],
    ['unmount', 'web', screen => screen.unmount()],
  ];
  for (const [reason, platform, interrupt] of interruptions) {
    const preparation = Promise.withResolvers();
    let signal;
    const screen = calendarView({ platform, prepareSave: options => {
      assert.equal(options.timeoutMs, 15_000);
      signal = options.signal;
      return preparation.promise;
    } });
    screen.review();
    screen.save();
    assert.equal(signal.aborted, false, reason);
    interrupt(screen);
    preparation.resolve();
    await flush();
    assert.equal(signal.aborted, true, reason);
    assert.deepEqual(screen.calls.saves, [], reason);
    screen.unmount();
    assert.equal(screen.appChanges.size, 0, reason);
  }
});

test('a signed-out native retry hands off once and leaves a started calendar chooser in control', async () => {
  const preparation = Promise.withResolvers();
  const chooser = Promise.withResolvers();
  const signals = [];
  const screen = calendarView({ platform: 'ios', signedIn: false, prepareSave: ({ signal }) => {
    signals.push(signal);
    return signals.length === 1 ? preparation.promise : undefined;
  }, openShare: () => chooser.promise });
  screen.review();
  screen.save();
  screen.changeAppState('inactive');
  screen.changeAppState('active');
  assert.equal(signals[0].aborted, true);
  screen.save();
  await flush();
  assert.equal(screen.calls.saves.length, 1);
  assert.equal(screen.button('Cancel follow-up').disabled, true);
  screen.changeAppState('background');
  screen.device.nativeResumeGeneration++;
  screen.render();
  assert.equal(signals[1].aborted, false);
  screen.changeAppState('active');
  chooser.resolve();
  preparation.resolve();
  await flush();
  assert.equal(screen.calls.saves.length, 1);
  assert.match(screen.render().text, /If you saved a copy, import it into your calendar/);
  screen.press('Done');
  screen.unmount();
  assert.equal(signals[1].aborted, false);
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
    assert.match(view.text, /Projected total over\s+24\s+months/);
    assert.match(view.text, /One-time charges.*\$10\.00/);
    assert.match(view.text, /Maximum early exit fee.*\$20\.00/);
    assert.match(view.text, /24-month commitment/);
    assert.match(view.text, /same period.*\$1080\.00/);
    assert.match(view.text, /Projected cost is \$170\.00 lower than your recorded schedule/);
    assert.doesNotMatch(view.text, /Offer acceptance recorded|verified savings/i);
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

function historyScreen(fixture, item) {
  return () => fixture.render('AssistedBillHistory', {
    initialId: item.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {},
  });
}

test('a Pacific cancellation uses the local day and allows the inclusive 730-day range', async () => {
  const timeZone = 'America/Los_Angeles';
  const item = { ...ready, kind: 'cancel', result: null, history: [] };
  for (const date of ['1900-01-01', '2026-12-24', '2028-12-23']) {
    const fixture = harness('AssistedBillHistory', { cases: [item], now: '2026-12-25T01:30:00Z', timeZone });
    const screen = historyScreen(fixture, item);
    screen().get('Button', 'I have cancellation confirmation').onPress();
    const input = screen().get('BillDateInput');
    assert.deepEqual([input.value, input.today, input.min, input.max], ['', '2026-12-24', '1900-01-01', '2028-12-23']);
    assert.match(screen().text, /calendar uses America\/Los Angeles/);
    for (const invalid of ['1899-12-31', '2028-12-24']) {
      screen().get('BillDateInput').onChange(invalid);
      assert.equal(screen().get('Button', 'Record confirmed cancellation').disabled, true);
    }
    screen().get('BillDateInput').onChange(date);
    screen().get('Pressable', 'checkbox').onPress();
    screen().get('Button', 'Record confirmed cancellation').onPress();
    await flush();
    assert.deepEqual(fixture.calls.writes.map(([, , action, value, zone]) => [action, value, zone]),
      [['confirmed_cancelled', date, timeZone]]);
    fixture.unmount();
  }
});

test('offer acceptance uses local publication, today, and the end of the inclusive UTC expiration day', async () => {
  for (const { timeZone, now, publication, deadline, today, expected } of [
    { timeZone: 'America/Los_Angeles', now: '2026-12-25T01:30:00Z', publication: '2026-12-25T00:30:00Z',
      deadline: '2026-12-25', today: '2026-12-24', expected: '2026-12-24' },
    { timeZone: 'Asia/Tokyo', now: '2026-12-24T18:00:00Z', publication: '2026-12-24T16:00:00Z',
      deadline: '2026-12-24', today: '2026-12-25', expected: '2026-12-25' },
    { timeZone: 'Asia/Tokyo', now: '2026-12-25T18:00:00Z', publication: '2026-12-24T16:00:00Z',
      deadline: '2026-12-24', today: '2026-12-26', expected: '2026-12-25' },
  ]) {
    const item = { ...ready, created_at: publication, result: { ...quote, expires_on: deadline },
      history: [{ revision: ready.revision, action: 'quote', occurred_at: publication }] };
    const fixture = harness('AssistedBillHistory', { cases: [item], now, timeZone });
    const screen = historyScreen(fixture, item);
    const before = screen();
    const deadlineLabel = now.slice(0, 10) > deadline ? 'Offer expired' : 'Offer available through';
    assert.ok(before.text.replace(/\s+/g, ' ').includes(`${deadlineLabel} ${formatFullDate(deadline)} UTC.`));
    assert.match(before.text, /Request events are dated in UTC/);
    before.get('Button', 'I accepted with the provider').onPress();
    const input = screen().get('BillDateInput');
    assert.deepEqual([input.today, input.min, input.max], [today, expected, expected]);
    for (const invalid of [addBillDays(expected, -1), addBillDays(expected, 1)]) {
      screen().get('BillDateInput').onChange(invalid);
      assert.equal(screen().get('Button', 'Record offer acceptance').disabled, true);
    }
    screen().get('BillDateInput').onChange(expected);
    screen().get('Pressable', 'checkbox').onPress();
    screen().get('Button', 'Record offer acceptance').onPress();
    await flush();
    assert.deepEqual(fixture.calls.writes.map(([, , action, date, zone]) => [action, date, zone]),
      [['confirmed_offer', expected, timeZone]]);
    fixture.unmount();
  }
});

test('the provider confirmation form stays locked without one verifiable publication', () => {
  const publication = { revision: ready.revision, action: 'quote', occurred_at: '2026-12-24T17:30:00Z' };
  for (const history of [[], [publication, publication], [{ ...publication, revision: ready.revision - 1 }],
    [{ ...publication, occurred_at: '2026-12-23T17:30:00Z' }], [{ ...publication, occurred_at: '2026-02-30T17:30:00Z' }]]) {
    const item = { ...ready, created_at: '2026-12-24T16:00:00Z', history, result: { ...quote, expires_on: '2026-12-25' } };
    const fixture = harness('AssistedBillHistory', { cases: [item], now: '2026-12-25T00:30:00Z' });
    const screen = historyScreen(fixture, item);
    screen().get('Button', 'I accepted with the provider').onPress();
    assert.equal(screen().get('BillDateInput').editable, false);
    assert.equal(screen().get('Button', 'Record offer acceptance').disabled, true);
    assert.deepEqual(fixture.calls.writes, []);
    fixture.unmount();
  }
});

test('an invalid date never becomes a usable offer, permission, or receipt', () => {
  const item = { ...ready, created_at: '2026-02-30T17:30:00Z', expires_at: '2099-02-30T17:30:00Z',
    result: { ...quote, expires_on: '2099-02-30' },
    history: [{ revision: ready.revision, action: 'quote', occurred_at: '2026-12-22T24:00:00Z' }] };
  const fixture = harness('AssistedBillHistory', { cases: [item], now: '2026-12-25T00:30:00Z' });
  const screen = historyScreen(fixture, item);
  const detail = screen();
  assert.match(detail.text, /Date unavailable/);
  assert.match(detail.text, /Offer expiration unavailable/);
  assert.match(detail.text, /Could not verify when permission ends/);
  assert.doesNotMatch(detail.text, /Open official provider site/);
  detail.get('Button', 'I accepted with the provider').onPress();
  assert.equal(screen().get('BillDateInput').editable, false);
  assert.equal(screen().get('Button', 'Record offer acceptance').disabled, true);
  assert.deepEqual(fixture.calls.writes, []);
  fixture.unmount();
});

test('a rejected outcome preserves the date, rechecks consent, and locks a stale revision', async () => {
  for (const code of ['22023', '40001']) {
    const item = { ...ready, kind: 'cancel', result: null, history: [] };
    const client = { rpc() { return { data: null, error: { code, message: 'raw server details' } }; } };
    const fixture = harness('AssistedBillHistory', {
      cases: [item], now: '2026-12-25T01:30:00Z', timeZone: 'America/Los_Angeles',
      resolveOutcome: (...args) => assistedBillDb.resolveAssistedBill(client, ...args.slice(0, -1)),
    });
    const screen = historyScreen(fixture, item);
    screen().get('Button', 'I have cancellation confirmation').onPress();
    screen().get('BillDateInput').onChange('2026-12-24');
    screen().get('Pressable', 'checkbox').onPress();
    const save = screen().get('Button', 'Record confirmed cancellation');
    save.onPress();
    await flush();
    const rejected = screen();
    assert.match(rejected.get('ErrorNotice').message, code === '40001' ? /request changed/ : /date was not saved/);
    assert.doesNotMatch(rejected.get('ErrorNotice').message, /raw server/);
    assert.equal(rejected.get('BillDateInput').value, '2026-12-24');
    assert.equal(rejected.get('Pressable', 'checkbox')['aria-checked'], false);
    assert.equal(rejected.get('Button', 'Record confirmed cancellation').disabled, true);
    assert.equal(rejected.get('BillDateInput').editable, code === '22023');
    save.onPress();
    rejected.get('BillDateInput').onChange('2026-12-23');
    if (code === '40001') {
      assert.equal(screen().get('BillDateInput').value, '2026-12-24');
      assert.equal(screen().get('Pressable', 'checkbox').disabled, true);
    } else {
      assert.equal(screen().get('BillDateInput').value, '2026-12-23');
      assert.equal(screen().get('ErrorNotice'), undefined);
      screen().get('Pressable', 'checkbox').onPress();
      assert.equal(screen().get('Button', 'Record confirmed cancellation').disabled, false);
    }
    assert.equal(fixture.calls.writes.length, 1);
    assert.deepEqual(fixture.calls.reads, []);
    fixture.unmount();
  }
});

test('a device zone change preserves the draft and requires fresh acknowledgment before writing', async () => {
  const item = { ...ready, kind: 'cancel', result: null, history: [] };
  const fixture = harness('AssistedBillHistory', {
    cases: [item], now: '2026-12-25T01:30:00Z', timeZone: 'America/Los_Angeles',
  });
  const screen = historyScreen(fixture, item);
  screen().get('Button', 'I have cancellation confirmation').onPress();
  screen().get('BillDateInput').onChange('2026-12-24');
  screen().get('Pressable', 'checkbox').onPress();
  const prior = screen().get('Button', 'Record confirmed cancellation');
  assert.equal(prior.disabled, false);
  fixture.clock.timeZone = 'Asia/Tokyo';
  prior.onPress();
  assert.deepEqual(fixture.calls.writes, []);
  const changed = screen();
  assert.match(changed.text, /Your device time zone changed/);
  assert.equal(changed.get('BillDateInput').value, '2026-12-24');
  assert.equal(changed.get('BillDateInput').today, '2026-12-24');
  assert.equal(changed.get('Button', 'Record confirmed cancellation').disabled, true);
  changed.get('Button', 'Review with current time zone').onPress();
  assert.equal(screen().get('BillDateInput').value, '2026-12-24');
  assert.equal(screen().get('BillDateInput').today, '2026-12-25');
  assert.match(screen().text, /calendar uses Asia\/Tokyo/);
  assert.equal(screen().get('Button', 'Record confirmed cancellation').disabled, true);
  screen().get('Pressable', 'checkbox').onPress();
  const captured = screen().get('Button', 'Record confirmed cancellation');
  screen().get('BillDateInput').onChange('2026-12-25');
  captured.onPress();
  assert.deepEqual(fixture.calls.writes, []);
  screen().get('Pressable', 'checkbox').onPress();
  screen().get('Button', 'Record confirmed cancellation').onPress();
  await flush();
  assert.deepEqual(fixture.calls.writes.map(([, , action, date, zone]) => [action, date, zone]),
    [['confirmed_cancelled', '2026-12-25', 'Asia/Tokyo']]);
  fixture.unmount();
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

test('an interrupted withdrawal can be checked after reopening but remains private to the original sign-in', async () => {
  const lost = Promise.withResolvers();
  let writeSignal;
  const withdrawn = { ...ready, revision: ready.revision + 1, status: 'withdrawn', authorized: false,
    resolution: { action: 'withdrawn', date: null } };
  const fixture = harness('AssistedBillHistory', {
    resolveOutcome(_item, _request, _action, _date, _zone, signal) {
      writeSignal = signal;
      return lost.promise;
    },
    readRequest: () => withdrawn,
  });
  const screen = historyScreen(fixture, ready);
  const originalScope = fixture.viewer.scope;
  screen().get('Button', 'Withdraw permission').onPress();
  screen().get('Button', 'Confirm withdrawal').onPress();
  fixture.remount();
  assert.equal(writeSignal.aborted, true);
  assert.ok(screen().get('Button', 'Check status'));
  assert.equal(screen().get('Button', 'I accepted with the provider'), undefined);
  assert.deepEqual(fixture.calls.reads, []);

  fixture.viewer.scope = {};
  fixture.remount();
  assert.equal(screen().get('Button', 'Check status'), undefined);
  fixture.viewer.scope = originalScope;
  fixture.remount();
  lost.resolve();
  await flush();
  assert.deepEqual(fixture.calls.reads, []);
  screen().get('Button', 'Check status').onPress();
  await flush();
  assert.match(screen().text, /Permission withdrawn\./);
  assert.equal(screen().get('Button', 'Copy reference'), undefined);
  assert.deepEqual(fixture.calls.reads, [ready.id]);
  assert.equal(fixture.calls.writes.length, 1);
  fixture.unmount();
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
  assert.doesNotMatch(screen.text, /New concierge requests are unavailable/);
  assert.equal(screen.get('Button', 'Send private request'), undefined);
  assert.ok(screen.get('BillProviderDirectory'));
  screen.get('Button', 'View existing request').onPress();
  assert.deepEqual(intake.calls.view, [ready.id]);

  const history = harness('AssistedBillHistory', { cases: [], detailCase: ready });
  const item = history.render('AssistedBillHistory', { initialId: ready.id, close() {}, titleFor() {}, canReviewSchedule: () => false, reviewSchedule() {} });
  assert.match(item.text, /Provider offer/);
  assert.match(item.text, /Recorded schedule at intake/);
});

test('unavailable concierge cases preserve the historical result and offer a public guide without a scoped handoff', () => {
  for (const [data, notice] of [
    [{ expires_at: '2000-01-01T00:00:00Z' }, /Concierge permission has ended/],
    [{ authorized: false }, /Concierge permission has ended/],
    [{ service_paused: true }, /The concierge desk is paused/],
    [{ result: { ...quote, expires_on: '2000-01-01' } }, /Offer expired/],
    [{ result: { type: 'unavailable', reason: 'owner_required' } }, /needs to hear from the account holder/],
  ]) {
    const history = harness('AssistedBillHistory', { cases: [{ ...ready, ...data }] });
    const item = historyScreen(history, ready)();
    assert.match(item.text, notice);
    assert.doesNotMatch(item.text, new RegExp(ready.reference));
    assert.equal(item.get('Button', 'Copy reference'), undefined);
    assert.equal(item.get('Pressable', 'link'), undefined);
    assert.ok(item.get('Button', 'Withdraw permission'));
    assert.equal(item.get('BillProviderDirectory').kind, 'negotiate');
    assert.equal(item.get('BillPrivateRequest').kind, 'negotiate');
    if (!data.result || data.result.type === 'quote') assert.match(item.text, /Provider offer/);
    assert.deepEqual(history.calls.writes, []);
    history.unmount();
  }
});

function renderIntake(fixture, overrides = {}) {
  return fixture.render('AssistedBillIntake', {
    target, name: 'Private bill', currency: 'CAD', current: true,
    close() {}, history: (id) => fixture.calls.view.push(id), ...overrides,
  });
}

function authorizeIntake(screen) {
  screen().get('Button', 'Example internet · Canada').onPress();
  screen().get('Pressable', 'checkbox').onPress();
}

function submittedCase(id) {
  return { ...ready, bill_id: target.billId, id };
}

test('the case RPCs attach the abort signal and require the exact case ID in replies', async () => {
  const caseId = 'fixture-request-id';
  const signal = new AbortController().signal;
  const calls = [];
  let reply = { data: caseId, error: null };
  const client = { rpc(name, input) {
    calls.push({ name, input });
    return { abortSignal(observed) { assert.equal(observed, signal); return Promise.resolve(reply); } };
  } };
  const submit = () => assistedBillDb.submitAssistedBill(client, target, provider, caseId, signal);
  const read = () => assistedBillDb.assistedBillRequestDetail(client, caseId, signal);
  assert.equal(await submit(), caseId);
  assert.deepEqual(calls[0], { name: 'assisted_bill_submit', input: {
    p_case_id: caseId, p_bill_id: target.billId, p_plan_revision: target.revision, p_kind: target.kind,
    p_provider: provider, p_consent_version: concierge.ASSISTED_BILL_CONSENT_VERSION,
  } });
  reply = { data: 'different-case', error: null };
  await assert.rejects(submit(), { message: 'Could not confirm your request.' });
  reply = { data: null, error: { code: '40001' } };
  await assert.rejects(submit(), assistedBillDb.AssistedBillSubmissionRejected);
  reply = { data: submittedCase(caseId), error: null };
  assert.equal(await read(), reply.data);
  assert.deepEqual(calls.at(-1), { name: 'assisted_bill_request', input: { p_case_id: caseId } });
  for (const [action, date, zone] of [
    ['confirmed_cancelled', '2026-12-24', 'America/Los_Angeles'],
    ['withdrawn', null, 'UTC'],
  ]) {
    reply = { data: caseId, error: null };
    assert.equal(await assistedBillDb.resolveAssistedBill(client, { id: caseId, revision: 4 }, 'request-key', action, date, zone, signal), caseId);
    assert.deepEqual(calls.at(-1), { name: 'assisted_bill_resolve_local', input: {
      p_case_id: caseId, p_revision: 4, p_request_id: 'request-key', p_action: action,
      p_confirmation_date: date, p_time_zone: zone,
    } });
  }
  reply = { data: null, error: null };
  assert.equal(await read(), null);
  for (const unexpected of [undefined, submittedCase('different-case')]) {
    reply = { data: unexpected, error: null };
    await assert.rejects(read(), { message: 'Could not load this private request.' });
  }
});

test('a stalled send can recover an exact legacy case after reopening with a new provider scope', async () => {
  const providers = [provider];
  const expired = Promise.withResolvers();
  const lostReply = Promise.withResolvers();
  const fixture = harness('AssistedBillIntake', {
    providers,
    intakeDeadline: 15,
    submitOutcome: (_id, signal) => {
      signal.addEventListener('abort', expired.resolve, { once: true });
      return lostReply.promise;
    },
    readRequest: (id, signal) => {
      assert.ok(signal instanceof AbortSignal);
      return submittedCase(id);
    },
  });
  let closed = 0;
  const screen = () => renderIntake(fixture, { backLabel: 'Back to bill', close: () => { closed++; } });
  authorizeIntake(screen);
  const send = screen().get('Button', 'Send private request');
  send.onPress();
  send.onPress();
  assert.equal(screen().get('Button', 'Send private request').loading, true);
  await expired.promise;
  await flush();
  assert.match(screen().get('ErrorNotice').message, /Could not confirm whether your request was sent/);
  assert.equal(screen().get('Button', 'Back to providers').disabled, false);
  assert.ok(screen().get('Button', 'View my bill requests'));
  screen().get('Button', 'Back to bill').onPress();
  assert.equal(closed, 1);
  providers[0] = { ...provider, scope_version: 'new-scope' };
  fixture.remount();

  assert.ok(screen().get('Button', 'Check request status'));
  screen().get('Button', 'View my bill requests').onPress();
  assert.deepEqual(fixture.calls.view, [undefined]);
  screen().get('Button', 'Check request status').onPress();
  await flush();
  lostReply.resolve('fixture-request-id');
  await flush();
  assert.deepEqual(fixture.calls.view, [undefined, 'fixture-request-id']);
  assert.deepEqual(fixture.calls.reads, ['fixture-request-id']);
  assert.deepEqual(fixture.calls.submits, [[target, provider, 'fixture-request-id']]);
  assert.deepEqual(fixture.calls.uuids, ['fixture-request-id']);
});

test('retry requires an exact successful absent read and reads again before repeating the same write', async () => {
  const steps = [];
  const fixture = harness('AssistedBillIntake', {
    submitOutcome: (id) => {
      steps.push('write');
      if (steps.length === 1) throw new Error('Connection lost');
      return id;
    },
    readRequest: (id) => {
      steps.push('detail');
      if (steps.length === 2 || steps.length === 5) throw new Error('Read failed');
      return steps.length === 3 ? submittedCase('different-case') : null;
    },
    readOptions: (billTarget, signal) => {
      assert.deepEqual(billTarget, target);
      assert.ok(signal instanceof AbortSignal);
      steps.push('availability');
      return { providers: [provider], openRequestId: null };
    },
  });
  const screen = () => renderIntake(fixture);
  const check = async () => {
    screen().get('Button', 'Check request status').onPress();
    await flush();
  };
  authorizeIntake(screen);
  screen().get('Button', 'Send private request').onPress();
  await flush();
  for (let failure = 0; failure < 2; failure++) {
    await check();
    assert.match(screen().get('ErrorNotice').message, /Could not verify this request/);
    assert.equal(screen().get('Button', 'Retry same request'), undefined);
    assert.deepEqual(fixture.calls.view, []);
  }
  await check();
  assert.match(screen().text, /No request confirmation appeared/);
  screen().get('Button', 'Retry same request').onPress();
  await flush();
  assert.match(screen().get('ErrorNotice').message, /Could not verify this request/);
  assert.equal(fixture.calls.submits.length, 1);

  await check();
  screen().get('Button', 'Retry same request').onPress();
  await flush();
  assert.deepEqual(steps, ['write', 'detail', 'detail', 'detail', 'detail', 'detail', 'detail', 'availability', 'write']);
  assert.deepEqual(fixture.calls.submits, [[target, provider, 'fixture-request-id'], [target, provider, 'fixture-request-id']]);
  assert.deepEqual(fixture.calls.view, ['fixture-request-id']);
});

test('a replacement provider or stale schedule blocks retry while the owner can still check or withdraw', async () => {
  const fixture = harness('AssistedBillIntake', {
    submitOutcome: () => { throw new Error('Connection lost'); },
    readRequest: () => null,
    readOptions: () => ({ providers: [{ ...provider, url: 'https://example.test/new-support' }], openRequestId: null }),
  });
  const screen = (overrides) => renderIntake(fixture, overrides);
  authorizeIntake(screen);
  screen().get('Button', 'Send private request').onPress();
  await flush();
  screen().get('Button', 'Check request status').onPress();
  await flush();
  assert.equal(screen({ current: false }).get('Button', 'Retry same request').disabled, true);
  screen({ current: false }).get('Button', 'Retry same request').onPress();
  assert.equal(fixture.calls.reads.length, 1);
  screen().get('Button', 'Retry same request').onPress();
  await flush();
  assert.match(screen().get('ErrorNotice').message, /provider or schedule changed/);
  assert.equal(screen().get('Button', 'Retry same request'), undefined);
  assert.equal(fixture.calls.submits.length, 1);
  screen().get('Button', 'View my bill requests').onPress();
  assert.deepEqual(fixture.calls.view, [undefined]);
});

for (const originalWon of [false, true]) {
  test(`an obsolete provider needs fresh consent on the same request ID${originalWon ? ' when the first write wins the race' : ''}`, async () => {
    const updated = { ...provider, url: 'https://support.example.test/new-billing' };
    const available = [provider];
    const label = `${provider.name} · ${provider.market}`;
    let writes = 0;
    let saved = null;
    const fixture = harness('AssistedBillIntake', {
      providers: available,
      readRequest: () => saved,
      submitOutcome: (id) => {
        writes++;
        if (writes === 1) throw new Error('Connection lost');
        if (originalWon) {
          saved = submittedCase(id);
          throw new Error('This request ID was already used.');
        }
        return id;
      },
    });
    const screen = () => renderIntake(fixture);
    authorizeIntake(screen);
    screen().get('Button', 'Send private request').onPress();
    await flush();

    available.splice(0, 1, updated);
    screen().get('Button', 'Back to providers').onPress();
    assert.equal(screen().get('Button', label).disabled, true);
    screen().get('Button', 'Check request status').onPress();
    await flush();
    assert.equal(screen().get('Button', label).disabled, false);
    screen().get('Button', label).onPress();
    assert.equal(screen().get('Pressable', 'checkbox').accessibilityState.checked, false);
    const replacement = () => screen().get('Button', 'Send with this provider');
    assert.equal(replacement().disabled, true);
    replacement().onPress();
    assert.equal(writes, 1);
    screen().get('Pressable', 'checkbox').onPress();
    assert.equal(replacement().disabled, false);
    replacement().onPress();
    await flush();

    if (originalWon) {
      assert.deepEqual(fixture.calls.view, []);
      screen().get('Button', 'Check request status').onPress();
      await flush();
    }
    const caseId = 'fixture-request-id';
    assert.deepEqual(fixture.calls.submits, [[target, provider, caseId], [target, updated, caseId]]);
    assert.deepEqual(fixture.calls.uuids, [caseId]);
    assert.deepEqual(fixture.calls.reads, originalWon ? [caseId, caseId, caseId] : [caseId, caseId]);
    assert.deepEqual(fixture.calls.view, [caseId]);
  });
}

test('a late absent read after the retry deadline cannot start a new write', async () => {
  const expired = Promise.withResolvers();
  const stalled = Promise.withResolvers();
  const fixture = harness('AssistedBillIntake', {
    intakeDeadline: 15,
    submitOutcome: () => { throw new Error('Connection lost'); },
    readRequest: (_id, signal) => {
      if (fixture.calls.reads.length === 1) return null;
      signal.addEventListener('abort', expired.resolve, { once: true });
      return stalled.promise;
    },
    readOptions: () => { assert.fail('A late read must not start another request'); },
  });
  const screen = () => renderIntake(fixture);
  authorizeIntake(screen);
  screen().get('Button', 'Send private request').onPress();
  await flush();
  screen().get('Button', 'Check request status').onPress();
  await flush();
  screen().get('Button', 'Retry same request').onPress();
  await expired.promise;
  await flush();
  assert.match(screen().get('ErrorNotice').message, /Could not verify this request/);
  stalled.resolve(null);
  await flush();
  assert.equal(fixture.calls.submits.length, 1);
  assert.deepEqual(fixture.calls.view, []);
  assert.equal(screen().get('Button', 'Check request status').disabled, false);
});

test('a late send acknowledgement never opens a case after leaving its target or losing verification', async () => {
  for (const changed of ['target', 'login', 'verification', 'unreported exit']) {
    const response = Promise.withResolvers();
    const fixture = harness('AssistedBillIntake', { submitOutcome: () => response.promise });
    const screen = (overrides) => renderIntake(fixture, overrides);
    authorizeIntake(screen);
    screen().get('Button', 'Send private request').onPress();
    if (changed === 'target') {
      assert.equal(screen({ target: { ...target, revision: 'updated' } }).get('Button', 'Check request status'), undefined);
    } else if (changed === 'login') {
      fixture.viewer.scope = {};
      assert.equal(screen().get('Button', 'Check request status'), undefined);
    } else if (changed === 'verification') {
      fixture.viewer.mfaStatus = 'checking';
      assert.equal(screen().get('Button', 'Send private request'), undefined);
    } else {
      fixture.viewer.current = false;
    }
    response.resolve('fixture-request-id');
    await flush();
    assert.deepEqual(fixture.calls.view, [], changed);
    assert.equal(fixture.calls.submits.length, 1, changed);
  }
});
