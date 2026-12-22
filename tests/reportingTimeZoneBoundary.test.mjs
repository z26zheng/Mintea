import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Component } from 'react';
import test from 'node:test';
import ts from 'typescript';

import { ReportingTimeZoneError, reportingTimestampFormatter, tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

function load(file, modules, globals = {}) {
  const source = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)((id) => modules[id], exports, ...Object.values(globals));
  return exports;
}

test('a foreground clock callback can report an unavailable zone without throwing outside render', () => {
  let state;
  let runEffect;
  let foreground;
  let available = true;
  const { useReportingDate } = load('lib/useReportingDate.ts', {
    react: {
      useState(initial) { state ??= initial(); return [state, (update) => { state = update(state); }]; },
      useEffect(effect) { runEffect = effect; },
    },
    'react-native': { Platform: { OS: 'ios' }, AppState: { addEventListener: (_name, action) => {
      foreground = action; return { remove() {} };
    } } },
    '@mintea/core': { ReportingTimeZoneError, tryToIsoDateInTimeZone: () => available ? '2026-12-21' : null },
  });
  assert.equal(useReportingDate('Pacific/Kiritimati'), '2026-12-21');
  const cleanup = runEffect();
  try {
    available = false;
    assert.doesNotThrow(() => foreground('active'));
    assert.throws(() => useReportingDate('Pacific/Kiritimati'), ReportingTimeZoneError);
  } finally {
    cleanup();
  }
});

test('the open reporting clock follows midnight, catches up after days away and switches zones immediately', () => {
  let instant = '2027-01-01T04:59:59Z';
  let state;
  let effect;
  let timer;
  let timerDelay;
  const windowListeners = new Map();
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const { useReportingDate, reportingProfileRefresh } = load('lib/useReportingDate.ts', {
    react: {
      useState(initial) { state ??= initial(); return [state, (update) => { state = update(state); }]; },
      useEffect(run) { effect = run; },
    },
    'react-native': { Platform: { OS: 'web' } },
    '@mintea/core': { ReportingTimeZoneError, tryToIsoDateInTimeZone },
  }, {
    Date: class extends Date { constructor() { super(instant); } },
    document,
    window: {
      addEventListener: (name, cb) => windowListeners.set(name, cb),
      removeEventListener: (name) => windowListeners.delete(name),
    },
    setTimeout: (run, delay) => { timer = run; timerDelay = delay; return 1; },
    clearTimeout: () => { timer = undefined; },
  });
  const eastern = 'America/New_York';
  assert.equal(useReportingDate(eastern), '2026-12-31');
  const cleanup = effect();
  assert.equal(timerDelay, 1000);
  instant = '2027-01-01T05:00:00Z';
  timer();
  assert.equal(useReportingDate(eastern), '2027-01-01');
  instant = '2027-01-04T02:15:00Z';
  windowListeners.get('focus')();
  assert.equal(useReportingDate(eastern), '2027-01-03');
  assert.equal(useReportingDate('Asia/Tokyo'), '2027-01-04');
  cleanup();
  assert.equal(timer, undefined);
  assert.equal(windowListeners.size, 0);
  assert.deepEqual(reportingProfileRefresh(true), {
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', refetchInterval: 300_000,
  });
  assert.deepEqual(reportingProfileRefresh(false), {});
});

test('calendar recovery preserves a modal deep link and refreshes inactive profiles on return', async () => {
  const actions = [];
  const routes = [];
  const virtual = (type, props) => ({ type, props });
  const viewer = { queryViewer: 'reader', mfaStatus: 'ready' };
  const refresh = Promise.withResolvers();
  const { ReportingTimeZoneBoundary } = load('components/ReportingTimeZoneBoundary.tsx', {
    react: { Component }, 'react/jsx-runtime': { jsx: virtual, jsxs: virtual },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({
      push: (href) => routes.push(['push', href]), navigate: (href) => routes.push(['navigate', href]), canGoBack: () => false,
    }) },
    '@tanstack/react-query': { useQueryClient: () => ({ invalidateQueries: (query) => { actions.push(query); return refresh.promise; } }) },
    '@mintea/core': { ReportingTimeZoneError, queryKeys: { profile: ['profile'] } },
    '../lib/auth': { useAuth: () => viewer },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Screen: 'Screen' },
  });
  const children = 'protected route';
  const wrapped = ReportingTimeZoneBoundary({ children, modal: true });
  const guard = new wrapped.type(wrapped.props);
  guard.setState = (update) => { guard.state = { ...guard.state, ...update }; };
  assert.equal(guard.render(), children);
  assert.throws(() => wrapped.type.getDerivedStateFromError(new TypeError('unexpected')), /unexpected/);
  guard.state = wrapped.type.getDerivedStateFromError(new ReportingTimeZoneError('unsupported'));

  const recovery = guard.render();
  const content = recovery.type(recovery.props);
  const buttons = content.props.children[2].props.children;
  buttons.find((button) => button?.props.label === 'Open time zone settings').props.onPress();
  assert.deepEqual(routes, [['push', { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'timezone' } }]]);
  guard.componentDidUpdate({ ...wrapped.props, focused: false });
  assert.equal(guard.state.retrying, true);
  assert.deepEqual(actions, [{ queryKey: ['profile'], refetchType: 'all' }]);
  refresh.resolve();
  await new Promise((done) => setImmediate(done));
  assert.equal(guard.render(), children);
  viewer.queryViewer = null;
  assert.equal(ReportingTimeZoneBoundary({ children }), children);
});

test('optional timestamps preserve the household date or show that it is unavailable', () => {
  const instant = new Date('2026-01-01T03:00:00Z');
  assert.equal(tryToIsoDateInTimeZone(instant, 'Not/A_Time_Zone'), null);
  assert.equal(tryToIsoDateInTimeZone(instant, 'America/Los_Angeles'), '2025-12-31');
  assert.equal(reportingTimestampFormatter('Not/A_Time_Zone')(instant), null);
  assert.match(reportingTimestampFormatter('America/Los_Angeles')(instant), /Dec 31, 2025/);
});
