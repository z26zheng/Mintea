import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import * as reports from '../packages/core/src/domain/reports.ts';

const require = createRequire(import.meta.url);
const fileName = 'reports.tsx';
const source = readFileSync(new URL('../apps/mintea/app/(tabs)/reports.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const profile = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles', currency: 'CAD' };
function render(reader, params = {}, viewport = { width: 1200 }) {
  const views = [];
  const clocks = [];
  const wrap = ({ children }) => children;
  const skip = () => null;
  const modules = {
    'expo-router': {
      useRouter: () => ({}), useIsFocused: () => true, useNavigation: () => ({}),
      useLocalSearchParams: () => params, useFocusEffect: skip,
    },
    'react-native': { Platform: { OS: 'web' }, Text: wrap, View: wrap, ScrollView: wrap, Pressable: wrap },
    'react-native-safe-area-context': { SafeAreaView: wrap },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: skip },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true },
      useQuery(options) {
        views.push(options);
        return options.queryKey[0] === 'profile' ? reader : { isPending: true };
      },
    },
    '@mintea/core': { ...reports, queryKeys: { profile: ['profile'], accounts: ['accounts'] } },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready' }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/breakpoints': { useBreakpoint: () => viewport },
    '../../lib/useReportingDate': {
      reportingProfileRefresh: (focused) => ({ refetchInterval: focused ? 300000 : false }),
      useReportingDate: (zone) => {
        clocks.push(zone);
        return tryToIsoDateInTimeZone(new Date('2027-01-01T02:05:00Z'), zone);
      },
    },
    '../../components/ui': {
      Card: wrap, Skeleton: () => 'Loading', SegmentedControl: ({ options, columns }) => `Choose view (${columns ?? options.length} columns)`, ErrorNotice: ({ message }) => message,
    },
    '../../components/UncategorizedIncomeReview': { UncategorizedIncomeReview: () => {
      throw new Error('Cannot offer an inflow review before the period data arrives');
    } },
    '../../components/SpendingTransactions': { SpendingEvidenceAccounts: ({ accounts, children }) => {
      assert.equal(accounts, undefined, 'Unverified report accounts cannot label evidence');
      return children;
    } },
    '../../components/reports/ReportControls': {
      reportRangeLabel: ({ start, end }) => start + ' to ' + end,
      ReportChoice: ({ title }) => title, REPORT_PERIODS: [],
    },
  };
  const dependencies = (id) => modules[id] ?? (id.startsWith('../../components/reports/') ? {} : require(id));
  const exports = {};
  new Function('require', 'exports', outputText)(dependencies, exports);
  const html = renderToStaticMarkup(createElement(exports.default));
  return { html, views, clocks };
}

test('a direct report visit cannot open a temporary UTC month or currency', () => {
  for (const reader of [
    { isPending: true }, { isPaused: true }, { isError: true }, { data: profile, isPaused: true, isSuccess: true },
    { data: profile, isError: true }, { data: profile, isSuccess: true, isPlaceholderData: true },
    { data: { ...profile, id: 'other' }, isSuccess: true },
    { data: { ...profile, household_id: '' }, isSuccess: true }, { data: { ...profile, timezone: null }, isSuccess: true },
  ]) {
    const { html, views, clocks } = render(reader);
    assert.match(html, /Reports.*(calendar|Loading)/);
    assert.doesNotMatch(html, /202[67]|USD|CAD|Report period|Choose view/);
    assert.deepEqual(views.map((query) => query.queryKey), [['profile', 'reader']]);
    assert.deepEqual(clocks, []);
  }
});

test('a verified report keeps household dates across New Year even when UTC is in January', () => {
  const { html, views, clocks } = render({ isSuccess: true, data: profile });
  assert.deepEqual(clocks, [profile.timezone]);
  assert.match(html, /2026-12-01 to 2026-12-31 · CAD.*Choose view.*Report period/);
  assert.match(html, /Loading cash flow…/);
  assert.doesNotMatch(html, /2027-01/);
  assert.equal(views[0].refetchInterval, 300000);
  assert.deepEqual(views[1].queryKey, ['accounts', 'reports', 'reader', 'home']);
  for (const query of views.slice(2)) assert.equal(query.enabled, false);
  const east = render({ isSuccess: true, data: { ...profile, timezone: 'Pacific/Kiritimati' } });
  assert.match(east.html, /2027-01-01 to 2027-01-01 · CAD/);
});

test('a Weekly review link never displays the old period before applying its dates', () => {
  const { html, views } = render({ isSuccess: true, data: profile }, {
    reportStart: '2026-12-20', reportEnd: '2026-12-26', currency: 'CAD',
  });
  assert.match(html, /Reports.*Loading/);
  assert.doesNotMatch(html, /2026-12-01|Report period/);
  for (const query of views.slice(2)) assert.equal(query.enabled, false);
});

test('compact report navigation has balanced rows at larger system text sizes', () => {
  for (const [width, fontScale, columns] of [[320, 1, 4], [320, 1.35, 2], [375, 2.5, 1], [430, 1.15, 4], [1024, 1.9, 2]]) {
    const { html } = render({ isSuccess: true, data: profile }, {}, { width, fontScale });
    assert.ok(html.includes(`Choose view (${columns} columns)`), `${width}px with ${fontScale}× text`);
  }
});
