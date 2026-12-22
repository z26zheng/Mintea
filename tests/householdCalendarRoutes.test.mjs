import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const require = createRequire(import.meta.url);
const instant = new Date('2027-01-01T01:00:00Z');
const reader = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
const pass = ({ children }) => children;
const empty = () => null;
const noop = () => {};
const query = (name) => (...args) => ({ queryKey: [name, ...args] });

function screen(name) {
  let profile = { isPending: true };
  const dates = [];
  const spending = [];
  const queries = [];
  const plans = [];
  const currentProfile = () => ({ error: null, refetch: noop, ...profile });
  const ui = {
    Screen: pass, Loading: ({ label }) => label, ErrorNotice: ({ message }) => message,
    Card: pass, Button: empty, IconButton: empty, IconBadge: empty, DecorativeIcon: empty, EmptyState: empty, Skeleton: empty,
  };
  const module = {
    'react-native': { Text: pass, View: pass, Pressable: pass, ScrollView: pass, Platform: { OS: 'web' } },
    'react-native-safe-area-context': { SafeAreaView: pass },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    'expo-router': { useIsFocused: () => true, useFocusEffect: noop,
      useRouter: () => ({}), useLocalSearchParams: () => ({ section: 'cashflow' }) },
    '@tanstack/react-query': {
      onlineManager: { subscribe: () => noop, isOnline: () => true },
      useQueryClient: () => ({}), useMutation: () => ({}),
      useQuery(options) {
        const [key] = options.queryKey;
        if (key === 'profile') return currentProfile();
        queries.push(key);
        if (key === 'spending') options.queryFn();
        return { isSuccess: true, data: key === 'spending' ? { rows: [] } : key === 'cap' ? null : [] };
      },
    },
    '@mintea/core': {
      ...budget, profileQuery: () => query('profile')(),
      budgetMonthCapQuery: query('cap'), budgetPlansQuery: query('plans'), budgetIrregularTargetsQuery: query('targets'),
      categoryTreeQuery: query('categories'), queryKeys: { budgetSpending: (month) => ['spending', month] },
      formatShortDate: (date) => date,
      fetchBudgetSpending: (_, month, date, __, household) => spending.push({ month, date, household }),
    },
    '../../components/RequireAuth': { RequireAuth: pass },
    '../../components/ui': ui,
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } }, mfaStatus: 'ready' }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width: 800 }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode: () => 'none' },
    '../../lib/useReportingDate': {
      reportingProfileRefresh: () => ({}),
      useReportingDate(timezone) {
        const date = tryToIsoDateInTimeZone(instant, timezone);
        dates.push({ timezone, date });
        return date;
      },
    },
    '../../components/budget/BudgetMonthNavigation': { BudgetMonthNavigation: ({ month }) => `Budget month ${month}` },
    '../../components/budget/BudgetSummary': { BudgetSummary: empty },
    '../../components/budget/BudgetWeeklyPace': { BudgetWeeklyPace: empty },
    '../../components/budget/budgetStarter': { showBudgetStarter: () => false },
    '../../components/budget/useBudgetReminderHandoff': { useBudgetReminderHandoff: noop },
    '../../components/budget/useBudgetDialogHandoff': { useBudgetDialogHandoff: () => ({}) },
    '../../components/planning/usePlanAccounts': {
      usePlanProfile: () => ({ userId: 'reader', profile: currentProfile(),
        householdId: profile.data?.id === 'reader' ? profile.data.household_id : undefined }),
    },
    '../../components/planning/planNavigation': { initialGoalLocation: () => 'local' },
    '../../lib/retainedReview': { retainedReview: () => null },
    '../../lib/usePlanningWorkspace': { usePlanningWorkspace: () => ({
      localGoals: [], todayTimezone: 'UTC',
      sync: { goals: [], available: false, loading: true },
    }) },
    '../../components/planning/CashFlowWorkspace': {
      CashFlowWorkspace: ({ today }) => { plans.push(today); return `Plan starts ${today}`; },
    },
  };
  const source = readFileSync(new URL(`../apps/mintea/app/(tabs)/${name}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', outputText)((key) => module[key] ?? (key.startsWith('.') ? {} : require(key)), exports);
  return {
    dates, queries, spending, plans,
    render(nextProfile = { isPending: true }) {
      profile = nextProfile;
      return renderToStaticMarkup(createElement(exports.default));
    },
  };
}

test('Budget waits for a verified calendar before rendering a month or starting its reads', () => {
  const budget = screen('budget');
  assert.match(budget.render(), /Checking your household calendar/);
  assert.match(budget.render({ isPaused: true, isPending: true }), /Reconnect to check your household calendar/);
  assert.match(budget.render({ isSuccess: true, isPlaceholderData: true, data: reader }), /Could not verify your household calendar/);
  assert.match(budget.render({ isSuccess: true, data: { ...reader, id: 'other' } }), /Could not verify your household calendar/);
  assert.match(budget.render({ isError: true, data: reader }), /Could not verify your household calendar/);
  assert.deepEqual(budget.dates, []);
  assert.deepEqual(budget.queries, []);

  assert.match(budget.render({ isSuccess: true, data: reader }), /Budget month 2026-12-01/);
  assert.deepEqual(budget.spending, [{ month: '2026-12-01', date: '2026-12-31', household: 'home' }]);
});

test('Plan mounts date-dependent workspaces only after verifying the household timezone', () => {
  const plan = screen('plan');
  assert.match(plan.render(), /Checking your household calendar/);
  assert.match(plan.render({ isPaused: true, isPending: true }), /Reconnect to check your household calendar/);
  assert.match(plan.render({ isSuccess: true, isPlaceholderData: true, data: reader }), /Could not verify your household calendar/);
  assert.match(plan.render({ isSuccess: true, data: { ...reader, id: 'other' } }), /Could not verify your household calendar/);
  assert.match(plan.render({ isError: true, data: reader }), /Could not verify your household calendar/);
  assert.deepEqual(plan.dates, []);
  assert.deepEqual(plan.plans, []);

  assert.match(plan.render({ isSuccess: true, isFetching: true, data: reader }), /Plan starts 2026-12-31/);
  assert.deepEqual(plan.dates, [{ timezone: 'America/Los_Angeles', date: '2026-12-31' }]);
});
