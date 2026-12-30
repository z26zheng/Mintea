import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { MutationObserver, QueryClient } from '@tanstack/react-query';

import * as dates from '../packages/core/src/domain/dates.ts';
import { upcomingBillReminderEvents } from '../packages/core/src/domain/notifications.ts';
import * as recurringBills from '../packages/core/src/domain/recurring.ts';
import * as billAlertHandoff from '../apps/mintea/lib/billAlertHandoff.ts';
import * as billCreationStore from '../apps/mintea/lib/billCreationStore.ts';
import { sameBillEstimate } from '../apps/mintea/lib/billEstimateReview.ts';
import * as dialogStack from '../apps/mintea/lib/billDialogStack.ts';
import * as calendar from '../apps/mintea/components/billCalendarView.ts';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import * as subscriptions from '../apps/mintea/components/subscriptionSavingsComparison.ts';
import { createModalRouteFocus, focusReturnedControl, routePressOpener } from '../apps/mintea/lib/modalRouteFocus.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const file = new URL('../apps/mintea/app/(tabs)/bills.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const subscriptionsFile = new URL('../apps/mintea/components/SubscriptionReview.tsx', import.meta.url);
const { outputText: subscriptionsOutput } = ts.transpileModule(readFileSync(subscriptionsFile, 'utf8'), {
  fileName: subscriptionsFile.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const { hasSubscriptionCharge } = (() => {
  const exports = {};
  new Function('require', 'exports', subscriptionsOutput)(() => ({}), exports);
  return exports;
})();
const node = (type, props, key) => ({ type, props, key });
const elements = (...names) => Object.fromEntries(names.map((name) => [name, name]));
const today = '2026-12-21';
const plan = { id: 'phone', name: 'Phone', state: 'tracked', classification: 'bill', amount_cents: 3200,
  anchor_date: '2026-12-23', account_id: null, currency: 'USD', updated_at: 'revision', cadence: 'once', evidence_ids: [] };
const bill = { id: plan.id, name: plan.name, plan, accountId: '', currency: 'USD' };

function billMutation({ saveBillOccurrence, saveBillPlan, readReviewedFinalBillCharge, checkReviewedFinalBillChargeRequest,
  saveReviewedFinalBillCharge, updateSubscriptionReview,
  invalidateQueries, refetch, fetchAccounts, fetchBillPlan, fetchProfile }) {
  const profile = { id: 'reader', household_id: 'home', timezone: 'UTC' };
  const queryClient = new QueryClient({ defaultOptions: { mutations: { networkMode: 'always', gcTime: 0 } } });
  queryClient.invalidateQueries = invalidateQueries;
  let observer;
  const source = new URL('../apps/mintea/lib/recurringBills.ts', import.meta.url);
  const { outputText: moduleText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const modules = {
    './useReportingDate': { useReportingDate: () => today },
    react: { useEffect() {}, useLayoutEffect: (fn) => fn(), useMemo: (fn) => fn(), useCallback: (fn) => fn,
      useRef: (current) => ({ current }), useState: (value) => [value, () => {}] },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient,
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? { data: profile } : { refetch },
      useMutation(options) {
        observer = new MutationObserver(queryClient, options);
        const result = observer.getCurrentResult();
        return { ...result, mutateAsync: result.mutate };
      },
    },
    '@mintea/core': {
      ...dates,
      ...recurringBills,
      profileQuery: () => ({ queryKey: ['profile'] }),
      recurringBillsQuery: () => ({ queryKey: ['history'] }),
      billPlansQuery: () => ({ queryKey: ['tracking'] }),
      queryKeys: { notifications: ['notifications'] },
      fetchProfile: fetchProfile ?? (async () => profile),
      fetchAccounts,
      fetchBillPlan,
      toIsoDateInTimeZone: () => today,
      saveBillOccurrence,
      saveBillPlan,
      readReviewedFinalBillCharge,
      checkReviewedFinalBillChargeRequest,
      saveReviewedFinalBillCharge,
      updateSubscriptionReview,
    },
    '../components/billCalendarView': calendar,
    './auth': { useAuth: () => ({ client: {}, session: { user: profile } }) },
    './billCalendarExport': {},
    './billEstimateReview': {},
    './requestDeadline': { withQueryDeadline, withRequestDeadline: (run, message) => withRequestDeadline(run, message, 10) },
    './subscriptionRates': { useSubscriptionRateReviews: () => ({ isSuccess: false }),
      subscriptionRateReviewsKey: ({ userId, householdId }) => ['transactions', 'subscription-rate-reviews', userId, householdId] },
  };
  const exports = {};
  new Function('require', 'exports', moduleText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  const bills = exports.useRecurringBills();
  return { bills, observer };
}

function billDevice() {
  const values = new Map();
  return {
    values,
    async getItem(key) { return values.get(key) ?? null; },
    async updateIfCurrent(key, matches, changes) {
      const raw = values.get(key) ?? null;
      if (!matches(raw)) return false;
      for (const [name, value] of typeof changes === 'function' ? changes(raw) : changes) {
        if (value === null) values.delete(name);
        else values.set(name, value);
      }
      return true;
    },
  };
}

function workspace({ historyStatus = 'checking', bills = [], events = [], initialFocus = true, canSaveFiles = false,
  width = 393, fontScale = 1, platform = 'android', storage = billDevice(), random, storageWait, saveTextFile, hasBillFollowUp = false } = {}) {
  const slots = [];
  const data = { today, defaultCurrency: 'USD', bills, events, tracked: bills, upcoming: events, accounts: [],
    overdue: [], overdueEstimates: [], suggestions: [], hidden: [], movedDates: [], occurrenceMarks: [] };
  let cursor;
  let effects;
  let focused = initialFocus;
  let currentSession = true;
  let sessionScope = {};
  let retries = 0;
  let followUpRefreshes = 0;
  const trackingRefreshes = [];
  const focusEvents = [];
  const browserEvents = new Map();
  const modals = new Set();
  const document = {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (!browserEvents.has(type)) browserEvents.set(type, new Set());
      browserEvents.get(type).add(listener);
    },
    removeEventListener(type, listener) { browserEvents.get(type)?.delete(listener); },
    querySelectorAll() { return [...modals]; },
  };
  function browserEvent(type, target) {
    for (const listener of browserEvents.get(type) ?? []) listener({ target });
  }
  class Control {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    contains() { return false; }
    getClientRects() { return [{}]; }
    focus() { focusEvents.push([this, 'focus']); setActive(this); }
    scrollIntoView() {}
  }
  document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  document.body = new Control();
  document.documentElement = new Control();
  document.activeElement = document.body;
  function setActive(control) { document.activeElement = control; browserEvent('focusin', control); }
  const searchParams = {};
  const destinations = [];
  const guideOpens = [];
  const router = { setParams(values) { Object.assign(searchParams, values); }, navigate(href) { destinations.push(href); },
    push(href) { destinations.push(href); } };
  const blurListeners = new Set();
  const navigation = { isFocused: () => focused, addListener(event, listener) {
    assert.equal(event, 'blur');
    blurListeners.add(listener);
    return () => blurListeners.delete(listener);
  } };
  const frames = new Map();
  let frameId = 0;
  let creationId = 0;
  const result = {
    data, historyStatus, reviewScope: 'reader.home', hasScope: true, savingsCheck: {}, hasSavedBillSchedules: false,
    verifiedScope: { userId: 'reader', householdId: 'home' },
    subscriptionRates: { isPending: false },
    resetSave() {}, refetch() { retries++; },
    refetchTracking(options) { trackingRefreshes.push(options); },
    async checkFinalCharge() { return null; },
  };
  const react = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
    },
    useRef: (current) => react.useState(() => ({ current }))[0],
    useMemo: (calculate) => calculate(),
    useEffect(effect, dependencies) {
      const slot = cursor++;
      const previous = slots[slot];
      if (previous?.dependencies && dependencies?.length === previous.dependencies.length &&
        dependencies.every((value, index) => Object.is(value, previous.dependencies[index]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[slot] = { dependencies, cleanup: effect() };
      });
    },
  };
  react.useLayoutEffect = react.useEffect;
  const modules = {
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { ...elements('Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'),
      AccessibilityInfo: { sendAccessibilityEvent: (...args) => focusEvents.push(args) },
      Platform: { OS: platform }, useWindowDimensions: () => ({ fontScale }) },
    '@expo/vector-icons/Ionicons': { default: 'Ionicons' },
    'expo-crypto': random ?? { randomUUID: () => `b1111111-0000-4000-8000-${String(++creationId).padStart(12, '0')}` },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => navigation,
      useLocalSearchParams: () => searchParams, useRouter: () => router },
    'react-native-safe-area-context': elements('SafeAreaView'),
    '@mintea/core': { ...dates, ...recurringBills, isCardStatementPlan: () => false, upcomingBillReminderEvents,
      canCompareBill: (plan) => plan?.state === 'tracked' && plan.cadence !== 'once',
      billCalendarFile: () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' },
    '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => currentSession, sessionScope }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width }) },
    '../../lib/billAlertHandoff': billAlertHandoff,
    '../../lib/billCreationStore': billCreationStore,
    '../../lib/segmentStyles': segmentStyles,
    '../../lib/billEstimateReview': { sameBillEstimate },
    '../../lib/billDialogStack': dialogStack,
    '../../lib/modalRouteFocus': { focusReturnedControl, routePressOpener },
    '../../lib/recurringBills': { useRecurringBills: () => result },
    '../../lib/requestDeadline': { withRequestDeadline: (run, message, ms) => withRequestDeadline(run, message, storageWait ?? ms) },
    '../../lib/routeModal': { useRouteModal: () => (href, opener, fallback) => guideOpens.push({ href, opener, fallback }) },
    '../../lib/saveFile': { canSaveFiles, saveTextFile },
    '../../lib/sessionStorage': { sessionStorage: storage },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../components/RecurringBills': { ...elements('BillEvents', 'BillScheduleRows', 'BillSummary'),
      canOpenBillSavings: (bill) => bill.plan?.state === 'tracked' && bill.plan.cadence !== 'once' },
    '../../components/BillDateInput': elements('BillDateInput'),
    '../../components/BillEditor': elements('BillDialog', 'BillEditor'),
    '../../components/BillPaymentDialog': elements('BillPaymentDialog'),
    '../../components/FamilyBillSchedules': elements('FamilyBillSchedules'),
    '../../components/BillCalendar': elements('BillCalendar'),
    '../../components/BillCancellationDialog': elements('BillCancellationDialog'),
    '../../components/AssistedBillIntake': elements('AssistedBillIntake'),
    '../../components/AcceptedBillOfferReview': elements('AcceptedBillOfferReview'),
    '../../components/AssistedBillHistory': {
      ...elements('AssistedBillHistory'),
      canReviewAssistedCancellation: (bill, scope) => recurringBills.canRecordBillCancellation(bill) &&
        bill.plan.user_id === scope.userId && bill.plan.household_id === scope.householdId && Boolean(bill.nextTrackedDue),
      useAssistedBillFollowUp: (active) => ({
        hasFollowUp: active && hasBillFollowUp && currentSession,
        refresh: () => { if (active && currentSession) followUpRefreshes++; },
      }),
    },
    '../../components/BillPrivateRequest': elements('BillPrivateRequest'),
    '../../components/DialogFocusReturn': elements('DialogFocusReturn'),
    '../../components/BillSavingsDialog': elements('BillSavingsDialog'),
    '../../components/SubscriptionRateReviewDialog': elements('SubscriptionRateReviewDialog'),
    '../../components/billCalendarView': calendar,
    '../../components/MissedBillReview': { ...elements('MissedBillReview'), billReviewKey: (event) => event.bill.id },
    '../../components/SubscriptionReview': { ...elements('SubscriptionReview'), hasSubscriptionCharge },
    '../../components/subscriptionSavingsComparison': subscriptions,
    '../../components/AppNavigation': elements('ProfileShortcut'),
    '../../components/ui': elements('Button', 'Card', 'DecorativeIcon', 'ErrorNotice', 'Field', 'IconButton', 'Loading'),
  };
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, (callback) => { frames.set(++frameId, callback); return frameId; }, (id) => frames.delete(id), document);
  return {
    data,
    result,
    document, modals, browserEvent, setActive, control: () => new Control(),
    trackingRefreshes,
    focusEvents,
    destinations,
    guideOpens,
    searchParams,
    flushFrames() { for (const callback of frames.values()) callback(); frames.clear(); },
    focus(value) {
      const departed = focused && !value;
      focused = value;
      if (departed) for (const listener of blurListeners) listener();
    },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    endSession() { currentSession = false; },
    resumeSession() { currentSession = true; },
    replaceSession() { sessionScope = {}; },
    get retries() { return retries; },
    get followUpRefreshes() { return followUpRefreshes; },
    render() {
      cursor = 0;
      effects = [];
      const nodes = [];
      function visit(value, parent = null) {
        if (Array.isArray(value)) return value.flatMap((child) => visit(child, parent));
        if (typeof value === 'string') return [value];
        if (!value?.props) return [];
        if (typeof value.type === 'function') return visit(value.type(value.props), parent);
        nodes.push({ ...value, parent });
        return visit(value.props.children, value.props);
      }
      const text = visit(exports.default()).join(' ');
      effects.forEach((effect) => effect());
      const find = (type, label) => nodes.find((item) => item.type === type &&
        (label === undefined || label === (item.props.label ?? item.props.accessibilityLabel ?? item.props.children)));
      return {
        text,
        all: (type) => nodes.filter((item) => item.type === type).map(({ props }) => props),
        find: (type, label) => find(type, label)?.props,
        key: (type) => find(type)?.key,
        parent: (type, label) => find(type, label)?.parent,
        position: (type, label) => nodes.indexOf(find(type, label)),
      };
    },
  };
}

test('Bills gives a current owner a private follow-up action with no request information in routing', () => {
  const ui = workspace({ hasBillFollowUp: true, historyStatus: 'ready' });
  ui.render().find('Pressable', 'Refresh bills').onPress();
  assert.equal(ui.followUpRefreshes, 1);
  const trigger = ui.render().find('Button', 'Review bill requests');
  assert.equal(trigger.disabled, false);
  trigger.onPress();
  const history = ui.render().find('AssistedBillHistory');
  assert.equal(history.initialFollowUp, true);
  assert.equal(history.initialId, undefined);
  assert.deepEqual(ui.searchParams, {});
  assert.deepEqual(ui.destinations, []);
  history.close();
  assert.equal(ui.render().find('AssistedBillHistory'), undefined);

  ui.focus(false);
  assert.equal(ui.render().find('Button', 'Review bill requests'), undefined);
  assert.equal(ui.render().find('Button', 'Bill requests').disabled, true);
  ui.focus(true);
  const openBeforeSwitch = ui.render().find('Button', 'Review bill requests').onPress;
  ui.endSession();
  openBeforeSwitch();
  assert.equal(ui.render().find('AssistedBillHistory'), undefined);
});

test('a cancellation request opens only its verified schedule and stops showing details on refresh', () => {
  const subscription = { ...bill, nextTrackedDue: '2026-12-23',
    plan: { ...plan, classification: 'subscription', cadence: 'monthly', user_id: 'reader', household_id: 'home' } };
  const ui = workspace({ bills: [subscription], hasBillFollowUp: true, historyStatus: 'ready' });
  ui.result.subscriptionSavingsReady = true;
  ui.render().find('Button', 'Review bill requests').onPress();
  const request = { bill_id: subscription.id, kind: 'cancel', status: 'closed',
    schedule_review_revision: subscription.plan.updated_at,
    resolution: { action: 'confirmed_cancelled', date: '2026-12-22' } };
  const history = () => ui.render().find('AssistedBillHistory');
  assert.equal(history().scheduleReviews.renewableBillIds.has(subscription.id), true);
  assert.equal(history().titleFor(subscription.id), subscription.name);
  assert.equal(history().canReviewSchedule({ ...request, bill_id: 'gone' }), false);
  assert.equal(history().canReviewSchedule({ ...request, schedule_review_revision: null }), false);

  const changed = { ...subscription, name: 'Another service', plan: { ...subscription.plan, updated_at: 'revised' } };
  ui.data.tracked = [changed];
  assert.equal(history().canReviewSchedule(request), false);
  history().reviewSchedule(request);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
  ui.data.tracked = [subscription];

  ui.result.isRefreshing = true;
  assert.equal(history().scheduleReviews, undefined);
  assert.equal(history().titleFor(subscription.id), undefined);
  assert.equal(history().canReviewSchedule(request), false);
  history().reviewSchedule(request);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);

  ui.result.isRefreshing = false;
  history().reviewSchedule(request);
  const editor = ui.render().find('BillCancellationDialog');
  assert.equal(editor.bill.id, subscription.id);
  assert.equal(editor.confirmedDate, request.resolution.date);
  ui.result.isRefreshing = true;
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
  assert.ok(ui.render().find('Button', 'Back to bill request'));
});

test('an accepted monthly quote reviews the actual quarterly schedule before offering a dated preview or editor', () => {
  const subscription = { ...bill, nextTrackedDue: '2027-01-15', payments: [],
    plan: { ...plan, classification: 'subscription', cadence: 'quarterly', amount_cents: 12000,
      user_id: 'reader', household_id: 'home', anchor_date: '2026-10-15' } };
  const ui = workspace({ bills: [subscription], historyStatus: 'ready' });
  ui.result.subscriptionSavingsReady = true;
  ui.result.savingsCheck = { data: true };
  let writes = 0;
  ui.result.change = async () => { writes++; };
  const request = { id: 'accepted', revision: 6, bill_id: subscription.id, kind: 'negotiate', status: 'closed', currency: 'USD',
    schedule_review_revision: subscription.plan.updated_at,
    provider: { name: 'Lake Internet' }, resolution: { action: 'confirmed_offer', date: '2026-12-19' },
    result: { type: 'quote', intro_cents: 2000, intro_months: 3, monthly_cents: 4000, setup_cents: 1000, exit_cents: 500,
      commitment_months: 12, renewal: 'month_to_month', service: 'same', verified_terms: true, expires_on: '2026-12-20' } };
  ui.render().find('Button', 'Bill requests').onPress();
  const history = () => ui.render().find('AssistedBillHistory');
  const offer = () => ui.render().find('AcceptedBillOfferReview');
  const editor = () => ui.render().find('BillEditor');
  assert.equal(history().canReviewSchedule({ ...request, bill_id: 'other' }), false);
  assert.equal(history().canReviewSchedule({ ...request, result: null }), false);
  assert.equal(history().canReviewSchedule({ ...request, schedule_review_revision: undefined }), false);
  assert.equal(history().canReviewSchedule(request), true);
  history().reviewSchedule(request);
  assert.equal(editor(), undefined);
  assert.deepEqual([offer().acceptedOn, offer().nextDue, offer().plan.amount_cents, offer().plan.cadence],
    ['2026-12-19', '2027-01-15', 12000, 'quarterly']);
  assert.equal(offer().quote, request.result);
  assert.equal(offer().canCompare, true);
  offer().onCompare();
  const comparison = ui.render().find('BillSavingsDialog');
  assert.deepEqual([comparison.bill.plan.cadence, comparison.acceptedQuote], ['quarterly', request.result]);
  assert.equal(comparison.draft, undefined);
  comparison.onClose();

  offer().onEdit();
  const previousEditor = editor();
  assert.deepEqual([previousEditor.initial.amount_cents, previousEditor.initial.cadence, previousEditor.initial.anchor_date],
    [12000, 'quarterly', '2026-10-15']);
  assert.equal(previousEditor.backLabel, 'Back to accepted offer');
  assert.equal(previousEditor.reviewingAcceptedOffer, true);
  assert.equal(writes, 0);
  const changed = { ...subscription, plan: { ...subscription.plan, updated_at: 'revised', currency: 'CAD', cadence: 'annual' } };
  ui.data.tracked = [changed];
  ui.data.bills = [changed];
  assert.equal(editor().visible, false);
  previousEditor.onSave(previousEditor.initial);
  assert.equal(writes, 0);
  ui.render().find('Button', 'Back to accepted offer').onPress();
  assert.equal(offer().changed, true);
  offer().onClose();
  assert.equal(history().canReviewSchedule(request), false);
  history().reviewSchedule(request);
  assert.equal(offer(), undefined);
  assert.equal(editor(), undefined);
  assert.equal(ui.render().find('BillSavingsDialog'), undefined);

  ui.data.tracked = [subscription];
  ui.data.bills = [subscription];
  for (const unsupported of [{ renewal: 'ends' }, { service: 'reduced' }]) {
    history().reviewSchedule({ ...request, result: { ...request.result, ...unsupported } });
    assert.equal(offer().canCompare, false);
    offer().onCompare();
    assert.equal(ui.render().find('BillSavingsDialog'), undefined);
    offer().onClose();
  }
});

test('a confirmed request keeps cancellation recovery and final charge available after the projected renewal disappears', async () => {
  for (const lostReply of [true, false]) {
    const subscription = { ...bill, nextTrackedDue: '2026-12-23', payments: [],
      plan: { ...plan, classification: 'subscription', cadence: 'monthly', user_id: 'reader', household_id: 'home' } };
    const ui = workspace({ bills: [subscription], hasBillFollowUp: true, historyStatus: 'ready' });
    ui.result.subscriptionSavingsReady = true;
    const date = '2026-12-22';
    const updated = { ...subscription, nextTrackedDue: null,
      plan: { ...subscription.plan, cancellation_effective_date: date, updated_at: 'after' } };
    let writes = 0;
    let reads = 0;
    ui.result.change = async () => {
      writes++;
      ui.data.tracked = [updated];
      if (lostReply) throw new Error('Synthetic lost confirmation');
    };
    ui.result.checkCancellationStatus = async () => { reads++; return updated.plan; };
    ui.render().find('Button', 'Review bill requests').onPress();
    ui.render().find('AssistedBillHistory').reviewSchedule({ bill_id: subscription.id, kind: 'cancel', status: 'closed',
      schedule_review_revision: subscription.plan.updated_at,
      resolution: { action: 'confirmed_cancelled', date } });
    const editor = () => ui.render().find('BillCancellationDialog');
    editor().onRecord(date);
    await new Promise(setImmediate);
    if (lostReply) {
      assert.equal(editor().recovery, 'unconfirmed');
      editor().onCheckStatus();
      await new Promise(setImmediate);
    }
    assert.equal(editor().recordedDate, date);
    await editor().onReviewFinalCharge();
    assert.equal(ui.render().find('BillEditor').finalChargeOnOrAfter, date);
    assert.equal(writes, 1);
    assert.equal(reads, Number(lostReply));
  }
});

test('a lost concierge cancellation save cannot be retried on a different schedule revision', async () => {
  const subscription = { ...bill, nextTrackedDue: '2026-12-23',
    plan: { ...plan, classification: 'subscription', cadence: 'monthly', user_id: 'reader', household_id: 'home' } };
  const ui = workspace({ bills: [subscription], hasBillFollowUp: true, historyStatus: 'ready' });
  const changed = { ...subscription, plan: { ...subscription.plan, updated_at: 'new' } };
  const date = '2026-12-22';
  let writes = 0;
  ui.result.subscriptionSavingsReady = true;
  ui.result.change = async () => {
    writes++;
    throw new Error('Synthetic lost confirmation');
  };
  ui.result.checkCancellationStatus = async () => changed.plan;
  ui.render().find('Button', 'Review bill requests').onPress();
  ui.render().find('AssistedBillHistory').reviewSchedule({
    bill_id: subscription.id, schedule_review_revision: subscription.plan.updated_at, kind: 'cancel', status: 'closed',
    resolution: { action: 'confirmed_cancelled', date },
  });
  const editor = () => ui.render().find('BillCancellationDialog');
  editor().onRecord(date);
  await new Promise(setImmediate);
  assert.equal(editor().recovery, 'unconfirmed');
  ui.data.tracked = [changed];
  editor().onCheckStatus();
  await new Promise(setImmediate);
  assert.equal(editor().recovery, 'unavailable');
  assert.equal(editor().onReviewAgain, undefined);
  assert.equal(editor().onReload, undefined);
  assert.equal(writes, 1);
});

test('all bill views share a reviewed first-charge decision without clearing the calendar occurrence', () => {
  const account = { id: 'private', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const monthly = { ...plan, classification: 'subscription', cadence: 'monthly', account_id: account.id, user_id: 'reader',
    household_id: 'home', anchor_date: today, amount_cents: 1200, source_payment_id: null };
  const payment = { id: 'first', date: today, amountCents: 900, updatedAt: 'debit-revision', accountId: account.id, currency: 'USD' };
  const tracked = { ...bill, accountId: account.id, plan: monthly, estimatedAmountCents: 1200, nextTrackedDue: today,
    payments: [], cadence: monthly.cadence, possiblePriceChange: payment };
  const due = { bill: tracked, date: today, nominalDate: today, status: 'expected', hasPossibleMatch: true,
    possiblePayments: [payment], amountCents: 1200 };
  const ui = workspace({ historyStatus: 'ready', bills: [tracked], events: [due] });
  ui.data.accounts = [account];
  ui.result.savingsCheck.data = true;
  ui.result.subscriptionSavingsReady = true;
  const rate = { bill_id: tracked.id, comparable: true, current: true, plan_revision: monthly.updated_at, baseline_cents: 1200,
    confirmed_cents: 900, first_charge_on: today, currency: 'USD', cadence: 'monthly', payment_id: payment.id,
    payment_date: today, payment_revision: payment.updatedAt, payment_cents: 900 };
  assert.equal(ui.render().find('BillEvents').priceReviewFor(tracked).payment.id, payment.id);
  ui.result.currentSubscriptionRates = [rate];
  ui.result.subscriptionRateEvidence = { rates: [rate], accounts: [account], scope: ui.result.verifiedScope, ledger: [payment] };
  assert.equal(ui.render().find('BillEvents').priceReviewFor(tracked), undefined);
  ui.render().find('Pressable', 'Manage').onPress();
  assert.equal(ui.render().find('BillScheduleRows').priceReviewFor(tracked), undefined);
  ui.render().find('Pressable', 'Subscriptions').onPress();
  const review = ui.render().find('SubscriptionReview');
  assert.equal(review.queue.count, 0);
  assert.equal(review.agenda.upcoming[0], due);
  review.onComparePrices(tracked);
  const comparison = () => ui.render().find('BillSavingsDialog').bill;
  assert.equal(comparison().reviewedRatePayment.id, payment.id);
  assert.equal(comparison().plan.amount_cents, 1200);
  rate.comparable = false;
  assert.equal(comparison().reviewedRatePayment, undefined);
  rate.comparable = true;
  ui.result.subscriptionRateEvidence = undefined;
  assert.equal(comparison().reviewedRatePayment, undefined);
});

test('a private posted-payment review is available from Upcoming and Manage and never outlives its scope', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const item = { ...bill, accountId: account.id, plan: { ...plan, account_id: account.id, user_id: 'reader', household_id: 'home' } };
  const event = { bill: item, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const far = { ...event, date: '2027-01-23', nominalDate: '2027-01-23' };
  const ui = workspace({ historyStatus: 'ready', bills: [item], events: [event, far] });
  ui.data.accounts = [account];
  assert.equal(ui.render().find('BillEvents').paymentReview, undefined);
  ui.data.reviewedPaymentMatches = [];
  const upcoming = ui.render().find('BillEvents').paymentReview;
  assert.deepEqual(upcoming.dates.get(item.id), [event]);
  upcoming.open(event);
  const review = ui.render().find('BillPaymentDialog');
  assert.equal(review.visible, true);
  assert.equal(review.latest, event);
  review.onClose();
  ui.render().find('Pressable', 'Manage').onPress();
  const manage = ui.render().find('BillScheduleRows').paymentReview;
  manage.open(event);
  const reopened = ui.render().find('BillPaymentDialog');
  assert.equal(reopened.event, event);
  ui.result.reviewScope = 'other.other-home';
  ui.result.verifiedScope = { userId: 'other', householdId: 'other-home' };
  assert.equal(ui.render().find('BillPaymentDialog'), undefined);
  reopened.onDone('Original household matched a payment', 'payment');
  assert.doesNotMatch(ui.render().text, /Original household/);
});

test('an ambiguous past renewal opens the exact moved calendar date and returns to posted spending only in its verified scope', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const subscription = { ...plan, name: 'Music', classification: 'subscription', cadence: 'monthly', account_id: account.id,
    user_id: 'reader', household_id: 'home', anchor_date: '2026-12-10', source_payment_id: 'original', evidence_ids: ['original'] };
  const moved = { bill_id: subscription.id, nominal_date: subscription.anchor_date, moved_date: '2026-12-18',
    status: 'expected', ignored_payment_ids: [], updated_at: 'move' };
  const charge = (id, date) => ({ id, date, amountCents: 3200, accountId: account.id, currency: 'USD', payee: 'music' });
  const build = (funding) => recurringBills.buildRecurringWorkspace({ today, accounts: [funding], plans: [subscription],
    overrides: [moved], detected: [], ledger: [charge('original', '2026-11-10'), charge('early', '2026-12-12'), charge('near', '2026-12-17')] });
  const model = build(account);
  const event = model.events.find(({ nominalDate }) => nominalDate === subscription.anchor_date);
  assert.equal(event.hasAmbiguousDetectedPayments, true);
  assert.equal(build({ ...account, visibility: 'family' }).events.find(({ nominalDate }) =>
    nominalDate === subscription.anchor_date).hasAmbiguousDetectedPayments, undefined);
  const ui = workspace({ historyStatus: 'ready', bills: model.bills, events: model.events });
  ui.data.accounts = [account];
  ui.render().find('Pressable', 'Subscriptions').onPress();
  assert.equal(ui.render().find('SubscriptionReview').ambiguousRenewalReview, undefined);
  ui.result.subscriptionSavingsReady = true;
  assert.equal(ui.render().find('SubscriptionReview').ambiguousRenewalReview, undefined);
  ui.data.reviewedPaymentMatches = [];
  const choices = ui.render().find('SubscriptionReview').ambiguousRenewalReview;
  assert.deepEqual(choices.events, [event]);

  ui.result.historyStatus = 'partial';
  assert.equal(ui.render().find('SubscriptionReview').ambiguousRenewalReview, undefined);
  choices.open(event);
  assert.equal(ui.render().find('Pressable', 'Subscriptions').accessibilityState.selected, true);
  ui.result.historyStatus = 'ready';
  ui.render().find('SubscriptionReview').ambiguousRenewalReview.open(event);
  const calendar = ui.render();
  assert.equal(calendar.find('BillCalendar').selected, moved.moved_date);
  assert.equal(calendar.find('BillEvents').initialExpanded, event);
  assert.equal(calendar.find('BillEvents').paymentReview.dates.get(subscription.id), undefined);
  const heading = ui.control();
  calendar.find('Text', 'December 18, 2026').ref.current = heading;
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents.at(-1), [heading, 'focus']);
  ui.result.historyStatus = 'partial';
  const staleCalendar = ui.render();
  assert.equal(staleCalendar.find('BillEvents').initialExpanded, undefined);
  assert.equal(staleCalendar.find('BillEvents').events[0].possiblePayments, undefined);
  ui.result.historyStatus = 'ready';
  ui.render().find('Button', 'Return to posted spending').onPress();
  assert.deepEqual(ui.render().find('SubscriptionReview').initialAmbiguousRenewal, {
    billId: subscription.id, date: moved.moved_date, nominalDate: moved.nominal_date,
  });
  ui.result.reviewScope = 'other.other-home';
  ui.result.verifiedScope = { userId: 'other', householdId: 'other-home' };
  const other = ui.render().find('SubscriptionReview');
  assert.equal(other.ambiguousRenewalReview, undefined);
  assert.equal(other.initialAmbiguousRenewal, undefined);
});

test('partial history permits only existing verified payment removals and hides new choices', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const item = { ...bill, accountId: account.id, plan: { ...plan, account_id: account.id, user_id: 'reader', household_id: 'home' } };
  const event = { bill: item, date: today, nominalDate: today, status: 'posted', amountCents: 3200,
    paymentId: 'debit', reviewedPaymentMatch: { payment_id: 'debit' } };
  const open = { bill: item, date: plan.anchor_date, nominalDate: plan.anchor_date, amountCents: 3200, status: 'expected' };
  const ui = workspace({ historyStatus: 'partial', bills: [item], events: [event, open] });
  ui.data.accounts = [account];
  ui.data.reviewedPaymentMatches = [event.reviewedPaymentMatch];
  ui.render().find('Pressable', 'Manage').onPress();
  const review = ui.render().find('BillScheduleRows').paymentReview;
  assert.deepEqual(review.dates.get(item.id), [event]);
  review.open(event);
  assert.equal(ui.render().find('BillPaymentDialog').visible, true);
  ui.result.historyStatus = 'checking';
  ui.data.accounts = [];
  const checking = ui.render().find('BillPaymentDialog');
  assert.equal(checking.visible, true);
  assert.equal(checking.refreshing, true);
});

test('opening a payment choice in Activity closes the review and Back focuses the Bills heading', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const item = { ...bill, accountId: account.id, plan: { ...plan, account_id: account.id, user_id: 'reader', household_id: 'home' } };
  const event = { bill: item, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', platform: 'web', bills: [item], events: [event] });
  ui.data.accounts = [account];
  ui.data.reviewedPaymentMatches = [];
  const page = ui.render();
  const heading = ui.control();
  page.find('Text', 'Bills').ref.current = heading;
  page.find('BillEvents').paymentReview.open(event);
  ui.render().find('BillPaymentDialog').onInspect('posted-payment');
  assert.equal(ui.render().find('BillPaymentDialog'), undefined);
  assert.equal(ui.guideOpens.length, 1);
  const transition = ui.guideOpens[0];
  assert.deepEqual(transition.href, { pathname: '/transaction/[id]', params: { id: 'posted-payment' } });
  assert.equal(transition.opener, null);
  assert.equal(transition.fallback(), heading);

  const tracker = createModalRouteFocus();
  const tabs = { name: '(tabs)', key: 'tabs', state: { index: 0, routes: [{ name: 'bills', key: 'bills' }] } };
  const source = { index: 0, routes: [tabs] };
  const transaction = { name: 'transaction/[id]', key: 'transaction', params: transition.href.params };
  tracker.arm(source, 'bills', '/bills', { name: transaction.name, id: transaction.params.id }, transition);
  tracker.observe({ index: 1, routes: [tabs, transaction] });
  tracker.observe(source);
  assert.equal(tracker.matches(source, '/bills'), true);
  assert.equal(focusReturnedControl(tracker.pending().focus, ui.document), 'focused');
  assert.deepEqual(ui.focusEvents, [[heading, 'focus']]);
});

test('Manage can remove a recurring payment older than Calendar without adding a calendar event', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const schedule = { ...plan, cadence: 'monthly', anchor_date: '2025-06-23', account_id: account.id, user_id: 'reader', household_id: 'home' };
  const item = { ...bill, accountId: account.id, plan: schedule };
  const moved = { bill_id: schedule.id, nominal_date: '2025-11-23', moved_date: '2025-12-04', status: 'expected', updated_at: 'move-revision' };
  const old = { bill_id: schedule.id, nominal_date: moved.nominal_date, payment_id: 'old-charge', payment_date: '2025-12-05',
    amount_cents: 3200, plan_revision: schedule.updated_at, occurrence_revision: moved.updated_at, payment_revision: 'old-payment-revision',
    review_token: 'old-proof', payment_description: 'Phone' };
  const stale = { ...old, nominal_date: '2025-10-23', occurrence_revision: 'missing-revision', payment_id: 'stale-charge' };
  const recent = { ...old, nominal_date: '2026-11-23', payment_date: '2026-11-23', payment_id: 'recent-charge', occurrence_revision: null };
  const posted = { bill: item, date: recent.payment_date, nominalDate: recent.nominal_date, status: 'posted', amountCents: 3200,
    paymentId: recent.payment_id, reviewedPaymentMatch: recent };
  const next = { bill: item, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'partial', bills: [item], events: [posted, next] });
  ui.data.accounts = [account];
  ui.data.reviewedPaymentMatches = [old, stale, recent];
  ui.data.occurrenceMarks = [moved];
  ui.render().find('Pressable', 'Calendar').onPress();
  const calendar = ui.render().find('BillCalendar');
  assert.deepEqual(calendar.events, [{ date: next.date, status: next.status, tracked: true }]);
  calendar.onMonth('2025-12-01');
  assert.deepEqual(ui.render().find('BillCalendar').events, []);
  ui.render().find('Pressable', 'Manage').onPress();
  const manage = ui.render().find('BillScheduleRows').paymentReview;
  const [calendarPayment, olderPayment] = manage.dates.get(item.id);
  assert.equal(calendarPayment, posted);
  assert.deepEqual(olderPayment, { bill: item, date: old.payment_date, nominalDate: old.nominal_date, status: 'posted',
    amountCents: old.amount_cents, paymentId: old.payment_id, reviewedPaymentMatch: old, override: moved });
  assert.equal(manage.dates.get(item.id).length, 2);
  manage.open(olderPayment);
  const review = ui.render().find('BillPaymentDialog');
  assert.equal(review.event, olderPayment);
  assert.deepEqual(review.latest, olderPayment);
  assert.equal(review.visible, true);
  assert.equal(review.partialHistory, true);
  const matchesBeforeRemoval = ui.data.reviewedPaymentMatches;
  ui.data.reviewedPaymentMatches = [stale, recent];
  review.onDone('Match removed. The posted payment is unchanged.', null);
  const after = ui.render();
  assert.match(after.text, /Match removed/);
  assert.equal(after.find('BillPaymentDialog'), undefined);
  assert.deepEqual(after.find('BillScheduleRows').paymentReview.dates.get(item.id), [posted]);
  assert.equal(after.find('Button', 'Review payment'), undefined);
  assert.deepEqual(ui.data.events, [posted, next]);
  assert.deepEqual(matchesBeforeRemoval, [old, stale, recent]);
});

test('Manage restores the reviewed occurrence after confirmation and offers its posting date on the calendar', () => {
  const account = { id: 'debit', name: 'Everyday', owner_user_id: 'reader', household_id: 'home', visibility: 'private', currency: 'USD' };
  const item = { ...bill, accountId: account.id, plan: { ...plan, account_id: account.id, user_id: 'reader', household_id: 'home' } };
  const event = { bill: item, date: today, nominalDate: plan.anchor_date, status: 'posted', amountCents: 3200, paymentId: 'charge' };
  const ui = workspace({ historyStatus: 'ready', bills: [item], events: [event] });
  ui.data.accounts = [account];
  ui.data.reviewedPaymentMatches = [];
  ui.render().find('Pressable', 'Manage').onPress();
  ui.render().find('BillScheduleRows').paymentReview.open(event);
  const sheet = ui.render().find('BillPaymentDialog');
  assert.equal(sheet.latest, event);
  sheet.onDone('Payment matched.', 'charge');
  const confirmed = { ...event, reviewedPaymentMatch: { payment_id: 'charge' } };
  ui.result.data = { ...ui.data, events: [confirmed], reviewedPaymentMatches: [confirmed.reviewedPaymentMatch] };
  const saved = ui.render();
  assert.deepEqual(saved.find('BillScheduleRows').initialPayment,
    { scope: 'reader.home', billId: 'phone', nominalDate: plan.anchor_date });
  saved.find('Button', 'Review payment').onPress();
  const calendar = ui.render();
  assert.equal(calendar.find('BillEvents').initialExpanded, confirmed);
  calendar.find('Button', 'Return to Manage').onPress();
  assert.equal(ui.render().find('Pressable', 'Manage').accessibilityState.selected, true);
});

test('Bill Search tasks open contextual views and keep the choice of bill with the reader', () => {
  const ui = workspace({ historyStatus: 'ready', bills: [bill] });
  ui.searchParams.fromOverview = 'cancel';
  ui.render();
  let screen = ui.render();
  assert.equal(screen.find('Pressable', 'Subscriptions').accessibilityState.selected, true);
  assert.equal(screen.find('SubscriptionReview').entry, 'cancel');
  assert.equal(screen.find('BillCancellationDialog'), undefined);

  screen.find('Pressable', 'Manage').onPress();
  screen = ui.render();
  screen.find('Field', 'Search bills').onChangeText('old filter');
  ui.searchParams.fromOverview = 'compare-prices';
  ui.render();
  screen = ui.render();
  assert.equal(screen.find('Pressable', 'Manage').accessibilityState.selected, true);
  assert.equal(screen.find('Field', 'Search bills').value, '');
  assert.deepEqual(screen.find('BillScheduleRows').bills, [bill]);
  assert.ok(screen.find('Button', 'Open negotiation guide'));
  assert.equal(screen.find('BillSavingsDialog'), undefined);

  ui.searchParams.fromOverview = 'requests';
  ui.render();
  const history = ui.render().find('AssistedBillHistory');
  assert.equal(history.visible, true);
  assert.equal(ui.searchParams.fromOverview, undefined);
  history.browseBills();
  assert.equal(ui.render().find('AssistedBillHistory'), undefined);
  assert.equal(ui.render().find('Pressable', 'Manage').accessibilityState.selected, true);
});

test('each cancellation shortcut opens a fresh Active subscriptions list without starting a request or changing the ledger', () => {
  const subscription = { ...bill, cadence: 'monthly', payments: [],
    plan: { ...plan, classification: 'subscription', cadence: 'monthly', user_id: 'reader', household_id: 'home' } };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription] });
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };

  ui.render().find('Pressable', 'Subscriptions').onPress();
  const ordinary = ui.render();
  assert.equal(ordinary.find('SubscriptionReview').entry, undefined);
  ui.searchParams.fromOverview = 'cancel';
  ui.render();
  const firstVisit = ui.render();
  const active = firstVisit.find('SubscriptionReview');
  assert.equal(active.entry, 'cancel');
  assert.equal(active.initialExpanded, undefined);
  assert.equal(firstVisit.find('BillCancellationDialog'), undefined);
  assert.equal(firstVisit.find('AssistedBillIntake'), undefined);
  assert.equal(active.cancellationGuide.props.label, 'Open cancellation guide');

  active.onRecordCancellation(subscription);
  const options = ui.render().find('BillCancellationDialog');
  assert.equal(options.visible, true);
  assert.equal(options.request.type, 'BillPrivateRequest');
  assert.equal(options.confirmedDate, undefined);
  options.onClose();
  assert.deepEqual(writes, []);

  ui.searchParams.fromOverview = 'cancel';
  ui.render();
  const secondVisit = ui.render();
  assert.equal(secondVisit.find('SubscriptionReview').entry, 'cancel');
  assert.notEqual(secondVisit.key('SubscriptionReview'), firstVisit.key('SubscriptionReview'));
  assert.equal(ui.searchParams.fromOverview, undefined);
});

test('the cancellation shortcut finds a recently due estimate and keeps its guidance read-only', () => {
  const accounts = [{ id: 'checking', name: 'Personal checking' }];
  const reference = { accounts, merchants: [], categories: [], groups: [] };
  const payments = ['2026-09-20', '2026-10-20', '2026-11-20'].map((date) => ({
    id: date, date, account_id: 'checking', description: 'Fictional Streaming', amount_cents: -1299, currency: 'USD',
  }));
  const detected = recurringBills.detectRecurringBills(payments, reference, today);
  const estimates = recurringBills.buildRecurringWorkspace({
    accounts, today, detected, overdueEstimates: recurringBills.detectOverdueEstimates(payments, reference, today, detected),
    plans: [], overrides: [], ledger: recurringBills.collectBillPayments(payments, reference, today),
  });
  assert.deepEqual(estimates.suggestions, []);
  assert.deepEqual(estimates.overdueEstimates.map(({ nextDate }) => nextDate), ['2026-12-20']);
  const [late] = estimates.overdueEstimates;
  const ui = workspace({ historyStatus: 'ready' });
  Object.assign(ui.data, estimates, { accounts });
  ui.result.subscriptionSavingsReady = true;
  ui.result.change = () => assert.fail('Guidance must not write a bill or cancellation');
  ui.searchParams.fromOverview = 'cancel';
  ui.render();
  const browser = ui.render().find('SubscriptionReview');
  assert.equal(browser.entry, 'cancel');
  assert.deepEqual(browser.agenda.upcoming, []);
  assert.deepEqual(browser.agenda.totals, []);
  assert.deepEqual(browser.estimates.bills, [late]);

  const action = ui.control();
  const row = ui.control();
  const focus = { action: { current: action }, row: { current: row } };
  browser.estimates.onCancelEstimate(late, focus);
  const opened = ui.render();
  const guide = opened.find('BillCancellationDialog');
  assert.equal(guide.bill, late);
  assert.equal(guide.request.type, 'BillPrivateRequest');
  assert.equal(guide.onRecord, undefined);
  assert.equal(guide.onGetHelp, undefined);
  assert.equal(opened.find('AssistedBillIntake'), undefined);
  assert.equal(opened.find('BillEditor'), undefined);
  assert.equal(opened.find('DialogFocusReturn').fallback.current, action);
  guide.onClose();
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents.at(-1), [action, 'focus']);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);

  browser.estimates.onCancelEstimate(late, focus);
  ui.render();
  ui.data.overdueEstimates = [{ ...late, estimatedAmountCents: 1499 }];
  const changed = ui.render();
  assert.equal(changed.find('BillCancellationDialog'), undefined);
  assert.match(changed.find('ErrorNotice').message, /review the current estimates/);
  changed.find('Button', 'Done').onPress();
  ui.render();
  browser.estimates.onCancelEstimate(late, focus);
  assert.equal(ui.render().find('BillDialog'), undefined);

  ui.data.overdueEstimates = [late];
  ui.render().find('SubscriptionReview').estimates.onCancelEstimate(late, focus);
  assert.equal(ui.render().find('BillCancellationDialog').bill, late);
  ui.data.accounts = [];
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
  assert.match(ui.render().text, /The linked account is no longer available in Bills/);

  ui.data.accounts = accounts;
  const current = ui.render();
  ui.endSession();
  current.find('SubscriptionReview').estimates.onCancelEstimate(late, focus);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
});

function estimatePaymentVisit(platform) {
  const ui = workspace({ platform, historyStatus: 'ready' });
  const payment = { id: 'last-charge', date: '2026-11-20', amountCents: 1299 };
  const estimate = { id: 'estimate', name: 'Fictional Streaming', nextDate: '2026-12-20', accountId: 'checking',
    currency: 'USD', cadence: 'monthly', estimatedAmountCents: 1299, payments: [payment] };
  ui.data.accounts = [{ id: 'checking', name: 'Checking' }];
  ui.data.overdueEstimates = [estimate];
  ui.result.subscriptionSavingsReady = true;
  ui.searchParams.fromOverview = 'cancel';
  ui.render();
  ui.flushFrames();
  const estimates = ui.render().find('SubscriptionReview').estimates;
  estimates.expansion.set(estimate.id);
  estimates.actions.onOpenEstimatePayment(estimate, payment.id);
  assert.deepEqual(ui.destinations, [{ pathname: '/transaction/[id]', params: { id: payment.id } }]);
  ui.focus(false);
  assert.equal(ui.render().find('SubscriptionReview').estimates, undefined);
  ui.result.historyStatus = 'checking';
  ui.focus(true);
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, []);
  return { ui, estimate, payment };
}

test('returning from an estimate payment preserves expansion and restores focus after fresh history loads', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const { ui, estimate, payment } = estimatePaymentVisit(platform);
    ui.result.historyStatus = 'ready';
    const restored = ui.render().find('SubscriptionReview').estimates;
    assert.equal(restored.expansion.id, estimate.id, platform);
    assert.equal(restored.paymentFocus.paymentId, payment.id, platform);
    const replacement = ui.control();
    restored.paymentFocus.action.current = replacement;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[replacement, 'focus']], platform);
  }
});

test('returning from an estimate payment respects a newer action or a different sign-in', () => {
  for (const [platform, interrupt] of [
    ['web', (ui) => ui.browserEvent('keydown', ui.control())],
    ['web', (ui) => ui.setActive(ui.control())],
    ['ios', (ui) => ui.render().find('ScrollView').onTouchStart()],
    ['android', (ui) => ui.replaceSession()],
  ]) {
    const { ui } = estimatePaymentVisit(platform);
    interrupt(ui);
    ui.result.historyStatus = 'ready';
    const restored = ui.render().find('SubscriptionReview').estimates;
    restored.listTrigger.current = ui.control();
    assert.equal(restored.paymentFocus, undefined);
    if (platform === 'android') assert.equal(restored.expansion.id, null);
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], platform);
  }
});

test('a disappeared estimate falls back to the repeating payment list on return', () => {
  const { ui, estimate } = estimatePaymentVisit('ios');
  ui.data.overdueEstimates = [{ ...estimate, id: 'different-estimate' }];
  ui.result.historyStatus = 'ready';
  const restored = ui.render().find('SubscriptionReview').estimates;
  const list = ui.control();
  restored.listTrigger.current = list;
  assert.equal(restored.expansion.id, null);
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, [[list, 'focus']]);
});

function postedPaymentVisit(platform = 'web') {
  const ui = workspace({ platform, width: 320, historyStatus: 'ready' });
  const target = { month: '2026-11', billId: 'audio', paymentId: 'first-lower-charge' };
  const spending = { incomplete: false, ambiguous: false, months: [{ month: target.month, currencies: [
    { currency: 'USD', amountCents: 901n, subscriptions: [{ id: target.billId, name: 'Dew Audio', ended: false,
      amountCents: 901n, payments: [{ id: target.paymentId, date: '2026-11-29', amountCents: 901, firstChargeAtConfirmedRate: true }] }] },
  ] }] };
  ui.result.subscriptionHistory = spending;
  ui.render().find('Pressable', 'Subscriptions').onPress();
  const review = ui.render().find('SubscriptionReview');
  review.onOpenPostedPayment({ ...target, month: '2026-10' });
  assert.deepEqual(ui.destinations, []);
  review.onOpenPostedPayment(target);
  assert.deepEqual(ui.destinations, [{ pathname: '/transaction/[id]', params: { id: target.paymentId } }]);
  ui.focus(false);
  ui.result.subscriptionHistory = undefined;
  ui.render();
  ui.result.historyStatus = 'checking';
  ui.focus(true);
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, []);
  return { ui, spending, target };
}

test('returning from posted spending waits for the rate read and focuses the exact remounted payment', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const { ui, spending, target } = postedPaymentVisit(platform);
    ui.result.historyStatus = 'ready';
    ui.result.subscriptionRates.isFetching = true;
    ui.result.subscriptionHistory = { ...spending, months: [] };
    const waiting = ui.render().find('SubscriptionReview').postedPaymentFocus;
    waiting.section.current = ui.control();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], platform);
    if (platform === 'web') ui.setActive(ui.document.body);
    ui.result.subscriptionRates.isFetching = false;
    ui.result.subscriptionHistory = spending;
    const current = ui.render().find('SubscriptionReview').postedPaymentFocus;
    assert.equal(current, waiting);
    assert.equal(current.month, target.month);
    assert.equal(current.billId, target.billId);
    assert.equal(current.paymentId, target.paymentId);
    const exact = ui.control();
    current.action.current = exact;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[exact, 'focus']], platform);
    assert.equal(ui.render().find('SubscriptionReview').postedPaymentFocus, undefined);
  }
});

test('posted spending restores the nearest visible disclosure when a verified payment disappears', () => {
  for (const fallback of ['row', 'section']) {
    const { ui, spending } = postedPaymentVisit();
    ui.result.historyStatus = 'ready';
    ui.result.subscriptionHistory = fallback === 'row' ? spending : { ...spending, months: [] };
    const current = ui.render().find('SubscriptionReview').postedPaymentFocus;
    const disclosure = ui.control();
    current[fallback].current = disclosure;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[disclosure, 'focus']], fallback);
  }
});

test('posted spending abandons pending focus after an interaction or a different workspace', () => {
  for (const [platform, interrupt] of [
    ['web', (ui) => ui.browserEvent('pointerdown', ui.control())],
    ['web', (ui) => ui.setActive(ui.control())],
    ['web', (ui) => { ui.result.reviewScope = 'reader.other'; }],
    ['android', (ui) => ui.render().find('ScrollView').onTouchStart()],
    ['ios', (ui) => ui.replaceSession()],
  ]) {
    const { ui, spending } = postedPaymentVisit(platform);
    interrupt(ui);
    ui.result.historyStatus = 'ready';
    ui.result.subscriptionHistory = spending;
    assert.equal(ui.render().find('SubscriptionReview').postedPaymentFocus, undefined);
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], platform);
  }
});

function subscriptionChargeVisit(width) {
  const target = { billId: 'audio', accountId: 'checking', paymentId: 'changed-charge', source: 'priceChange',
    filter: 'review', search: '', sort: 'due' };
  const subscription = { ...bill, id: target.billId, name: 'Dew Audio', accountId: target.accountId,
    cadence: 'monthly', estimatedAmountCents: 1200, payments: [],
    possiblePriceChange: { id: target.paymentId, date: today, amountCents: 1300 },
    plan: { ...plan, id: target.billId, classification: 'subscription', account_id: target.accountId, cadence: 'monthly' } };
  const ui = workspace({ platform: 'web', width, historyStatus: 'ready', bills: [subscription] });
  const checking = { id: target.accountId };
  ui.data.accounts = [checking];
  ui.render().find('Pressable', 'Subscriptions').onPress();
  const review = ui.render().find('SubscriptionReview');
  assert.equal(review.onOpenSubscriptionCharge({ ...target, paymentId: 'different-charge' }), false);
  assert.equal(review.onOpenSubscriptionCharge({ ...target, source: 'latestPayment' }), false);
  ui.data.accounts = [];
  ui.render();
  assert.equal(review.onOpenSubscriptionCharge(target), false);
  ui.data.accounts = [checking];
  ui.render();
  assert.deepEqual(ui.destinations, []);
  assert.equal(review.onOpenSubscriptionCharge(target), true);
  assert.deepEqual(ui.destinations, [{ pathname: '/transaction/[id]', params: { id: target.paymentId } }]);
  ui.focus(false);
  ui.result.historyStatus = 'checking';
  ui.render();
  ui.focus(true);
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, []);
  return { ui, target };
}

test('returning to a subscription charge waits for history and focuses the exact control or its disclosure', () => {
  for (const width of [320, 1024]) {
    for (const fallback of ['action', 'row', 'heading']) {
      const { ui, target } = subscriptionChargeVisit(width);
      ui.result.historyStatus = 'ready';
      ui.result.subscriptionRates.isFetching = true;
      const waiting = ui.render().find('SubscriptionReview');
      const heading = ui.control();
      waiting.headingRef.current = heading;
      ui.flushFrames();
      assert.deepEqual(ui.focusEvents, []);
      ui.result.subscriptionRates.isFetching = false;
      const current = ui.render().find('SubscriptionReview').subscriptionChargeFocus;
      assert.equal(current, waiting.subscriptionChargeFocus);
      for (const [field, value] of Object.entries(target)) assert.equal(current[field], value);
      const row = ui.control();
      const action = ui.control();
      if (fallback !== 'heading') current.row.current = row;
      if (fallback === 'action') current.action.current = action;
      ui.flushFrames();
      assert.deepEqual(ui.focusEvents, [[{ action, row, heading }[fallback], 'focus']]);
      assert.equal(ui.render().find('SubscriptionReview').subscriptionChargeFocus, undefined);
    }
  }
});

test('returning to a subscription charge respects navigation, focus, and reader changes', () => {
  for (const interrupt of [
    (ui) => ui.browserEvent('pointerdown', ui.control()),
    (ui) => ui.setActive(ui.control()),
    (ui) => ui.render().find('Pressable', 'Upcoming').onPress(),
    (ui) => { ui.result.reviewScope = 'reader.other'; },
    (ui) => ui.replaceSession(),
  ]) {
    const { ui } = subscriptionChargeVisit(320);
    interrupt(ui);
    ui.result.historyStatus = 'ready';
    const review = ui.render().find('SubscriptionReview');
    assert.equal(review?.subscriptionChargeFocus, undefined);
    if (review) review.headingRef.current = ui.control();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, []);
  }
});

test('standalone bill guides open public Help with an empty or unavailable workspace and restore the opener', () => {
  for (const [intent, label, topic] of [
    ['cancel', 'Open cancellation guide', 'subscriptions'],
    ['compare-prices', 'Open negotiation guide', 'negotiate-bills'],
  ]) {
    const ui = workspace({ platform: 'android', historyStatus: 'unavailable' });
    ui.result.reviewScope = 'reader.';
    ui.result.verifiedScope = undefined;
    ui.result.hasScope = false;
    ui.result.data = undefined;
    ui.result.isError = true;
    ui.result.change = () => assert.fail('Public guides must not write anything');
    ui.searchParams.fromOverview = intent;
    ui.render();
    const screen = ui.render();
    const action = screen.find('Button', label);
    assert.equal(ui.searchParams.fromOverview, undefined);
    assert.equal(action.disabled, false);
    assert.equal(screen.find('AssistedBillIntake'), undefined);
    assert.deepEqual(ui.guideOpens, []);
    const opener = ui.control();
    action.ref.current = opener;
    action.onPress({ currentTarget: opener });
    assert.deepEqual(ui.guideOpens[0].href, { pathname: '/help', params: { topic } });
    assert.equal(ui.guideOpens[0].opener, opener);
    assert.equal(ui.guideOpens[0].fallback(), opener);

    ui.focus(false);
    ui.render();
    ui.focus(true);
    ui.render();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[opener, 'focus']]);
  }
});

test('a cancellation shortcut lands at the list once, even from the existing Subscriptions tab', () => {
  const ui = workspace({ platform: 'web', historyStatus: 'ready', width: 320 });
  ui.render().find('Pressable', 'Subscriptions').onPress();
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, []);
  for (let count = 1; count <= 2; count++) {
    ui.searchParams.fromOverview = 'cancel';
    ui.render();
    const screen = ui.render();
    const heading = ui.control();
    const scrolls = [];
    heading.scrollIntoView = (options) => scrolls.push(options);
    screen.find('SubscriptionReview').headingRef.current = heading;
    ui.flushFrames();
    assert.equal(ui.document.activeElement, heading);
    assert.equal(scrolls.at(-1).block, 'start');
    assert.equal(ui.focusEvents.length, count);
    ui.focus(false);
    ui.render();
    ui.focus(true);
    ui.render();
    ui.flushFrames();
    assert.equal(ui.focusEvents.length, count);
  }
});

test('the Subscriptions shortcut opens and focuses the list on warm Bills tabs', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = workspace({ platform, width: platform === 'web' ? 1440 : 320, historyStatus: 'ready', bills: [bill] });
    ui.searchParams.fromOverview = 'cancel';
    ui.render();
    const cancellation = ui.render();
    ui.flushFrames();
    assert.equal(cancellation.find('SubscriptionReview').entry, 'cancel');
    ui.focus(false);

    ui.searchParams.fromOverview = 'subscriptions';
    ui.render();
    assert.equal(ui.searchParams.fromOverview, 'subscriptions');
    ui.focus(true);
    ui.render();
    const page = ui.render();
    const subscriptions = page.find('SubscriptionReview');
    assert.equal(page.find('Pressable', 'Subscriptions').accessibilityState.selected, true);
    assert.equal(subscriptions.entry, 'subscriptions');
    assert.equal(subscriptions.initialExpanded, undefined);
    assert.notEqual(page.key('SubscriptionReview'), cancellation.key('SubscriptionReview'));
    assert.equal(ui.searchParams.fromOverview, undefined);
    assert.equal(page.find('BillCancellationDialog'), undefined);

    const heading = ui.control();
    const scrolls = [];
    heading.scrollIntoView = (options) => scrolls.push(options);
    heading.measureLayout = (_content, measure) => measure(0, 324);
    subscriptions.headingRef.current = heading;
    page.find('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
    page.all('View').find((view) => view.collapsable === false).ref.current = ui.control();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[heading, 'focus']], platform);
    assert.deepEqual(scrolls, platform === 'web'
      ? [{ block: 'start', inline: 'nearest', behavior: 'instant' }] : [{ y: 312, animated: false }], platform);

    ui.searchParams.section = 'subscriptions';
    ui.render();
    const reopened = ui.render();
    assert.equal(ui.searchParams.section, undefined);
    assert.equal(reopened.find('SubscriptionReview').entry, 'subscriptions');
    assert.notEqual(reopened.key('SubscriptionReview'), page.key('SubscriptionReview'));
    const reopenedHeading = ui.control();
    reopenedHeading.measureLayout = (_content, measure) => measure(0, 324);
    reopened.find('SubscriptionReview').headingRef.current = reopenedHeading;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[heading, 'focus'], [reopenedHeading, 'focus']], platform);

    ui.render().find('Pressable', 'Manage').onPress();
    ui.focus(false);
    ui.render();
    ui.focus(true);
    assert.equal(ui.render().find('Pressable', 'Manage').accessibilityState.selected, true);
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[heading, 'focus'], [reopenedHeading, 'focus']], platform);
  }
});

test('the explicit Subscriptions deep link waits for data and yields to an exact bill reminder', () => {
  const ui = workspace({ historyStatus: 'ready' });
  ui.result.data = undefined;
  ui.searchParams.section = 'subscriptions';
  ui.render();
  assert.equal(ui.searchParams.section, 'subscriptions');
  ui.result.data = ui.data;
  ui.render();
  assert.equal(ui.render().find('SubscriptionReview').entry, 'subscriptions');
  assert.equal(ui.searchParams.section, undefined);

  const date = '2026-12-23';
  const event = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const alert = workspace({ bills: [bill], events: [event] });
  const billAlert = billAlertHandoff.stageBillAlert(alert.result.verifiedScope, { planId: bill.id, date, nominalDate: date });
  Object.assign(alert.searchParams, { section: 'subscriptions', fromOverview: 'calendar', billAlert });
  alert.render();
  assert.equal(alert.searchParams.billAlert, billAlert);
  assert.equal(alert.render().find('SubscriptionReview'), undefined);
  alert.result.historyStatus = 'ready';
  alert.render();
  const calendar = alert.render();
  assert.equal(calendar.find('BillEvents').initialExpanded, event);
  assert.equal(alert.searchParams.section, undefined);
  assert.equal(calendar.find('SubscriptionReview'), undefined);

  const statement = workspace({ historyStatus: 'ready' });
  Object.assign(statement.searchParams, { section: 'subscriptions', fromStatement: 'unavailable-statement' });
  statement.render();
  const statementCalendar = statement.render();
  assert.equal(statementCalendar.find('Pressable', 'Calendar').accessibilityState.selected, true);
  assert.match(statementCalendar.text, /This statement is unavailable on the calendar/);
  assert.equal(statementCalendar.find('SubscriptionReview'), undefined);
  assert.equal(statement.searchParams.section, undefined);
});

test('subscription entry focus respects a new interaction, an open dialog and a changed scope', () => {
  for (const scenario of ['pointerdown', 'keydown', 'wheel', 'visibilitychange', 'focus', 'household', 'dialog', 'covered']) {
    const ui = workspace({ platform: 'web', historyStatus: 'ready' });
    ui.searchParams.fromOverview = 'cancel';
    ui.render();
    const screen = ui.render();
    const heading = ui.control();
    heading.scrollIntoView = () => assert.fail(scenario);
    screen.find('SubscriptionReview').headingRef.current = heading;
    if (scenario === 'household') ui.result.reviewScope = 'different.home';
    else if (scenario === 'covered') ui.focus(false);
    else if (scenario === 'focus') ui.setActive(ui.control());
    else if (scenario === 'dialog') screen.find('Pressable', 'Add subscription').onPress();
    else ui.browserEvent(scenario, ui.document.body);
    ui.render();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], scenario);
  }
});

test('native cancellation entry measures the heading in the scroll content and ignores a late measurement', () => {
  for (const scenario of ['arrive', 'touch', 'household', 'replace heading', 'blur']) {
    const ui = workspace({ platform: 'android', historyStatus: 'ready' });
    ui.searchParams.fromOverview = 'cancel';
    ui.render();
    const screen = ui.render();
    const scrolls = [];
    const scroll = screen.find('ScrollView');
    scroll.ref.current = { scrollTo: (options) => scrolls.push(options) };
    const content = ui.control();
    screen.all('View').find((view) => view.collapsable === false).ref.current = content;
    const headingRef = screen.find('SubscriptionReview').headingRef;
    let measured;
    const heading = { measureLayout(parent, success) {
      assert.equal(parent, content);
      measured = success;
    } };
    headingRef.current = heading;
    ui.flushFrames();
    if (scenario === 'household') ui.result.reviewScope = 'different.home';
    if (scenario === 'touch') scroll.onTouchStart();
    if (scenario === 'replace heading') headingRef.current = ui.control();
    if (scenario === 'blur') ui.focus(false);
    ui.render();
    measured(20, 324);
    assert.deepEqual(scrolls, scenario === 'arrive' ? [{ y: 312, animated: false }] : [], scenario);
    assert.deepEqual(ui.focusEvents, scenario === 'arrive' ? [[heading, 'focus']] : [], scenario);
  }
});

test('the cancellation shortcut waits for a schedule editor and the entry layout stays scoped to its household', () => {
  const ui = workspace({ historyStatus: 'ready', bills: [bill], width: 320 });
  ui.render().find('Pressable', 'Manage').onPress();
  ui.render().find('BillScheduleRows').onEdit(bill);
  const original = ui.render().find('BillEditor');

  ui.searchParams.fromOverview = 'cancel';
  const waiting = ui.render();
  assert.equal(waiting.find('BillEditor').initial, original.initial);
  assert.equal(waiting.find('BillEditor').visible, true);
  assert.equal(waiting.find('SubscriptionReview'), undefined);
  assert.equal(ui.searchParams.fromOverview, 'cancel');

  waiting.find('BillEditor').onClose();
  ui.render();
  assert.equal(ui.render().find('SubscriptionReview').entry, 'cancel');
  assert.equal(ui.searchParams.fromOverview, undefined);
  ui.result.reviewScope = 'another-reader.home';
  assert.equal(ui.render().find('SubscriptionReview').entry, undefined);
});

test('the subscription shortcut waits for the open bill editor and only classifies its new draft', async () => {
  const ui = workspace({ historyStatus: 'ready', bills: [bill] });
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };
  ui.render().find('Pressable', 'Manage').onPress();
  ui.render().find('BillScheduleRows').onEdit(bill);
  const original = ui.render().find('BillEditor');
  const draft = { ...original.initial, name: 'Updated phone bill' };

  ui.searchParams.fromOverview = 'add-subscription';
  const stillOpen = ui.render().find('BillEditor');
  assert.equal(stillOpen.initial, original.initial);
  assert.equal(stillOpen.creating, false);
  assert.equal(stillOpen.visible, true);
  assert.equal(ui.searchParams.fromOverview, 'add-subscription');
  assert.deepEqual(writes, []);

  stillOpen.onSave(draft);
  await new Promise(setImmediate);
  ui.render();
  const screen = ui.render();
  const editor = screen.find('BillEditor');
  assert.equal(screen.find('Pressable', 'Subscriptions').accessibilityState.selected, true);
  assert.equal(editor.title, 'Add subscription');
  assert.equal(editor.creating, true);
  assert.equal(editor.initial.classification, 'subscription');
  assert.equal(editor.initial.name, '');
  assert.equal(editor.visible, true);
  assert.equal(ui.searchParams.fromOverview, undefined);
  assert.deepEqual(writes, [{ change: 'save', id: plan.id, editedAt: plan.updated_at, input: draft, estimate: undefined }]);
  assert.equal(writes[0].input.classification, 'bill');
  assert.equal(ui.render().all('BillEditor').length, 1);
});

test('manual creation checks the exact saved bill after a lost reply and leaves subsequent edits for review', async () => {
  const storage = billDevice();
  const ui = workspace({ historyStatus: 'ready', storage });
  const writes = [];
  const reads = [];
  const editor = () => ui.render().find('BillEditor');
  let saved;
  ui.result.change = async ({ creationId, input }) => {
    writes.push({ creationId, input });
    saved = { ...input, id: creationId, updated_at: 'saved revision' };
    throw new Error('Response lost after insert committed');
  };
  ui.result.checkManualBill = async (id) => {
    reads.push(id);
    if (reads.length === 1) throw new Error('Lookup failed');
    return id === saved.id ? saved : null;
  };
  ui.render().find('Pressable', 'Add bill').onPress();
  const key = ui.render().key('BillEditor');
  const original = { ...editor().initial, name: 'Insurance', amount_cents: 2000, anchor_date: '2026-12-23' };
  const edited = { ...original, amount_cents: 3000, anchor_date: '2026-12-26' };
  editor().onSave(original);
  await new Promise(setImmediate);
  assert.equal(ui.render().key('BillEditor'), key);
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  editor().onSave(edited);
  assert.equal(writes.length, 1);

  editor().onCheckCreation();
  assert.equal(editor().creationCheck.status, 'checking');
  await new Promise(setImmediate);
  assert.deepEqual(editor().creationCheck, { status: 'unconfirmed', error: true });
  editor().onClose();
  ui.render().find('Pressable', 'Add bill').onPress();
  assert.equal(ui.render().key('BillEditor'), key);
  assert.deepEqual(editor().initial, original);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.deepEqual(reads, [writes[0].creationId, writes[0].creationId]);
  assert.deepEqual(editor().creationCheck, { status: 'found', plan: saved });
  editor().onSave(edited);
  assert.equal(writes.length, 1);

  const restarted = workspace({ historyStatus: 'ready', storage });
  restarted.result.checkManualBill = ui.result.checkManualBill;
  restarted.result.change = ui.result.change;
  restarted.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  const recoveredEditor = () => restarted.render().find('BillEditor');
  assert.equal(recoveredEditor().initial.name, '');
  assert.equal(recoveredEditor().creationCheck.status, 'unconfirmed');
  recoveredEditor().onCheckCreation();
  await new Promise(setImmediate);
  assert.deepEqual(recoveredEditor().creationCheck, { status: 'found', plan: saved });
  assert.equal(reads.at(-1), writes[0].creationId);
  recoveredEditor().onSave(edited);
  assert.equal(writes.length, 1);

  editor().onReviewCreated();
  assert.equal(editor().creating, false);
  assert.equal(editor().initial.amount_cents, original.amount_cents);
  assert.equal(editor().initial.anchor_date, original.anchor_date);
  assert.equal(writes.length, 1);
});

test('a successful no-row check allows an edited retry with the original creation ID', async () => {
  const ui = workspace({ historyStatus: 'ready' });
  const writes = [];
  const reads = [];
  const add = () => ui.render().find('Pressable', 'Add bill').onPress();
  const editor = () => ui.render().find('BillEditor');
  ui.result.change = async (input) => {
    writes.push(input);
    if (writes.length === 1) throw new Error('Write did not reach the server');
  };
  ui.result.checkManualBill = async (id) => { reads.push(id); return null; };
  add();
  const original = { ...editor().initial, name: 'Insurance', amount_cents: 2000, anchor_date: '2026-12-23' };
  const revised = { ...original, amount_cents: 3000, anchor_date: '2026-12-26' };
  editor().onSave(original);
  await new Promise(setImmediate);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'missing');
  editor().onSave(revised);
  await new Promise(setImmediate);
  assert.equal(editor(), undefined);
  assert.deepEqual(reads, [writes[0].creationId]);
  assert.equal(writes[1].creationId, writes[0].creationId);
  assert.equal(writes[1].id, undefined);
  assert.deepEqual(writes[1].input, revised);
  add();
  assert.equal(editor().creationCheck, undefined);
  editor().onSave({ ...revised, name: 'Another bill' });
  await new Promise(setImmediate);
  assert.notEqual(writes[2].creationId, writes[0].creationId);
});

test('bill recovery storage scopes its attempt, expires after one day and compares before replacing or clearing', async () => {
  const device = billDevice();
  let time = 2000;
  const scope = 'reader.home';
  const first = 'b1111111-0000-4000-8000-000000000001';
  const second = 'b1111111-0000-4000-8000-000000000002';
  const store = billCreationStore.createBillCreationStore(device, () => time);
  const anotherTab = billCreationStore.createBillCreationStore(device, () => time);
  const { signal } = new AbortController();
  assert.deepEqual(await store.reserve(scope, first, 'manual', signal), { id: first, kind: 'manual' });
  assert.deepEqual(await anotherTab.reserve(scope, second, 'final-charge', signal), { id: first, kind: 'manual' });
  assert.equal(await anotherTab.latest('another.home', signal), null);
  assert.equal(await anotherTab.latest('reader.other', signal), null);
  await anotherTab.forget(scope, second);
  assert.deepEqual(await store.latest(scope, signal), { id: first, kind: 'manual' });
  time += 86_399_999;
  assert.deepEqual(await store.reserve(scope, first, 'manual', signal), { id: first, kind: 'manual' });
  assert.deepEqual(await store.latest(scope, signal), { id: first, kind: 'manual' });
  time++;
  assert.equal(await anotherTab.latest(scope, signal), null);
  assert.deepEqual(await anotherTab.reserve(scope, second, 'final-charge', signal), { id: second, kind: 'final-charge' });
  await store.forget(scope, first);
  assert.deepEqual(await store.latest(scope, signal), { id: second, kind: 'final-charge' });
  const expiredWriter = new AbortController();
  expiredWriter.abort();
  await assert.rejects(store.reserve('late.home', first, 'manual', expiredWriter.signal), /Could not remember/);
  assert.equal(await store.latest('late.home', signal), null);
});

test('after a reload, manual bill recovery loads only the earlier attempt ID and requires an explicit checked retry', async () => {
  const storage = billDevice();
  const writes = [];
  const reads = [];
  const first = workspace({ historyStatus: 'ready', storage });
  first.result.change = async (input) => {
    assert.equal(JSON.parse([...storage.values.values()][0]).id, input.creationId);
    writes.push(input);
    throw new Error('Write reply was lost');
  };
  first.render().find('Pressable', 'Add bill').onPress();
  const firstEditor = first.render().find('BillEditor');
  const original = { ...firstEditor.initial, name: 'Insurance', account_id: 'private account', amount_cents: 26799, anchor_date: '2026-12-27' };
  firstEditor.onSave(original);
  await new Promise(setImmediate);
  const marker = JSON.parse([...storage.values.values()][0]);
  assert.deepEqual(Object.keys(marker).sort(), ['expiresAt', 'id']);
  assert.ok(marker.expiresAt <= Date.now() + 86_400_000);

  const other = workspace({ historyStatus: 'ready', storage });
  other.result.reviewScope = 'reader.other';
  other.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  assert.equal(other.render().find('BillEditor').creationCheck, undefined);

  const restarted = workspace({ historyStatus: 'ready', storage });
  const editor = () => restarted.render().find('BillEditor');
  restarted.result.change = async (input) => { writes.push(input); };
  restarted.result.checkManualBill = async (id) => { reads.push(id); return null; };
  restarted.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  assert.equal(editor().initial.name, '');
  assert.equal(editor().initial.account_id, null);
  assert.equal(editor().initial.amount_cents, 0);
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  const revised = { ...original, amount_cents: 31000, anchor_date: '2026-12-29' };
  editor().onSave(revised);
  assert.equal(writes.length, 1);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'missing');
  assert.deepEqual(reads, [marker.id]);
  assert.equal(writes.length, 1);
  editor().onSave(revised);
  await new Promise(setImmediate);
  assert.equal(writes[1].creationId, marker.id);
  assert.deepEqual(writes[1].input, revised);
  assert.equal(editor(), undefined);
  assert.equal(storage.values.size, 0);
});

test('manual bill entry continues after device storage stalls or rejects, with a warning on an uncertain save', async () => {
  for (const useStorage of [() => new Promise(() => {}), async () => { throw new Error('Storage blocked'); }]) {
    const ui = workspace({ historyStatus: 'ready', storage: { getItem: useStorage, updateIfCurrent: useStorage }, storageWait: 5,
      random: { randomUUID() { throw new Error('Unavailable'); }, getRandomValues: (bytes) => bytes.fill(42) } });
    const writes = [];
    const editor = () => ui.render().find('BillEditor');
    ui.result.change = async (input) => { writes.push(input); throw new Error('Response lost'); };
    ui.result.checkManualBill = async () => null;
    ui.render().find('Pressable', 'Add bill').onPress();
    editor().onSave({ ...editor().initial, name: 'Insurance', amount_cents: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].creationId, '2a2a2a2a-2a2a-4a2a-aa2a-2a2a2a2a2a2a');
    assert.equal(editor().saving, false);
    assert.equal(editor().creationCheck.status, 'unconfirmed');
    assert.equal(editor().creationRecoveryTemporary, true);
  }
});

test('a readable earlier attempt takes precedence even when a new attempt cannot be stored', async () => {
  const id = 'b1111111-0000-4000-8000-000000000225';
  const storage = {
    getItem: async () => JSON.stringify({ id, expiresAt: Date.now() + 10_000 }),
    updateIfCurrent: async () => { throw new Error('Writes denied'); },
  };
  const ui = workspace({ historyStatus: 'ready', storage });
  const editor = () => ui.render().find('BillEditor');
  const reads = [];
  ui.result.change = () => assert.fail('Check the existing attempt before inserting');
  ui.result.checkManualBill = async (id) => { reads.push(id); return null; };
  ui.render().find('Pressable', 'Add bill').onPress();
  const initial = editor().initial;
  editor().onSave({ ...initial, name: 'Insurance', amount_cents: 2000 });
  await new Promise(setImmediate);
  assert.equal(editor().initial, initial);
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.deepEqual(reads, [id]);
});

test('manual bill entry keeps the draft and explains when no secure creation ID is available', async () => {
  const ui = workspace({ historyStatus: 'ready', random: {} });
  ui.result.change = () => assert.fail('An insert needs a creation ID');
  ui.render().find('Pressable', 'Add bill').onPress();
  const editor = ui.render().find('BillEditor');
  const draft = { ...editor.initial, name: 'Insurance', amount_cents: 2000 };
  editor.onSave(draft);
  const recovery = ui.render().find('BillEditor');
  assert.equal(recovery.initial, editor.initial);
  assert.match(recovery.error, /Could not start this bill save.*Your draft is still here/);
  assert.equal(recovery.saving, false);
});

test('request history waits for a verified scope and remains reachable when schedules fail to load', () => {
  const ui = workspace({ historyStatus: 'unavailable' });
  ui.result.data = undefined;
  ui.result.isError = true;
  ui.result.hasScope = false;
  ui.searchParams.fromOverview = 'requests';
  assert.equal(ui.render().find('AssistedBillHistory'), undefined);
  assert.equal(ui.searchParams.fromOverview, 'requests');
  ui.result.hasScope = true;
  ui.render();
  assert.equal(ui.render().find('AssistedBillHistory').visible, true);
  assert.equal(ui.render().find('AssistedBillHistory').browseBills, undefined);
});

test('the narrow Bills header places refresh with the title and preserves the labeled actions', () => {
  for (const [width, fontScale, markerWidth, compact] of [
    [320, 1, 16, true], [390, 1, 16, true], [430, 1, 16, true], [560, 1, 16, true],
    [320, 2, 16, false], [560, 2, 16, false], [320, 1, 32, false],
  ]) {
    const ui = workspace({ platform: 'web', width, fontScale, historyStatus: 'ready' });
    ui.render().all('View').find(({ testID }) => testID === 'bills-text-scale')
      .onLayout({ nativeEvent: { layout: { width: markerWidth } } });
    const upcoming = ui.render();
    const keyboardOrder = [
      upcoming.position('Pressable', 'Refresh bills'), upcoming.position('ProfileShortcut'),
      upcoming.position('Button', 'Bill requests'), upcoming.position('FamilyBillSchedules'),
      upcoming.position('Pressable', 'Add bill'), upcoming.position('Pressable', 'Upcoming'),
      upcoming.position('Pressable', 'Calendar'), upcoming.position('Pressable', 'Subscriptions'),
      upcoming.position('Pressable', 'Manage'), upcoming.position('BillSummary'),
    ];
    assert.ok(keyboardOrder.every((position, i) => position >= 0 && (i === 0 || position > keyboardOrder[i - 1])));
    assert.ok(upcoming.find('BillSummary').needsSetup);

    ui.render().find('Pressable', 'Subscriptions').onPress();
    const page = ui.render();
    assert.equal(page.parent('Pressable', 'Refresh bills'), page.parent('Text', 'Bills'));
    assert.equal(page.parent('Pressable', 'Add subscription'), page.parent('FamilyBillSchedules'));
    assert.notEqual(page.parent('Pressable', 'Refresh bills'), page.parent('FamilyBillSchedules'));
    const refresh = page.find('Pressable', 'Refresh bills');
    assert.match(refresh.className, /\bh-12\b.*\bw-12\b/);
    assert.match(page.find('Pressable', 'Add subscription').className, /\bmin-h-12\b/);
    assert.equal(page.find('FamilyBillSchedules').compact, compact);
    assert.equal(page.parent('FamilyBillSchedules').className.includes('items-stretch'), compact);
    assert.equal(page.find('Button', 'Bill requests').compact, compact);
    assert.equal(page.find('Button', 'Bill requests').className, compact ? 'flex-1' : undefined);
    for (const label of ['Upcoming', 'Calendar', 'Subscriptions', 'Manage']) {
      const mode = page.find('Pressable', label);
      assert.match(mode.className, /\bmin-h-11 min-w-11\b/);
      assert.equal(mode.className.includes('w-1/2'), !compact);
      assert.equal(mode.children[1].props.children, label);
    }
    assert.equal(refresh.children.props.name, 'refresh');
    assert.equal(page.all('DecorativeIcon').some(({ name }) => name === 'add'), false);
    assert.equal(page.find('Pressable', 'Subscriptions')['aria-pressed'], true);
    assert.match(page.find('Pressable', 'Subscriptions').className, /dark:bg-mint-200/);
    assert.doesNotMatch(page.find('Pressable', 'Upcoming').className, /dark:bg-mint-200/);
    refresh.onPress();
    assert.equal(ui.retries, 1);
  }
});

test('the compact Bills follow-up cue and ordinary history share one trigger and return target', () => {
  const ui = workspace({ platform: 'web', width: 320, historyStatus: 'ready', hasBillFollowUp: true });
  const before = ui.render();
  const action = before.find('Button', 'Review bill requests');
  const target = ui.control();
  action.ref.current = target;
  assert.equal(action.compact, true);
  assert.equal(action.className, 'flex-[1.35]');
  assert.equal(before.find('Button', 'Bill requests'), undefined);
  assert.equal(before.parent('Button', 'Review bill requests'), before.parent('FamilyBillSchedules'));
  action.onPress();
  const opened = ui.render();
  assert.equal(opened.find('AssistedBillHistory').initialFollowUp, true);
  assert.equal(opened.find('DialogFocusReturn').fallback.current, target);
  assert.equal(opened.find('Button', 'Bill requests').ref, action.ref);
  assert.ok(opened.find('FamilyBillSchedules').disabled);
  opened.find('AssistedBillHistory').close();
  assert.equal(ui.render().find('Button', 'Review bill requests').ref.current, target);
});

test('the wide Bills header keeps refresh and the full-sized actions together', () => {
  const page = workspace({ platform: 'web', width: 1280, historyStatus: 'ready' }).render();
  const actionRow = page.parent('Pressable', 'Add bill');
  assert.equal(page.parent('Pressable', 'Refresh bills'), actionRow);
  assert.equal(page.parent('Button', 'Bill requests'), actionRow);
  assert.equal(page.parent('FamilyBillSchedules'), actionRow);
  assert.equal(page.find('FamilyBillSchedules').compact, false);
  assert.equal(page.find('Button', 'Bill requests').className, undefined);
  assert.equal(page.find('Pressable', 'Add bill').children[0].props.name, 'add');
  assert.ok(page.find('Text', 'Bills & subscriptions'));
});

test('Manage search finds bills across status counts and keeps hidden schedules in their own list', () => {
  const hidden = { ...bill, id: 'hidden-phone', name: 'Second phone', plan: { ...plan, id: 'hidden-phone', state: 'dismissed' } };
  const estimate = { ...bill, id: 'phone-estimate', name: 'Third phone', plan: null };
  const unrelated = { ...bill, id: 'internet', name: 'Internet' };
  const ui = workspace({ historyStatus: 'ready', bills: [bill, unrelated] });
  ui.data.suggestions = [estimate];
  ui.data.hidden = [hidden];
  ui.render().find('Pressable', 'Manage').onPress();
  ui.render().find('Field', 'Search bills').onChangeText('  PHONE ');
  const tracked = ui.render();
  assert.deepEqual(tracked.find('BillScheduleRows').bills, [bill]);
  for (const name of ['Tracked (1)', 'Estimates (1)', 'Hidden (1)']) assert.ok(tracked.find('Pressable', name));
  assert.match(tracked.text, /Tracked 1 Estimates 1 Hidden 1/);
  tracked.find('Pressable', 'Hidden (1)').onPress();
  const hiddenMatches = ui.render();
  assert.deepEqual(hiddenMatches.find('BillScheduleRows').bills, [hidden]);
  assert.equal(typeof hiddenMatches.find('BillScheduleRows').onRestore, 'function');
  hiddenMatches.find('Field', 'Search bills').onChangeText('internet');
  const noMatches = ui.render();
  assert.match(noMatches.text, /No matching bills in this list/);
  assert.equal(noMatches.find('Button', 'Show matches in Estimates'), undefined);
  noMatches.find('Button', 'Show matches in Tracked').onPress();
  assert.deepEqual(ui.render().find('BillScheduleRows').bills, [unrelated]);
  ui.render().find('Pressable', 'Hidden (0)').onPress();
  ui.render().find('Field', 'Search bills').accessory.props.onPress();
  assert.deepEqual(ui.render().find('BillScheduleRows').bills, [hidden]);
  ui.render().find('Field', 'Search bills').onChangeText('phone');
  ui.result.reviewScope = 'other.home';
  assert.equal(ui.render().find('Field', 'Search bills').value, '');
});

test('Manage finds a move outside Calendar and restores only after reviewing the exact dates', async () => {
  const ui = workspace({ historyStatus: 'ready', bills: [bill] });
  const reviewed = { plan, occurrence: { bill_id: plan.id, nominal_date: '2026-12-23', moved_date: '2028-06-12',
    status: 'expected', ignored_payment_ids: [], updated_at: 'move-revision' } };
  ui.data.movedDates = [reviewed];
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };
  const upcoming = ui.render();
  assert.equal(upcoming.find('Button', 'Review move'), undefined);
  upcoming.find('Pressable', 'Manage').onPress();

  const manage = ui.render();
  assert.match(manage.text.replace(/\s+/g, ' '), /Moved due dates outside Calendar.*Phone.*Originally due December 23, 2026.*Moved to June 12, 2028/);
  const review = () => ui.render().find('Button', 'Review move').onPress();
  review();
  const confirm = ui.render();
  assert.ok(confirm.all('BillDialog').some(({ title, visible }) => title === 'Restore original due date?' && visible));
  assert.match(confirm.text.replace(/\s+/g, ' '), /Currently moved to June 12, 2028.*Restore the due date to December 23, 2026/);
  assert.deepEqual(writes, []);
  confirm.find('Button', 'Keep moved date').onPress();
  assert.equal(ui.render().find('BillDialog'), undefined);
  assert.deepEqual(writes, []);

  review();
  ui.data.movedDates = [{ ...reviewed, occurrence: { ...reviewed.occurrence, updated_at: 'replaced' } }];
  assert.equal(ui.render().find('Button', 'Restore original date').disabled, true);
  ui.result.reviewScope = 'reader.other-household';
  assert.equal(ui.render().find('BillDialog'), undefined);
  assert.deepEqual(writes, []);

  ui.data.movedDates = [reviewed];
  ui.result.reviewScope = 'reader.home';
  review();
  ui.render().find('Button', 'Restore original date').onPress();
  await new Promise(setImmediate);
  assert.deepEqual(writes, [{ change: 'restore-moved-date', reviewed }]);
  assert.match(ui.render().text, /Original due date restored to December 23, 2026/);
});

test('Plan’s past-due review opens the verified effective date and returns to Cash flow', async () => {
  const date = '2026-11-01';
  const nominalDate = '2026-11-03';
  const expected = { bill, date, nominalDate, status: 'expected', override: { moved_date: date }, amountCents: 3200 };
  const another = { ...expected, bill: { ...bill, id: 'another', plan: { ...plan, id: 'another' } } };
  const destination = { fromOverview: 'past-due', forecastDay: date, billPlanId: bill.id, billNominalDate: nominalDate };
  const ui = workspace({ bills: [bill, another.bill], events: [another, expected] });
  ui.data.overdue = [expected, another];
  Object.assign(ui.searchParams, destination);
  ui.render();
  assert.equal(ui.searchParams.fromOverview, 'past-due');
  ui.result.historyStatus = 'partial';
  ui.render();
  assert.equal(ui.searchParams.fromOverview, 'past-due');

  ui.result.historyStatus = 'ready';
  ui.render();
  const calendarView = ui.render();
  assert.equal(calendarView.find('Pressable', 'Calendar').accessibilityState.selected, true);
  assert.match(calendarView.text, /November 1, 2026/);
  const row = calendarView.find('BillEvents');
  assert.equal(row.initialExpanded, expected);
  assert.deepEqual(row.events, [another, expected]);
  const writes = [];
  ui.result.change = async (input) => writes.push(input);
  row.onStatus(expected, 'paid');
  await new Promise(setImmediate);
  assert.deepEqual(writes, [{ change: 'occurrence', event: expected, status: 'paid', fromReview: false, movedDate: date }]);

  const paid = { ...expected, status: 'paid' };
  ui.data.overdue = [another];
  ui.data.events = [another, paid];
  const reviewed = ui.render();
  assert.equal(reviewed.find('BillEvents').initialExpanded, paid);
  assert.equal(reviewed.find('Button', 'Return to Upcoming'), undefined);
  reviewed.find('Button', 'Back to Cash flow').onPress();
  assert.deepEqual(ui.destinations, [{ pathname: '/(tabs)/plan', params: { section: 'cashflow', task: 'overdue-bill-return' } }]);
  assert.equal(ui.render().find('Pressable', 'Upcoming').accessibilityState.selected, true);

  ui.data.overdue = [another];
  Object.assign(ui.searchParams, destination);
  ui.render();
  const stale = ui.render();
  assert.match(stale.text, /Could not verify that bill and due date/);
  assert.equal(stale.find('Button', 'Back to Cash flow'), undefined);
  assert.ok(stale.all('BillEvents').every(({ initialExpanded }) => !initialExpanded));
});

test('a Plan review leaves the Bills tab switch in Bills and retires a different household’s return link', () => {
  const date = '2026-11-01';
  const due = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [due] });
  ui.data.overdue = [due];
  const open = () => {
    Object.assign(ui.searchParams, { fromOverview: 'past-due', forecastDay: date, billPlanId: bill.id, billNominalDate: date });
    ui.render();
    return ui.render();
  };

  open().find('Pressable', 'Upcoming').onPress();
  assert.equal(ui.render().find('Pressable', 'Upcoming').accessibilityState.selected, true);
  assert.deepEqual(ui.destinations, []);

  assert.ok(open().find('Button', 'Back to Cash flow'));
  ui.result.reviewScope = 'reader.other-household';
  assert.equal(ui.render().find('Button', 'Back to Cash flow'), undefined);
  assert.deepEqual(ui.destinations, []);
});

test('an Overview bill date reveals its agenda once per visit on web and native', () => {
  const date = plan.anchor_date;
  const nextDate = '2026-12-29';
  const event = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const sameDay = { ...event, bill: { ...bill, id: 'rent', name: 'Rent' } };
  const next = { ...event, date: nextDate, nominalDate: nextDate };
  for (const platform of ['web', 'ios', 'android']) {
    const ui = workspace({ platform, width: 320, bills: [bill], events: [event, sameDay, next] });
    Object.assign(ui.searchParams, { fromOverview: 'calendar', billDay: date });
    ui.render();
    assert.equal(ui.searchParams.billDay, date);
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, []);
    ui.result.historyStatus = 'ready';

    for (const [index, day] of [date, date, nextDate].entries()) {
      Object.assign(ui.searchParams, { fromOverview: 'calendar', billDay: day });
      ui.render();
      const view = ui.render();
      assert.equal(ui.searchParams.billDay, undefined);
      assert.equal(view.find('BillCalendar').selected, day);
      assert.deepEqual(view.find('BillEvents').events, day === date ? [event, sameDay] : [next]);

      const scrolls = [];
      const heading = ui.control();
      heading.scrollIntoView = (options) => scrolls.push(options);
      const content = ui.control();
      heading.measureLayout = (parent, measure) => {
        assert.equal(parent, content);
        measure(0, 480);
      };
      view.find('Text', dates.formatFullDate(day)).ref.current = heading;
      view.find('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
      view.all('View').find(({ testID }) => testID === 'bills-workspace').ref.current = content;
      ui.flushFrames();
      assert.deepEqual(scrolls, platform === 'web'
        ? [{ block: 'start', inline: 'nearest', behavior: 'instant' }]
        : [{ y: 468, animated: false }]);
      assert.deepEqual(ui.focusEvents.at(-1), [heading, 'focus']);
      ui.focus(false);
      ui.render();
      ui.focus(true);
      ui.render();
      ui.flushFrames();
      assert.equal(ui.focusEvents.length, index + 1);
      assert.equal(scrolls.length, 1);
    }
  }
});

test('an Overview bill date respects new interactions and supersedes a pending native measurement', () => {
  const date = plan.anchor_date;
  const later = '2026-12-29';
  const event = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const next = { ...event, date: later, nominalDate: later };
  for (const scenario of ['web interaction', 'native drag', 'account change', 'another date']) {
    const platform = scenario === 'web interaction' ? 'web' : 'android';
    const ui = workspace({ platform, width: 320, historyStatus: 'ready', bills: [bill], events: [event, next] });
    Object.assign(ui.searchParams, { fromOverview: 'calendar', billDay: date });
    ui.render();
    const view = ui.render();
    const heading = ui.control();
    let measure;
    heading.measureLayout = (_parent, success) => { measure = success; };
    heading.scrollIntoView = () => assert.fail(scenario);
    view.find('Text', dates.formatFullDate(date)).ref.current = heading;
    view.all('View').find(({ testID }) => testID === 'bills-workspace').ref.current = ui.control();
    const scrolls = [];
    const scroll = view.find('ScrollView');
    scroll.ref.current = { scrollTo: (options) => scrolls.push(options) };

    if (platform === 'web') ui.browserEvent('keydown', ui.document.body);
    ui.flushFrames();
    if (scenario === 'native drag') scroll.onScrollBeginDrag();
    if (scenario === 'account change') ui.endSession();
    if (scenario === 'another date') {
      Object.assign(ui.searchParams, { fromOverview: 'calendar', billDay: later });
      ui.render();
    }
    measure?.(0, 480);
    assert.deepEqual(scrolls, [], scenario);
    assert.deepEqual(ui.focusEvents, [], scenario);
    if (scenario === 'another date') {
      const reopened = ui.render();
      assert.equal(reopened.find('BillCalendar').selected, later);
      heading.measureLayout = (_parent, success) => success(0, 515);
      ui.flushFrames();
      assert.deepEqual(scrolls, [{ y: 503, animated: false }]);
      assert.deepEqual(ui.focusEvents, [[heading, 'focus']]);
    }
  }

  const stale = workspace({ historyStatus: 'ready', bills: [bill], events: [event] });
  Object.assign(stale.searchParams, { fromOverview: 'calendar', billDay: later });
  stale.render();
  const view = stale.render();
  assert.equal(view.find('BillCalendar').selected, null);
  assert.match(view.text, /This date is no longer in your upcoming bills/);
  stale.flushFrames();
  assert.deepEqual(stale.focusEvents, []);
});

test('a forecast review opens only the named occurrence on a shared date and returns to the prior Bills view', () => {
  const date = '2027-01-25';
  const nominalDate = '2027-01-26';
  const estimate = { ...bill, id: 'estimated', plan: null };
  const other = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  for (const [platform, width, target] of [['android', 320, bill], ['web', 1440, estimate]]) {
    const event = { ...other, bill: target, nominalDate };
    const ui = workspace({ platform, width, bills: [bill], events: [other, event] });
    ui.render().find('Pressable', 'Manage').onPress();
    Object.assign(ui.searchParams, { fromOverview: 'forecast-bill', forecastDay: date, billNominalDate: nominalDate, forecastBillId: target.id });
    ui.render();
    assert.equal(ui.searchParams.fromOverview, 'forecast-bill');

    ui.result.historyStatus = 'ready';
    ui.render();
    const calendarView = ui.render();
    assert.equal(ui.searchParams.forecastBillId, undefined);
    assert.equal(calendarView.find('BillCalendar').selected, date);
    const rows = calendarView.find('BillEvents');
    assert.equal(rows.initialExpanded, event);
    assert.deepEqual(rows.events, [other, event]);
    Object.assign(ui.searchParams, { fromOverview: 'forecast-bill', forecastDay: date, billNominalDate: nominalDate, forecastBillId: target.id });
    ui.render();
    const reopened = ui.render();
    assert.notEqual(reopened.key('BillEvents'), calendarView.key('BillEvents'));
    assert.equal(reopened.find('BillEvents').initialExpanded, event);
    reopened.find('Button', 'Back to Cash flow').onPress();
    assert.deepEqual(ui.destinations, [{ pathname: '/(tabs)/plan', params: { section: 'cashflow', task: 'overdue-bill-return' } }]);
    assert.equal(ui.render().find('Pressable', 'Manage').accessibilityState.selected, true);
  }
});

test('a moved, paid or unavailable forecast bill never opens another occurrence', () => {
  const date = '2027-01-25';
  const nominalDate = '2027-01-26';
  const event = { bill, date, nominalDate, status: 'expected', amountCents: 3200 };
  const other = { ...event, bill: { ...bill, id: 'other' } };
  for (const events of [[other], [{ ...event, date: '2027-01-27' }, other], [{ ...event, status: 'paid' }, other]]) {
    const ui = workspace({ historyStatus: 'ready', bills: [bill], events });
    Object.assign(ui.searchParams, { fromOverview: 'forecast-bill', forecastDay: date, billNominalDate: nominalDate, forecastBillId: bill.id });
    ui.render();
    const stale = ui.render();
    assert.match(stale.text, /Could not verify that bill and due date/);
    assert.equal(stale.find('BillCalendar').selected, null);
    assert.ok(stale.all('BillEvents').every(({ initialExpanded }) => !initialExpanded));
    assert.ok(stale.find('Button', 'Back to Cash flow'));
    ui.result.reviewScope = 'someone.other-home';
    const otherHome = ui.render();
    assert.equal(otherHome.find('Button', 'Back to Cash flow'), undefined);
    assert.equal(otherHome.find('BillCalendar').selected, null);
  }
});

test('a bill reminder waits for current history, expands the exact occurrence and returns to Alerts', () => {
  const date = '2026-12-23';
  const nominalDate = '2026-12-22';
  const other = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const target = { ...other, nominalDate };
  const ui = workspace({ bills: [bill], events: [other, target] });
  const billAlert = billAlertHandoff.stageBillAlert(ui.result.verifiedScope, { planId: bill.id, date, nominalDate });
  Object.assign(ui.searchParams, { fromOverview: 'calendar', billAlert });
  ui.render();
  assert.equal(ui.searchParams.billAlert, billAlert);

  ui.result.historyStatus = 'partial';
  ui.render();
  const page = ui.render();
  assert.equal(ui.searchParams.billAlert, undefined);
  assert.equal(page.find('BillCalendar').selected, date);
  assert.deepEqual(page.find('BillEvents').events, [other, target]);
  assert.equal(page.find('BillEvents').initialExpanded, target);
  page.find('Button', 'Back to Alerts').onPress();
  assert.deepEqual(ui.destinations, ['/(tabs)/notifications']);
});

test('a compact bill reminder scrolls and focuses its exact agenda row once', () => {
  const date = '2026-12-23';
  const events = Array.from({ length: 6 }, (_, index) => ({
    bill, date, nominalDate: `2026-12-${index + 17}`, status: 'expected', amountCents: 3200,
  }));
  const event = events.at(-1);
  for (const platform of ['web', 'ios']) {
    const ui = workspace({ platform, width: 390, historyStatus: 'ready', bills: [bill], events });
    const billAlert = billAlertHandoff.stageBillAlert(ui.result.verifiedScope, { planId: bill.id, date, nominalDate: event.nominalDate });
    Object.assign(ui.searchParams, { fromOverview: 'calendar', billAlert });
    ui.render();
    const page = ui.render();
    const rows = page.find('BillEvents');
    assert.equal(rows.initialExpanded, event, platform);
    assert.equal(rows.focusTarget?.event, event, platform);
    const row = ui.control();
    const scrolls = [];
    row.scrollIntoView = (options) => scrolls.push(options);
    row.measureLayout = (_content, measure) => measure(0, 984);
    rows.focusTarget.ref.current = row;
    page.find('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
    page.all('View').find((view) => view.collapsable === false).ref.current = ui.control();
    ui.flushFrames();
    ui.render();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[row, 'focus']], platform);
    assert.deepEqual(scrolls, platform === 'web'
      ? [{ block: 'start', inline: 'nearest', behavior: 'instant' }]
      : [{ y: 972, animated: false }], platform);
  }
});

test('a bill reminder respects interaction and changes while the exact row is still arriving', () => {
  const date = '2026-12-23';
  const nominalDate = '2026-12-22';
  const event = { bill, date, nominalDate, status: 'expected', amountCents: 3200 };
  const other = { ...event, nominalDate: date };
  for (const scenario of ['scroll while verifying', 'focus then blur', 'paid', 'moved', 'access revoked', 'household', 'covered']) {
    const ui = workspace({ platform: 'web', historyStatus: 'checking', bills: [bill], events: [other, event] });
    const request = billAlertHandoff.stageBillAlert(ui.result.verifiedScope, { planId: bill.id, date, nominalDate });
    Object.assign(ui.searchParams, { fromOverview: 'calendar', billAlert: request });
    ui.render();
    if (scenario === 'scroll while verifying') ui.browserEvent('scroll', ui.control());
    ui.result.historyStatus = 'ready';
    ui.render();
    const row = ui.render().find('BillEvents').focusTarget?.ref;
    if (row) row.current = ui.control();
    if (scenario === 'focus then blur') {
      ui.setActive(ui.control());
      ui.setActive(ui.document.body);
    }
    if (scenario === 'paid') ui.data.events = [other, { ...event, status: 'paid' }];
    if (scenario === 'moved') ui.data.events = [other, { ...event, date: '2026-12-24' }];
    if (scenario === 'access revoked') ui.data.events = [other];
    if (scenario === 'household') ui.result.reviewScope = 'reader.other-home';
    if (scenario === 'covered') ui.focus(false);
    const changed = ui.render();
    if (['paid', 'moved', 'access revoked', 'household'].includes(scenario)) {
      assert.equal(changed.find('BillEvents')?.initialExpanded, undefined, scenario);
    }
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], scenario);
  }
});

test('a late native measurement yields to a drag or a newer bill reminder', () => {
  const date = '2026-12-23';
  const first = { bill, date, nominalDate: '2026-12-22', status: 'expected', amountCents: 3200 };
  const next = { ...first, nominalDate: date };
  for (const scenario of ['new drag', 'new reminder']) {
    const ui = workspace({ platform: 'ios', historyStatus: 'ready', bills: [bill], events: [first, next] });
    function open(event) {
      const billAlert = billAlertHandoff.stageBillAlert(ui.result.verifiedScope, { planId: bill.id, date, nominalDate: event.nominalDate });
      Object.assign(ui.searchParams, { fromOverview: 'calendar', billAlert });
      ui.render();
      return ui.render();
    }
    const page = open(first);
    const scrolls = [];
    page.find('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
    page.all('View').find((view) => view.collapsable === false).ref.current = ui.control();
    let lateMeasurement;
    const oldRow = ui.control();
    oldRow.measureLayout = (_content, measure) => { lateMeasurement = measure; };
    page.find('BillEvents').focusTarget.ref.current = oldRow;
    ui.flushFrames();
    if (scenario === 'new drag') {
      page.find('ScrollView').onScrollBeginDrag();
      lateMeasurement(0, 835);
      assert.deepEqual(scrolls, []);
      assert.deepEqual(ui.focusEvents, []);
    } else {
      const newer = open(next).find('BillEvents').focusTarget;
      assert.equal(newer.event, next);
      const row = ui.control();
      row.measureLayout = (_content, measure) => measure(0, 1246);
      newer.ref.current = row;
      lateMeasurement(0, 835);
      ui.flushFrames();
      assert.deepEqual(scrolls, [{ y: 1234, animated: false }]);
      assert.deepEqual(ui.focusEvents, [[row, 'focus']]);
    }
  }
});

test('an unavailable, moved, settled or out-of-scope bill reminder leaves the agenda unselected', () => {
  const date = '2026-12-23';
  const target = { planId: bill.id, date, nominalDate: '2026-12-22' };
  const event = { bill, date, nominalDate: target.nominalDate, status: 'expected', amountCents: 3200 };
  const other = { ...event, nominalDate: date };
  const scope = { userId: 'reader', householdId: 'home' };
  for (const scenario of ['missing', 'moved', 'paid', 'posted payment', 'incomplete linked history', 'new reader', 'new household']) {
    const partial = scenario === 'incomplete linked history';
    const events = [other, scenario === 'moved' ? { ...event, date: '2026-12-24' }
      : scenario === 'paid' ? { ...event, status: 'paid' }
        : scenario === 'posted payment' ? { ...event, paymentId: 'posted' }
          : partial ? { ...event, bill: { ...bill, accountId: 'checking' } } : event];
    const ui = workspace({ historyStatus: partial ? 'partial' : 'ready', bills: [bill], events });
    const billAlert = scenario === 'missing' ? 'missing' : billAlertHandoff.stageBillAlert(scope, target);
    if (scenario === 'new reader') ui.result.verifiedScope = { ...scope, userId: 'new-reader' };
    if (scenario === 'new household') ui.result.verifiedScope = { ...scope, householdId: 'new-household' };
    Object.assign(ui.searchParams, { fromOverview: 'calendar', billAlert });
    ui.render();
    const page = ui.render();
    assert.equal(ui.searchParams.billAlert, undefined, scenario);
    assert.equal(page.find('BillCalendar').selected, null, scenario);
    assert.ok(page.all('BillEvents').every(({ initialExpanded }) => !initialExpanded), scenario);
    assert.match(page.text, /Could not open this bill reminder/, scenario);
  }
});

test('Upcoming and Subscriptions agree on duplicate counts for the verified reader', () => {
  const bills = ['a', 'b'].map((id) => ({
    ...bill, name: 'Cascade Music', id, accountId: id, cadence: 'monthly', payments: [],
    plan: { ...plan, name: 'Cascade Music', id, classification: 'subscription', account_id: id, user_id: 'reader', household_id: 'home', cadence: 'monthly' },
    postedSubscriptionCharges: ['11', '10'].map((month) => ({
      id: id + month, date: `2026-${month}-23`, nominalDate: `2026-${month}-23`, payee: 'cascade music', amountCents: plan.amount_cents,
    })),
  }));
  const events = bills.map((bill) => ({ bill, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents }));
  const ui = workspace({ historyStatus: 'ready', bills, events });
  ui.result.verifiedScope = { userId: 'reader', householdId: 'home' };
  assert.doesNotMatch(ui.render().text, /Possible duplicates/);
  ui.result.subscriptionSavingsReady = true;
  const upcoming = ui.render();
  assert.match(upcoming.text, /2\s+schedules need\s+attention.*Possible duplicates/);
  upcoming.find('Pressable', 'Review subscriptions, 2 schedules need attention · Possible duplicates').onPress();
  const subscriptions = ui.render().find('SubscriptionReview');
  assert.equal(subscriptions.queue.count, 2);
  const key = subscriptions.queue.duplicates[0].key;
  subscriptions.onDismissDuplicate(key);
  assert.equal(ui.render().find('SubscriptionReview').queue.count, 0);
  ui.render().find('Pressable', 'Upcoming').onPress();
  assert.doesNotMatch(ui.render().text, /Possible duplicates/);
  bills[1].postedSubscriptionCharges[0].id = 'different-transaction';
  assert.match(ui.render().text, /Possible duplicates/);
  ui.result.verifiedScope = { userId: 'partner', householdId: 'home' };
  assert.doesNotMatch(ui.render().text, /Possible duplicates/);
});

test('the first Bills visit offers one setup message, add action and calendar shortcut at both widths', () => {
  for (const [width, contentWidth] of [[320, 320], [1440, 1120]]) {
    const ui = workspace({ platform: 'web', width, historyStatus: 'ready' });
    ui.render().all('View').find(({ testID }) => testID === 'bills-workspace')
      .onLayout({ nativeEvent: { layout: { width: contentWidth } } });
    const page = ui.render();
    const inlineCalendar = contentWidth >= 1040;
    assert.equal(Boolean(page.find('BillCalendar')), inlineCalendar);
    assert.equal(page.all('Button').filter(({ label }) => label === 'Open calendar').length, 1);
    assert.equal(page.all('BillSummary').length, 1);
    assert.equal(page.find('BillSummary').needsSetup, true);
    assert.doesNotMatch(page.text, /Set up a bill reminder|Plan your next payment/);
    assert.equal(page.find('Button', 'Add a bill'), undefined);
    assert.ok(page.find('Pressable', 'Add bill'));
    if (inlineCalendar) assert.equal(page.parent('Pressable', 'Refresh bills'), page.parent('Pressable', 'Add bill'));
    else assert.equal(page.parent('Button', 'Open calendar'), page.find('BillSummary'));
    page.find('Button', 'Open calendar').onPress();
    assert.equal(ui.render().find('Pressable', 'Calendar').accessibilityState.selected, true);
  }
});

test('Calendar with unverified history shows one accessible status and keeps date actions usable', () => {
  const ui = workspace();
  ui.render().find('Pressable', 'Calendar').onPress();
  for (const [historyStatus, message] of [
    ['checking', 'Checking linked accounts and posted payments…'],
    ['partial', 'Payment history is incomplete. Some payments and estimates may be missing.'],
    ['unavailable', 'Could not check linked accounts and payment history.'],
  ]) {
    ui.result.historyStatus = historyStatus;
    const month = ui.render();
    assert.match(month.text, /Entries this month/);
    assert.doesNotMatch(month.text, /No payments shown/);
    assert.equal(month.find('BillCalendar').completeHistory, false);
    if (historyStatus === 'unavailable') {
      assert.deepEqual(month.all('ErrorNotice').map(({ message }) => message), [message]);
      month.find('ErrorNotice').onRetry();
      assert.equal(ui.retries, 1);
    } else {
      assert.equal(month.all('Text').filter(({ children }) => children === message).length, 1);
      assert.equal(month.find('Text', message).accessibilityLiveRegion, 'polite');
      assert.equal(month.find('Text', message)['aria-live'], 'polite');
    }
    month.find('BillCalendar').onSelect('2026-12-23');
    const day = ui.render();
    assert.doesNotMatch(day.text, /No payments shown/);
    day.find('Button', 'Add bill for this date').onPress();
    const editor = ui.render().find('BillEditor');
    assert.equal(editor.visible, true);
    assert.equal(editor.initial.anchor_date, '2026-12-23');
    editor.onClose();
    ui.render().find('BillCalendar').onSelect('2026-12-23');
  }
  const scheduled = { date: '2026-12-23', nominalDate: '2026-12-23', status: 'expected', bill, amountCents: plan.amount_cents };
  ui.data.events = [scheduled];
  const knownSchedule = ui.render();
  assert.deepEqual(knownSchedule.find('BillCalendar').events, [{ date: scheduled.date, status: 'expected', tracked: true }]);
  assert.deepEqual(knownSchedule.find('BillEvents').events, [scheduled]);
  assert.equal(knownSchedule.find('BillEvents').completeHistory, false);
});

test('Calendar recovers verified December payments and only shows an empty state for verified dates', () => {
  const ui = workspace();
  ui.render().find('Pressable', 'Calendar').onPress();
  ui.result.historyStatus = 'ready';
  const postedEvents = ['2026-12-02', '2026-12-14', '2026-12-20'].map((date) =>
    ({ date, nominalDate: date, status: 'posted', bill, amountCents: plan.amount_cents }));
  ui.data.events = postedEvents;
  const month = ui.render();
  assert.match(month.text, /Payments this month/);
  assert.deepEqual(month.find('BillCalendar').events, postedEvents.map(({ date }) => ({ date, status: 'posted', tracked: true })));
  assert.deepEqual(month.find('BillEvents').events, postedEvents);
  assert.doesNotMatch(month.text, /No payments shown|Checking linked accounts/);
  month.find('BillCalendar').onSelect('2026-12-23');
  assert.match(ui.render().text, /No payments shown on this date/);
  ui.render().find('BillCalendar').onMonth('2027-01-01');
  assert.match(ui.render().text, /No payments shown this month/);
});

test('paid and skipped confirmations open the exact updated occurrence and return to the previous Upcoming window', async () => {
  const date = '2026-12-26';
  const due = { bill, date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
  const other = { ...due, nominalDate: '2026-12-24' };
  for (const status of ['paid', 'skipped']) {
    const wide = status === 'paid';
    const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [other, due], width: wide ? 1440 : 393 });
    if (wide) {
      ui.render().all('View').find(({ testID }) => testID === 'bills-workspace')
        .onLayout({ nativeEvent: { layout: { width: 1120 } } });
      ui.render().find('BillCalendar').onSelect(today);
    }
    const pending = Promise.withResolvers();
    const saved = { ...due, status, override: { moved_date: date, updated_at: 'saved-revision' } };
    const changes = [];
    ui.result.change = (change) => {
      changes.push(change);
      return pending.promise;
    };
    ui.render().find('BillSummary').onDays(7);
    const marking = ui.render().find('BillEvents').onStatus(due, status);
    assert.equal(ui.render().find('Button', 'Review payment'), undefined);
    ui.data.upcoming = [other];
    ui.data.events = [other, saved];
    pending.resolve();
    await marking;

    const confirmation = ui.render();
    const announcement = {};
    confirmation.find('Text', status === 'paid' ? 'Marked paid.' : 'Skipped this due date.').ref.current = announcement;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[announcement, 'focus']]);
    const review = confirmation.find('Button', 'Review payment');
    assert.match(review.accessibilityLabel, /Review Phone payment for .*December 26/);
    review.onPress();
    const calendarPage = ui.render();
    assert.equal(calendarPage.find('Pressable', 'Calendar')['aria-pressed'], true);
    assert.equal(calendarPage.find('BillCalendar').selected, date);
    const calendarHeading = {};
    calendarPage.find('Text', dates.formatFullDate(date)).ref.current = calendarHeading;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents.at(-1), [calendarHeading, 'focus']);
    const rows = calendarPage.find('BillEvents');
    assert.deepEqual(rows.events, [other, saved]);
    assert.equal(rows.initialExpanded, saved);
    rows.onStatus(rows.initialExpanded, 'expected');
    await pending.promise;
    assert.deepEqual(changes.map(({ event, status }) => [event, status]), [[due, status], [saved, 'expected']]);

    const returnPage = ui.render();
    const returnButton = wide ? returnPage.find('Pressable', 'Upcoming') : returnPage.find('Button', 'Return to Upcoming');
    returnButton.onPress();
    assert.equal(ui.render().find('Pressable', 'Upcoming')['aria-pressed'], true);
    assert.equal(ui.render().find('BillSummary').days, 7);
    if (wide) assert.equal(ui.render().find('BillCalendar').selected, today);
  }
});

test('the payment confirmation is scoped and drops a shortcut when the reviewed status changes', async () => {
  const due = { bill, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
  const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [due] });
  ui.result.change = async () => {
    ui.data.events = [{ ...due, status: 'paid' }];
    ui.data.upcoming = [];
  };
  await ui.render().find('BillEvents').onStatus(due, 'paid');
  assert.ok(ui.render().find('Button', 'Review payment'));
  ui.data.events = [due];
  assert.equal(ui.render().find('Button', 'Review payment'), undefined);
  ui.result.reviewScope = 'someone-else.home';
  assert.doesNotMatch(ui.render().text, /Marked paid\./);
});

test('a move out of Upcoming opens the exact due date and returns to the original window', async () => {
  for (const platform of ['web', 'android', 'ios']) {
    const date = '2027-02-10';
    const due = { bill, nominalDate: plan.anchor_date, date: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
    const moved = { ...due, date, override: { moved_date: date, status: 'expected', updated_at: 'moved' } };
    const other = { ...moved, nominalDate: '2026-12-24' };
    const ui = workspace({ platform, historyStatus: 'ready', bills: [bill], events: [due] });
    const writes = [];
    ui.result.change = async (input) => {
      writes.push(input);
      ui.data.upcoming = [];
      ui.data.events = [other, moved];
    };
    ui.render().find('BillSummary').onDays(7);
    ui.render().find('BillEvents').onMove(due);
    ui.render().find('BillDateInput', 'New due date').onChange(date);
    ui.render().find('Button', 'Save due date').onPress();
    await new Promise(setImmediate);
    assert.deepEqual(writes, [{ change: 'occurrence', event: due, status: 'expected', fromReview: false, movedDate: date }]);
    const confirmation = ui.render();
    assert.equal(confirmation.find('BillEvents'), undefined);
    assert.match(confirmation.text, /Due date moved to February 10, 2027/);
    const action = confirmation.find('Button', 'Review moved date');
    assert.ok(action);

    action.onPress();
    const calendarPage = ui.render();
    assert.equal(calendarPage.find('BillCalendar').selected, date);
    assert.equal(calendarPage.find('BillEvents').initialExpanded, moved);
    calendarPage.find('Button', 'Return to Upcoming').onPress();
    assert.equal(ui.render().find('BillSummary').days, 7);
    assert.equal(writes.length, 1);
  }
});

test('restoring a moved Calendar date keeps its mark and opens the original day', async () => {
  for (const status of ['paid', 'skipped', 'posted']) {
    const movedDate = '2027-02-08';
    const date = status === 'posted' ? '2027-02-10' : movedDate;
    const mark = status === 'posted' ? 'expected' : status;
    const moved = { bill, nominalDate: plan.anchor_date, date, status, amountCents: plan.amount_cents,
      override: { status: mark, moved_date: movedDate, ignored_payment_ids: ['ignored'], updated_at: 'moved' } };
    const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [moved] });
    const restoredDay = status === 'posted' ? '2026-12-24' : plan.anchor_date;
    const writes = [];
    ui.result.change = async (input) => {
      writes.push(input);
      ui.data.events = [{ ...moved, date: restoredDay, status, override: { ...moved.override, moved_date: null } }];
    };
    ui.render().find('Pressable', 'Calendar').onPress();
    ui.render().find('BillCalendar').onMonth('2027-02-01');
    ui.render().find('BillCalendar').onSelect(date);
    ui.render().find('BillEvents').onMove(moved);
    const review = ui.render();
    assert.equal(review.find('BillDateInput', 'New due date').value, movedDate);
    review.find('Button', 'Restore original date').onPress();
    await new Promise(setImmediate);
    assert.deepEqual(writes, [{ change: 'occurrence', event: moved, status: mark, fromReview: false, movedDate: null }]);
    ui.render();
    const restored = ui.render();
    assert.match(restored.text, /Original due date restored to/);
    assert.equal(restored.find('BillCalendar').selected, restoredDay);
    assert.equal(restored.find('BillEvents').events[0].status, status);
  }
});

test('uncertain Mark paid, Skip and Undo check the original due date without sending another write', async () => {
  const date = '2026-12-26';
  for (const status of ['paid', 'skipped', 'expected']) {
    const due = { bill, date, nominalDate: plan.anchor_date, status: status === 'expected' ? 'paid' : 'expected',
      amountCents: plan.amount_cents };
    const other = { ...due, nominalDate: '2026-12-24' };
    const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [other, due] });
    const writes = [];
    const checks = [];
    ui.result.change = async (input) => {
      writes.push(input);
      throw new Error('The write or its confirmation stalled');
    };
    ui.result.checkPaymentStatus = async (target) => {
      checks.push(target);
      if (checks.length === 1) throw new Error('Check stalled');
      const saved = { ...due, status };
      ui.data.events = [other, saved];
      ui.data.upcoming = status === 'expected' ? [saved] : [];
      return status;
    };
    if (status === 'expected') ui.render().find('Pressable', 'Calendar').onPress();
    await ui.render().find('BillEvents').onStatus(due, status);
    let rendered = ui.render();
    assert.match(rendered.find('ErrorNotice').message, /Phone due .*December 26/);
    assert.equal(rendered.find('BillEvents').paymentStatusPending, true);
    await rendered.find('BillEvents').onStatus(due, status);
    assert.equal(writes.length, 1);
    rendered.find('Button', 'Check payment status').onPress();
    await new Promise(setImmediate);
    rendered = ui.render();
    assert.match(rendered.find('ErrorNotice').message, /Still waiting/);
    assert.equal(rendered.find('BillEvents').paymentStatusPending, true);
    rendered.find('Button', 'Check payment status').onPress();
    await new Promise(setImmediate);
    rendered = ui.render();
    assert.equal(rendered.find('Button', 'Check payment status'), undefined);
    assert.deepEqual(checks, Array(2).fill({ scope: 'reader.home', billId: plan.id, nominalDate: plan.anchor_date }));
    assert.equal(writes.length, 1);
    if (status === 'expected') {
      assert.match(rendered.text, /Restored the due date/);
      assert.equal(rendered.find('BillEvents').paymentStatusPending, false);
    } else {
      rendered.find('Button', 'Review payment').onPress();
      assert.equal(ui.render().find('BillEvents').initialExpanded.nominalDate, plan.anchor_date);
    }
  }
});

test('a payment check from a previous workspace cannot publish a late confirmation', async () => {
  const due = { bill, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
  const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [due] });
  ui.result.change = async () => { throw new Error('Uncertain'); };
  const checked = Promise.withResolvers();
  ui.result.checkPaymentStatus = () => checked.promise;
  await ui.render().find('BillEvents').onStatus(due, 'paid');
  ui.render().find('Button', 'Check payment status').onPress();
  ui.result.reviewScope = 'someone-else.home';
  assert.equal(ui.render().find('Button', 'Check payment status'), undefined);
  ui.result.reviewScope = 'reader.home';
  ui.render();
  checked.resolve('paid');
  await new Promise(setImmediate);
  assert.doesNotMatch(ui.render().text, /Marked paid\./);
  assert.equal(ui.render().find('Button', 'Review payment'), undefined);
});

test('paying, moving or editing a bill refreshes the same reader’s saved subscription rates', async () => {
  const due = { bill, nominalDate: plan.anchor_date };
  for (const change of [
    { change: 'occurrence', event: due, status: 'paid' },
    { change: 'occurrence', event: due, status: 'expected', movedDate: '2026-12-27' },
    { change: 'save', id: plan.id, editedAt: plan.updated_at, input: plan },
  ]) {
    const invalidations = [];
    const { bills } = billMutation({
      invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); },
      saveBillOccurrence: async () => {},
      saveBillPlan: async () => {},
    });
    await bills.change(change);
    assert.deepEqual(invalidations.filter((key) => key[1] === 'subscription-rate-reviews'),
      [['transactions', 'subscription-rate-reviews', 'reader', 'home']]);
    assert.ok(invalidations.some(([key]) => key === 'tracking'));
  }
});

test('a stalled occurrence RPC or post-write refresh releases the mutation and checks the exact saved mark', async () => {
  for (const stalled of ['write', 'refresh']) {
    const pending = Promise.withResolvers();
    const writes = [];
    const reads = [];
    const savedMark = { bill_id: plan.id, nominal_date: plan.anchor_date, status: 'skipped' };
    const { bills, observer } = billMutation({
      saveBillOccurrence: async (_client, mark, revision, planRevision, signal) => {
        writes.push({ mark, revision, planRevision, signal });
        if (stalled === 'write') await pending.promise;
      },
      invalidateQueries: ({ queryKey }) => queryKey[0] === 'tracking' ? pending.promise : Promise.resolve(),
      refetch: async (options) => {
        reads.push(options);
        return { data: { plans: [plan], overrides: [{ ...savedMark, nominal_date: '2026-12-24', status: 'paid' }, savedMark] } };
      },
    });
    const due = { bill, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
    const change = bills.change({ change: 'occurrence', event: due, status: 'skipped', movedDate: null });
    await assert.rejects(change, /Could not (confirm this payment update|refresh the payment status)/);
    assert.equal(observer.getCurrentResult().isPending, false);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].mark, { ...savedMark, moved_date: null, ignored_payment_ids: [] });
    assert.equal(writes[0].revision, null);
    assert.equal(writes[0].planRevision, plan.updated_at);
    assert.equal(writes[0].signal.aborted, stalled === 'write');
    assert.equal(await bills.checkPaymentStatus({ billId: plan.id, nominalDate: plan.anchor_date }), 'skipped');
    assert.deepEqual(reads, [{ throwOnError: true }]);
    pending.resolve();
    await new Promise(setImmediate);
    assert.equal(writes.length, 1);
    assert.equal(observer.getCurrentResult().isError, true);
  }
});

test('checking a stalled payment reports when a schedule edit removed its due date', async () => {
  const due = { bill, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: plan.amount_cents };
  const ui = workspace({ historyStatus: 'ready', bills: [bill], events: [due] });
  let latestPlan = plan;
  let writes = 0;
  const { bills } = billMutation({ refetch: async () => ({ data: { plans: [latestPlan], overrides: [] } }) });
  ui.result.change = async () => { writes++; throw new Error('Uncertain'); };
  ui.result.checkPaymentStatus = bills.checkPaymentStatus;
  await ui.render().find('BillEvents').onStatus(due, 'paid');
  latestPlan = { ...plan, anchor_date: '2026-12-26', updated_at: 'new-revision' };
  ui.data.events = [{ ...due, date: latestPlan.anchor_date, nominalDate: latestPlan.anchor_date }];
  ui.data.upcoming = ui.data.events;

  ui.render().find('Button', 'Check payment status').onPress();
  await new Promise(setImmediate);
  const checked = ui.render();
  assert.match(checked.text, /This due date is no longer available/);
  assert.equal(checked.find('Button', 'Review payment'), undefined);
  assert.equal(checked.find('BillEvents').paymentStatusPending, false);
  assert.equal(writes, 1);
});

test('payment checks keep moved and marked calendar dates and omit stale expected dates', async () => {
  const moved = { bill_id: plan.id, nominal_date: plan.anchor_date, moved_date: '2026-12-26', status: 'expected', ignored_payment_ids: [] };
  const rescheduled = { ...plan, anchor_date: '2026-12-25', cadence: 'monthly' };
  const cases = [
    [plan, [moved], 'expected'],
    [rescheduled, [moved], null],
    [rescheduled, [{ ...moved, status: 'paid' }], 'paid'],
    [rescheduled, [{ ...moved, moved_date: null, status: 'skipped' }], 'skipped'],
    [{ ...plan, classification: 'subscription', cancellation_effective_date: plan.anchor_date }, [], null],
    [{ ...plan, state: 'hidden' }, [{ ...moved, status: 'paid' }], null],
  ];
  for (const [latest, overrides, expected] of cases) {
    const { bills } = billMutation({ refetch: async () => ({ data: { plans: [latest], overrides } }) });
    const status = await bills.checkPaymentStatus({ billId: plan.id, nominalDate: plan.anchor_date });
    assert.equal(status, expected, JSON.stringify({ latest, overrides }));
  }
});

test('payment checks verify the linked account and statement card are still eligible', async () => {
  const checking = { id: 'checking', name: 'Checking', household_id: 'home' };
  const card = { id: 'card', name: 'Card', household_id: 'home' };
  const latestPlan = { ...plan, account_id: checking.id, card_account_id: card.id };
  const cases = [
    [[checking, card], 'expected'],
    [[checking], null],
    [[checking, { ...card, is_hidden: true }], null],
    [[{ ...checking, deleted_at: today }, card], null],
    [[{ ...checking, merged_into_account_id: 'replacement' }, card], null],
    [[{ ...checking, household_id: 'another-household' }, card], null],
  ];
  for (const [accounts, expected] of cases) {
    const { bills } = billMutation({
      refetch: async () => ({ data: { plans: [latestPlan], overrides: [] } }),
      fetchAccounts: async (_client, signal) => {
        assert.equal(signal.aborted, false);
        return accounts;
      },
    });
    const status = await bills.checkPaymentStatus({ billId: plan.id, nominalDate: plan.anchor_date });
    assert.equal(status, expected, JSON.stringify(accounts));
  }
});

test('Calendar returns focus to the exact surviving row after mark, skip and undo', async () => {
  const date = '2026-11-01';
  const nominalDate = '2026-11-03';
  const due = { bill, date, nominalDate, status: 'expected', amountCents: 3200 };
  const other = { ...due, nominalDate: '2026-11-04' };
  for (const [platform, status] of [['web', 'paid'], ['web', 'skipped'], ['ios', 'paid'], ['android', 'skipped']]) {
    const ui = workspace({ platform, historyStatus: 'ready', bills: [bill], events: [other, due] });
    ui.data.overdue = [due];
    Object.assign(ui.searchParams, { fromOverview: 'past-due', forecastDay: date, billPlanId: bill.id, billNominalDate: nominalDate });
    ui.render();
    ui.render();
    ui.flushFrames();
    const row = { current: ui.control() };
    let selected = due;
    for (const nextStatus of [status, 'expected']) {
      const pending = Promise.withResolvers();
      ui.result.change = () => pending.promise;
      const opener = ui.control();
      ui.setActive(opener);
      const rows = ui.render().find('BillEvents');
      rows.onCalendarStatus(selected, nextStatus, opener);
      ui.render();
      assert.deepEqual(ui.focusEvents, nextStatus === 'expected' ? [[row.current, 'focus']] : []);
      opener.isConnected = false;
      ui.setActive(ui.document.body);
      selected = nextStatus === 'expected' && status === 'paid'
        ? { ...selected, status: 'posted', paymentId: 'posted-match' }
        : { ...selected, status: nextStatus };
      ui.data.events = [other, selected];
      pending.resolve();
      await new Promise(setImmediate);
      const updated = ui.render();
      assert.equal(updated.find('Button', 'Review payment'), undefined);
      const target = updated.find('BillEvents').focusTarget;
      assert.equal(target.event, selected);
      target.ref.current = row.current;
      ui.flushFrames();
      assert.equal(ui.focusEvents.length, nextStatus === 'expected' ? 2 : 1);
      assert.deepEqual(ui.focusEvents.at(-1), [row.current, 'focus']);
    }
  }
});

test('Calendar Undo focuses the replacement row when a posted payment is in another date group', async () => {
  const nominalDate = plan.anchor_date;
  const paid = { bill, date: nominalDate, nominalDate, status: 'paid', amountCents: 3200 };
  const posted = { ...paid, date: '2026-12-22', status: 'posted', paymentId: 'posted-match' };
  const sibling = { ...posted, nominalDate: '2026-12-24', paymentId: 'other-match' };
  for (const platform of ['web', 'ios']) {
    const ui = workspace({ platform, historyStatus: 'ready', bills: [bill], events: [paid, sibling] });
    ui.render().find('Pressable', 'Calendar').onPress();
    const month = ui.render();
    assert.equal(month.find('BillCalendar').selected, null);
    const replacement = ui.control();
    const undo = ui.control();
    ui.setActive(undo);
    const pending = Promise.withResolvers();
    ui.result.change = () => pending.promise;
    month.find('BillEvents').onCalendarStatus(paid, 'expected', undo);
    undo.isConnected = false;
    ui.setActive(ui.document.body);
    ui.data.events = [sibling, posted];
    pending.resolve();
    await new Promise(setImmediate);
    const { focusTarget } = ui.render().find('BillEvents');
    assert.equal(focusTarget.event, posted);
    focusTarget.ref.current = replacement;
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [[replacement, 'focus']]);
  }
});

test('Calendar never reclaims focus after another interaction, a dialog, or a different Calendar scope', async () => {
  const date = plan.anchor_date;
  const due = { bill, date, nominalDate: date, status: 'expected', amountCents: 3200 };
  const other = { ...due, nominalDate: '2026-12-24', status: 'paid' };
  for (const scenario of ['focus moved then removed', 'new pointer action', 'new keyboard action', 'new native touch',
    'dialog', 'unfocused then returned', 'household', 'calendar date', 'missing row', 'missing occurrence']) {
    const platform = scenario === 'new native touch' ? 'ios' : 'web';
    const ui = workspace({ platform, historyStatus: 'ready', bills: [bill], events: [due, other] });
    ui.render().find('Pressable', 'Calendar').onPress();
    const pending = Promise.withResolvers();
    ui.result.change = () => pending.promise;
    const opener = ui.control();
    ui.setActive(opener);
    const screen = ui.render();
    const rows = screen.find('BillEvents');
    rows.onCalendarStatus(due, 'paid', opener);
    if (scenario === 'focus moved then removed') ui.setActive(ui.control());
    if (scenario === 'new pointer action') ui.browserEvent('pointerdown', ui.control());
    if (scenario === 'new keyboard action') ui.browserEvent('keydown', ui.document.body);
    if (scenario === 'new native touch') screen.find('ScrollView').onTouchStart?.();
    if (scenario === 'dialog') ui.modals.add(ui.control());
    if (scenario === 'unfocused then returned') {
      ui.focus(false);
      ui.render();
      ui.focus(true);
    }
    if (scenario === 'household') ui.result.reviewScope = 'reader.elsewhere';
    if (scenario === 'calendar date') ui.render().find('BillCalendar').onSelect('2026-12-24');
    ui.render();
    opener.isConnected = false;
    ui.setActive(ui.document.body);
    ui.data.events = scenario === 'missing occurrence' ? [other] : [other, { ...due, status: 'paid' }];
    pending.resolve();
    await new Promise(setImmediate);
    const target = ui.render().find('BillEvents')?.focusTarget;
    if (target && scenario !== 'missing row') target.ref.current = ui.control();
    ui.flushFrames();
    assert.deepEqual(ui.focusEvents, [], scenario);
  }
});

test('Upcoming uses its summary status alone and Manage preserves verified schedules', () => {
  const ui = workspace({ bills: [bill] });
  ui.result.reviewError = Error('Other evidence unavailable');
  for (const historyStatus of ['checking', 'partial', 'unavailable']) {
    ui.result.historyStatus = historyStatus;
    const upcoming = ui.render();
    assert.equal(upcoming.find('BillSummary').historyStatus, historyStatus);
    assert.equal(upcoming.find('ErrorNotice'), undefined);
    assert.doesNotMatch(upcoming.text, /Checking linked accounts|history is incomplete|Plan your next payment/);
  }
  ui.render().find('Pressable', 'Manage').onPress();
  const manage = ui.render();
  assert.match(manage.text, /Tracked/);
  assert.equal(manage.find('Pressable', 'Tracked (1)'), undefined);
  assert.equal(manage.find('Pressable', 'Estimates (0)'), undefined);
  assert.deepEqual(manage.find('BillScheduleRows').bills, [bill]);
  manage.find('BillScheduleRows').onEdit(bill);
  assert.equal(ui.render().find('BillEditor').visible, true);
  assert.equal(ui.render().find('BillEditor').initial.name, 'Phone');
  ui.render().find('BillEditor').onClose();
  ui.result.historyStatus = 'ready';
  assert.ok(ui.render().find('Pressable', 'Tracked (1)'));
  assert.ok(ui.render().find('Pressable', 'Estimates (0)'));
});

test('Bills only suggests first-time tracking when the verified schedule has no plans or estimates', () => {
  const ui = workspace({ historyStatus: 'ready' });
  const summary = () => ui.render().find('BillSummary');
  assert.equal(summary().needsSetup, true);
  for (const historyStatus of ['checking', 'partial', 'unavailable']) {
    ui.result.historyStatus = historyStatus;
    assert.equal(summary().needsSetup, false);
  }
  ui.result.historyStatus = 'ready';
  ui.result.hasSavedBillSchedules = undefined;
  assert.equal(summary().historyStatus, 'checking');
  assert.equal(summary().needsSetup, false);
  ui.result.hasSavedBillSchedules = true;
  assert.equal(summary().historyStatus, 'ready');
  assert.equal(summary().needsSetup, false);
  ui.result.hasSavedBillSchedules = false;
  const confirmed = { bill, date: today, nominalDate: today, status: 'paid', amountCents: 3200 };
  ui.data.tracked = [bill];
  ui.data.events = [confirmed];
  assert.equal(summary().count, 0);
  assert.equal(summary().needsSetup, false);
  ui.data.tracked = [];
  ui.data.events = [];

  for (const source of ['hidden', 'suggestions', 'overdueEstimates']) {
    ui.data[source] = [source === 'hidden' ? bill : { ...bill, plan: null }];
    assert.equal(summary().needsSetup, false, source);
    ui.data[source] = [];
  }
  ui.data.upcoming = [{ ...confirmed, status: 'expected', bill: { ...bill, plan: null } }];
  assert.equal(summary().count, 1);
  assert.equal(summary().needsSetup, false);
});

test('rendered focus starts tracking refreshes and a blur cancels calendar export', async () => {
  const ui = workspace({ initialFocus: false, canSaveFiles: true });
  const pending = Promise.withResolvers();
  let exportSignal;
  ui.result.prepareCalendar = (signal) => {
    exportSignal = signal;
    return pending.promise;
  };
  ui.render();
  assert.deepEqual(ui.trackingRefreshes, []);
  ui.focus(true);
  ui.render().find('Pressable', 'Calendar').onPress();
  assert.deepEqual(ui.trackingRefreshes, [{ cancelRefetch: false }]);
  ui.render().all('Pressable').find(({ children }) =>
    Array.isArray(children) && children.some((item) => item?.props?.children === 'Calendar reminders')).onPress();
  ui.render().find('Button', 'Save or share calendar').onPress();
  assert.equal(exportSignal.aborted, false);
  assert.ok(ui.render().find('Button', 'Cancel calendar preparation'));
  assert.equal(ui.trackingRefreshes.length, 1);

  ui.focus(false);
  ui.render();
  assert.equal(exportSignal.aborted, true);
  pending.resolve({ events: [] });
  await pending.promise;
  ui.focus(true);
  const returning = ui.render();
  assert.deepEqual(ui.trackingRefreshes, [{ cancelRefetch: false }, { cancelRefetch: false }]);
  assert.equal(returning.find('Button', 'Cancel calendar preparation'), undefined);
  assert.doesNotMatch(returning.text, /There are no eligible unpaid reminders/);
});

test('a prepared calendar cannot be handed off after its sign-in ends while Bills is still focused', async () => {
  const prepared = Promise.withResolvers();
  const handoff = Promise.withResolvers();
  const saved = [];
  const ui = workspace({ platform: 'web', canSaveFiles: true, async saveTextFile(filename, _contents, mime, isCurrent) {
    prepared.resolve({ mime, isCurrent });
    await handoff.promise;
    if (!isCurrent()) return false;
    saved.push(filename);
    return true;
  } });
  ui.result.prepareCalendar = async () => ({ today, excluded: 0, events: [{}] });
  ui.render().find('Pressable', 'Calendar').onPress();
  ui.render().all('Pressable').find(({ children }) =>
    Array.isArray(children) && children.some((item) => item?.props?.children === 'Calendar reminders')).onPress();
  ui.render().find('Button', 'Save calendar file').onPress();
  const { mime, isCurrent } = await prepared.promise;
  assert.equal(mime, 'text/calendar');
  assert.equal(isCurrent(), true);
  ui.endSession();
  handoff.resolve();
  await new Promise(setImmediate);
  assert.equal(isCurrent(), false);
  assert.deepEqual(saved, []);
});

test('direct cancellation from bill rows requires the current owned subscription and restores the keyboard opener on close', () => {
  const subscription = { ...bill, name: 'Music', cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
  } };
  const due = { bill: subscription, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ platform: 'web', width: 360, historyStatus: 'ready', bills: [subscription], events: [due] });
  const action = { kind: 'cancellation button' };
  const row = { kind: 'subscription row' };
  const focus = { action: { current: action }, row: { current: row } };

  function open(control) {
    control.onRecordCancellation(subscription, focus);
    const page = ui.render();
    assert.equal(page.find('BillCancellationDialog').bill, subscription);
    assert.equal(page.find('BillCancellationDialog').visible, true);
    const returnTarget = page.find('DialogFocusReturn').fallback;
    assert.equal(returnTarget.current, action);
    focus.action.current = null;
    assert.equal(returnTarget.current, row);
    focus.action.current = action;
    page.find('BillCancellationDialog').onClose();
    assert.equal(ui.render().find('BillCancellationDialog'), undefined);
  }

  open(ui.render().find('BillEvents'));
  ui.render().find('Pressable', 'Calendar').onPress();
  open(ui.render().find('BillEvents'));
  ui.render().find('Pressable', 'Manage').onPress();
  open(ui.render().find('BillScheduleRows'));

  const controls = ui.render().find('BillScheduleRows');
  ui.data.tracked = [{ ...subscription, plan: { ...subscription.plan, updated_at: 'new revision' } }];
  controls.onRecordCancellation(subscription, focus);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
  ui.data.tracked = [{ ...subscription, plan: { ...subscription.plan, user_id: 'other member' } }];
  controls.onRecordCancellation(subscription, focus);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);

  const linked = { ...subscription, accountId: 'hidden-account', accountName: 'Old account name',
    plan: { ...subscription.plan, account_id: 'hidden-account' } };
  ui.data.tracked = [linked];
  controls.onRecordCancellation(linked, focus);
  assert.equal(ui.render().find('BillCancellationDialog'), undefined);
});

test('native cancellation dismissal sends accessibility focus to the surviving row action', () => {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
  } };
  const event = { bill: subscription, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ platform: 'ios', width: 360, historyStatus: 'ready', bills: [subscription], events: [event] });
  const target = {};
  ui.render().find('BillEvents').onRecordCancellation(subscription, { action: { current: target }, row: { current: {} } });
  ui.render().find('BillCancellationDialog').onClose();
  ui.render();
  ui.flushFrames();
  assert.deepEqual(ui.focusEvents, [[target, 'focus']]);
});

function cancellationWorkspace() {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly', cancellation_effective_date: null,
  } };
  const event = { bill: subscription, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription], events: [event] });
  ui.render().find('BillEvents').onRecordCancellation(subscription);
  return { ui, subscription, cancellation: () => ui.render().find('BillCancellationDialog') };
}

test('a lost cancellation reply recovers the schedule date through a read before final charge review', async () => {
  const { ui, subscription, cancellation } = cancellationWorkspace();
  const writes = [];
  const reads = [];
  const date = '2027-01-15';
  const recorded = { ...subscription, plan: { ...subscription.plan, cancellation_effective_date: date, updated_at: 'observed' } };
  ui.result.change = async (change) => {
    writes.push(change);
    ui.data.tracked = [recorded];
    throw new Error('Synthetic lost reply after commit');
  };
  ui.result.checkCancellationStatus = async (target) => { reads.push(target); return recorded.plan; };
  cancellation().onRecord(date);
  await new Promise(setImmediate);
  assert.equal(cancellation().recordedDate, undefined);
  assert.ok(cancellation().onCheckStatus);
  cancellation().onCheckStatus();
  await new Promise(setImmediate);
  assert.deepEqual(reads, [{ billId: subscription.id, accountId: null }]);
  assert.equal(writes.length, 1);
  assert.equal(cancellation().recordedDate, date);
  await cancellation().onReviewFinalCharge();
  assert.equal(ui.render().find('BillEditor').finalChargeOnOrAfter, date);
  assert.equal(writes.length, 1);
});

test('an unavailable read leaves cancellation unconfirmed until a retry finds the current date', async () => {
  const { ui, subscription, cancellation } = cancellationWorkspace();
  let writes = 0;
  const date = '2027-01-15';
  const changedDate = '2027-01-20';
  const revised = { ...subscription, plan: { ...subscription.plan, cancellation_effective_date: changedDate, updated_at: 'revised' } };
  ui.result.change = async () => { writes++; throw new Error('Synthetic lost reply'); };
  cancellation().onRecord(date);
  await new Promise(setImmediate);

  for (const [reader, status] of [[async () => { throw new Error('Synthetic disconnected read'); }, 'check-failed'],
    [async () => null, 'unavailable']]) {
    ui.result.checkCancellationStatus = reader;
    cancellation().onCheckStatus();
    await new Promise(setImmediate);
    assert.equal(cancellation().recovery, status);
    assert.equal(cancellation().recordedDate, undefined);
    assert.equal(cancellation().onReviewFinalCharge, undefined);
    assert.equal(cancellation().onReviewAgain, undefined);
    cancellation().onRecord(date);
    assert.equal(writes, 1);
  }

  ui.result.checkCancellationStatus = async () => {
    ui.data.tracked = [revised];
    return revised.plan;
  };
  cancellation().onCheckStatus();
  await new Promise(setImmediate);
  assert.equal(cancellation().checkedAgainst, date);
  assert.equal(cancellation().recordedDate, changedDate);
  await cancellation().onReviewFinalCharge();
  assert.equal(ui.render().find('BillEditor').finalChargeOnOrAfter, changedDate);
  assert.equal(writes, 1);
});

test('leaving Bills aborts a status read and a late reply cannot replace a fresh check', async () => {
  const { ui, subscription, cancellation } = cancellationWorkspace();
  ui.result.change = async () => { throw new Error('Synthetic lost reply'); };
  const date = '2027-01-15';
  cancellation().onRecord(date);
  await new Promise(setImmediate);
  const oldRequest = Promise.withResolvers();
  let statusSignal;
  ui.result.checkCancellationStatus = async (_target, signal) => { statusSignal = signal; return oldRequest.promise; };
  cancellation().onCheckStatus();
  assert.equal(cancellation().recovery, 'checking');
  ui.focus(false);
  assert.equal(cancellation().visible, false);
  assert.equal(statusSignal.aborted, true);
  oldRequest.resolve({ ...subscription.plan, cancellation_effective_date: date });
  await new Promise(setImmediate);

  ui.focus(true);
  ui.result.checkCancellationStatus = async () => subscription.plan;
  assert.equal(cancellation().recordedDate, undefined);
  cancellation().onCheckStatus();
  await new Promise(setImmediate);
  assert.equal(cancellation().recovery, 'missing');
  cancellation().onReviewAgain();
  assert.equal(cancellation().recovery, undefined);
  assert.equal(cancellation().confirmedDate, date);
});

test('unmounting an uncertain cancellation drops late status and skips the schedule refresh', async () => {
  const { ui, subscription, cancellation } = cancellationWorkspace();
  ui.result.change = async () => { throw new Error('Synthetic lost reply'); };
  const date = '2027-01-15';
  cancellation().onRecord(date);
  await new Promise(setImmediate);
  const request = Promise.withResolvers();
  let statusSignal;
  ui.result.checkCancellationStatus = async (_target, signal) => { statusSignal = signal; return request.promise; };
  cancellation().onCheckStatus();
  const refreshes = ui.trackingRefreshes.length;
  ui.unmount();
  assert.equal(statusSignal.aborted, true);
  request.resolve({ ...subscription.plan, cancellation_effective_date: date });
  await new Promise(setImmediate);
  assert.equal(ui.trackingRefreshes.length, refreshes);
});

test('a cancellation status check accepts only the reviewed subscription and a currently visible linked account', async () => {
  const target = { billId: 'original', accountId: 'linked' };
  const original = { ...plan, id: target.billId, user_id: 'reader', household_id: 'home', account_id: target.accountId,
    classification: 'subscription', cancellation_effective_date: '2027-01-15' };
  const account = { id: target.accountId, household_id: 'home', is_hidden: false };
  let returnedPlan = original;
  let accounts = [account];
  let changeHouseholdOnSecondRead = false;
  let profiles = 0;
  const { bills } = billMutation({
    fetchProfile: async () => ({ id: 'reader', household_id: changeHouseholdOnSecondRead && ++profiles > 1 ? 'elsewhere' : 'home', timezone: 'UTC' }),
    fetchBillPlan: async (_client, scope, id, signal) => {
      assert.deepEqual(scope, { userId: 'reader', householdId: 'home' });
      assert.equal(id, target.billId);
      assert.equal(signal.aborted, false);
      return returnedPlan;
    },
    fetchAccounts: async (_client, signal) => {
      assert.equal(signal.aborted, false);
      return accounts;
    },
  });
  const verify = () => bills.checkCancellationStatus(target, new AbortController().signal);
  assert.equal(await verify(), original);
  for (const changed of [{ id: 'different' }, { user_id: 'another' }, { household_id: 'elsewhere' }, { classification: 'bill' },
    { state: 'hidden' }, { card_account_id: 'linked' }, { account_id: 'moved' }]) {
    returnedPlan = { ...original, ...changed };
    assert.equal(await verify(), null);
  }
  returnedPlan = { ...original, cancellation_effective_date: '2027-02-30' };
  await assert.rejects(verify(), /verify the latest cancellation/);
  returnedPlan = original;
  for (const unavailable of [[], [{ ...account, is_hidden: true }], [{ ...account, household_id: 'elsewhere' }],
    [{ ...account, deleted_at: 'deleted' }], [{ ...account, merged_into_account_id: 'replacement' }]]) {
    accounts = unavailable;
    assert.equal(await verify(), null);
  }
  accounts = [account];
  changeHouseholdOnSecondRead = true;
  await assert.rejects(verify(), /verify the latest cancellation/);
});

test('a stalled cancellation save times out even while a tracking refresh is pending', async () => {
  const stalled = Promise.withResolvers();
  let writeSignal;
  const { bills } = billMutation({
    updateSubscriptionReview(_client, _scope, _id, _revision, _patch, signal) {
      writeSignal = signal;
      return stalled.promise;
    },
    invalidateQueries: () => stalled.promise,
  });
  await assert.rejects(bills.change({ change: 'subscription', id: 'original', revision: 'given',
    patch: { cancellation_effective_date: '2027-01-15' } }), /Could not confirm the cancellation update/);
  assert.equal(writeSignal.aborted, true);
  stalled.resolve();
});

test('a recorded cancellation can hand off a confirmed final charge to an explicit one-time bill save', async () => {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, anchor_date: '2026-12-20', classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
    source_payment_id: null,
  } };
  const event = { bill: subscription, date: '2027-01-20', nominalDate: '2027-01-20', status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription], events: [event] });
  const writes = [];
  let failCancellation = true;
  ui.result.change = async (change) => {
    writes.push(change);
    if (change.change === 'subscription') {
      if (failCancellation) throw new Error('Cancellation update failed');
      ui.data.tracked = [{ ...subscription, plan: { ...subscription.plan, ...change.patch, updated_at: 'recorded' } }];
    }
  };
  ui.render().find('Pressable', 'Manage').onPress();
  ui.render().find('BillScheduleRows').onRecordCancellation(subscription);
  const cancellation = () => ui.render().find('BillCancellationDialog');
  const editor = () => ui.render().find('BillEditor');
  assert.equal(cancellation().onReviewFinalCharge, undefined);
  cancellation().onRecord('2027-01-15');
  await new Promise(setImmediate);
  assert.equal(cancellation().onReviewFinalCharge, undefined);
  assert.equal(editor(), undefined);

  ui.result.checkCancellationStatus = async () => subscription.plan;
  cancellation().onCheckStatus();
  await new Promise(setImmediate);
  assert.equal(cancellation().recovery, 'missing');
  cancellation().onReviewAgain();
  failCancellation = false;
  cancellation().onRecord('2027-01-15');
  await new Promise(setImmediate);
  assert.equal(cancellation().recordedDate, '2027-01-15');
  assert.equal(writes.length, 2);
  assert.equal(writes[1].patch.cancellation_effective_date, '2027-01-15');
  assert.equal(editor(), undefined);
  await cancellation().onReviewFinalCharge();
  const draft = editor();
  assert.equal(draft.finalChargeOnOrAfter, '2027-01-15');
  assert.equal(draft.backLabel, 'Back to cancellation');
  assert.deepEqual(draft.initial, { name: plan.name, account_id: null, amount_cents: 0, currency: 'USD', cadence: 'once',
    anchor_date: '', state: 'tracked', classification: 'bill', source_payment_id: null, evidence_ids: [] });
  assert.equal(cancellation().visible, false);
  draft.onClose();
  assert.equal(cancellation().recordedDate, '2027-01-15');
  assert.equal(cancellation().visible, true);
  assert.equal(writes.length, 2);

  await cancellation().onReviewFinalCharge();
  const finalInput = { ...editor().initial, anchor_date: '2027-01-20', amount_cents: 1250 };
  editor().onSave({ ...finalInput, anchor_date: '2027-01-14' });
  editor().onSave({ ...finalInput, cadence: 'monthly' });
  assert.equal(writes.length, 2);
  editor().onSave(finalInput);
  await new Promise(setImmediate);
  assert.equal(writes.length, 3);
  const saved = writes[2];
  assert.equal(saved.change, 'save');
  assert.ok(saved.creationId);
  assert.deepEqual(saved.input, finalInput);
  assert.deepEqual(saved.finalCharge, { billId: subscription.id, cancellationDate: '2027-01-15', revision: 'recorded' });
  assert.equal(cancellation(), undefined);
  assert.equal(editor(), undefined);
  assert.match(ui.render().text, /Final charge saved as a one-time bill/);

  const ledger = [];
  const projected = recurringBills.buildRecurringWorkspace({
    plans: [ui.data.tracked[0].plan, { ...saved.input, id: saved.creationId }], detected: [], overrides: [], accounts: [],
    ledger, today: '2027-01-10',
  });
  assert.deepEqual(projected.upcoming.map(({ date, amountCents, bill }) => [date, amountCents, bill.cadence]), [['2027-01-20', 1250, 'once']]);
  assert.deepEqual(ledger, []);
});

test('ownership changes block a final charge draft and a signed-out cancellation cannot open it', async () => {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
  } };
  const event = { bill: subscription, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription], events: [event] });
  const recorded = { ...subscription, plan: { ...subscription.plan, cancellation_effective_date: '2027-01-15' } };
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); ui.data.tracked = [recorded]; };
  ui.render().find('BillEvents').onRecordCancellation(subscription);
  ui.render().find('BillCancellationDialog').onRecord('2027-01-15');
  await new Promise(setImmediate);
  const open = ui.render().find('BillCancellationDialog').onReviewFinalCharge;
  assert.equal(typeof open, 'function');
  await open();
  ui.data.tracked = [{ ...recorded, plan: { ...recorded.plan, updated_at: 'revised elsewhere' } }];
  const revisedEditor = ui.render().find('BillEditor');
  assert.equal(revisedEditor.saveBlocked, true);
  revisedEditor.onSave({ ...revisedEditor.initial, anchor_date: '2027-01-20', amount_cents: 1250 });
  assert.equal(writes.length, 1);
  ui.data.tracked = [{ ...recorded, plan: { ...recorded.plan, household_id: 'other-home' } }];
  const editor = ui.render().find('BillEditor');
  assert.equal(editor.saveBlocked, true);
  editor.onSave({ ...editor.initial, anchor_date: '2027-01-20', amount_cents: 1250 });
  assert.equal(writes.length, 1);
  editor.onClose();
  assert.equal(ui.render().find('BillCancellationDialog').onReviewFinalCharge, undefined);

  ui.endSession();
  await open();
  assert.equal(ui.render().find('BillEditor'), undefined);
  assert.equal(writes.length, 1);
});

test('the bill mutation sends a reviewed final charge through the checked writer only', async () => {
  const writes = [];
  const { bills } = billMutation({ invalidateQueries: async () => {},
    saveBillPlan() { assert.fail('A final charge needs the reviewed cancellation writer'); },
    saveReviewedFinalBillCharge(_client, scope, review, input, requestId, signal) {
      assert.equal(signal.aborted, false);
      writes.push({ scope, review, input, requestId });
    },
  });
  const review = { billId: 'original', cancellationDate: '2027-01-15', revision: 'captured revision' };
  const input = { name: 'Final phone charge', cadence: 'once', anchor_date: '2027-01-18', amount_cents: 2345 };
  await assert.rejects(bills.change({ change: 'save', finalCharge: review, input }), /before starting a new bill save/);
  await bills.change({ change: 'save', finalCharge: review, creationId: 'final-bill', input });
  assert.deepEqual(writes, [{ scope: { userId: 'reader', householdId: 'home' }, review, input, requestId: 'final-bill' }]);
});

test('request recovery requires the exact visible final charge in the same Bills workspace', async () => {
  const saved = { ...plan, id: 'request', user_id: 'reader', household_id: 'home', account_id: 'family',
    final_charge_on_or_after: '2026-12-23' };
  const scope = { userId: 'reader', householdId: 'home' };
  const account = { id: 'family', household_id: 'home' };
  let accounts = [account];
  let result = saved;
  let status = 'saved';
  let signal;
  let reads = 0;
  let changeAfterLookup = false;
  let profiles = 0;
  let stalled;
  const { bills } = billMutation({
    fetchProfile: async () => ({ id: changeAfterLookup && ++profiles === 2 ? 'another-reader' : 'reader', household_id: 'home', timezone: 'UTC' }),
    checkReviewedFinalBillChargeRequest: async (_client, actualScope, id, requestSignal) => {
      assert.deepEqual(actualScope, scope);
      assert.equal(id, saved.id);
      signal = requestSignal;
      return stalled?.promise ?? status;
    },
    fetchBillPlan: async (_client, actualScope, id, requestSignal) => {
      reads++;
      assert.equal(requestSignal, signal);
      assert.deepEqual(actualScope, scope);
      assert.equal(id, saved.id);
      return result;
    },
    fetchAccounts: async (_client, requestSignal) => {
      assert.equal(requestSignal, signal);
      return accounts;
    },
  });
  const check = () => bills.checkManualBill(saved.id, 'final-charge');
  assert.equal(await check(), saved);
  for (const unavailable of [null, { ...saved, user_id: 'other' }, { ...saved, household_id: 'other' },
    { ...saved, id: 'another-plan' }, { ...saved, state: 'hidden' }, { ...saved, card_account_id: 'card' },
    { ...saved, final_charge_on_or_after: null }, { ...saved, final_charge_on_or_after: '2027-02-30' }]) {
    result = unavailable;
    await assert.rejects(check(), /Could not verify your Bills workspace/);
  }
  result = saved;
  for (const rows of [[], [{ ...account, household_id: 'other' }], [{ ...account, is_hidden: true }],
    [{ ...account, deleted_at: 'yesterday' }], [{ ...account, merged_into_account_id: 'other' }]]) {
    accounts = rows;
    await assert.rejects(check(), /Could not verify your Bills workspace/);
  }
  const before = reads;
  status = 'missing';
  assert.equal(await check(), null);
  status = 'deleted';
  assert.equal(await check(), 'deleted');
  changeAfterLookup = true;
  await assert.rejects(check(), /Could not verify your Bills workspace/);
  changeAfterLookup = false;
  stalled = Promise.withResolvers();
  await assert.rejects(check(), /Could not check the latest bill schedule/);
  assert.equal(signal.aborted, true);
  stalled.resolve('saved');
  await new Promise(setImmediate);
  assert.equal(reads, before, 'Abandoned or absent requests cannot open a schedule');
});

test('the final charge lookup verifies the exact bill and current reader and aborts on dismissal', async () => {
  const reviewed = { billId: 'original', cancellationDate: '2027-01-15', revision: 'reviewed cancellation' };
  const scope = { userId: 'reader', householdId: 'home' };
  const saved = { ...plan, id: 'saved-final', user_id: 'reader', household_id: 'home',
    final_charge_on_or_after: reviewed.cancellationDate };
  let foundId = saved.id;
  let foundPlan = saved;
  let changedReader = false;
  let profiles = 0;
  let stalled;
  let readSignal;
  const { bills } = billMutation({
    fetchProfile: async () => ({ id: changedReader && ++profiles === 2 ? 'another-reader' : 'reader', household_id: 'home', timezone: 'UTC' }),
    readReviewedFinalBillCharge: async (_client, actualScope, review, signal) => {
      assert.deepEqual(actualScope, scope);
      assert.equal(review, reviewed);
      readSignal = signal;
      return stalled?.promise ?? foundId;
    },
    fetchBillPlan: async (_client, actualScope, id, signal) => {
      assert.deepEqual(actualScope, scope);
      assert.equal(id, saved.id);
      assert.equal(signal, readSignal);
      return foundPlan;
    },
  });
  const check = () => bills.checkFinalCharge(reviewed, new AbortController().signal);
  assert.equal(await check(), saved);
  for (const unavailable of [{ ...saved, user_id: 'another-reader' }, { ...saved, state: 'hidden' },
    { ...saved, final_charge_on_or_after: '2027-01-16' }, null]) {
    foundPlan = unavailable;
    await assert.rejects(check(), /Could not check the final charge/);
  }
  foundId = null;
  assert.equal(await check(), null);
  changedReader = true;
  await assert.rejects(check(), /Could not check the final charge/);
  changedReader = false;

  stalled = Promise.withResolvers();
  const controller = new AbortController();
  const pending = bills.checkFinalCharge(reviewed, controller.signal);
  await new Promise(setImmediate);
  controller.abort();
  await assert.rejects(pending, /Could not check the final charge/);
  assert.equal(readSignal.aborted, true);
  stalled.resolve(null);
});

test('a recorded cancellation can reopen the current final charge review after returning to Bills', async () => {
  const recorded = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
    cancellation_effective_date: '2027-01-15', updated_at: 'current cancellation revision',
  } };
  const ui = workspace({ historyStatus: 'ready', bills: [recorded] });
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };
  ui.render().find('Pressable', 'Subscriptions').onPress();
  ui.render().find('SubscriptionReview').onRecordCancellation(recorded);
  const reopened = ui.render().find('BillCancellationDialog');
  assert.equal(reopened.recordedDate, '2027-01-15');
  await reopened.onReviewFinalCharge();
  const editor = ui.render().find('BillEditor');
  editor.onSave({ ...editor.initial, anchor_date: '2027-01-25', amount_cents: 2900 });
  await new Promise(setImmediate);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].change, 'save');
  assert.deepEqual(writes[0].finalCharge, { billId: recorded.id, cancellationDate: '2027-01-15', revision: 'current cancellation revision' });
});

function recordedCancellationWorkspace(options) {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
    cancellation_effective_date: '2027-01-15', updated_at: 'recorded cancellation',
  } };
  const saved = { ...bill, id: 'existing-final-bill', payments: [], plan: {
    ...plan, id: 'existing-final-bill', name: 'Final bill under a different name', user_id: 'reader', household_id: 'home',
    amount_cents: 5400, anchor_date: '2027-01-25', source_payment_id: null, final_charge_on_or_after: '2027-01-15',
  } };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription, saved], width: 320, fontScale: 2, ...options });
  ui.render().find('Pressable', 'Subscriptions').onPress();
  ui.render().find('SubscriptionReview').onRecordCancellation(subscription);
  return { ui, subscription, saved: saved.plan, cancellation: () => ui.render().find('BillCancellationDialog') };
}

test('a cancellation checks once at a time and opens the exact saved charge after a failed lookup is retried', async () => {
  const { ui, subscription, saved, cancellation } = recordedCancellationWorkspace();
  const pending = Promise.withResolvers();
  const reads = [];
  ui.result.checkFinalCharge = (reviewed) => { reads.push(reviewed); return pending.promise; };
  const opening = cancellation().onReviewFinalCharge();
  assert.equal(cancellation().finalChargeStatus, 'checking');
  await cancellation().onReviewFinalCharge();
  assert.deepEqual(reads, [{ billId: subscription.id, cancellationDate: '2027-01-15', revision: subscription.plan.updated_at }]);
  assert.equal(ui.render().find('BillEditor'), undefined);
  pending.reject(new Error('Timed out while checking'));
  await opening;
  assert.equal(cancellation().finalChargeStatus, 'failed');
  assert.equal(ui.render().find('BillEditor'), undefined);

  ui.result.checkFinalCharge = async () => saved;
  await cancellation().onReviewFinalCharge();
  const opened = ui.render().find('BillEditor');
  assert.equal(opened.title, 'Edit saved final charge');
  assert.equal(opened.creating, false);
  assert.equal(opened.finalChargeOnOrAfter, '2027-01-15');
  assert.equal(opened.initial.name, saved.name);
  assert.equal(opened.initial.amount_cents, saved.amount_cents);
  assert.equal(opened.initial.anchor_date, saved.anchor_date);
  assert.equal(opened.backLabel, 'Back to cancellation');
});

test('Manage and the cancellation editor retain the original cutoff while allowing a valid edit', async () => {
  for (const entry of ['manage', 'cancellation']) {
    const { ui, saved, cancellation } = recordedCancellationWorkspace();
    const writes = [];
    ui.result.change = async (input) => { writes.push(input); };
    if (entry === 'cancellation') {
      ui.result.checkFinalCharge = async () => saved;
      await cancellation().onReviewFinalCharge();
    } else {
      cancellation().onClose();
      ui.render().find('Pressable', 'Manage').onPress();
      ui.render().find('BillScheduleRows').onEdit(ui.data.tracked.find(({ id }) => id === saved.id));
    }
    const editor = ui.render().find('BillEditor');
    assert.equal(editor.title, 'Edit saved final charge', entry);
    assert.equal(editor.finalChargeOnOrAfter, '2027-01-15', entry);
    for (const invalid of [{ cadence: 'monthly' }, { classification: 'subscription' }, { anchor_date: '2027-01-14' }]) {
      editor.onSave({ ...editor.initial, ...invalid });
    }
    assert.deepEqual(writes, [], entry);
    editor.onSave({ ...editor.initial, name: 'Updated final charge', anchor_date: '2027-01-15' });
    await new Promise(setImmediate);
    assert.equal(writes.length, 1, entry);
    assert.equal(writes[0].id, saved.id, entry);
    assert.equal(writes[0].input.name, 'Updated final charge', entry);
    assert.equal(writes[0].input.cadence, 'once', entry);
  }
});

test('a late final charge lookup cannot open a bill after dismissal, a reader switch, or a cancellation edit', async () => {
  for (const departure of ['dismiss', 'switch', 'edit']) {
    const { ui, subscription, saved, cancellation } = recordedCancellationWorkspace();
    const pending = Promise.withResolvers();
    let signal;
    ui.result.checkFinalCharge = (_review, requestSignal) => { signal = requestSignal; return pending.promise; };
    const opening = cancellation().onReviewFinalCharge();
    assert.equal(cancellation().finalChargeStatus, 'checking');
    if (departure === 'dismiss') cancellation().onClose();
    if (departure === 'switch') ui.result.reviewScope = 'another.home';
    if (departure === 'edit') ui.data.tracked = [{ ...subscription, plan: { ...subscription.plan, updated_at: 'new revision' } }];
    ui.render();
    if (departure !== 'edit') assert.equal(signal.aborted, true);
    pending.resolve(saved);
    await opening;
    assert.equal(ui.render().find('BillEditor'), undefined);
    if (departure === 'edit') assert.equal(cancellation().finalChargeStatus, undefined);
  }
});

test('a rejected cancellation review offers a fresh Bills read instead of retrying the obsolete review', async () => {
  for (const code of ['40001', '42501']) {
    const { ui, cancellation } = recordedCancellationWorkspace();
    let checks = 0;
    ui.result.checkFinalCharge = async () => {
      checks++;
      throw Object.assign(new Error('Could not check the final charge.'), { code });
    };
    await cancellation().onReviewFinalCharge();
    assert.equal(cancellation().finalChargeStatus, 'unavailable');
    assert.equal(cancellation().onReviewFinalCharge, undefined);
    assert.equal(ui.render().find('BillEditor'), undefined);
    assert.equal(ui.retries, 0);
    cancellation().onRefreshBills();
    assert.equal(cancellation(), undefined);
    assert.equal(ui.retries, 1);
    assert.equal(checks, 1);
  }
});

test('a final charge found on another device waits for confirmation in tracking before opening its editor', async () => {
  const { ui, subscription, saved, cancellation } = recordedCancellationWorkspace();
  ui.data.bills = [subscription];
  ui.data.tracked = [subscription];
  ui.result.checkFinalCharge = async () => saved;
  ui.result.refetchTracking = () => { ui.result.isRefreshing = true; };
  await cancellation().onReviewFinalCharge();
  assert.equal(ui.render().find('BillEditor'), undefined);
  assert.match(ui.render().text, /Checking the saved final charge in Bills/);

  ui.result.isRefreshing = false;
  const waiting = ui.render();
  assert.match(waiting.find('ErrorNotice').message, /Refresh to open the current schedule/);
  waiting.find('ErrorNotice').onRetry();
  assert.equal(ui.retries, 1);

  ui.data.bills.push({ id: saved.id, plan: saved });
  const editor = ui.render().find('BillEditor');
  assert.equal(editor.title, 'Edit saved final charge');
  assert.equal(editor.initial.name, saved.name);
  assert.equal(editor.stale, false);
});

test('a definitive duplicate returns to the cancellation and lets the reader open the saved bill', async () => {
  const storage = billDevice();
  const { ui, saved, cancellation } = recordedCancellationWorkspace({ storage });
  let writes = 0;
  ui.result.change = () => {
    writes++;
    assert.equal(storage.values.size, 1);
    throw Object.assign(new Error('Already saved on another device'), { code: 'final-charge-conflict' });
  };
  await cancellation().onReviewFinalCharge();
  const draft = ui.render().find('BillEditor');
  draft.onSave({ ...draft.initial, anchor_date: '2027-01-25', amount_cents: 700 });
  await new Promise(setImmediate);
  assert.equal(storage.values.size, 0);
  assert.equal(cancellation().finalChargeDuplicate, true);
  assert.equal(ui.render().find('BillEditor'), undefined);
  ui.result.checkFinalCharge = async () => saved;
  await cancellation().onReviewFinalCharge();
  const existing = ui.render().find('BillEditor');
  assert.equal(existing.initial.amount_cents, saved.amount_cents);
  assert.equal(existing.creationCheck, undefined);
  assert.equal(writes, 1);
});

test('a general duplicate bill error keeps the reviewed charge draft and retires only its failed write', async () => {
  const storage = billDevice();
  const { ui, cancellation } = recordedCancellationWorkspace({ storage });
  const attempts = [];
  ui.result.change = ({ creationId, input }) => {
    attempts.push(creationId);
    if (input.amount_cents === 700) throw Object.assign(new Error('Matching manual bill'), { code: '23505' });
  };
  await cancellation().onReviewFinalCharge();
  const preview = ui.render();
  const draft = preview.find('BillEditor');
  const input = { ...draft.initial, anchor_date: '2027-01-25', amount_cents: 700 };
  draft.onSave(input);
  await new Promise(setImmediate);
  const blocked = ui.render();
  assert.equal(blocked.key('BillEditor'), preview.key('BillEditor'));
  assert.match(blocked.find('BillEditor').error, /Check Manage or update this draft/);
  assert.equal(blocked.find('BillEditor').creationCheck, undefined);
  assert.equal(cancellation().finalChargeDuplicate, undefined);
  assert.equal(storage.values.size, 0);

  blocked.find('BillEditor').onSave({ ...input, amount_cents: 800 });
  await new Promise(setImmediate);
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1], attempts[0]);
});

test('the charge transport distinguishes the linked conflict and preserves a stale read code without exposing its details', async () => {
  const source = new URL('../packages/core/src/db/recurring.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const api = {};
  new Function('require', 'exports', outputText)(() => ({}), api);
  const scope = { householdId: 'home', userId: 'reader' };
  const review = { billId: 'phone', cancellationDate: '2027-01-15', revision: 'revision' };
  const client = (code, message) => ({ rpc: () => Promise.resolve({ error: { code, message } }) });
  const input = { ...plan, anchor_date: '2027-01-25' };

  await assert.rejects(api.saveReviewedFinalBillCharge(client('23505', 'A final charge already exists for this cancellation. Find it in Manage.'),
    scope, review, input, 'request'), { code: 'final-charge-conflict' });
  await assert.rejects(api.saveReviewedFinalBillCharge(client('23505', 'duplicate key value violates unique constraint'),
    scope, review, input, 'request'), { code: '23505' });
  const check = (reply) => api.checkReviewedFinalBillChargeRequest({
    rpc: (name, args) => {
      assert.equal(name, 'check_reviewed_final_bill_charge_request');
      assert.deepEqual(args, { p_household_id: 'home', p_request_id: 'request' });
      return Promise.resolve(reply);
    },
  }, scope, 'request');
  for (const status of ['saved', 'missing', 'deleted']) assert.equal(await check({ data: status }), status);
  for (const reply of [{}, { data: null }, { data: 'unknown' }, { data: ['saved'] },
    { data: 'missing', error: { code: '42501', message: 'Private response detail' } }]) {
    await assert.rejects(check(reply), { message: 'Could not verify the final charge. Check your Bills workspace.' });
  }
  await assert.rejects(api.checkReviewedFinalBillChargeRequest({}, scope, 'request', AbortSignal.abort()),
    /Could not verify the final charge/);
  await assert.rejects(api.readReviewedFinalBillCharge(client('40001', 'Sensitive server detail'), scope, review),
    { code: '40001', message: 'Could not check the final charge. Refresh Bills and try again.' });
});

test('an unconfirmed final charge save still checks the original request before recovery', async () => {
  const storage = billDevice();
  const { ui, saved, cancellation } = recordedCancellationWorkspace({ storage });
  const attempts = [];
  ui.result.change = async ({ creationId }) => {
    attempts.push(creationId);
    throw new Error('Connection closed before the result arrived');
  };
  ui.result.checkManualBill = async (requestId, kind) => {
    assert.equal(kind, 'final-charge');
    assert.equal(requestId, attempts[0]);
    return { ...saved, id: requestId };
  };
  await cancellation().onReviewFinalCharge();
  const draft = ui.render().find('BillEditor');
  draft.onSave({ ...draft.initial, anchor_date: '2027-01-25', amount_cents: 700 });
  await new Promise(setImmediate);
  assert.equal(storage.values.size, 1);
  const recovering = ui.render().find('BillEditor');
  assert.equal(recovering.creationCheck.status, 'unconfirmed');
  recovering.onCheckCreation();
  await new Promise(setImmediate);
  const checked = ui.render().find('BillEditor').creationCheck;
  assert.equal(checked.status, 'found');
  assert.equal(checked.plan.id, attempts[0]);
  assert.equal(attempts.length, 1);
});

test('a reloaded pending final charge can check its saved schedule without reusing its ID for a manual bill', async () => {
  const storage = billDevice();
  const store = billCreationStore.createBillCreationStore(storage);
  const id = 'b1111111-0000-4000-8000-000000000201';
  await store.reserve('reader.home', id, 'final-charge', new AbortController().signal);
  assert.deepEqual(Object.keys(JSON.parse([...storage.values.values()][0])).sort(), ['expiresAt', 'id', 'kind']);

  const ui = workspace({ historyStatus: 'ready', storage });
  const reads = [];
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };
  ui.result.checkManualBill = async (requestId) => { reads.push(requestId); return null; };
  ui.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  const editor = () => ui.render().find('BillEditor');
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  const draft = { ...editor().initial, name: 'Separate manually recorded bill', amount_cents: 2345 };
  editor().onSave(draft);
  assert.deepEqual(writes, []);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.deepEqual(reads, [id]);
  assert.match(editor().error, /Open the original subscription to review its cancellation/);
  assert.equal(editor().creationCheck, undefined);
  editor().onSave(draft);
  await new Promise(setImmediate);
  assert.equal(writes.length, 1);
  assert.notEqual(writes[0].creationId, id);
  assert.equal(writes[0].finalCharge, undefined);
});

test('an inaccessible saved final charge keeps its request after a reload until the reader can verify it', async () => {
  const storage = billDevice();
  const id = 'b1111111-0000-4000-8000-000000000208';
  const store = billCreationStore.createBillCreationStore(storage);
  await store.reserve('reader.home', id, 'final-charge', new AbortController().signal);
  const ui = workspace({ historyStatus: 'ready', storage });
  const editor = () => ui.render().find('BillEditor');
  let queries = 0;
  const writes = [];
  ui.result.change = async (input) => { writes.push(input); };
  ui.result.checkManualBill = async (requestId, kind) => {
    assert.equal(requestId, id);
    assert.equal(kind, 'final-charge');
    if (++queries === 1) throw new Error('Private response detail');
    return { ...plan, id, account_id: 'family' };
  };
  ui.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.deepEqual(editor().creationCheck, { status: 'unconfirmed', error: 'final-charge' });
  assert.doesNotMatch(editor().error ?? '', /Private response detail|No final charge/);
  editor().onSave({ ...editor().initial, name: 'Another bill', amount_cents: 999 });
  assert.deepEqual(writes, []);
  assert.equal(storage.values.size, 1);
  ui.data.accounts = [{ id: 'family' }];
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'found');
  assert.equal(editor().creationCheck.plan.id, id);
  ui.data.accounts = [];
  assert.deepEqual(editor().creationCheck, { status: 'unconfirmed', error: 'final-charge' });
  assert.equal(editor().onReviewCreated, undefined);
  editor().onClose();
  await new Promise(setImmediate);
  assert.equal(storage.values.size, 1);
  assert.deepEqual(writes, []);
});

test('a stale found charge must be checked again after refresh, access loss or a paused login', async () => {
  const storage = billDevice();
  const id = 'b1111111-0000-4000-8000-000000000209';
  await billCreationStore.createBillCreationStore(storage).reserve('reader.home', id, 'final-charge', new AbortController().signal);
  const ui = workspace({ historyStatus: 'ready', storage });
  const editor = () => ui.render().find('BillEditor');
  const saved = { ...plan, id, user_id: 'reader', household_id: 'home', account_id: 'visible', updated_at: 'original revision',
    anchor_date: '2027-01-25', final_charge_on_or_after: '2027-01-15' };
  ui.data.accounts = [{ id: 'visible' }];
  ui.result.trackingUpdatedAt = 1;
  const nextRead = Promise.withResolvers();
  let reads = 0;
  ui.result.checkManualBill = async (requestId, kind) => {
    assert.equal(requestId, id);
    assert.equal(kind, 'final-charge');
    if (++reads === 1) return nextRead.promise;
    if (reads === 4) throw new Error('The bill has moved to a private account');
    if (reads > 5) return { ...saved, name: 'Current bill', updated_at: 'new revision' };
    return saved;
  };
  ui.render().find('Pressable', 'Add bill').onPress();
  await new Promise(setImmediate);
  editor().onCheckCreation();
  assert.equal(editor().creationCheck.status, 'checking');
  ui.endSession();
  nextRead.resolve(saved);
  await new Promise(setImmediate);
  ui.resumeSession();
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  editor().onCheckCreation();
  await new Promise(setImmediate);
  const oldOpen = editor().onReviewCreated;
  assert.equal(editor().creationCheck.status, 'found');

  // The old account is still visible, but an updated list no longer includes the bill.
  ui.result.trackingUpdatedAt = 2;
  assert.deepEqual(editor().creationCheck, { status: 'unconfirmed', error: 'final-charge' });
  oldOpen();
  await new Promise(setImmediate);
  assert.equal(reads, 2);
  assert.equal(storage.values.size, 1);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'found');
  editor().onReviewCreated();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'unconfirmed');
  assert.equal(storage.values.size, 1);

  editor().onCheckCreation();
  await new Promise(setImmediate);
  editor().onReviewCreated();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.plan.name, 'Current bill');
  assert.equal(editor().creating, true);
  assert.equal(storage.values.size, 1);
  editor().onReviewCreated();
  await new Promise(setImmediate);
  assert.equal(editor().creating, false);
  assert.equal(editor().initial.name, 'Current bill');
  assert.equal(editor().title, 'Edit saved final charge');
  assert.equal(editor().finalChargeOnOrAfter, '2027-01-15');
  assert.equal(storage.values.size, 0);
});

test('a deleted final charge retires the request before returning to the cancellation', async () => {
  const storage = billDevice();
  const { ui, cancellation } = recordedCancellationWorkspace({ storage });
  const writes = [];
  ui.result.change = async ({ creationId }) => { writes.push(creationId); throw new Error('Reply lost'); };
  ui.result.checkManualBill = async (id, kind) => {
    assert.equal(id, writes[0]);
    assert.equal(kind, 'final-charge');
    return 'deleted';
  };
  await cancellation().onReviewFinalCharge();
  const editor = () => ui.render().find('BillEditor');
  const input = { ...editor().initial, anchor_date: '2027-01-25', amount_cents: 700 };
  editor().onSave(input);
  await new Promise(setImmediate);
  editor().onCheckCreation();
  await new Promise(setImmediate);
  assert.equal(editor().creationCheck.status, 'deleted');
  editor().onSave(input);
  assert.equal(writes.length, 1);
  editor().onClose();
  await new Promise(setImmediate);
  assert.equal(storage.values.size, 0);
  await cancellation().onReviewFinalCharge();
  editor().onSave(input);
  await new Promise(setImmediate);
  assert.equal(writes.length, 2);
  assert.notEqual(writes[0], writes[1]);
});

test('the final charge handoff preserves another bill draft with an unconfirmed save', async () => {
  const subscription = { ...bill, cadence: 'monthly', payments: [], plan: {
    ...plan, classification: 'subscription', user_id: 'reader', household_id: 'home', cadence: 'monthly',
  } };
  const event = { bill: subscription, date: plan.anchor_date, nominalDate: plan.anchor_date, status: 'expected', amountCents: 3200 };
  const ui = workspace({ historyStatus: 'ready', bills: [subscription], events: [event] });
  ui.result.change = async (input) => {
    if (input.change === 'save') throw new Error('Could not confirm bill save');
    ui.data.tracked = [{ ...subscription, plan: { ...subscription.plan, ...input.patch } }];
  };
  ui.render().find('Pressable', 'Add bill').onPress();
  const draft = { ...ui.render().find('BillEditor').initial, name: 'Heating', amount_cents: 1800 };
  ui.render().find('BillEditor').onSave(draft);
  await new Promise(setImmediate);
  ui.render().find('BillEditor').onClose();

  ui.render().find('BillEvents').onRecordCancellation(subscription);
  ui.render().find('BillCancellationDialog').onRecord('2027-01-15');
  await new Promise(setImmediate);
  const savedCancellation = ui.render().find('BillCancellationDialog');
  assert.equal(savedCancellation.recordedDate, '2027-01-15');
  assert.equal(savedCancellation.onReviewFinalCharge, undefined);
  assert.match(savedCancellation.error, /Check the previous bill save/);
  savedCancellation.onClose();
  ui.render().find('Pressable', 'Add bill').onPress();
  const original = ui.render().find('BillEditor');
  assert.deepEqual(original.initial, draft);
  assert.equal(original.creationCheck.status, 'unconfirmed');
});
