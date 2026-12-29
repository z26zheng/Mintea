import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { accountLabelKey } from '../apps/mintea/lib/accountDisambiguation.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const fixture = {
  id: 'test-goal', name: 'Goal sample', funding: { id: 'account' },
};
const rule = { id: 'test-schedule', status: 'active', provider: 'simulator', revision: 2, sourceName: 'Checking', destinationName: 'Savings',
  cadence: 'weekly', amountCents: 5_000, reserveCents: 50_000, capCents: 150_000, committedCents: 5_000,
  nextOn: '2027-01-07', endOn: '2027-05-10', timezone: 'America/Los_Angeles',
};
const setup = { provider: 'simulator', today: '2027-01-01', destination: 'Savings', sources: [{ id: 'one', name: 'VeryLongCheckingAccountName' }] };
const previewTerms = { id: 'review-id', startOn: '2027-01-02', sourceName: setup.sources[0].name };
const passthrough = Object.fromEntries(['Button','ErrorNotice','IconBadge','DecorativeIcon'].map((type) => [type, type]));
const empty = () => {};

function harness(file, width, fontScale, options = {}) {
  const states = [];
  const refs = [];
  const memo = [];
  let layout;
  let commit;
  let stateIndex = 0;
  let refIndex = 0;
  let memoIndex = 0;
  const initialAuth = { userId: 'viewer', householdId: 'household', sessionScope: {} };
  const auth = options.auth ?? (() => initialAuth);
  let data = options.data ?? { rule, history: [] };
  const same = (a, b) => a?.length === b.length && b.every((value, index) => Object.is(a[index], value));
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect: empty,
      useLayoutEffect(effect, deps) {
        if (!same(layout?.deps, deps)) commit = () => { layout?.cleanup?.(); layout = { deps, cleanup: effect() }; };
      },
      useMemo(create, deps) {
        const i = memoIndex++;
        if (!same(memo[i]?.deps, deps)) memo[i] = { deps, value: create() };
        return memo[i].value;
      },
      useSyncExternalStore: () => options.online?.() ?? true,
      useRef(initial) { return refs[refIndex++] ?? (refs[refIndex - 1] = { current: initial }); },
      useState(initial) {
        const slot = stateIndex++;
        if (!(slot in states)) states[slot] = initial;
        return [states[slot], (value) => { states[slot] = value; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width, fontScale }) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => options.online?.() ?? true },
      useQueryClient: () => ({ invalidateQueries: options.invalidate ?? (async () => {}),
        cancelQueries: options.cancel ?? (async () => {}), getQueryData: () => data,
        setQueryData: (_key, update) => { data = update(data); } }),
      useInfiniteQuery: () => options.history?.() ?? ({}),
      useQuery: ({ queryKey, ...config }) => {
        if (queryKey[0] === 'profile') return { isSuccess: true, data: { id: auth().userId, household_id: auth().householdId } };
        options.observeSnapshot?.(config);
        const status = options.snapshotStatus?.() ?? 'success';
        return { isSuccess: status === 'success', isError: status === 'error', data,
          refetch: options.refetch ?? (async () => ({ isSuccess: true, data })) };
      },
    },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), isSavingsSyncUnavailable: () => false,
      formatMoney: String, formatFullDate: String, formatBudgetAmount: (cents) => (cents / 100).toFixed(2),
      AUTOMATED_SAVINGS_HISTORY_PAGE: 20, reportingTimestampFormatter: () => String,
      isCashFlowDate: (date) => /^\d{4}-\d{2}-\d{2}$/.test(date),
      activateAutomatedSavings: options.activate, previewAutomatedSavings: options.preview,
      changeAutomatedSavings: options.change, readAutomatedSavings: options.read ?? (async () => data),
    },
    '../../lib/auth': { useAuth: () => {
      const { userId, sessionScope } = auth();
      return { client: {}, mfaStatus: 'ready', session: { user: { id: userId } }, sessionScope,
        isCurrentSession: () => auth().sessionScope === sessionScope };
    } },
    '../../lib/householdCalendar': { useHouseholdCalendar: () => null, useRequireHouseholdCalendar: () => empty },
    '../../lib/requestDeadline': { withQueryDeadline, withRequestDeadline: (run, message, timeout, controller) =>
      withRequestDeadline(run, message, options.timeout ?? timeout, controller) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/accountDisambiguation': { accountLabelKey },
    '../../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../DateInput': { DateInput: 'DateInput' },
    '../ui': passthrough,
    './SavingsGoalAction': { SavingsGoalAction: 'SavingsGoalAction' },
    './fields': { MoneyField: 'MoneyField', readPlanMoney: (value) => Math.round(Number(value) * 100) },
    './AutomatedSavingsSchedule': { TRANSFER_HEADING: '', TRANSFER_DETAIL: '', SAVINGS_TRANSFER_PROGRAM: { simulator: 'Local simulation' },
      FREQUENCY: { weekly: 'Weekly' }, SavingsScheduleEditor: 'SavingsScheduleEditor', SavingsScheduleReview: 'SavingsScheduleReview',
      newSavingsSchedule: () => ({}), getSavingsSchedule: (_draft, current) => ({ input: {}, source: current.sources[0] }),
      ...options.schedule,
    },
  };
  const source = readFileSync(new URL(`../apps/mintea/components/planning/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', 'performance', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, { now: options.now ?? (() => 0) });
  const render = (component, props) => {
    stateIndex = 0;
    refIndex = 0;
    memoIndex = 0;
    commit = undefined;
    const elements = [];
    function visit(element, parent = null) {
      if (Array.isArray(element)) return element.forEach((child) => visit(child, parent));
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props), parent);
      elements.push({ ...element, parent });
      visit(element.props.children, element);
    }
    visit(exports[component](props));
    commit?.();
    return (type, label) => elements.find((element) => element.type === type &&
      (label instanceof RegExp ? label.test([element.props.children].flat().join('')) :
        label === undefined || element.props.label === label || element.props.accessibilityLabel === label || element.props.children === label));
  };
  render.exports = exports;
  return render;
}

test('automated savings confirmation moves focus to the confirmation and restores the prior action on back', () => {
  const screen = harness('AutomatedSavings', 320, 2);
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  render()('SavingsGoalAction', 'Manage transfers').props.onPress();
  render()('Button', 'Pause…').props.onPress();
  const review = render();
  assert.equal(review('BudgetDialog').props.title, 'Pause transfers');
  assert.equal(review('BudgetDialog').props.focusKey, 'pause');
  review('Button', 'Back to schedule').props.onPress();
  const manage = render();
  assert.equal(manage('BudgetDialog').props.title, 'Manage test transfers');
  assert.equal(manage('BudgetDialog').props.focusTarget, manage('Button', 'Pause…').props.ref);
  assert.ok(manage('BudgetDialog').props.focusTarget);
  manage('Button', 'Revoke…').props.onPress();
  const revoke = render();
  assert.equal(revoke('BudgetDialog').props.title, 'Revoke schedule');
  revoke('BudgetDialog').props.close();
  assert.equal(render()('BudgetDialog').props.focusTarget, render()('Button', 'Revoke…').props.ref);
});

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
function manageTransfers(render, action, label) {
  if (!render()('BudgetDialog')) render()('SavingsGoalAction', 'Manage transfers').props.onPress();
  render()('Button', action).props.onPress();
  return render()('Button', label).props.onPress;
}

test('a dismissed pause confirmation cannot send a schedule change', async () => {
  let writes = 0;
  const screen = harness('AutomatedSavings', 390, 1, { change: async () => { writes++; } });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  const confirm = manageTransfers(render, 'Pause…', 'Pause transfers');
  render()('Button', 'Back to schedule').props.onPress();
  assert.equal(render()('BudgetDialog').props.title, 'Manage test transfers');
  confirm();
  await nextTurn();
  assert.equal(writes, 0);
});

test('a stalled pause unlocks the dialog, retires its late result, and blocks writes until a new status read', async () => {
  const latePause = Promise.withResolvers();
  const writeAborted = Promise.withResolvers();
  const lateStatus = Promise.withResolvers();
  const readCancelled = Promise.withResolvers();
  const data = { rule, history: [] };
  const requests = [];
  let checks = 0;
  const screen = harness('AutomatedSavings', 390, 1, {
    data, timeout: 15,
    change: async (_client, _scope, submitted, action, signal) => {
      requests.push([submitted.revision, action]);
      signal.addEventListener('abort', writeAborted.resolve, { once: true });
      return latePause.promise;
    },
    refetch: async () => {
      checks++;
      if (checks === 1) return lateStatus.promise;
      return { isSuccess: true, data };
    },
    cancel: async (options) => readCancelled.resolve(options),
    invalidate: () => new Promise(() => {}),
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  const confirm = manageTransfers(render, 'Pause…', 'Pause transfers');
  confirm();
  assert.equal(render()('BudgetDialog').props.busy, true);
  await writeAborted.promise;
  await nextTurn();
  let recovery = render();
  assert.equal(recovery('BudgetDialog').props.busy, false);
  assert.equal(recovery('Button', 'Pause transfers'), undefined);
  assert.match(recovery('ErrorNotice').props.message, /Couldn’t confirm/);
  confirm();
  assert.deepEqual(requests, [[2, 'pause']]);

  latePause.resolve({ ...rule, status: 'paused', revision: 3 });
  await nextTurn();
  recovery = render();
  assert.equal(recovery('Text', 'Future transfers paused.'), undefined);
  recovery('BudgetDialog').props.close();
  assert.equal(render()('BudgetDialog'), undefined);
  render()('Button', 'Check current schedule').props.onPress();
  assert.deepEqual(await readCancelled.promise, { queryKey: ['automated-savings', 'viewer', 'household', fixture.id, 2], exact: true });
  await nextTurn();
  assert.match(render()('ErrorNotice').props.message, /Couldn’t check the current schedule/);
  lateStatus.resolve({ isSuccess: true, data: { ...data, rule: { ...rule, status: 'paused', revision: 3 } } });
  await nextTurn();
  assert.ok(render()('Button', 'Check current schedule'));
  confirm();
  assert.deepEqual(requests, [[2, 'pause']]);

  data.rule = { ...rule, status: 'paused', revision: 3 };
  render()('Button', 'Check current schedule').props.onPress();
  await nextTurn();
  assert.equal(render()('Button', 'Check current schedule'), undefined);
  assert.ok(render()('Text', 'Future transfers paused.'));
  render()('SavingsGoalAction', 'Manage transfers').props.onPress();
  assert.ok(render()('Button', 'Resume…'));
  assert.equal(render()('Button', 'Pause…'), undefined);
});

test('a different current rule retires the revoke review before any write and needs explicit re-review', async () => {
  const data = { rule, history: [] };
  const newer = { ...rule, id: 'replacement' };
  const writes = [];
  const screen = harness('AutomatedSavings', 390, 1, {
    data, read: async () => ({ ...data, rule: newer }),
    change: async (_client, _scope, submitted) => {
      writes.push(submitted.id);
      return { ...submitted, revision: submitted.revision + 1, status: 'revoked' };
    },
    invalidate: () => new Promise(() => {}),
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  manageTransfers(render, 'Revoke…', 'Revoke schedule')();
  await nextTurn();
  assert.deepEqual(writes, []);
  assert.equal(render()('BudgetDialog').props.busy, false);
  data.rule = newer;
  render()('Button', 'Check current schedule').props.onPress();
  await nextTurn();
  assert.deepEqual(writes, []);
  assert.ok(render()('Text', 'Current test schedule: Active.'));
  manageTransfers(render, 'Revoke…', 'Revoke schedule')();
  await nextTurn();
  assert.deepEqual(writes, ['replacement']);
  assert.equal(render()('BudgetDialog'), undefined);
  assert.ok(render()('Text', 'Future transfers revoked.'));
  assert.equal(render()('SavingsGoalAction', 'Manage transfers'), undefined);
});

test('a changed login aborts an in-flight schedule check and a late preflight cannot send the old write', async () => {
  let owner = { userId: 'viewer', householdId: 'household', sessionScope: {} };
  const started = Promise.withResolvers();
  const latePreflight = Promise.withResolvers();
  const requests = [];
  const screen = harness('AutomatedSavings', 390, 1, {
    auth: () => owner,
    read: async (_client, _scope, _cursor, signal) => { started.resolve(signal); return latePreflight.promise; },
    change: async () => { requests.push('write'); },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  const confirm = manageTransfers(render, 'Revoke…', 'Revoke schedule');
  confirm();
  const signal = await started.promise;
  owner = { ...owner, sessionScope: {} };
  render();
  assert.equal(signal.aborted, true);
  assert.equal(render()('BudgetDialog'), undefined);
  assert.equal(render()('Button', 'Check current schedule'), undefined);
  latePreflight.resolve({ rule, history: [] });
  confirm();
  await nextTurn();
  assert.deepEqual(requests, []);
  assert.equal(render()('Text', 'Future transfers revoked.'), undefined);
  assert.equal(render()('ErrorNotice'), undefined);
});

test('a delayed pause acknowledgement cannot replace a newer revision already visible to the client', async () => {
  const data = { rule, history: [] };
  const acknowledgment = Promise.withResolvers();
  const started = Promise.withResolvers();
  const screen = harness('AutomatedSavings', 390, 1, {
    data, change: async () => { started.resolve(); return acknowledgment.promise; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  manageTransfers(render, 'Pause…', 'Pause transfers')();
  await started.promise;
  data.rule = { ...rule, status: 'active', revision: 4 };
  acknowledgment.resolve({ ...rule, status: 'paused', revision: 3 });
  await nextTurn();
  assert.equal(render()('Text', 'Future transfers paused.'), undefined);
  assert.ok(render()('Button', 'Check current schedule'));
  render()('Button', 'Check current schedule').props.onPress();
  await nextTurn();
  assert.ok(render()('Text', 'Current test schedule: Active.'));
  assert.equal(render()('Button', 'Check current schedule'), undefined);
});

test('revoked history explains eligibility and only offers a new review when setup is available', () => {
  const data = { setup: null, rule: null, history: [] };
  let refreshes = 0;
  const screen = harness('AutomatedSavings', 390, 1, { data, refetch: () => { refreshes++; } });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  assert.equal(render()('Text'), undefined);
  data.rule = { ...rule, status: 'revoked' };
  assert.ok(render()('Text', 'Test savings transfers'));
  assert.ok(render()('SavingsGoalAction', 'Transfer activity'));
  assert.ok(render()('Text', 'A new schedule needs verified accounts, active test enrollment, and an available transfer service.'));
  assert.equal(render()('SavingsGoalAction', 'Set up new schedule'), undefined);
  render()('SavingsGoalAction', 'Check transfer eligibility').props.onPress();
  assert.equal(refreshes, 1);
  data.setup = setup;
  assert.equal(render()('SavingsGoalAction', 'Check transfer eligibility'), undefined);
  render()('SavingsGoalAction', 'Set up new schedule').props.onPress();
  assert.equal(render()('BudgetDialog').props.title, 'Schedule test transfers');
});

test('an older unresolved transfer stays visible on the goal and above the first activity page', () => {
  const history = Array.from({ length: 21 }, (_, index) => ({
    id: `skip-${index}`, date: '2026-02-01', amountCents: 5000, status: 'skipped', provider: 'simulator', reason: 'another-transfer',
  }));
  const data = { rule: { ...rule, sourceName: 'Replacement checking' }, history,
    unresolvedTransfer: { date: '2026-01-02', amountCents: 830, status: 'unknown', requiresReview: true, sourceName: 'Original checking' } };
  const activityPages = { isSuccess: true, isError: false, data: { pages: [{ ...data }] }, hasNextPage: true };
  const screen = harness('AutomatedSavings', 390, 1, { data, history: () => activityPages });
  const render = (active = true) => screen('AutomatedSavings', { goal: fixture, revision: 2, active, visible: true, disabled: false });
  const notice = render()('Text', 'Provider review needed');
  assert.deepEqual(notice.parent.props.children[1].props.children, ['2026-01-02', ' · ', '830']);
  assert.match(notice.parent.props.children[2].props.children, /Contact support with the date and amount/);
  assert.match(notice.parent.props.children[2].props.children, /from “Original checking” until the issue is resolved/);
  assert.equal(render(false)('Text', 'Provider review needed'), undefined);
  render()('SavingsGoalAction', 'Transfer activity').props.onPress();
  const activity = render();
  assert.equal(activity('BudgetDialog').props.title, 'Test transfer activity');
  assert.deepEqual(activity('Text', 'Provider review needed').parent.props.children[1].props.children, ['2026-01-02', ' · ', '830']);
  assert.match(activity('Text', 'Provider review needed').parent.props.children[2].props.children, /from “Original checking”/);
  assert.ok(activity('Text', 'Scheduled transfers'));
  assert.ok(activity('Button', 'Load older transfers'));

  activityPages.data.pages.push({ history: [] });
  activityPages.isSuccess = false;
  activityPages.isError = true;
  data.unresolvedTransfer = { date: '2026-01-02', amountCents: 830, status: 'pending', requiresReview: false, sourceName: null };
  const interruptedActivity = render();
  assert.equal(interruptedActivity('ErrorNotice').props.message, 'Couldn’t load transfer activity.');
  assert.equal(interruptedActivity('Text', 'Provider review needed'), undefined);
  assert.match(interruptedActivity('Text', 'Processing').parent.props.children[2].props.children, /from the original checking account while the provider confirms/);
  assert.ok(interruptedActivity('Text', 'Details for the original checking account are unavailable.'));
  data.unresolvedTransfer = null;
  assert.equal(render()('Text', 'Processing'), undefined);
});

test('a visible owner goal checks for transfer changes while its dialogs are closed', () => {
  const data = { rule: null, history: [], unresolvedTransfer: null };
  let online = true;
  let snapshotStatus = 'success';
  let snapshot;
  const screen = harness('AutomatedSavings', 390, 1, {
    data, online: () => online, snapshotStatus: () => snapshotStatus, observeSnapshot: (config) => { snapshot = config; },
  });
  const render = (overrides) => screen('AutomatedSavings', {
    goal: fixture, revision: 2, active: true, visible: true, disabled: false, ...overrides,
  });
  const interval = (status = snapshotStatus) => snapshot.refetchInterval({ state: { status, data } });

  render();
  assert.equal(interval(), false);
  assert.equal(snapshot.refetchIntervalInBackground, false);
  data.rule = { ...rule, ready: false };
  const nextAttempt = /Next scheduled attempt 2027-01-07/;
  assert.equal(render()('Text', nextAttempt), undefined);
  assert.equal(interval(), 30_000);
  assert.equal(interval('error'), 30_000);
  data.rule = { ...rule, ready: true };
  assert.ok(render()('Text', nextAttempt));
  assert.equal(interval('pending'), false);
  assert.equal(interval(), 30_000);
  assert.equal(interval('error'), 30_000);

  const transfer = { date: '2027-01-07', amountCents: 5_000, sourceName: 'Checking' };
  data.unresolvedTransfer = { ...transfer, status: 'pending', requiresReview: false };
  assert.ok(render()('Text', 'Processing'));
  data.unresolvedTransfer = { ...transfer, status: 'unknown', requiresReview: true };
  const review = render();
  assert.ok(review('Text', 'Provider review needed'));
  assert.equal(review('BudgetDialog'), undefined);
  data.rule = { ...rule, status: 'revoked' };
  render();
  assert.equal(interval(), 30_000);

  snapshotStatus = 'error';
  const interrupted = render();
  assert.equal(interrupted('ErrorNotice').props.message, 'Couldn’t check test savings transfers.');
  assert.equal(interrupted('Text', 'Provider review needed'), undefined);
  assert.equal(interval(), 30_000);
  snapshotStatus = 'success';
  assert.ok(render()('Text', 'Provider review needed'));

  for (const overrides of [{ active: false }, { visible: false }]) {
    assert.equal(render(overrides)('Text', 'Provider review needed'), undefined);
    assert.equal(snapshot.enabled, false);
    assert.equal(interval(), false);
  }
  online = false;
  assert.equal(render()('Text', 'Provider review needed'), undefined);
  assert.equal(interval(), false);
  online = true;
  assert.ok(render()('Text', 'Provider review needed'));
  assert.equal(interval(), 30_000);

  data.unresolvedTransfer = null;
  assert.equal(render()('Text', 'Provider review needed'), undefined);
  assert.equal(interval(), false);
});

test('a failed schedule refresh hides cached status and keeps history and a verified stop available', async () => {
  const data = { rule, history: [] };
  let status = 'success';
  const requests = [];
  const screen = harness('AutomatedSavings', 390, 1, {
    data, snapshotStatus: () => status,
    refetch: async () => { status = 'success'; data.rule = { ...rule, ready: false }; },
    change: async (_client, _scope, reviewed, action) => {
      requests.push([reviewed.id, reviewed.revision, action]);
      return { ...reviewed, status: 'paused', revision: reviewed.revision + 1 };
    },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  const nextAttempt = /Next scheduled attempt 2027-01-07/;
  const activeSchedule = /Local simulation · Active|Active · Local simulation/;
  assert.ok(render()('Text', nextAttempt));
  status = 'error';
  const stale = render();
  assert.equal(stale('Text', nextAttempt), undefined);
  assert.equal(stale('Text', activeSchedule), undefined);
  assert.ok(stale('SavingsGoalAction', 'Transfer activity'));
  stale('SavingsGoalAction', 'Manage transfers').props.onPress();
  const manage = render();
  assert.equal(manage('Text', activeSchedule), undefined);
  assert.equal(manage('Button', 'Pause…').props.disabled, true);
  assert.equal(manage('Button', 'Revoke…').props.disabled, true);
  manage('ErrorNotice').props.onRetry();
  await nextTurn();
  const recovered = render();
  assert.ok(recovered('Text', activeSchedule));
  assert.equal(recovered('Text', nextAttempt), undefined);
  assert.equal(recovered('Button', 'Pause…').props.disabled, false);
  assert.equal(recovered('Button', 'Revoke…').props.disabled, false);
  recovered('Button', 'Pause…').props.onPress();
  render()('Button', 'Pause transfers').props.onPress();
  await nextTurn();
  assert.deepEqual(requests, [[rule.id, rule.revision, 'pause']]);
  assert.ok(render()('Text', 'Future transfers paused.'));
});

test('replacement starts with editable prior settings and requires a new cap and checking choice', () => {
  const { exports: functions } = harness('AutomatedSavingsSchedule', 390, 1);
  const twoSources = { ...setup, sources: [...setup.sources, { id: 'second', name: 'Other checking' }] };
  const replacement = functions.newSavingsSchedule(twoSources, { ...rule, status: 'revoked' });
  assert.deepEqual(replacement, {
    amount: '50.00', cap: '', reserve: '500.00', cadence: 'weekly', sourceId: '',
    startOn: '2027-01-07', endOn: '2027-05-10',
  });
  const preferred = functions.newSavingsSchedule(setup, { ...rule, nextOn: '2026-01-02', endOn: '2026-12-31' });
  assert.equal(preferred.startOn, '2027-01-02');
  assert.equal(preferred.endOn, '2027-04-01');
});

test('an invalid first date leaves the end calendar usable and a stale checking choice leaves a keyboard entry', () => {
  const screen = harness('AutomatedSavingsSchedule', 390, 1);
  const render = screen('SavingsScheduleEditor', {
    setup, draft: { sourceId: 'removed', amount: '1001.00', reserve: '25.00', cap: '10.00', cadence: 'weekly',
      startOn: '2099-02-02', endOn: '2027-03-01' },
    attempted: true, busy: false, disabled: false, setDraft: empty, submit: empty,
  });
  assert.equal(render('DateInput', 'End date').props.min, '2027-01-02');
  assert.equal(render('DateInput', 'End date').props.error, undefined);
  assert.equal(render('MoneyField', 'Maximum total').props.error, undefined);
  assert.equal(render('Pressable').props.tabIndex, 0);
  assert.equal(render('Pressable').props['aria-checked'], false);
});

test('duplicate checking names require a rename while distinct sources remain selectable', () => {
  const screen = harness('AutomatedSavingsSchedule', 390, 1);
  const duplicates = [{ id: 'a', name: 'Primary Checking' }, { id: 'b', name: ' primary   checking ' }];
  const distinct = { id: 'c', name: 'Travel checking' };
  const enrollment = { ...setup, sources: [...duplicates, distinct] };
  const draft = { sourceId: 'a', amount: '5.00', reserve: '25.00', cap: '10.00', cadence: 'weekly',
    startOn: '2027-01-02', endOn: '2027-03-01' };
  const props = { draft, attempted: true, busy: false, disabled: false, setDraft: empty, submit: empty };
  const render = screen('SavingsScheduleEditor', { ...props, setup: enrollment });
  assert.ok(render('Text', 'Some verified checking accounts have the same name. To use one for this schedule, give it a distinct name in Accounts, then reopen this setup.'));
  assert.equal(render('Text', 'Primary Checking'), undefined);
  assert.equal(render('Pressable').props.tabIndex, 0);
  assert.equal(render('Pressable').props['aria-checked'], false);
  assert.ok(render('Text', distinct.name));
  assert.equal(screen.exports.getSavingsSchedule(draft, enrollment).input, null);
  assert.equal(screen.exports.getSavingsSchedule({ ...draft, sourceId: distinct.id }, enrollment).input.sourceId, distinct.id);
  const ambiguous = screen('SavingsScheduleEditor', { ...props, setup: { ...setup, sources: duplicates } });
  assert.equal(ambiguous('Button', 'Review schedule').props.disabled, true);
});

test('a preview cannot show consent when its checking name differs from the selected name', async () => {
  const { exports: schedule } = harness('AutomatedSavingsSchedule', 390, 1);
  let request;
  let invalidations = 0;
  const screen = harness('AutomatedSavings', 390, 1, {
    data: { setup, rule: null, history: [] }, schedule: {
      newSavingsSchedule: (...args) => ({ ...schedule.newSavingsSchedule(...args), amount: '5.00', cap: '10.00' }),
      getSavingsSchedule: schedule.getSavingsSchedule,
    },
    preview: async (_client, _scope, draft) => {
      request = draft;
      return { ...previewTerms, sourceName: 'Renamed checking' };
    },
    invalidate: async () => { invalidations++; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  render()('SavingsGoalAction', 'Set up transfers').props.onPress();
  render()('SavingsScheduleEditor').props.submit();
  await nextTurn();
  assert.equal(request.sourceId, setup.sources[0].id);
  assert.match(render()('ErrorNotice').props.message, /checking account name changed/);
  assert.equal(render()('SavingsScheduleReview'), undefined);
  assert.equal(invalidations, 1);
});

async function openReview(render) {
  render()('SavingsGoalAction', 'Set up transfers').props.onPress();
  render()('SavingsScheduleEditor').props.submit();
  await new Promise((resolve) => setImmediate(resolve));
  render()('SavingsScheduleReview').props.setConsent(true);
}

test('a review crossing its deadline cannot send activation even before the timer updates', async () => {
  let currentTime = 0;
  let activationRequests = 0;
  const screen = harness('AutomatedSavings', 390, 1, {
    data: { setup, rule: null, history: [] },
    now: () => currentTime,
    preview: async () => previewTerms,
    activate: () => { activationRequests++; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  await openReview(render);
  currentTime = 600_000;
  render()('SavingsScheduleReview').props.confirm();
  assert.equal(activationRequests, 0);
  assert.equal(render()('SavingsScheduleReview').props.expired, true);
});

test('refresh confirms activation by review ID after a lost response', async () => {
  const data = { setup, rule: null, history: [] };
  const screen = harness('AutomatedSavings', 390, 1, {
    data, preview: async () => previewTerms,
    activate: async () => { throw new Error('Connection interrupted'); },
    invalidate: async () => { data.rule = { ...rule, id: 'review-id' }; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  await openReview(render);
  render()('SavingsScheduleReview').props.confirm();
  await new Promise((resolve) => setImmediate(resolve));
  const recovery = render();
  assert.equal(recovery('BudgetDialog').props.title, 'Saved transfer schedule');
  assert.equal(recovery('SavingsScheduleReview'), undefined);
  assert.ok(recovery('Button', 'Done'));
  assert.equal(recovery('ErrorNotice'), undefined);
});

test('activation can retry the same reviewed schedule after an unconfirmed reply', async () => {
  const sent = [];
  const screen = harness('AutomatedSavings', 390, 1, {
    data: { setup, rule: null, history: [] },
    preview: async () => previewTerms,
    activate: async (_client, _scope, review, consent) => {
      sent.push({ id: review.id, consent });
      if (sent.length === 1) throw new Error('Connection interrupted');
      return { ...rule, id: review.id };
    },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  await openReview(render);
  render()('SavingsScheduleReview').props.confirm();
  await nextTurn();
  assert.match(render()('ErrorNotice').props.message, /Couldn’t confirm activation/);
  render()('SavingsScheduleReview').props.confirm();
  await nextTurn();
  assert.deepEqual(sent, [{ id: 'review-id', consent: true }, { id: 'review-id', consent: true }]);
  assert.ok(render()('Text', 'Your test transfer schedule is active.'));
});

test('a delayed activation reply cannot present an older active status as the current schedule', async () => {
  const acknowledgment = Promise.withResolvers();
  const started = Promise.withResolvers();
  const data = { setup, rule: null, history: [] };
  const screen = harness('AutomatedSavings', 390, 1, {
    data, preview: async () => previewTerms,
    activate: async () => { started.resolve(); return acknowledgment.promise; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  await openReview(render);
  render()('SavingsScheduleReview').props.confirm();
  await started.promise;
  data.rule = { ...rule, id: 'review-id', status: 'paused', revision: 3 };
  acknowledgment.resolve({ ...rule, id: 'review-id' });
  await nextTurn();
  assert.equal(render()('Text', 'Your test transfer schedule is active.'), undefined);
  assert.ok(render()('Text', 'Current test schedule: Paused.'));
  manageTransfers(render, 'Resume…', 'Resume transfers');
  assert.equal(render()('Button', 'Pause…'), undefined);
});

test('a retired review confirmation cannot activate after the reader clears consent', async () => {
  let requests = 0;
  const screen = harness('AutomatedSavings', 390, 1, {
    data: { setup, rule: null, history: [] },
    preview: async () => previewTerms,
    activate: async () => { requests++; return { ...rule, id: 'review-id' }; },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  await openReview(render);
  const approved = render()('SavingsScheduleReview').props;
  approved.setConsent(false);
  assert.equal(render()('SavingsScheduleReview').props.consent, false);
  approved.confirm();
  await nextTurn();
  assert.equal(requests, 0);
  assert.equal(render()('Text', 'Your test transfer schedule is active.'), undefined);
});

test('preview and activation release the dialog when their transports stall', async () => {
  const expiredPreview = Promise.withResolvers();
  const expiredActivation = Promise.withResolvers();
  const data = { setup, rule: null, history: [] };
  let previews = 0;
  let activations = 0;
  const screen = harness('AutomatedSavings', 390, 1, {
    data, timeout: 15,
    preview: async (_client, _scope, _draft, signal) => {
      if (++previews > 1) return previewTerms;
      signal.addEventListener('abort', expiredPreview.resolve, { once: true });
      return new Promise(() => {});
    },
    activate: async (_client, _scope, review, consent, signal) => {
      activations++;
      assert.equal(review.id, 'review-id');
      assert.equal(consent, true);
      signal.addEventListener('abort', expiredActivation.resolve, { once: true });
      return new Promise(() => {});
    },
    invalidate: () => new Promise(() => {}),
    refetch: async () => {
      data.rule = { ...rule, id: 'review-id' };
      return { isSuccess: true, data };
    },
  });
  const render = () => screen('AutomatedSavings', { goal: fixture, revision: 2, active: true, visible: true, disabled: false });
  render()('SavingsGoalAction', 'Set up transfers').props.onPress();
  render()('SavingsScheduleEditor').props.submit();
  await expiredPreview.promise;
  await nextTurn();
  assert.equal(render()('BudgetDialog').props.busy, false);
  assert.match(render()('ErrorNotice').props.message, /Couldn’t prepare this review/);
  render()('SavingsScheduleEditor').props.submit();
  await nextTurn();
  render()('SavingsScheduleReview').props.setConsent(true);
  const confirm = render()('SavingsScheduleReview').props.confirm;
  confirm();
  await expiredActivation.promise;
  await nextTurn();
  assert.equal(render()('BudgetDialog').props.busy, false);
  assert.match(render()('ErrorNotice').props.message, /Couldn’t confirm activation/);
  render()('BudgetDialog').props.close();
  assert.equal(render()('BudgetDialog'), undefined);
  assert.equal(render()('SavingsGoalAction', 'Set up transfers'), undefined);
  assert.ok(render()('Button', 'Check current schedule'));
  confirm();
  assert.equal(activations, 1);
  render()('Button', 'Check current schedule').props.onPress();
  await nextTurn();
  assert.equal(render()('Button', 'Check current schedule'), undefined);
  assert.ok(render()('Text', 'Current test schedule: Active.'));
  assert.ok(render()('SavingsGoalAction', 'Manage transfers'));
  assert.equal(activations, 1);
});

test('large text on a phone stacks dates and amounts, and Goals checking/frequency radios have one keyboard entry', () => {
  const screen = harness('AutomatedSavingsSchedule', 390, 1.8);
  const props = {
    setup, draft: { sourceId: 'one', amount: '5.00', reserve: '25.00', cap: '10.00', cadence: 'weekly',
      startOn: '2027-01-02', endOn: '2027-02-02' },
    setDraft: empty, attempted: false, busy: false, disabled: false, submit: empty,
  };
  const render = screen('SavingsScheduleEditor', props);
  assert.equal(render('DateInput', 'First transfer').parent.props.className, 'min-w-0');
  assert.equal(render('DateInput', 'End date').parent.props.className, 'min-w-0');
  assert.equal(render('MoneyField', 'Amount per transfer').parent.props.className, 'gap-3');
  assert.equal(render('View', 'Checking account').props.onKeyDown.name, 'moveInlineRadio');
  assert.equal(render('View', 'Transfer frequency').props.onKeyDown.name, 'moveInlineRadio');
  for (const group of ['Checking account', 'Transfer frequency']) {
    const radios = (find) => find('View', group).props.children;
    assert.equal(radios(render).filter(({ props }) => props.tabIndex === 0).length, 1);
    const busy = screen('SavingsScheduleEditor', { ...props, busy: true });
    assert.ok(radios(busy).every(({ props }) => props.tabIndex === -1 && props.disabled));
  }
});
