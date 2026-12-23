import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const fixture = {
  id: 'test-goal', name: 'Goal sample', funding: { id: 'account' },
};
const rule = { status: 'active', provider: 'simulator', revision: 2, sourceName: 'Checking', destinationName: 'Savings',
  cadence: 'weekly', amountCents: 5_000, reserveCents: 50_000, capCents: 150_000, committedCents: 5_000,
  nextOn: '2027-01-07', endOn: '2027-05-10', timezone: 'America/Los_Angeles',
};
const setup = { provider: 'simulator', today: '2027-01-01', destination: 'Savings', sources: [{ id: 'one', name: 'VeryLongCheckingAccountName' }] };
const passthrough = Object.fromEntries(['Button','ErrorNotice','IconBadge','DecorativeIcon'].map((type) => [type, type]));
const empty = () => {};

function harness(file, width, fontScale, options = {}) {
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect: empty,
      useSyncExternalStore: () => true,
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
      onlineManager: { isOnline: () => true },
      useQueryClient: () => ({ invalidateQueries: options.invalidate ?? (async () => {}) }),
      useInfiniteQuery: () => ({}),
      useQuery: ({ queryKey }) => queryKey[0] === 'profile'
        ? { isSuccess: true, data: { id: 'viewer', household_id: 'household' } }
        : { isSuccess: true, data: options.data ?? { rule, history: [] }, refetch: options.refetch },
    },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), isSavingsSyncUnavailable: () => false,
      formatMoney: String, formatFullDate: String, formatBudgetAmount: (cents) => (cents / 100).toFixed(2),
      isCashFlowDate: (date) => /^\d{4}-\d{2}-\d{2}$/.test(date),
      activateAutomatedSavings: options.activate, previewAutomatedSavings: options.preview,
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, mfaStatus: 'ready', session: { user: { id: 'viewer' } } }) },
    '../../lib/householdCalendar': { useHouseholdCalendar: () => null, useRequireHouseholdCalendar: () => empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../DateInput': { DateInput: 'DateInput' },
    '../ui': passthrough,
    './SavingsGoalAction': { SavingsGoalAction: 'SavingsGoalAction' },
    './fields': { MoneyField: 'MoneyField', readPlanMoney: (value) => Math.round(Number(value) * 100) },
    './AutomatedSavingsSchedule': { TRANSFER_HEADING: '', TRANSFER_DETAIL: '', SAVINGS_TRANSFER_PROGRAM: { simulator: 'Local simulation' },
      FREQUENCY: { weekly: 'Weekly' }, SavingsScheduleEditor: 'SavingsScheduleEditor', SavingsScheduleReview: 'SavingsScheduleReview',
      newSavingsSchedule: () => ({}), getSavingsSchedule: () => ({ input: {} }),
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
    const elements = [];
    function visit(element, parent = null) {
      if (Array.isArray(element)) return element.forEach((child) => visit(child, parent));
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props), parent);
      elements.push({ ...element, parent });
      visit(element.props.children, element);
    }
    visit(exports[component](props));
    return (type, label) => elements.find((element) => element.type === type &&
      (label === undefined || element.props.label === label || element.props.accessibilityLabel === label || element.props.children === label));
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
    preview: async () => ({ id: 'review-id', startOn: '2027-01-02' }),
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
    data, preview: async () => ({ id: 'review-id', startOn: '2027-01-02' }),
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

test('large text on a phone stacks dates and amounts, and Goals checking/frequency radios have one keyboard entry', () => {
  const screen = harness('AutomatedSavingsSchedule', 390, 1.8);
  const render = screen('SavingsScheduleEditor', {
    setup, draft: { sourceId: 'one', amount: '5.00', reserve: '25.00', cap: '10.00', cadence: 'weekly',
      startOn: '2027-01-02', endOn: '2027-02-02' },
    setDraft: empty, attempted: false, busy: false, disabled: false, submit: empty,
  });
  assert.equal(render('DateInput', 'First transfer').parent.props.className, 'min-w-0');
  assert.equal(render('DateInput', 'End date').parent.props.className, 'min-w-0');
  assert.equal(render('MoneyField', 'Amount per transfer').parent.props.className, 'gap-3');
  assert.equal(render('View', 'Checking account').props.onKeyDown.name, 'moveInlineRadio');
  assert.equal(render('View', 'Transfer frequency').props.onKeyDown.name, 'moveInlineRadio');
});
