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

function harness(file, width, fontScale) {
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
      onlineManager: { isOnline: () => true }, useQueryClient: () => ({}), useInfiniteQuery: () => ({}),
      useQuery: ({ queryKey }) => queryKey[0] === 'profile'
        ? { isSuccess: true, data: { id: 'viewer', household_id: 'household' } } : { data: { rule, history: [] } },
    },
    '@mintea/core': {
      profileQuery: () => ({ queryKey: ['profile'] }), isSavingsSyncUnavailable: () => false,
      formatMoney: String, formatFullDate: String, isCashFlowDate: (date) => /^\d{4}-\d{2}-\d{2}$/.test(date),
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
      FREQUENCY: { weekly: 'Weekly' } },
  };
  const source = readFileSync(new URL(`../apps/mintea/components/planning/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return (component, props) => {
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
      (label === undefined || element.props.label === label || element.props.accessibilityLabel === label));
  };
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
  assert.equal(manage('BudgetDialog').props.title, 'Manage automated savings');
  assert.equal(manage('BudgetDialog').props.focusTarget, manage('Button', 'Pause…').props.ref);
  assert.ok(manage('BudgetDialog').props.focusTarget);
  manage('Button', 'Revoke…').props.onPress();
  const revoke = render();
  assert.equal(revoke('BudgetDialog').props.title, 'Revoke schedule');
  revoke('BudgetDialog').props.close();
  assert.equal(render()('BudgetDialog').props.focusTarget, render()('Button', 'Revoke…').props.ref);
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
