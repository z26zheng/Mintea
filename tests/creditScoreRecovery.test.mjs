import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';
import * as creditAccess from '../apps/mintea/lib/creditAccess.ts';
import * as journalDomain from '../packages/core/src/domain/creditJournal.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import { createCreditDraft } from '../apps/mintea/components/credit/creditDraft.ts';
import { mountPlanner } from './support/cardActivityPlanner.mjs';

const original = { id: 'score-1', revision: 1, score: 700, asOf: '2026-12-01', bureau: 'Experian', model: 'FICO_SCORE_8' };
const initial = { userId: 'reader', today: '2026-12-24', entries: [original], reviewed: {}, reviewRevisions: {} };

function load(path, modules, browserDocument, browserWindow, clock = Date) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', 'document', 'window', 'Date', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, browserDocument, browserWindow, clock);
  return exports;
}

function findProps(element, matches) {
  if (Array.isArray(element)) return element.map(child => findProps(child, matches)).find(Boolean);
  if (!element?.props) return;
  if (typeof element.type === 'function') return findProps(element.type(element.props), matches);
  if (matches(element)) return element.props;
  return findProps(element.props.children, matches) ?? findProps(element.props.footer, matches);
}

function workspace(journal = initial, continuity = {}, platform = 'web', fontScale = 1, width = 390) {
  const states = [];
  const refs = [];
  const layoutDependencies = [];
  const layouts = [];
  let stateIndex = 0;
  let refIndex = 0;
  let layoutIndex = 0;
  let access = null;
  const node = (type, props) => ({ type, props });
  const body = {};
  const document = { body, activeElement: body, visibilityState: 'visible' };
  const accessibilityFocus = [];
  const runtime = {
    react: {
      useCallback: callback => callback,
      useEffect: effect => layouts.push(effect),
      useEffectEvent: callback => callback,
      useLayoutEffect(effect, deps) {
        const slot = layoutIndex++;
        if (layoutDependencies[slot]?.every((value, index) => Object.is(value, deps[index]))) return;
        layoutDependencies[slot] = deps;
        layouts.push(effect);
      },
      useRef(initialValue) {
        const slot = refIndex++;
        return refs[slot] ?? (refs[slot] = { current: initialValue });
      },
      useState(initialValue) {
        const slot = stateIndex++;
        if (!(slot in states)) states[slot] = typeof initialValue === 'function' ? initialValue() : initialValue;
        return [states[slot], (value) => { states[slot] = value; }];
      },
    },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (control, event) => accessibilityFocus.push([control, event]) },
      useWindowDimensions: () => ({ width, fontScale }) },
  };
  const inlineFocus = load('../apps/mintea/lib/useInlineFocus.ts', runtime, document);
  const { CreditScores } = load('../apps/mintea/components/credit/CreditScores.tsx', {
    '../../lib/theme': { palette },
    ...runtime,
    'react/jsx-runtime': { jsx: node, jsxs: node },
    '@mintea/core': { ...journalDomain, formatFullDate: (value) => value },
    'expo-router': { Link: 'Link' },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => access },
    '../../lib/routeModal': { useRememberRouteModal: () => assert.fail('Only the Help control should register a route') },
    '../../lib/useInlineFocus': inlineFocus,
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DateInput': { DateInput: 'DateInput' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon', Field: 'Field' },
    './CreditParts': { CreditOptions: 'CreditOptions', CreditRefreshNotice: 'CreditRefreshNotice', ScoreLine: 'ScoreLine', Section: 'Section', ReportIllustration: 'ReportIllustration' },
  });
  const { getCreditJournal } = load('../packages/core/src/db/creditJournal.ts', { '../domain/creditJournal': journalDomain });

  const fresh = { data: initial, error: null };
  const requests = [];
  const writes = [];
  const props = {
    journal, navigation: { choice: '', limit: 8 }, busy: false, refreshNeeded: null, ...continuity,
    async commit(change) {
      writes.push(change);
      if (writes.length === 1) throw new Error('Couldn’t confirm the change.');
    },
    async checkLatest() {
      props.journal = await getCreditJournal({ rpc(name, body) {
        requests.push([name, body]);
        return Promise.resolve(fresh);
      } }, initial.userId);
      return props.journal;
    },
  };

  function render() {
    stateIndex = 0;
    refIndex = 0;
    layoutIndex = 0;
    layouts.length = 0;
    return CreditScores(props);
  }

  function query(type, label, control) {
    const match = findProps(render(), element => element.type === type &&
      [element.props.label, element.props.accessibilityLabel, element.props.children].includes(label));
    if (control) match?.ref?.(control);
    for (const layout of layouts) layout();
    return match;
  }

  async function press(type, label) {
    query(type, label).onPress();
    await new Promise(setImmediate);
  }
  return { fresh, props, requests, writes, query, press, render, document, accessibilityFocus,
    setAccess(next) { access = next; },
  };
}

function reportWorkspace(continuity = {}) {
  const states = [];
  const refs = [];
  let stateIndex;
  let refIndex;
  const node = (type, props) => ({ type, props });
  const { CreditReports } = load('../apps/mintea/components/credit/CreditReports.tsx', {
    react: {
      useState(value) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = value;
        return [states[index], next => { states[index] = next; }];
      },
      useRef(value) {
        const index = refIndex++;
        return refs[index] ??= { current: value };
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
    '@mintea/core': { ...journalDomain, formatFullDate: date => date },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DateInput': { DateInput: 'DateInput' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon' },
    './CreditCheckInCalendar': { CreditCheckInCalendar: 'CreditCheckInCalendar' },
    './CreditParts': { CreditRefreshNotice: 'CreditRefreshNotice', OfficialLink: 'OfficialLink', Section: 'Section' },
  });
  const { getCreditJournal, changeCreditJournal } = load('../packages/core/src/db/creditJournal.ts', {
    '../domain/creditJournal': journalDomain,
  });
  const fresh = { ...initial, reviewed: { Equifax: '2026-12-01' }, reviewRevisions: { Equifax: 1 } };
  const requests = [];
  const remote = { data: fresh, writeError: new Error('Fictional response lost') };
  const client = { rpc(name, input) {
    requests.push([name, input]);
    return Promise.resolve(name === 'read_credit_journal' ? { data: remote.data } : { error: remote.writeError });
  } };
  const props = {
    journal: fresh, busy: false, navigation: { expanded: 'Equifax' }, refreshNeeded: null, ...continuity,
    commit: change => changeCreditJournal(client, props.journal, change),
    async checkLatest() {
      props.journal = await getCreditJournal(client, initial.userId);
      return props.journal;
    },
  };
  function query(type, label) {
    stateIndex = refIndex = 0;
    return findProps(CreditReports(props), element => element.type === type &&
      [element.props.label, element.props.accessibilityLabel, element.props.children].includes(label));
  }
  async function press(label) {
    const button = query('Button', label);
    assert.ok(button, label);
    assert.notEqual(button.disabled, true, label);
    button.onPress();
    await new Promise(setImmediate);
  }
  return { query, press, props, remote, requests };
}

test('every bureau has a direct review-date action with its resources collapsed', async () => {
  const navigation = { expanded: null };
  const screen = reportWorkspace({ navigation });
  const labels = ['Edit Equifax review date', 'Add Experian review date', 'Add TransUnion review date'];
  for (const [index, bureau] of journalDomain.creditBureaus.entries()) {
    const label = labels[index];
    const action = screen.query('Button', label);
    assert.equal(screen.query('OfficialLink', 'Dispute an error'), undefined);
    await screen.press(label);
    assert.equal(screen.query('BudgetDialog', undefined).subtitle, bureau);
    assert.equal(screen.query('DialogFocusReturn', undefined).fallback, action.ref);
    assert.equal(screen.query('Button', 'Save date'), undefined);
    assert.equal(navigation.expanded, null);
    screen.query('BudgetDialog', undefined).close();
  }
  assert.deepEqual(screen.requests, []);
  screen.props.refreshNeeded = { pending: false, retry() {} };
  for (const label of labels) assert.equal(screen.query('Button', label).disabled, true);
  screen.props.journal = null;
  for (const label of labels) assert.equal(screen.query('Button', label), undefined);
});

test('report edits keep their reviewed revision and require a new confirmation after a check', async () => {
  const screen = reportWorkspace();
  await screen.press('Edit Equifax review date');
  assert.equal(screen.query('DateInput', 'Report review date').value, '2026-12-01');
  const field = screen.query('DateInput', 'Report review date').ref;
  assert.ok(field);
  assert.equal(screen.query('BudgetDialog', undefined).focusTarget, field);
  screen.query('DateInput', 'Report review date').onChange('2026-12-25');
  assert.equal(screen.query('Button', 'Review date change').disabled, true);
  screen.query('DateInput', 'Report review date').onChange('2024-02-29');
  await screen.press('Review date change');
  assert.equal(screen.query('BudgetDialog', undefined).focusTarget, undefined);
  await screen.press('Edit date');
  assert.equal(screen.query('BudgetDialog', undefined).focusTarget, field);
  assert.equal(screen.query('DateInput', 'Report review date').value, '2024-02-29');
  await screen.press('Review date change');
  assert.deepEqual(screen.requests, []);
  screen.remote.data = { ...screen.props.journal, reviewed: { Equifax: '2026-12-20' }, reviewRevisions: { Equifax: 2 } };
  screen.props.journal = screen.remote.data; // A passive refresh did not rebind the confirmation.
  await screen.press('Save date');
  assert.deepEqual(screen.requests, []);
  assert.equal(screen.query('Button', 'Save date'), undefined);

  await screen.press('Check latest');
  assert.deepEqual(screen.requests, [['read_credit_journal', { p_viewer: 'reader' }]]);
  assert.ok(screen.query('Text', 'Saved review date: 2026-12-20.'));
  screen.remote.writeError = null;
  await screen.press('Save date');
  assert.deepEqual(screen.requests[1], ['set_credit_review_date', {
    p_viewer: 'reader', p_bureau: 'Equifax', p_reviewed_on: '2024-02-29', p_expected_revision: 2,
  }]);
});

test('credit option groups have one tab stop only while enabled on web', () => {
  const node = (type, props) => ({ type, props });
  const options = [{ id: 'weekly', name: 'Weekly' }, { id: 'monthly', name: 'Monthly' }];
  const instructions = 'Choose how often you want to check.';
  for (const platform of ['web', 'ios', 'android']) {
    const { CreditOptions } = load('../apps/mintea/components/credit/CreditParts.tsx', {
      '../../lib/theme': { palette },
      react: { useId: () => 'credit-options-instructions' }, 'react/jsx-runtime': { jsx: node, jsxs: node },
      'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
      'react-native-svg': {}, 'expo-router': {}, '@mintea/core': {},
      '../../lib/choiceKeyboard': { moveInlineRadio }, '../../lib/useMotionAllowed': {}, '../ui': {},
    });
    for (const current of [null, 'monthly']) {
      for (const disabled of [false, true]) {
        const picker = CreditOptions({ label: 'Credit reminder', options, current, disabled, instructions, change() {} });
        const group = findProps(picker, ({ props }) => props.accessibilityRole === 'radiogroup');
        const choices = group.children.map(({ props }) => props);
        const help = findProps(picker, ({ props }) => props.children === instructions);
        assert.equal(group.onKeyDown, platform === 'web' ? moveInlineRadio : undefined);
        assert.equal(group['aria-describedby'], platform === 'web' ? help.nativeID : undefined);
        assert.equal(group.accessibilityHint, platform === 'web' ? undefined : instructions);
        assert.deepEqual(choices.map(({ tabIndex }) => tabIndex), platform !== 'web' ? [undefined, undefined]
          : disabled ? [-1, -1] : current ? [-1, 0] : [0, -1]);
        assert.deepEqual(choices.map((choice) => choice['aria-checked']), [false, current === 'monthly']);
      }
    }
  }
});

test('the official report link names its public destination and leaves journal data private', () => {
  const screen = reportWorkspace();
  const node = (type, props) => ({ type, props });
  const { OfficialLink } = load('../apps/mintea/components/credit/CreditParts.tsx', {
    '../../lib/theme': { palette },
    react: {}, 'react/jsx-runtime': { jsx: node, jsxs: node }, 'react-native': {}, 'react-native-svg': {},
    'expo-router': { Link: 'Link' }, '@mintea/core': {}, '../../lib/choiceKeyboard': {},
    '../../lib/useMotionAllowed': {}, '../ui': {},
  });
  const { props: link } = OfficialLink(screen.query('OfficialLink', 'Get free reports'));
  assert.equal(link.accessibilityLabel, 'Get free reports at AnnualCreditReport.com · opens an external site');
  assert.equal(link.href, 'https://www.annualcreditreport.com/');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.children, 'Get free reports\u00a0↗');
  assert.deepEqual(screen.requests, []);
});

test('compact bureau rows disclose their resources and keep saved review dates accessible', () => {
  const navigation = { expanded: null };
  const screen = reportWorkspace({ navigation });
  assert.ok(screen.query('Text', 'Expand a bureau for dispute, freeze and fraud alert links.'));
  assert.equal(screen.query('Text', 'Disputes, freezes and fraud alerts'), undefined);
  assert.ok(screen.query('Text', 'Reviewed 2026-12-01'));
  for (const bureau of journalDomain.creditBureaus) {
    const label = bureau === 'Equifax' ? 'Equifax resources, Reviewed 2026-12-01' : `${bureau} resources`;
    const toggle = () => screen.query('Pressable', label);
    assert.equal(toggle().accessibilityState.expanded, false);
    toggle().onPress();
    assert.equal(toggle().accessibilityState.expanded, true);
    assert.equal(navigation.expanded, bureau);
    assert.equal(screen.query('OfficialLink', 'Dispute an error').url, journalDomain.creditResources[bureau].dispute);
    assert.equal(screen.query('OfficialLink', 'Freeze or unfreeze').url, journalDomain.creditResources[bureau].freeze);
    assert.equal(screen.query('OfficialLink', 'Fraud alert').url, journalDomain.creditResources[bureau].fraud);
    toggle().onPress();
    assert.equal(navigation.expanded, null);
    assert.equal(screen.query('OfficialLink', 'Dispute an error'), undefined);
  }
  assert.deepEqual(screen.requests, []);
});

test('an uncertain clear checks for the current saved date without clearing it twice', async () => {
  const screen = reportWorkspace();
  await screen.press('Clear Equifax review date');
  assert.deepEqual(screen.requests, []);
  await screen.press('Clear date');
  screen.remote.data = { ...screen.props.journal, reviewed: {}, reviewRevisions: { Equifax: 2 } };
  await screen.press('Check latest');
  assert.deepEqual(screen.requests, [
    ['set_credit_review_date', { p_viewer: 'reader', p_bureau: 'Equifax', p_reviewed_on: null, p_expected_revision: 1 }],
    ['read_credit_journal', { p_viewer: 'reader' }],
  ]);
  assert.ok(screen.query('Text', 'No review date is saved.'));
  assert.equal(screen.query('Button', 'Clear date'), undefined);
  await screen.press('Done');
  assert.ok(screen.query('Button', 'Add Equifax review date'));
});

test('the report calendar action receives only the reader, reporting day and paused state', async () => {
  const screen = reportWorkspace();
  const reminder = () => screen.query('CreditCheckInCalendar', undefined);
  assert.deepEqual(reminder(), { viewer: initial.userId, today: initial.today, paused: false });
  screen.props.refreshNeeded = { pending: false, retry() {} };
  assert.equal(reminder().paused, true);
  screen.props.refreshNeeded = null;
  await screen.press('Edit Equifax review date');
  assert.equal(reminder(), undefined);
  screen.props.journal = null;
  assert.equal(reminder(), undefined);
});

async function testReportWorkspace(responses, platform = 'ios') {
  const states = [];
  const effects = [];
  const requests = [];
  const signals = [];
  const refs = [];
  const files = [];
  const routeEvents = new EventTarget();
  const appEvents = new EventTarget();
  const accountEvents = new EventTarget();
  const reader = { active: true, current: true, focused: true, locked: false, revision: 0, resume: 0 };
  const listen = (events, type, callback) => {
    events.addEventListener(type, callback);
    return () => events.removeEventListener(type, callback);
  };
  let mounting = true;
  let stateIndex = 0;
  let refIndex = 0;
  const node = (type, props) => ({ type, props });
  const client = { functions: { async invoke(name, { body, signal }) {
    assert.equal(name, 'credit-report');
    requests.push(body);
    signals.push(signal);
    assert.ok(responses.length, 'unexpected test report request');
    const reply = responses.shift();
    return typeof reply === 'function' ? reply(signal) : reply;
  } } };
  const navigation = { isFocused: () => reader.focused, addListener: (type, handler) => listen(routeEvents, type, handler) };
  const monitor = { getSnapshot: () => ({ status: 'ready', revision: reader.revision }),
    subscribe: handler => listen(accountEvents, 'change', handler) };
  const device = { getSnapshot: () => ({ appState: reader.active ? 'active' : 'background',
    locked: reader.locked, nativeResumeGeneration: reader.resume }) };
  const appState = {
    get currentState() { return reader.active ? 'active' : 'background'; },
    addEventListener(type, handler) { return { remove: listen(appEvents, type, event => handler(event.detail)) }; },
  };
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible', body: { appendChild() {} },
    createElement() { return { click() { files.push({ name: this.download, blob: resolveObjectURL(this.href) }); }, remove() {} }; },
  });
  const window = Object.assign(new EventTarget(), { setTimeout: cleanup => cleanup() });
  const requestDeadline = load('../apps/mintea/lib/requestDeadline.ts', {});
  const fileHandoff = load('../apps/mintea/lib/fileHandoff.ts', { './requestDeadline': requestDeadline }, document, window);
  const filePolicy = load('../apps/mintea/lib/filePolicy.ts', {});
  const receiptCore = { receiptFileSizeLimit: 5 * 1024 * 1024 };
  const webDownload = load('../apps/mintea/lib/webDownload.ts', {
    './webAuthStorage': { async withBrowserAuthLock(dispatch) { await reader.waitForDispatch?.(); return dispatch(); } },
  }, document, window);
  const receiptFile = platform === 'web' ? load('../apps/mintea/lib/receiptFile.web.ts', {
    '@mintea/core': receiptCore, './webDownload': webDownload, './filePolicy': filePolicy, './fileHandoff': fileHandoff,
  }) : load('../apps/mintea/lib/receiptFile.ts', {
    '@mintea/core': receiptCore, 'react-native': { Platform: { OS: platform } }, './filePolicy': filePolicy,
    'expo-image-picker': {}, 'expo-file-system': {}, 'expo-image-manipulator': {}, './receiptCameraAccess': {},
    './requestDeadline': requestDeadline,
    './nativeFiles': { async sharePrivateFile(name, bytes, mime, { isCurrent, verifyBeforeHandoff, handoff }) {
      await fileHandoff.prepareFileHandoff(async signal => {
        await reader.waitForAvailability?.();
        if (!signal.aborted && isCurrent()) await verifyBeforeHandoff(signal);
      }, handoff);
      await reader.waitForDispatch?.();
      if (!isCurrent()) return false;
      handoff.onHandoff();
      files.push({ name, bytes, mime });
      await reader.waitForShare?.();
      return true;
    } },
  });
  const { CreditReportSession } = load('../apps/mintea/components/credit/CreditReportSession.tsx', {
    react: {
      useState(value) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof value === 'function' ? value() : value;
        return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
      },
      useRef(value) {
        const index = refIndex++;
        return refs[index] ??= { current: value };
      },
      useCallback: callback => callback,
      useEffect(effect) { if (mounting) effects.push(effect); },
      useLayoutEffect(effect, dependencies) { if (!dependencies) effect(); },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', AppState: appState, Platform: { OS: platform } },
    'expo-router': { useNavigation: () => navigation },
    '@mintea/core': { formatFullDate: date => date },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ monitor, status: monitor.getSnapshot().status }) },
    '../../lib/auth': { useAuth: () => ({ client, isCurrentSession: () => reader.current }) },
    '../../lib/creditAccess': creditAccess,
    '../../lib/deviceLock': { useDeviceLock: () => platform === 'web' ? null : device },
    '../../lib/deviceLockState': { deviceLockCoversSession: lock => lock.locked },
    '../../lib/fileHandoff': fileHandoff,
    '../../lib/receiptFile': receiptFile,
    '../../lib/requestDeadline': requestDeadline,
    '../../lib/theme': { useTheme: () => ({ colors: { accent: palette.mint[400], textMuted: palette.ink[400] } }) },
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon', Field: 'Field' },
    './CreditParts': { CreditOptions: 'CreditOptions', OfficialLink: 'OfficialLink', Section: 'Section' },
  }, document, window);
  function render() {
    stateIndex = refIndex = 0;
    return CreditReportSession({ viewer: 'test-reader', reveal() {} });
  }
  assert.equal(render(), null);
  mounting = false;
  effects.forEach(effect => effect());
  await new Promise(setImmediate);
  return {
    render, requests, signals, files, reader,
    blurWindow: () => window.dispatchEvent(new Event('blur')),
    blurRoute: () => routeEvents.dispatchEvent(new Event('blur')),
    pageHidden: () => window.dispatchEvent(new Event('pagehide')),
    changeVisibility(state) {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    changeAppState(active) {
      reader.active = active;
      appEvents.dispatchEvent(new CustomEvent('change', { detail: appState.currentState }));
    },
    changeHousehold() {
      reader.revision++;
      accountEvents.dispatchEvent(new Event('change'));
    },
    async press(type, label) {
      const control = findProps(render(), element => element.type === type &&
        (element.props.label === label || element.props.accessibilityRole === label));
      assert.ok(control, label);
      assert.notEqual(control.disabled, true, label);
      control.onPress();
      await new Promise(setImmediate);
    },
    query(type, label) {
      return findProps(render(), element => element.type === type &&
        [element.props.label, element.props.children].includes(label));
    },
  };
}

const reportMode = { phase: 'off', mode: 'simulator' };
const lostReply = { error: new Error('Fictional request interrupted') };
const reportStatus = status => ({ data: { status } });

test('the test-report card stays hidden when there is no verified test access', async () => {
  const screen = await testReportWorkspace([reportStatus({ phase: 'off', mode: null })]);
  assert.equal(screen.render(), null);
  assert.deepEqual(screen.requests, [{ viewer: 'test-reader', action: 'status' }]);
});

test('an unavailable initial status offers a neutral retry without exposing test controls', async () => {
  for (const initialStatus of [
    lostReply, reportStatus({ phase: 'off', mode: 'unexpected' }),
    reportStatus({ mode: 'simulator' }), reportStatus({ phase: 'close', mode: 'simulator' }),
  ]) {
    const screen = await testReportWorkspace([initialStatus]);
    assert.equal(screen.query('Text', 'Optional test reports are unavailable right now.').accessibilityRole, 'alert');
    assert.ok(screen.query('Button', 'Retry test report access'));
    assert.equal(screen.query('Section', 'Credit report testing'), undefined);
    assert.equal(screen.query('Section', 'Local report simulation'), undefined);
    assert.equal(screen.query('Button', 'Review test access'), undefined);
    assert.equal(screen.query('Button', 'Refresh session status'), undefined);
    assert.deepEqual(screen.requests, [{ viewer: 'test-reader', action: 'status' }]);
  }
});

test('a failed initial status can recover an existing test session using only status requests', async () => {
  const pending = Promise.withResolvers();
  const running = { phase: 'available', mode: 'simulator', id: 'fictional-session',
    bureau: 'Equifax', expiresAt: '2099-01-01T00:15:00Z' };
  const screen = await testReportWorkspace([lostReply, pending.promise, reportStatus(running)]);

  await screen.press('Button', 'Retry test report access');
  const retry = screen.query('Button', 'Retry test report access');
  assert.equal(retry.disabled, true);
  assert.equal(retry.loading, true);
  assert.equal(screen.query('Text', 'Optional test reports are unavailable right now.'), undefined);
  retry.onPress();
  assert.equal(screen.requests.length, 2);
  pending.resolve(lostReply);
  await new Promise(setImmediate);
  assert.equal(screen.query('Text', 'Optional test reports are unavailable right now.').accessibilityRole, 'alert');

  await screen.press('Button', 'Retry test report access');
  assert.equal(screen.query('Button', 'Retry test report access'), undefined);
  assert.ok(screen.query('Button', 'Read existing test report'));
  assert.ok(screen.query('Button', 'Revoke and close test access'));
  assert.deepEqual(screen.requests, Array.from({ length: 3 }, () => ({ viewer: 'test-reader', action: 'status' })));
});

test('the neutral retry disappears when status confirms there is no test access', async () => {
  const screen = await testReportWorkspace([lostReply, reportStatus({ phase: 'off', mode: null })]);
  await screen.press('Button', 'Retry test report access');
  assert.equal(screen.render(), null);
  assert.deepEqual(screen.requests, [
    { viewer: 'test-reader', action: 'status' }, { viewer: 'test-reader', action: 'status' },
  ]);
});

test('Sandbox explains that the score is optional and availability is a request limit', async () => {
  const mode = { phase: 'off', mode: 'spinwheel-sandbox' };
  const screen = await testReportWorkspace([reportStatus(mode)]);
  await screen.press('Button', 'Review test access');
  const text = (fragment) => findProps(screen.render(), element => element.type === 'Text' &&
    typeof element.props.children === 'string' && element.props.children.includes(fragment));
  assert.ok(text('one fictional report from the selected bureau'));
  assert.ok(text('may include a VantageScore 4.0'));
  assert.ok(text('only the selected fictional bureau file'));
  assert.ok(text('real verification text to the preapproved test phone'));
  assert.ok(text('Spinwheel’s standard authorization'));
  assert.ok(text('from any consumer reporting agency'));
  assert.equal(screen.query('OfficialLink', 'Spinwheel End User Agreement').url, 'https://spinwheel.io/legal/end-user-agreement');
  const consentIcon = () => findProps(screen.render(), element => element.type === 'DecorativeIcon');
  assert.equal(consentIcon().color, palette.ink[400]);
  assert.equal(screen.query('Button', 'Send verification text').disabled, true);
  screen.query('CreditOptions', 'Test bureau').change('Equifax');
  await screen.press('Pressable', 'checkbox');
  assert.equal(consentIcon().color, palette.mint[400]);
  assert.equal(screen.query('Button', 'Send verification text').disabled, false);
  screen.query('CreditOptions', 'Test bureau').change('TransUnion');
  assert.equal(consentIcon().color, palette.ink[400]);
  assert.equal(screen.query('Button', 'Send verification text').disabled, true);
  const simulation = await testReportWorkspace([reportStatus(reportMode)]);
  await simulation.press('Button', 'Review test access');
  assert.equal(simulation.query('OfficialLink', 'Spinwheel End User Agreement'), undefined);
  assert.equal(simulation.query('Button', 'Send verification text'), undefined);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status']);
  const limited = await testReportWorkspace([reportStatus({ ...mode, nextPull: '2099-01-01T00:00:00Z' })]);
  assert.equal(limited.query('Button', 'Review test access'), undefined);
  assert.ok(findProps(limited.render(), element => element.type === 'Text' &&
    Array.isArray(element.props.children) && element.props.children.join('').includes('Test requests are limited to one every 24 hours.')));
});

test('after a lost connect response a verified tester can check status without requesting another test report', async () => {
  const verify = { phase: 'verification', mode: 'simulator', id: 'fictional-session',
    expiresAt: '2099-01-01T00:15:00Z', challengeUntil: '2099-01-01T00:05:00Z' };
  const screen = await testReportWorkspace([reportStatus(reportMode), lostReply, lostReply, reportStatus(verify)]);
  await screen.press('Button', 'Review test access');
  screen.query('CreditOptions', 'Test bureau').change('Equifax');
  await screen.press('Pressable', 'checkbox');
  await screen.press('Button', 'Start simulation');
  assert.equal(screen.query('Button', 'Start simulation'), undefined);
  assert.ok(screen.query('Button', 'Refresh session status'));
  await screen.press('Button', 'Refresh session status');
  assert.ok(screen.query('Field', 'Six-digit test code'));
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'connect', 'status', 'status']);
});

test('losing test access during connection keeps a neutral status retry visible without revealing test actions', async () => {
  const off = reportStatus({ phase: 'off', mode: null });
  const screen = await testReportWorkspace([reportStatus(reportMode), lostReply, off, off]);
  await screen.press('Button', 'Review test access');
  screen.query('CreditOptions', 'Test bureau').change('Equifax');
  await screen.press('Pressable', 'checkbox');
  await screen.press('Button', 'Start simulation');
  assert.equal(screen.query('Text', 'Optional test reports are unavailable right now.').accessibilityRole, 'alert');
  assert.equal(screen.query('Button', 'Review test access'), undefined);
  assert.equal(screen.query('Button', 'Start simulation'), undefined);
  await screen.press('Button', 'Retry test report access');
  assert.equal(screen.render(), null);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'connect', 'status', 'status']);
});

test('changing from the simulator to Sandbox requires fresh consent before the verification text', async () => {
  const sandbox = { phase: 'off', mode: 'spinwheel-sandbox' };
  const verifying = { ...sandbox, phase: 'verification', id: 'fictional-session',
    expiresAt: '2099-01-01T00:15:00Z', challengeUntil: '2099-01-01T00:05:00Z' };
  const screen = await testReportWorkspace([reportStatus(reportMode), lostReply, reportStatus(sandbox),
    { data: { done: true } }, reportStatus(verifying)]);
  await screen.press('Button', 'Review test access');
  screen.query('CreditOptions', 'Test bureau').change('Equifax');
  await screen.press('Pressable', 'checkbox');
  await screen.press('Button', 'Start simulation');
  assert.deepEqual(screen.requests[1], {
    viewer: 'test-reader', action: 'connect', bureau: 'Equifax', disclosure: '2026-12-22', reviewedMode: 'simulator',
  });
  assert.ok(screen.query('Text', 'Test access changed. Review the current test before continuing.'));
  assert.equal(screen.query('Button', 'Send verification text'), undefined);

  await screen.press('Button', 'Review test access');
  assert.equal(screen.query('CreditOptions', 'Test bureau').current, null);
  screen.query('CreditOptions', 'Test bureau').change('Equifax');
  assert.equal(screen.query('Button', 'Send verification text').disabled, true);
  await screen.press('Pressable', 'checkbox');
  await screen.press('Button', 'Send verification text');
  assert.equal(screen.requests[3].reviewedMode, 'spinwheel-sandbox');
  assert.ok(screen.query('Field', 'Six-digit test code'));
});

test('a failed cleanup check keeps withdrawal available and a lost reply can still confirm removal', async () => {
  const close = { phase: 'close', mode: 'spinwheel-sandbox', id: 'fictional-session' };
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const screen = await testReportWorkspace([
    reportStatus(close), lostReply, lostReply, pending, reportStatus({ phase: 'off', mode: null }),
  ]);
  await screen.press('Button', 'Finish cleanup');
  assert.ok(screen.query('Button', 'Finish cleanup'));
  assert.ok(screen.query('Button', 'Refresh session status'));
  assert.equal(screen.query('Button', 'Read existing test report'), undefined);
  await screen.press('Button', 'Finish cleanup');
  assert.equal(screen.query('Button', 'Finish cleanup').loading, true);
  assert.equal(screen.query('Button', 'Refresh session status').disabled, true);
  finish(lostReply);
  await new Promise(setImmediate);
  assert.equal(screen.query('Button', 'Finish cleanup'), undefined);
  assert.ok(screen.query('Text', 'Report access revoked and the temporary connection removed.'));
  assert.deepEqual(screen.requests.map(({ action, id }) => [action, id ?? null]), [
    ['status', null], ['revoke', close.id], ['status', null], ['revoke', close.id], ['status', null],
  ]);
});

test('retrying an old cleanup confirms only the removed connection when a new one exists', async () => {
  const old = { phase: 'close', mode: 'spinwheel-sandbox', id: 'removed-test-session' };
  const current = { phase: 'verified', mode: 'spinwheel-sandbox', id: 'different-test-session',
    bureau: 'Equifax', expiresAt: '2099-01-01T00:15:00Z' };
  const screen = await testReportWorkspace([reportStatus(old), { data: { done: true } }, reportStatus(current)]);
  await screen.press('Button', 'Finish cleanup');
  assert.ok(screen.query('Text', 'The previous test connection was removed.'));
  assert.ok(screen.query('Button', 'Revoke and close test access'));
  assert.ok(screen.query('Button', 'Request one Equifax test report'));
  assert.deepEqual(screen.requests.map(({ action, id }) => [action, id ?? null]), [
    ['status', null], ['revoke', old.id], ['status', null],
  ]);
});

test('pending cleanup remains visible and blocks report actions until status confirms removal', async () => {
  const verified = { phase: 'verified', mode: 'simulator', id: 'fictional-session',
    bureau: 'Equifax', expiresAt: '2099-01-01T00:15:00Z' };
  const screen = await testReportWorkspace([
    reportStatus(verified), { data: { closing: true } }, reportStatus(verified),
    reportStatus({ phase: 'off', mode: null }),
  ]);
  await screen.press('Button', 'Revoke and close test access');
  const pending = () => findProps(screen.render(), el => el.type === 'Text' && el.props.role === 'status' &&
    String(el.props.children).includes('Provider cleanup is still pending'));
  const removed = () => screen.query('Text', 'Report access revoked and the temporary connection removed.');
  assert.ok(pending());
  assert.ok(screen.query('Button', 'Finish cleanup'));
  assert.equal(removed(), undefined);
  assert.equal(screen.query('Button', 'Request one Equifax test report'), undefined);
  await screen.press('Button', 'Refresh session status');
  assert.ok(pending());
  assert.equal(screen.query('Button', 'Request one Equifax test report'), undefined);
  await screen.press('Button', 'Refresh session status');
  assert.ok(removed());
  assert.equal(pending(), undefined);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'revoke', 'status', 'status']);
});

test('a verified test file is hidden after a failed status refresh while withdrawal remains available', async () => {
  const running = { phase: 'available', mode: 'simulator', id: 'fictional-session',
    bureau: 'Equifax', expiresAt: '2099-01-01T00:15:00Z' };
  const report = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-24', factors: [] };
  const ready = reportStatus(running);
  const screen = await testReportWorkspace([ready, { data: { report } }, ready, lostReply, lostReply]);
  await screen.press('Button', 'Read existing test report');
  const heading = findProps(screen.render(), element => element.type === 'Text' && element.props['aria-level'] === 3);
  assert.ok(heading);
  await screen.press('Button', 'Refresh session status');
  assert.equal(findProps(screen.render(), element => element.type === 'Text' && element.props['aria-level'] === 3), undefined);
  assert.equal(screen.query('Button', 'Read existing test report'), undefined);
  assert.ok(screen.query('Button', 'Revoke and close test access'));
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'status', 'status']);
});

const testPdfGrant = { phase: 'available', mode: 'spinwheel-sandbox', id: 'fictional-session',
  bureau: 'Equifax', expiresAt: '2099-01-01T00:15:00Z' };
const testFileRevision = 'r1.' + '34'.repeat(32);

test('an available grant can return provider guidance and later open a report without a score', async () => {
  const ready = reportStatus(testPdfGrant);
  const noScore = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-24',
    score: null, asOf: null, secured: 0, unsecured: null, inquiries: 0, bankruptcies: null, factors: [] };
  const screen = await testReportWorkspace([ready,
    { data: { reportState: 'pending' } }, ready,
    { data: { reportState: 'frozen' } }, ready,
    { data: { reportState: 'unavailable' } }, ready,
    { data: { report: { ...noScore, fileRevision: testFileRevision } } }, ready]);

  for (const progress of ['pending', 'frozen', 'unavailable']) {
    await screen.press('Button', 'Read existing test report');
    const message = screen.query('Text', creditAccess.progressMessage(progress));
    assert.equal(message.role, 'status');
    assert.equal(message.accessibilityLiveRegion, 'polite');
    assert.equal(screen.query('Button', 'Save available test PDF'), undefined);
    assert.equal(screen.query('Button', 'Request one Equifax test report'), undefined);
  }

  await screen.press('Button', 'Read existing test report');
  assert.equal(screen.query('Text', creditAccess.progressMessage('unavailable')), undefined);
  assert.ok(screen.query('Text', 'A dated VantageScore 4.0 is unavailable for this file.'));
  assert.ok(screen.query('Text', 'Provider file timestamp 2026-12-24'));
  assert.ok(screen.query('Text', 'Unavailable'));
  assert.ok(screen.query('Button', 'Save available test PDF'));
  assert.deepEqual(screen.requests.map(({ action, id }) => [action, id ?? null]), [
    ['status', null], ...Array.from({ length: 4 }, () => [['read', testPdfGrant.id], ['status', null]]).flat(),
  ]);
});

test('an available provider file separates its timestamp from an older score and saves without pulling again', async () => {
  const ready = reportStatus(testPdfGrant);
  const report = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-24',
    fileDateKind: 'updated', fileRevision: testFileRevision, score: 724, asOf: '2026-11-29', factors: [] };
  const pdf = new Blob(['%PDF-fictional\n%%EOF'], { type: 'application/pdf' });
  const screen = await testReportWorkspace([ready, { data: { report } }, ready, { data: pdf }, ready, ready], 'web');

  await screen.press('Button', 'Read existing test report');
  assert.ok(screen.query('Text', 'Provider file updated 2026-12-24'));
  assert.ok(screen.query('Text', 'VantageScore 4.0 · Score as of 2026-11-29'));
  assert.ok(screen.query('Text', 'Spinwheel made this file available under your existing test request. The file may contain older credit information.'));
  assert.ok(screen.query('Text', 'Spinwheel supplies the latest PDF for this test user. Check the bureau and date in the file. Any saved copy remains after this session closes.'));
  assert.equal(screen.query('Button', 'Request one Equifax test report'), undefined);

  await screen.press('Button', 'Save available test PDF');
  assert.equal(screen.files.length, 1);
  assert.deepEqual(screen.requests[3], {
    viewer: 'test-reader', action: 'pdf', id: testPdfGrant.id, fileRevision: testFileRevision,
  });
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'status', 'status']);
  assert.ok(screen.query('Text', 'VantageScore 4.0 · Score as of 2026-11-29'));
});

test('a provider outcome is withheld when its grant is replaced, changes bureau, or closes', async () => {
  for (const change of [{ id: 'replacement' }, { bureau: 'TransUnion' }, { phase: 'close' }]) {
    const screen = await testReportWorkspace([reportStatus(testPdfGrant), { data: { reportState: 'frozen' } },
      reportStatus({ ...testPdfGrant, ...change })]);
    await screen.press('Button', 'Read existing test report');
    assert.equal(screen.query('Text', creditAccess.progressMessage('frozen')), undefined);
    assert.equal(screen.query('Button', 'Save available test PDF'), undefined);
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status']);
  }
});

test('a report reply arriving after the reader changes starts no follow-up status check', async () => {
  const reply = Promise.withResolvers();
  const ready = reportStatus(testPdfGrant);
  const screen = await testReportWorkspace([ready, reply.promise, ready]);
  await screen.press('Button', 'Read existing test report');
  screen.reader.current = false;
  reply.resolve({ data: { report: { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0',
    reportedOn: '2026-12-24', factors: [] } } });
  await new Promise(setImmediate);
  assert.equal(screen.query('Text', 'Provider file timestamp 2026-12-24'), undefined);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read']);
});

test('a lost pull reply recovers the existing request without offering or issuing another pull', async () => {
  const verified = { ...testPdfGrant, phase: 'verified' };
  const requested = { ...testPdfGrant, phase: 'requested' };
  const screen = await testReportWorkspace([reportStatus(verified), lostReply, reportStatus(requested),
    lostReply, reportStatus(requested), { data: { reportState: 'pending' } }, reportStatus(requested)]);

  await screen.press('Button', 'Request one Equifax test report');
  assert.equal(screen.query('Text', 'Your test report was already requested. Read the existing test report to check its result.').role, 'status');
  assert.equal(screen.query('Button', 'Request one Equifax test report'), undefined);
  await screen.press('Button', 'Read existing test report');
  assert.equal(screen.query('Text', 'Couldn’t read this test report. Try reading the existing test report again.').accessibilityRole, 'alert');
  await screen.press('Button', 'Read existing test report');
  assert.equal(screen.query('Text', creditAccess.progressMessage('pending')).role, 'status');
  assert.deepEqual(screen.requests.map(({ action, id }) => [action, id ?? null]), [
    ['status', null], ['pull', verified.id], ['status', null],
    ['read', verified.id], ['status', null], ['read', verified.id], ['status', null],
  ]);
});

async function openTestPdf(platform, ...responses) {
  const ready = reportStatus(testPdfGrant);
  const report = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-24',
    fileRevision: testFileRevision, factors: [] };
  const screen = await testReportWorkspace([ready, { data: { report } }, ready, ...responses], platform);
  await screen.press('Button', 'Read existing test report');
  return screen;
}

test('a report from a worker without a supported revision remains readable with no PDF action', async () => {
  const ready = reportStatus(testPdfGrant);
  for (const fileRevision of [undefined, 'r2.' + '12'.repeat(32), testFileRevision + '\n']) {
    const report = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-24', fileRevision, factors: [] };
    const current = { ...report, reportedOn: '2026-12-25', fileRevision: testFileRevision };
    const screen = await testReportWorkspace([ready, { data: { report } }, ready, { data: { report: current } }, ready]);
    await screen.press('Button', 'Read existing test report');
    assert.ok(screen.query('Text', 'Provider file timestamp 2026-12-24'));
    assert.ok(screen.query('Text', 'PDF download is unavailable for this test report.'));
    assert.equal(screen.query('Button', 'Save available test PDF'), undefined);
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status']);
    await screen.press('Button', 'Read existing test report');
    assert.ok(screen.query('Text', 'Provider file timestamp 2026-12-25'));
    assert.ok(screen.query('Button', 'Save available test PDF'));
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'read', 'status']);
  }
});

test('manual refresh preserves the reviewed summary only for the same available grant', async () => {
  for (const change of [{}, { id: 'replacement' }, { bureau: 'TransUnion' },
    { expiresAt: '2000-01-01T00:15:00Z' }, { phase: 'close' }, { phase: 'requested' }]) {
    const screen = await openTestPdf('ios', reportStatus({ ...testPdfGrant, ...change }));
    await screen.press('Button', 'Refresh session status');
    assert.equal(Boolean(screen.query('Button', 'Save available test PDF')), Object.keys(change).length === 0);
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'status']);
  }
  const recovered = await openTestPdf('ios', lostReply, reportStatus(testPdfGrant));
  await recovered.press('Button', 'Refresh session status');
  assert.equal(recovered.query('Button', 'Save available test PDF'), undefined);
  assert.ok(recovered.query('Button', 'Read existing test report'));
  assert.deepEqual(recovered.requests.map(({ action }) => action), ['status', 'read', 'status', 'status', 'status']);
});

test('a changed file clears the old summary and saves only after reviewing the latest file', async () => {
  const ready = reportStatus(testPdfGrant);
  const newRevision = 'r1.' + '19'.repeat(32);
  const report = { bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', reportedOn: '2026-12-25', fileRevision: newRevision, factors: [] };
  const pdf = new Blob(['%PDF-fictional\n%%EOF'], { type: 'application/pdf' });
  const screen = await openTestPdf('web', { data: { pdfState: 'review-required' } }, ready,
    { data: { report } }, ready, { data: pdf }, ready, ready);

  await screen.press('Button', 'Save available test PDF');
  assert.equal(screen.files.length, 0);
  assert.equal(screen.query('Button', 'Save available test PDF'), undefined);
  assert.equal(screen.query('Text', 'Provider file timestamp 2026-12-24'), undefined);
  assert.ok(screen.query('Text', 'This test file must be reviewed again. Read the existing test report before saving a PDF.'));
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'status']);

  await screen.press('Button', 'Read existing test report');
  assert.ok(screen.query('Text', 'Provider file timestamp 2026-12-25'));
  await screen.press('Button', 'Save available test PDF');
  assert.equal(screen.files.length, 1);
  assert.deepEqual(screen.requests.filter(({ action }) => action === 'pdf').map(({ fileRevision }) => fileRevision),
    [testFileRevision, newRevision]);
});

test('a slow test PDF still has time to verify its grant before handoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = reportStatus(testPdfGrant);
  const pdf = new Blob(['%PDF-fictional\n%%EOF'], { type: 'application/pdf' });
  const settleAfter = (delay, result) => new Promise(resolve => setTimeout(() => resolve(result), delay));
  const screen = await openTestPdf('web', async () => {
    await settleAfter(11_000);
    return settleAfter(11_000, { data: pdf });
  }, () => settleAfter(11_000, ready), ready);
  screen.reader.waitForDispatch = () => settleAfter(3_000);

  await screen.press('Button', 'Save available test PDF');
  t.mock.timers.tick(11_000);
  await new Promise(setImmediate);
  t.mock.timers.tick(11_000);
  await new Promise(setImmediate);
  assert.equal(screen.signals[3].aborted, false);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'status']);
  assert.equal(screen.files.length, 0);

  t.mock.timers.tick(11_000);
  await new Promise(setImmediate);
  t.mock.timers.tick(3_000);
  await new Promise(setImmediate);
  assert.equal(screen.files.length, 1);
  assert.equal(await screen.files[0].blob.text(), '%PDF-fictional\n%%EOF');
  assert.equal(screen.requests.at(-1).action, 'status');
});

test('a stalled test PDF stops at its fetch deadline and ignores a late file', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pdf = Promise.withResolvers();
  const screen = await openTestPdf('web', pdf.promise, reportStatus(testPdfGrant));
  await screen.press('Button', 'Save available test PDF');
  t.mock.timers.tick(29_999);
  assert.equal(screen.signals[3].aborted, false);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(screen.signals[3].aborted, true);
  assert.ok(screen.query('Text', 'Couldn’t prepare this file. You can try saving the PDF again.'));
  assert.ok(screen.query('Button', 'Save available test PDF'));
  assert.ok(screen.query('Button', 'Read existing test report'));

  pdf.resolve({ data: new Blob(['%PDF-fictional\n%%EOF']) });
  await new Promise(setImmediate);
  assert.equal(screen.files.length, 0);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'status']);
});

test('losing focus during a slow test PDF cancels even a transport that ignores abort', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pdf = Promise.withResolvers();
  const screen = await openTestPdf('web', pdf.promise);
  await screen.press('Button', 'Save available test PDF');
  t.mock.timers.tick(16_000);
  assert.equal(screen.signals[3].aborted, false);

  screen.blurRoute();
  assert.equal(screen.signals[3].aborted, true);
  await new Promise(setImmediate);
  assert.equal(screen.query('Button', 'Read existing test report').disabled, false);
  pdf.resolve({ data: new Blob(['%PDF-fictional\n%%EOF']) });
  await new Promise(setImmediate);
  assert.equal(screen.files.length, 0);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf']);
});

test('the test PDF verifies its grant after file decoding and native share preparation', async () => {
  for (const platform of ['web', 'ios']) {
    const decoded = Promise.withResolvers();
    const available = Promise.withResolvers();
    const pdf = new Blob(['%PDF-fictional\n%%EOF'], { type: 'application/pdf' });
    const bytes = pdf.arrayBuffer.bind(pdf);
    pdf.arrayBuffer = async () => { await decoded.promise; return bytes(); };
    const ready = reportStatus(testPdfGrant);
    const screen = await openTestPdf(platform, { data: pdf }, ready, ready);
    screen.reader.waitForAvailability = () => available.promise;
    await screen.press('Button', 'Save available test PDF');
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf']);
    decoded.resolve();
    await new Promise(setImmediate);
    if (platform === 'ios') {
      assert.equal(screen.requests.at(-1).action, 'pdf');
      assert.equal(screen.files.length, 0);
    }
    available.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'status', 'status']);
    assert.equal(screen.files.length, 1);
    assert.equal(screen.files[0].name, 'mintea-test-credit.pdf');
    const contents = screen.files[0].blob ? await screen.files[0].blob.text() : new TextDecoder().decode(screen.files[0].bytes);
    assert.equal(contents, '%PDF-fictional\n%%EOF');
  }
});

test('the test PDF refuses a revoked or replaced grant before sharing', async () => {
  for (const latest of [
    reportStatus({ ...testPdfGrant, phase: 'close' }),
    reportStatus({ ...testPdfGrant, id: 'replacement' }),
    lostReply,
  ]) {
    const screen = await openTestPdf('ios', { data: new Blob(['%PDF-fictional']) }, latest, reportStatus(testPdfGrant));
    await screen.press('Button', 'Save available test PDF');
    assert.equal(screen.files.length, 0);
    assert.equal(screen.query('Button', 'Save available test PDF'), undefined);
  }
});

test('an interruption after PDF verification blocks the last browser click or native share', async () => {
  for (const [platform, interrupt] of [
    ['web', screen => screen.blurWindow()],
    ['web', screen => { screen.changeVisibility('hidden'); screen.changeVisibility('visible'); }],
    ['web', screen => screen.pageHidden()],
    ['web', screen => screen.blurRoute()],
    ['web', screen => screen.changeHousehold()],
    ['web', screen => { screen.reader.current = false; }],
    ['ios', screen => { screen.changeAppState(false); screen.changeAppState(true); }],
    ['ios', screen => { screen.reader.resume++; }],
    ['ios', screen => { screen.reader.locked = true; }],
  ]) {
    const dispatch = Promise.withResolvers();
    const queued = Promise.withResolvers();
    const screen = await openTestPdf(platform, { data: new Blob(['%PDF-fictional']) }, reportStatus(testPdfGrant));
    screen.reader.waitForDispatch = () => { queued.resolve(); return dispatch.promise; };
    await screen.press('Button', 'Save available test PDF');
    await queued.promise;
    assert.equal(screen.requests.at(-1).action, 'status');
    interrupt(screen);
    dispatch.resolve();
    await new Promise(setImmediate);
    assert.equal(screen.files.length, 0);
    assert.equal(screen.requests.length, 5);
  }
});

test('a user can revoke during PDF preparation even when its download ignores cancellation', async () => {
  const pdf = Promise.withResolvers();
  const screen = await openTestPdf('web', pdf.promise, { data: { done: true } }, reportStatus({ phase: 'off', mode: 'spinwheel-sandbox' }));
  await screen.press('Button', 'Save available test PDF');
  assert.equal(screen.signals.at(-1).aborted, false);
  await screen.press('Button', 'Revoke and close test access');
  assert.equal(screen.signals[3].aborted, true);
  pdf.resolve({ data: new Blob(['%PDF-fictional']) });
  await new Promise(setImmediate);
  assert.deepEqual(screen.requests.map(({ action }) => action), ['status', 'read', 'status', 'pdf', 'revoke', 'status']);
  assert.equal(screen.files.length, 0);
  assert.ok(screen.query('Text', 'Report access revoked and the temporary connection removed.'));
});

async function creditRoute({ platform = 'ios', timezone, initialRead } = {}) {
  const state = [];
  const refs = [];
  const layouts = [];
  const callbacks = [];
  const nextLayouts = [];
  const profileOptions = [];
  let dayEffect;
  let stopDayEffect;
  const reads = [];
  const writes = [];
  const files = [];
  const handoffs = [];
  const focus = [];
  const reader = { timezone: timezone ?? 'UTC', read: initialRead, journal: initial, availability: Promise.resolve(), current: true, online: true,
    focused: true, visible: true, appState: 'active', locked: false, scope: {}, resume: 0 };
  const clock = timezone ? Date : class extends Date {
    constructor(...args) { super(...(args.length ? args : [initial.today + 'T20:00:00Z'])); }
  };
  const browserDocument = Object.defineProperty(Object.assign(new EventTarget(), {
    body: { appendChild() {} },
    removeEventListener(type, listener, options) {
      // Match the DOM's boolean capture handling in Node's EventTarget fixture.
      const normalized = typeof options === 'boolean' ? { capture: options } : options;
      EventTarget.prototype.removeEventListener.call(this, type, listener, normalized);
    },
    createElement(tag) {
      assert.equal(tag, 'a');
      return {
        click() { files.push({ name: this.download, blob: resolveObjectURL(this.href) }); },
        remove() {},
      };
    },
  }), 'visibilityState', { get: () => reader.visible ? 'visible' : 'hidden' });
  const browserWindow = Object.assign(new EventTarget(), {
    setTimeout(cleanup) {
      reader.afterFileHandoff?.();
      cleanup();
    },
  });
  const device = { get appState() { return reader.appState; }, get nativeResumeGeneration() { return reader.resume; },
    getSnapshot: () => ({ appState: reader.appState, locked: reader.locked, nativeResumeGeneration: reader.resume }) };
  let stateIndex;
  let refIndex;
  let layoutIndex;
  let callbackIndex;
  let renderingAccess = false;
  let updateAccess = false;
  let accessLayout;
  let nextAccessLayout;
  let scene;
  const node = (type, props, key) => ({ type, props, key });
  const journalApi = load('../packages/core/src/db/creditJournal.ts', { '../domain/creditJournal': journalDomain });
  const client = { rpc(name, input) {
    return { async abortSignal(signal) {
      if (name === 'read_credit_journal') {
        reads.push(input.p_viewer);
        return reader.read ? reader.read(signal) : { status: 200, error: null, data: reader.journal };
      }
      writes.push([name, input]);
      return reader.write ? reader.write(signal) : { status: 200, error: null };
    } };
  } };
  const routeEvents = new EventTarget();
  const route = { isFocused: () => reader.focused, addListener(event, listener) {
    routeEvents.addEventListener(event, listener);
    return () => routeEvents.removeEventListener(event, listener);
  } };
  const membership = { revision: 0, status: 'ready' };
  const accessEvents = new EventTarget();
  const monitor = { getSnapshot: () => membership, subscribe(listener) {
    accessEvents.addEventListener('change', listener);
    return () => accessEvents.removeEventListener('change', listener);
  } };
  const requestDeadline = load('../apps/mintea/lib/requestDeadline.ts', {});
  const reportingDate = load('../apps/mintea/lib/useReportingDate.ts', { react: {}, 'react-native': {}, '@mintea/core': {} });
  const fileHandoff = load('../apps/mintea/lib/fileHandoff.ts', { './requestDeadline': requestDeadline }, browserDocument, browserWindow);
  const { prepareFileHandoff } = fileHandoff;
  const webDownload = load('../apps/mintea/lib/webDownload.ts', {
    './webAuthStorage': { async withBrowserAuthLock(handoff) {
      await reader.waitForFileLock?.();
      return handoff();
    } },
  }, browserDocument, browserWindow);
  const { saveTextFile } = platform === 'web' ? load('../apps/mintea/lib/saveFile.web.ts', {
    './webDownload': webDownload,
    './fileHandoff': fileHandoff,
  }) : load('../apps/mintea/lib/saveFile.ts', {
    './nativeFiles': {
      async sharePrivateFile(name, contents, mime, { isCurrent, verifyBeforeHandoff, handoff }) {
        await prepareFileHandoff(async signal => {
          await reader.availability;
          if (!signal.aborted && isCurrent()) await verifyBeforeHandoff?.(signal);
        }, handoff);
        if (!isCurrent() || handoff.signal.aborted) return false;
        handoff.onHandoff();
        files.push({ name, contents, mime });
        await reader.openShare?.();
        return true;
      },
    },
  });
  const { default: Credit } = load('../apps/mintea/app/credit.tsx', {
    react: {
      useRef(value) {
        const index = refIndex++;
        return refs[index] ??= { current: value };
      },
      useState(value) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof value === 'function' ? value() : value;
        return [state[index], next => {
          state[index] = typeof next === 'function' ? next(state[index]) : next;
          if (renderingAccess) updateAccess = true;
        }];
      },
      useCallback(callback, deps) {
        const index = callbackIndex++;
        const previous = callbacks[index];
        if (previous?.deps.every((value, i) => Object.is(value, deps[i]))) return previous.callback;
        callbacks[index] = { callback, deps };
        return callback;
      },
      useLayoutEffect(effect, deps) {
        if (renderingAccess) nextAccessLayout = { effect, deps };
        else {
          const index = layoutIndex++;
          if (!layouts[index]?.deps.every((value, i) => Object.is(value, deps[i]))) nextLayouts.push({ index, effect, deps });
        }
      },
      useEffect(effect) {
        if (!renderingAccess) dayEffect = effect;
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': {
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => focus.push([target, event]) },
      AppState: { get currentState() { return reader.appState; } }, Platform: { OS: platform }, ScrollView: 'ScrollView', Text: 'Text', View: 'View',
    },
    '@tanstack/react-query': {
      useQuery: (options) => {
        profileOptions.push(options);
        return { data: { id: reader.profileId ?? initial.userId, timezone: reader.timezone },
          dataUpdatedAt: reader.profileUpdatedAt ?? 1,
          isSuccess: !reader.profileError, isFetching: !!reader.profileFetching, isStale: !!reader.profileStale,
          refetch: () => reader.refetchProfile?.() };
      },
      onlineManager: { isOnline: () => reader.online },
    },
    'expo-router': { useIsFocused: () => reader.focused, useNavigation: () => route },
    '@mintea/core': { ...journalDomain, ...journalApi, profileQuery() {}, tryToIsoDateInTimeZone },
    '../components/accounts/CardPaymentWhatIf': { CardPaymentWhatIf: 'CardPaymentWhatIf' },
    '../components/cardSchedules/CardActivityPlanner': { CardActivityPlanner: 'CardActivityPlanner' },
    '../components/credit/CreditReportSession': { CreditReportSession: 'CreditReportSession' },
    '../components/credit/CreditReports': { CreditReports: 'CreditReports' },
    '../components/credit/CreditScores': { CreditScores: 'CreditScores', CreditScoreHelp: 'CreditScoreHelp' },
    '../components/credit/creditDraft': { createCreditDraft },
    '../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../components/ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Loading: 'Loading', ModalHeader: 'ModalHeader', Screen: 'Screen' },
    '../lib/auth': { useAuth: () => {
      const scope = reader.scope;
      return { client, queryViewer: initial.userId, session: { user: { id: initial.userId } }, sessionScope: scope,
        isCurrentSession: () => reader.current && scope === reader.scope };
    } },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ managed: true, monitor, ...membership }) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width: 320, fontScale: 1 }) },
    '../lib/deviceLock': { useDeviceLock: () => device },
    '../lib/deviceLockState': { deviceLockCoversSession: (lock) => Boolean(lock.locked) },
    '../lib/fileHandoff': fileHandoff,
    '../lib/requestDeadline': requestDeadline,
    '../lib/saveFile': { saveTextFile(...args) {
      handoffs.push(args[5]);
      return saveTextFile(...args);
    } },
    '../lib/useDismiss': { useDismiss: () => () => {} },
    '../lib/useReportingDate': reportingDate,
  }, browserDocument, browserWindow, clock);

  function close() {
    stopDayEffect?.();
    stopDayEffect = undefined;
    layouts.splice(0).forEach(({ cleanup }) => cleanup?.());
  }

  function render() {
    let next;
    do {
      stateIndex = 0;
      refIndex = 0;
      updateAccess = false;
      renderingAccess = true;
      const access = Credit().props.children;
      next = access.type(access.props);
      renderingAccess = false;
    } while (updateAccess);
    if (nextAccessLayout && (!accessLayout ||
      nextAccessLayout.deps.some((value, index) => value !== accessLayout.deps[index]))) {
      accessLayout?.dispose?.();
      accessLayout = { ...nextAccessLayout, dispose: nextAccessLayout.effect() };
    }

    const replaced = scene?.key !== next?.key;
    if (replaced) {
      close();
      state.length = stateIndex;
      refs.length = refIndex;
      callbacks.length = 0;
    }
    scene = next;
    if (!scene) return null;
    layoutIndex = callbackIndex = 0;
    nextLayouts.length = 0;
    const body = scene.type(scene.props);
    for (const { index, effect, deps } of nextLayouts) {
      layouts[index]?.cleanup?.();
      layouts[index] = { deps, cleanup: effect() };
    }
    stopDayEffect?.();
    stopDayEffect = dayEffect?.();
    return body;
  }
  const find = (type) => findProps(render(), element => element.type === type);
  const scores = () => find('CreditScores');
  const refresh = async () => {
    find('ModalHeader').action.onPress();
    await new Promise(setImmediate);
  };
  render();
  await new Promise(setImmediate);
  return { reader, reads, writes, files, handoffs, focus, scores, find, refresh, render, close, profileOptions, scene: () => scene,
    calendar: t => mountPlanner(t, {
      platform, getProps: () => find('CardActivityPlanner'), saveTextFile, watchBrowserFileHandoff: fileHandoff.watchBrowserFileHandoff,
    }),
    browserBlur: () => browserWindow.dispatchEvent(new Event('blur')),
    pageHide: () => browserWindow.dispatchEvent(new Event('pagehide')),
    routeBlur: () => routeEvents.dispatchEvent(new Event('blur')),
    changeAccess(next) {
      Object.assign(membership, next);
      accessEvents.dispatchEvent(new Event('change'));
    },
    changeVisibility(visible) {
      reader.visible = visible;
      browserDocument.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

const manualDraft = { kind: 'score', original: { id: original.id, revision: original.revision },
  fields: { bureau: original.bureau, model: original.model, date: original.asOf, score: '735' } };

test('free card planning on Credit requires no reporting time zone or payment method', async t => {
  for (const platform of ['web', 'ios', 'android']) {
    const route = await creditRoute({ platform, timezone: 'Not/A_Zone' });
    t.after(route.close);
    route.reader.profileError = true;
    assert.ok(route.find('CardActivityPlanner').prepareHandoff()());
    assert.equal(route.find('CardScheduleLab'), undefined);
    assert.deepEqual(route.reads, []);
    assert.deepEqual(route.writes, []);
  }
});

test('Credit keeps the calendar draft through native resume and clears it on navigation or sign-in change', async t => {
  const route = await creditRoute({ platform: 'android' });
  t.after(route.close);
  const draft = { expanded: true, months: 6, first: '2028-02-29', prepared: { key: 'preview', content: 'calendar' } };
  const planner = () => route.find('CardActivityPlanner');
  planner().draftState[1](draft);
  const ready = planner().prepareHandoff();
  route.reader.appState = 'background';
  assert.equal(planner(), undefined);
  assert.equal(ready(), false);
  route.reader.appState = 'active';
  route.reader.resume++;
  assert.strictEqual(planner().draftState[0], draft);
  assert.equal(ready(), false);

  const revisit = planner().prepareHandoff();
  assert.equal(revisit(), true);
  route.routeBlur();
  assert.equal(revisit(), false);
  assert.equal(planner().draftState[0], null);
  planner().draftState[1](draft);
  const oldSignIn = planner().prepareHandoff();
  route.reader.scope = {};
  assert.equal(oldSignIn(), false);
  assert.equal(planner().draftState[0], null);
});

test('Credit checks the live device lock and retires handoffs on page exit before React updates', async t => {
  const native = await creditRoute({ platform: 'ios' });
  t.after(native.close);
  const unlocked = native.find('CardActivityPlanner').prepareHandoff();
  assert.equal(unlocked(), true);
  native.reader.locked = true;
  assert.equal(unlocked(), false);
  native.reader.locked = false;
  native.reader.resume++;
  assert.equal(unlocked(), false);
  assert.equal(native.find('CardActivityPlanner').prepareHandoff()(), true);

  const web = await creditRoute({ platform: 'web' });
  t.after(web.close);
  const visible = web.find('CardActivityPlanner').prepareHandoff();
  assert.equal(visible(), true);
  web.pageHide();
  assert.equal(visible(), false);
});

test('web Credit supports keyboard calendar controls, downloads generic events and retires a download after access loss', async t => {
  const route = await creditRoute({ platform: 'web', timezone: 'Not/A_Zone' });
  t.after(route.close);
  route.reader.profileError = true;
  const planner = route.calendar(t);
  const open = 'Plan free reminders', download = 'Download reminders';
  assert.equal(planner.button(open).expanded, false);
  await planner.press(open);
  assert.equal(planner.button('Close planner').expanded, true);
  assert.deepEqual(planner.focus.at(-1), ['Choose your check-ins', 'focus']);
  assert.ok(planner.match(props => props.accessibilityRole === 'header' && props.children === 'Choose your check-ins'));
  assert.deepEqual(planner.radios().map(choice => choice.tabIndex), [-1, 0, -1, -1]);
  assert.equal(planner.frequencyKey('ArrowLeft'), true);
  assert.deepEqual(planner.focus.at(-1), ['Monthly', 'focus']);
  assert.equal(planner.radios().find(choice => choice.accessibilityState.checked).accessibilityLabel, 'Monthly');
  assert.deepEqual(planner.radios().map(choice => choice.tabIndex), [0, -1, -1, -1]);

  planner.field().onChange('2028-01-24');
  assert.match(planner.field().error, /after today/);
  assert.equal(planner.button(download).disabled, true);
  planner.field().onChange('2028-01-31');
  await planner.press(download);
  assert.equal(route.files.length, 1);
  assert.equal(route.files[0].name, 'mintea-personal-check-ins.ics');
  assert.match(route.files[0].blob.type, /^text\/calendar/);
  const content = await route.files[0].blob.text();
  assert.equal(content.match(/SUMMARY:Personal check-in/g).length, 12);
  assert.match(content, /DTSTART;VALUE=DATE:20280229/);
  assert.doesNotMatch(content, /score|bill|issuer|charge|payment|VALARM/i);
  assert.match(planner.status().children, /Download started/);
  assert.equal(planner.status()['aria-live'], 'polite');

  planner.escape();
  assert.equal(planner.button(open).expanded, false);
  assert.deepEqual(planner.focus.at(-1), [open, 'focus']);
  await planner.press(open);
  const waiting = Promise.withResolvers();
  route.reader.waitForFileLock = () => waiting.promise;
  await planner.press(download);
  assert.equal(planner.button(download).disabled, true);
  route.reader.current = false;
  assert.equal(planner.button(download), undefined);
  waiting.resolve();
  await new Promise(setImmediate);
  assert.equal(route.files.length, 1);
  assert.deepEqual(route.reads, []);
  assert.deepEqual(route.writes, []);
});

for (const platform of ['ios', 'android']) {
  test(platform + ' Credit shares generic events, announces a late chooser error and cancels a stale retry', async t => {
    const route = await creditRoute({ platform, timezone: 'Not/A_Zone' });
    t.after(route.close);
    const planner = route.calendar(t);
    const share = 'Save or share reminders';
    await planner.press('Plan free reminders');
    assert.equal(planner.button('Close planner').expanded, true);
    assert.deepEqual(planner.focus.at(-1), ['Choose your check-ins', 'focus']);
    assert.equal(planner.radios().find(choice => choice.accessibilityState.checked).accessibilityLabel, 'Every 3 months');
    const chooser = Promise.withResolvers();
    route.reader.openShare = () => chooser.promise;
    await planner.press(share);
    assert.equal(route.files.length, 1);
    assert.equal(route.files[0].name, 'mintea-personal-check-ins.ics');
    assert.equal(route.files[0].mime, 'text/calendar');
    assert.equal(route.files[0].contents.match(/SUMMARY:Personal check-in/g).length, 4);
    assert.equal(planner.status().children, '');
    route.reader.appState = 'background';
    planner.appState('background');
    assert.equal(planner.button(share), undefined);
    route.reader.appState = 'active';
    planner.appState('active');
    route.reader.resume++;
    assert.equal(planner.button(share).disabled, true);
    chooser.reject(new Error('Fictional chooser error'));
    await new Promise(setImmediate);
    assert.match(planner.status().children, /Couldn’t share the calendar file/);
    assert.equal(planner.status().accessibilityLiveRegion, 'polite');
    assert.deepEqual(planner.announcements, platform === 'ios'
      ? [{ message: planner.status().children, options: { queue: true } }]
      : []);
    assert.equal(planner.button(share).disabled, false);

    const preparing = Promise.withResolvers();
    route.reader.availability = preparing.promise;
    await planner.press(share);
    route.reader.current = false;
    assert.equal(planner.button(share), undefined);
    preparing.resolve();
    await new Promise(setImmediate);
    assert.equal(route.files.length, 1);
    assert.deepEqual(route.reads, []);
    assert.deepEqual(route.writes, []);
  });
}

test('a reporting zone change updates both date limits and keeps the dates the user entered', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T20:00:00Z') });
  const route = await creditRoute({ platform: 'web', timezone: 'America/Los_Angeles' });
  t.after(route.close);
  const { refetchOnMount, refetchOnWindowFocus, refetchOnReconnect, refetchInterval } = route.profileOptions.at(-1);
  assert.deepEqual([refetchOnMount, refetchOnWindowFocus, refetchOnReconnect, refetchInterval], ['always', 'always', 'always', 300_000]);
  const scores = workspace(route.scores().journal);
  await scores.press('Pressable', 'Add for another bureau or model');
  scores.query('DateInput', 'Score date').onChange('2026-12-22');
  scores.query('Field', 'Credit score').onChangeText('732');
  const reports = reportWorkspace();
  await reports.press('Edit Equifax review date');
  reports.query('DateInput', 'Report review date').onChange('2026-12-23');
  route.reader.timezone = 'America/New_York';
  route.render();
  assert.deepEqual(route.reads, ['reader']);
  route.reader.timezone = 'Pacific/Kiritimati';
  route.reader.journal = { ...initial, today: '2026-12-25' };
  route.render();
  await new Promise(setImmediate);
  assert.deepEqual(route.reads, ['reader', 'reader']);
  scores.props.journal = route.scores().journal;
  reports.props.journal = route.find('CreditReports').journal;
  for (const [screen, label, date] of [[scores, 'Score date', '2026-12-22'], [reports, 'Report review date', '2026-12-23']]) {
    const field = screen.query('DateInput', label);
    assert.equal(field.max, '2026-12-25');
    assert.equal(field.today, '2026-12-25');
    assert.equal(field.value, date);
  }
  assert.equal(scores.query('Field', 'Credit score').value, '732');
  route.reader.timezone = 'America/Los_Angeles';
  route.reader.journal = initial;
  route.render();
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-24');
  assert.equal(route.reads.length, 3);
  assert.deepEqual(route.writes, []);
});

test('a stale reporting profile retires a pending journal read before a new zone can enable writes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T20:00:00Z') });
  const route = await creditRoute({ timezone: 'America/Los_Angeles' });
  t.after(route.close);
  const previous = Promise.withResolvers();
  let previousSignal;
  route.reader.read = (signal) => { previousSignal = signal; return previous.promise; };
  const commit = route.scores().commit;
  await route.refresh();
  assert.equal(route.reads.length, 2);

  route.reader.profileStale = true;
  route.reader.profileFetching = true;
  route.render();
  assert.equal(previousSignal.aborted, true);
  assert.equal(route.scores().refreshNeeded.pending, true);
  await assert.rejects(commit({ action: 'remove', original }), /Check your latest credit history/);

  const next = Promise.withResolvers();
  route.reader.read = () => next.promise;
  route.reader.timezone = 'Pacific/Kiritimati';
  route.reader.profileStale = false;
  route.reader.profileFetching = false;
  route.render();
  assert.equal(route.reads.length, 3);
  previous.resolve({ status: 200, error: null, data: { ...initial, entries: [{ ...original, score: 800 }] } });
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.entries[0].score, original.score);
  assert.equal(route.scores().refreshNeeded.pending, true);
  next.resolve({ status: 200, error: null, data: { ...initial, today: '2026-12-25' } });
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-25');
  assert.equal(route.scores().refreshNeeded, null);
  assert.deepEqual(route.writes, []);
});

test('an unchanged device day retries after clock skew until the server date catches up', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  t.mock.method(performance, 'now', () => Date.now());
  const route = await creditRoute({ timezone: 'UTC' });
  t.after(route.close);
  route.render();
  assert.equal(route.reads.length, 1);
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-24');
  assert.equal(route.reads.length, 2);
  t.mock.timers.tick(270_000);
  assert.equal(route.reads.length, 2);
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-24');
  assert.equal(route.reads.length, 3);

  route.reader.journal = { ...initial, today: '2026-12-25' };
  t.mock.timers.tick(270_000);
  assert.equal(route.reads.length, 3);
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-25');
  assert.equal(route.scores().refreshNeeded, null);
  assert.equal(route.reads.length, 4);
  t.mock.timers.tick(300_000);
  assert.equal(route.reads.length, 4);

  route.reader.timezone = 'Invalid/Zone';
  route.render();
  route.reader.profileId = 'another reader';
  route.reader.timezone = 'Pacific/Kiritimati';
  route.render();
  t.mock.timers.tick(60_000);
  assert.equal(route.reads.length, 4);
  assert.deepEqual(route.writes, []);
});

test('a score selected with Today just before the first midnight check stays in the draft', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ platform: 'web', timezone: 'UTC' });
  t.after(route.close);
  const score = workspace();
  Object.assign(score.props, route.scores());
  await score.press('Pressable', 'Add another score for Experian · FICO Score 8');
  score.query('Field', 'Credit score').onChangeText('735');

  t.mock.timers.tick(11_000);
  route.reader.journal = { ...initial, today: '2026-12-25' };
  const date = score.query('DateInput', 'Score date');
  assert.equal(date.today, '2026-12-24');
  date.onChooseToday(date.today);
  assert.equal(route.reads.length, 1);
  await score.press('Button', 'Save score');

  assert.deepEqual(route.writes, []);
  assert.ok(score.query('Button', 'Check latest'));
  assert.equal(score.query('DateInput', 'Score date').value, '2026-12-24');
  assert.equal(score.query('Field', 'Credit score').value, '735');

  route.changeVisibility(false);
  assert.equal(route.render(), null);
  route.changeVisibility(true);
  route.render();
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-25');
  assert.deepEqual(route.scores().restored, { kind: 'score', original: null,
    fields: { bureau: 'Experian', model: 'FICO_SCORE_8', date: '2026-12-24', score: '735', usesToday: true } });
  assert.deepEqual(route.writes, []);
});

async function enterTodayFollowUp(screen, score) {
  await screen.press('Pressable', 'Add another score for Experian · FICO Score 8');
  screen.query('Field', 'Credit score').onChangeText(String(score));
  const date = screen.query('DateInput', 'Score date');
  date.onChooseToday(date.today);
  await screen.press('Button', 'Save score');
}

test('a lost Today score reply is recognized after midnight without another write', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ platform: 'web', timezone: 'UTC' });
  t.after(route.close);
  const saved = { ...original, id: 'saved-follow-up', score: 735, asOf: initial.today };
  route.reader.write = async () => {
    route.reader.journal = { ...initial, entries: [...initial.entries, saved] };
    throw new Error('The score save reply was lost');
  };

  const form = workspace();
  Object.assign(form.props, route.scores());
  await enterTodayFollowUp(form, saved.score);
  assert.ok(form.query('Button', 'Check latest'));
  assert.deepEqual(route.writes, [['save_credit_entry', { p_viewer: 'reader', p_bureau: 'Experian', p_model: 'FICO_SCORE_8',
    p_score: saved.score, p_as_of: saved.asOf, p_id: null, p_revision: null }]]);

  t.mock.timers.tick(11_000);
  route.reader.journal = { ...route.reader.journal, today: '2026-12-25' };
  await form.press('Button', 'Check latest');
  Object.assign(form.props, route.scores());
  assert.equal(form.query('BudgetDialog', undefined).title, 'Review saved score');
  assert.ok(form.query('Text', 'You already recorded this score for the selected bureau, model and date.'));
  assert.ok(form.query('Text', 'Experian · FICO Score 8 · 2026-12-24'));
  assert.ok(form.query('Text', 'Saved score 735'));
  assert.equal(form.query('Button', 'Save score'), undefined);
  await form.press('Button', 'Done');
  assert.equal(form.query('BudgetDialog', undefined), undefined);
  assert.deepEqual(route.reads, ['reader', 'reader', 'reader']);
  assert.equal(route.writes.length, 1);
});

test('a delayed midnight score check cannot restore a result into another sign-in', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ platform: 'web', timezone: 'UTC' });
  t.after(route.close);
  const saved = { ...original, id: 'saved-follow-up', score: 735, asOf: initial.today };
  route.reader.write = async () => { throw new Error('The score save reply was lost'); };
  const form = workspace();
  Object.assign(form.props, route.scores());
  await enterTodayFollowUp(form, saved.score);
  t.mock.timers.tick(11_000);
  const reply = Promise.withResolvers();
  const started = Promise.withResolvers();
  route.reader.read = (signal) => { started.resolve(signal); return reply.promise; };
  const checking = form.press('Button', 'Check latest');
  const signal = await started.promise;

  const oldScene = route.scene().key;
  const replacementJournal = { ...initial, today: '2026-12-25' };
  route.reader.read = undefined;
  route.reader.journal = replacementJournal;
  route.reader.scope = {};
  assert.equal(route.scores(), undefined);
  assert.notEqual(route.scene().key, oldScene);
  assert.equal(signal.aborted, true);
  reply.resolve({ status: 200, error: null, data: { ...replacementJournal, entries: [...initial.entries, saved] } });
  await checking;

  assert.equal(route.scores().restored, undefined);
  assert.deepEqual(route.scores().journal, replacementJournal);
  assert.ok(form.query('Button', 'Check latest'));
  assert.equal(form.query('Button', 'Done'), undefined);
  assert.equal(route.writes.length, 1);
});

test('midnight recovery keeps a conflicting Today entry and a changed original in review', async () => {
  const conflict = { ...original, id: 'occupied-follow-up', asOf: initial.today, score: 710 };
  const added = workspace();
  await enterTodayFollowUp(added, 735);
  added.fresh.data = { ...initial, today: '2026-12-25', entries: [original, conflict] };
  await added.press('Button', 'Check latest');

  assert.equal(added.query('BudgetDialog', undefined).title, 'Review saved score');
  assert.ok(added.query('Text', 'Saved score 710'));
  assert.ok(added.query('Text', 'Entered score 735'));
  assert.equal(added.query('Button', 'Save score'), undefined);
  assert.equal(added.writes.length, 1);

  const edited = workspace();
  await edited.press('Pressable', 'Edit score 700 on 2026-12-01');
  edited.query('Field', 'Credit score').onChangeText('735');
  const date = edited.query('DateInput', 'Score date');
  date.onChooseToday(date.today);
  await edited.press('Button', 'Save changes');
  edited.fresh.data = { ...initial, today: '2026-12-25', entries: [{ ...original, revision: 2, score: 715 }] };
  await edited.press('Button', 'Check latest');
  assert.ok(edited.query('Button', 'Keep my score draft'));
  assert.equal(edited.query('Button', 'Save changes').disabled, true);
  assert.equal(edited.query('Field', 'Credit score').value, '735');
  assert.equal(edited.query('DateInput', 'Score date').value, initial.today);
  assert.equal(edited.writes.length, 1);
});

test('a historical score saves the selected date when the reporting day rolls over', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ timezone: 'UTC' });
  t.after(route.close);
  const commit = route.scores().commit;
  t.mock.timers.tick(11_000);
  route.reader.journal = { ...initial, today: '2026-12-25' };
  await commit({ action: 'save', input: { score: 735, asOf: '2026-12-24', bureau: 'Experian', model: 'FICO_SCORE_8' }, original: null });
  assert.deepEqual(route.writes, [['save_credit_entry', { p_viewer: 'reader', p_bureau: 'Experian', p_model: 'FICO_SCORE_8',
    p_score: 735, p_as_of: '2026-12-24', p_id: null, p_revision: null }]]);
});

test('Today rechecks the server during the polling backoff while the same explicit date can still be saved', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ timezone: 'UTC' });
  t.after(route.close);
  route.render();
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(route.reads.length, 2);
  assert.equal(route.scores().journal.today, '2026-12-24');
  assert.equal(route.scores().refreshNeeded, null);

  const form = workspace();
  Object.assign(form.props, route.scores());
  await form.press('Pressable', 'Add another score for Experian · FICO Score 8');
  form.query('Field', 'Credit score').onChangeText('736');
  const date = form.query('DateInput', 'Score date');
  date.onChooseToday(date.today);
  route.reader.journal = { ...initial, today: '2026-12-25' };

  await form.press('Button', 'Save score');
  assert.equal(route.reads.length, 3);
  assert.deepEqual(route.writes, []);
  assert.equal(form.query('DateInput', 'Score date').value, '2026-12-24');
  await form.press('Button', 'Check latest');
  Object.assign(form.props, route.scores());
  form.query('DateInput', 'Score date').onChange('2026-12-24');
  await form.press('Button', 'Save score');
  assert.deepEqual(route.writes, [['save_credit_entry', { p_viewer: 'reader', p_bureau: 'Experian', p_model: 'FICO_SCORE_8',
    p_score: 736, p_as_of: '2026-12-24', p_id: null, p_revision: null }]]);
});

test('a report review using the previous Today requires confirmation after checking the new day', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  const route = await creditRoute({ timezone: 'UTC' });
  t.after(route.close);
  const report = reportWorkspace();
  Object.assign(report.props, route.find('CreditReports'), { navigation: { expanded: 'Equifax' } });
  await report.press('Add Equifax review date');
  assert.equal(report.query('DateInput', 'Report review date').value, '2026-12-24');
  await report.press('Review date change');

  t.mock.timers.tick(11_000);
  route.reader.journal = { ...initial, today: '2026-12-25' };
  await report.press('Save date');
  assert.deepEqual(route.writes, []);

  await report.press('Check latest');
  Object.assign(report.props, route.find('CreditReports'));
  assert.equal(report.props.journal.today, '2026-12-25');
  assert.ok(report.query('Text', 'Save 2026-12-24 as your review date?'));
  await report.press('Save date');
  assert.deepEqual(route.writes, [['set_credit_review_date', { p_viewer: 'reader', p_bureau: 'Equifax',
    p_reviewed_on: '2026-12-24', p_expected_revision: 0 }]]);
});

test('a skew retry cannot replace a journal read under a newer check of the same reporting zone', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.parse('2026-12-24T23:59:50Z') });
  t.mock.method(performance, 'now', () => Date.now());
  const route = await creditRoute({ timezone: 'UTC' });
  t.after(route.close);
  route.render();
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-24');
  assert.equal(route.reads.length, 2);

  const obsolete = Promise.withResolvers();
  let obsoleteSignal;
  route.reader.read = (signal) => { obsoleteSignal = signal; return obsolete.promise; };
  t.mock.timers.tick(300_000);
  assert.equal(route.reads.length, 3);
  assert.equal(obsoleteSignal.aborted, false);

  // A fast profile check can finish before the workspace renders its fetching state.
  route.reader.journal = { ...initial, today: '2026-12-25' };
  route.reader.read = undefined;
  route.reader.profileUpdatedAt = 2;
  route.render();
  assert.equal(obsoleteSignal.aborted, true);
  route.render();
  await new Promise(setImmediate);
  assert.equal(route.reads.length, 4);
  assert.equal(route.scores().journal.today, '2026-12-25');

  obsolete.resolve({ status: 200, error: null, data: initial });
  await new Promise(setImmediate);
  assert.equal(route.scores().journal.today, '2026-12-25');
  assert.equal(route.scores().refreshNeeded, null);
  t.mock.timers.tick(300_000);
  assert.deepEqual(route.reads, ['reader', 'reader', 'reader', 'reader']);
  assert.deepEqual(route.writes, []);
});

test('native score entry explains app switching and clears unsaved fields while away', async () => {
  const notice = 'Have the score, bureau, model and date ready. Switching apps clears unsaved score entries.';
  assert.equal(workspace().query('Text', notice), undefined);
  for (const platform of ['ios', 'android']) {
    const screen = await creditRoute({ platform });
    const scores = workspace(screen.scores().journal, { rememberDraft: screen.scores().rememberDraft }, platform);
    assert.ok(scores.query('Text', notice));
    assert.equal(scores.query('Field', 'Credit score'), undefined);
    await scores.press('Pressable', 'Add another score for Experian · FICO Score 8');
    scores.query('Field', 'Credit score').onChangeText('735');
    assert.equal(scores.query('Field', 'Credit score').value, '735');

    screen.reader.appState = 'background';
    assert.equal(screen.render(), null);
    screen.reader.appState = 'active';
    screen.reader.resume++;
    await screen.refresh();
    assert.equal(screen.scores().restored, undefined);
    const reopened = workspace(screen.scores().journal, {}, platform);
    await reopened.press('Pressable', 'Add for another bureau or model');
    assert.equal(reopened.query('Field', 'Credit score').value, '');
    assert.deepEqual(screen.writes, []);
    screen.close();
  }
});

test('a brief web tab switch restores only manual fields after a fresh journal read', async () => {
  const screen = await creditRoute({ platform: 'web' });
  screen.scores().rememberDraft(manualDraft);
  screen.changeVisibility(false);
  assert.equal(screen.render(), null);
  const read = Promise.withResolvers();
  screen.reader.read = () => read.promise;
  screen.changeVisibility(true);
  assert.equal(screen.scores(), undefined);
  read.resolve({ status: 200, error: null, data: initial });
  await new Promise(setImmediate);
  assert.deepEqual(screen.scores().restored, manualDraft);
  assert.equal(screen.find('CreditReports').restored, undefined);
  assert.deepEqual(screen.reads, ['reader', 'reader']);
  assert.deepEqual(screen.writes, []);
  screen.close();
});

test('a brief web tab switch restores the explicit unknown model in score drafts', async () => {
  for (const editing of [false, true]) {
    const screen = await creditRoute({ platform: 'web' });
    try {
      const continuity = { rememberDraft: value => screen.scores().rememberDraft(value) };
      const scores = workspace(initial, continuity);
      const open = editing ? 'Edit score 700 on 2026-12-01' : 'Add another score for Experian · FICO Score 8';
      const save = editing ? 'Save changes' : 'Save score';
      await scores.press('Pressable', open);
      scores.query('CreditOptions', 'Scoring model').change('other');
      scores.query('Field', 'Credit score').onChangeText('735');
      scores.query('DateInput', 'Score date').onChange('2026-12-18');
      assert.equal(scores.query('Button', save).disabled, true);

      screen.changeVisibility(false);
      assert.equal(screen.render(), null);
      screen.changeVisibility(true);
      assert.equal(screen.scores(), undefined);
      await new Promise(setImmediate);
      const reopened = workspace(initial, { ...continuity, restored: screen.scores().restored });
      assert.equal(reopened.query('CreditOptions', 'Credit bureau').current, 'Experian');
      assert.equal(reopened.query('Field', 'Credit score').value, '735');
      assert.equal(reopened.query('DateInput', 'Score date').value, '2026-12-18');
      assert.equal(reopened.query('CreditOptions', 'Scoring model').current, 'other');
      assert.ok(reopened.query('Text',
        'Check the score details on your statement or on another device. If the exact model or range is missing, ask the provider that showed you the score.'));
      assert.equal(reopened.query('Button', save).disabled, true);
      await reopened.press('Button', save);
      assert.deepEqual(reopened.writes, []);

      reopened.query('CreditOptions', 'Scoring model').change('VANTAGE_SCORE_4_0');
      screen.changeVisibility(false);
      screen.render();
      screen.changeVisibility(true);
      screen.render();
      await new Promise(setImmediate);
      const supported = workspace(initial, { restored: screen.scores().restored });
      assert.equal(supported.query('CreditOptions', 'Scoring model').current, 'VANTAGE_SCORE_4_0');
      assert.equal(supported.query('Button', save).disabled, false);
      await supported.press('Button', save);
      assert.deepEqual(supported.writes, [{ action: 'save', original: editing ? original : null,
        input: { bureau: 'Experian', model: 'VANTAGE_SCORE_4_0', asOf: '2026-12-18', score: 735 } }]);
    } finally {
      screen.close();
    }
  }
});

test('a read started before a tab switch cannot claim the held manual draft', async () => {
  const screen = await creditRoute({ platform: 'web' });
  screen.scores().rememberDraft(manualDraft);
  const earlier = Promise.withResolvers();
  screen.reader.read = () => earlier.promise;
  const refresh = screen.refresh();
  screen.changeVisibility(false);
  screen.changeVisibility(true);
  earlier.resolve({ status: 200, error: null, data: initial });
  await refresh;

  screen.reader.read = undefined;
  screen.render();
  await new Promise(setImmediate);
  assert.deepEqual(screen.scores().restored, manualDraft);
  assert.deepEqual(screen.reads, ['reader', 'reader', 'reader']);
  screen.close();
});

test('access rotation before a tab switch and dismissal during a recheck discard the draft', async () => {
  for (const rotateBeforeHide of [true, false]) {
    const screen = await creditRoute({ platform: 'web' });
    screen.scores().rememberDraft(manualDraft);
    if (rotateBeforeHide) screen.changeAccess({ revision: 1 });
    screen.changeVisibility(false);
    assert.equal(screen.render(), null);
    const read = Promise.withResolvers();
    screen.reader.read = () => read.promise;
    screen.changeVisibility(true);
    assert.equal(screen.scores(), undefined);
    if (!rotateBeforeHide) screen.routeBlur();
    read.resolve({ status: 200, error: null, data: initial });
    await new Promise(setImmediate);
    assert.equal(screen.scores().restored, undefined);
    screen.close();
  }
});

test('manual drafts expire with a changed revision, access loss, page exit, session change, or failed read', async () => {
  for (const interrupt of [
    screen => { screen.reader.journal = { ...initial, entries: [{ ...original, revision: 2 }] }; },
    screen => { screen.changeAccess({ revision: 1 }); },
    screen => { screen.changeAccess({ status: 'unavailable' }); screen.changeAccess({ status: 'ready' }); },
    screen => { screen.pageHide(); },
    screen => { screen.routeBlur(); },
    screen => { screen.reader.scope = {}; },
    screen => { screen.reader.locked = true; },
    screen => { screen.reader.read = () => ({ status: 503, error: { code: 'PGRST000' }, data: null }); },
  ]) {
    const screen = await creditRoute({ platform: 'web' });
    screen.scores().rememberDraft(manualDraft);
    screen.changeVisibility(false);
    assert.equal(screen.render(), null);
    interrupt(screen);
    screen.changeVisibility(true);
    screen.render();
    await new Promise(setImmediate);
    // A failed first return may be followed by a later successful refresh.
    screen.reader.read = undefined;
    await screen.refresh();
    assert.equal(screen.scores().restored, undefined);
    assert.deepEqual(screen.writes, []);
    screen.close();
  }
});

test('a return read finishing at the two-minute limit discards the manual draft', (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const draft = createCreditDraft();
  const monitor = {};
  draft.remember(manualDraft, monitor, 0);
  let watching = true;
  draft.hold(monitor, 0, () => true, () => () => { watching = false; });
  const restore = draft.prepareRestore();
  now = 120_000;
  assert.equal(restore(initial), null);
  assert.equal(watching, false);
});

test('a suspended tab cannot reopen manual credit fields after sleep or a backwards clock adjustment', (t) => {
  let wall = 1_800_000_000_000;
  t.mock.method(performance, 'now', () => 100);
  t.mock.method(Date, 'now', () => wall);
  for (const elapsed of [120_000, 300_000, -1, 119_999]) {
    const draft = createCreditDraft();
    const monitor = {};
    draft.remember(manualDraft, monitor, 0);
    let watching = true;
    draft.hold(monitor, 0, () => true, () => () => { watching = false; });
    const restore = draft.prepareRestore();
    wall += elapsed;
    assert.equal(restore(initial), elapsed === 119_999 ? manualDraft : null);
    assert.equal(watching, false);
    assert.equal(draft.prepareRestore(), undefined);
    draft.clear();
  }
});

test('manual fields reopen in their editor without restoring a review confirmation', async () => {
  const received = [];
  const scores = workspace(initial, { restored: manualDraft, rememberDraft: (value) => received.push(value) });
  assert.equal(scores.query('Field', 'Credit score').value, '735');
  scores.query('Field', 'Credit score').onChangeText('740');
  assert.equal(received.at(-1).fields.score, '740');
  await scores.press('Button', 'Save changes');
  assert.equal(received.at(-1), null);

  const reports = reportWorkspace({ navigation: { expanded: 'Experian' },
    restored: { kind: 'review', bureau: 'Equifax', date: '2026-12-18', revision: 1 },
    rememberDraft: (value) => received.push(value) });
  assert.equal(reports.query('OfficialLink', 'Dispute an error').name, 'Experian dispute process');
  assert.equal(reports.query('DateInput', 'Report review date').value, '2026-12-18');
  assert.equal(reports.query('Button', 'Save date'), undefined);
  reports.query('DateInput', 'Report review date').onChange('2026-12-19');
  assert.equal(received.at(-1).date, '2026-12-19');
  await reports.press('Review date change');
  await reports.press('Save date');
  assert.equal(received.at(-1), null);
});

test('removing the last score leaves a mounted heading for dialog focus return', async () => {
  const scores = workspace();
  scores.props.commit = async () => { scores.props.journal = { ...initial, entries: [] }; };
  await scores.press('Pressable', 'Remove score 700 on 2026-12-01');
  assert.ok(findProps(scores.render(), ({ type, props }) => type === 'Text' &&
    /from your Credit center.*can’t undo.*Copies you exported can remain/.test(String(props.children))));
  const { fallback } = scores.query('DialogFocusReturn', undefined);
  assert.equal(fallback, scores.query('Text', 'Your scores').ref);
  await scores.press('Button', 'Remove score');
  assert.equal(fallback, scores.query('Section', 'What to record').ref);
});

test('a credit export checks the journal immediately before handoff and rejects a newly changed copy', async () => {
  const screen = await creditRoute();
  let makeAvailable;
  screen.reader.availability = new Promise(resolve => { makeAvailable = resolve; });
  const attempt = screen.scores().download();
  assert.deepEqual(screen.reads, ['reader']);
  screen.reader.journal = { ...initial, entries: [{ ...original, score: 731, revision: 2 }] };
  makeAvailable();
  await assert.rejects(attempt, /Your history changed/);
  assert.equal(screen.scores().journal.entries[0].score, 731);
  assert.deepEqual(screen.files, []);

  await screen.scores().download();
  assert.deepEqual(screen.reads, ['reader', 'reader', 'reader']);
  assert.deepEqual(screen.files, [{ name: 'mintea-credit-history.json', mime: 'application/json',
    contents: journalDomain.creditJournalExport(screen.reader.journal) }]);
  screen.close();
});

test('a permission failure during final export verification clears history and prevents handoff', async () => {
  const screen = await creditRoute();
  screen.reader.read = () => ({ status: 403, data: null, error: { code: '42501', message: 'private response' } });
  await assert.rejects(screen.scores().download(), /Couldn’t verify your latest credit history/);
  assert.deepEqual(screen.files, []);
  assert.equal(screen.scores(), undefined);
  assert.equal(screen.find('CreditReports').journal, null);
  screen.close();
});

test('leaving the credit workspace cancels export preparation before any new private read or handoff', async () => {
  const screen = await creditRoute();
  let makeAvailable;
  screen.reader.availability = new Promise(resolve => { makeAvailable = resolve; });
  const stopped = assert.rejects(screen.scores().download(), /The export check ended/);
  screen.close();
  makeAvailable();
  await stopped;
  assert.deepEqual(screen.reads, ['reader']);
  assert.deepEqual(screen.files, []);
});

test('a credit export rechecks route focus, visibility and device lock immediately before handoff', async () => {
  for (const [platform, change] of [
    ['web', { visible: false }], ['web', { focused: false }], ['ios', { locked: true }], ['android', { appState: 'background' }],
  ]) {
    const screen = await creditRoute({ platform });
    let finish;
    screen.reader.read = () => new Promise(resolve => { finish = resolve; });
    const pending = screen.scores().download();
    await new Promise(setImmediate);
    assert.deepEqual(screen.reads, ['reader', 'reader']);
    // Change live access without rendering or running the unmount cleanup.
    Object.assign(screen.reader, change);
    finish({ status: 200, data: initial, error: null });
    await pending;
    assert.deepEqual(screen.files, []);
    screen.close();
  }
});

test('a browser blur or brief hide cancels credit export during verification and the auth lock wait', async () => {
  for (const stage of ['verification', 'auth lock']) {
    for (const event of ['blur', 'visibilitychange']) {
      const screen = await creditRoute({ platform: 'web' });
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const interrupt = () => {
        if (event === 'blur') screen.browserBlur();
        else {
          screen.changeVisibility(false);
          screen.changeVisibility(true);
        }
      };
      if (stage === 'verification') {
        screen.reader.read = async signal => {
          entered.resolve(signal);
          await resume.promise;
          return { status: 200, data: initial, error: null };
        };
      } else {
        screen.reader.waitForFileLock = () => {
          entered.resolve();
          return resume.promise;
        };
      }
      const attempt = screen.scores().download();
      const settled = stage === 'verification' ? assert.rejects(attempt, /The export check ended/) : attempt;
      const verification = await entered.promise;
      assert.equal(screen.handoffs[0].signal.aborted, false);
      interrupt();
      assert.equal(screen.handoffs[0].signal.aborted, true);
      if (verification) assert.equal(verification.aborted, true);
      assert.equal(screen.reader.focused, true);
      resume.resolve();
      await settled;
      assert.deepEqual(screen.files, []);

      screen.reader.read = undefined;
      screen.reader.waitForFileLock = undefined;
      screen.render();
      await new Promise(setImmediate); // A tab hide starts a fresh journal read.
      // Runs after the click and onHandoff, before saveTextFile settles.
      screen.reader.afterFileHandoff = interrupt;
      await screen.scores().download();
      assert.equal(screen.handoffs[1].signal.aborted, false);
      assert.equal(screen.files.length, 1);
      assert.equal(screen.files[0].name, 'mintea-credit-history.json');
      assert.equal(await screen.files[0].blob.text(), journalDomain.creditJournalExport(initial));
      screen.close();
    }
  }
});

test('closing the credit workspace after handoff leaves the native share active', async () => {
  const screen = await creditRoute();
  const chooser = Promise.withResolvers();
  screen.reader.openShare = () => chooser.promise;
  const attempt = screen.scores().download();
  await new Promise(setImmediate);
  assert.equal(screen.files.length, 1);
  assert.equal(screen.handoffs[0].signal.aborted, false);
  screen.close();
  assert.equal(screen.handoffs[0].signal.aborted, false);
  chooser.resolve();
  await attempt;
});

test('refocusing between verification and handoff never revives a retired credit export', async () => {
  const screen = await creditRoute();
  let finish;
  screen.reader.read = () => new Promise(resolve => { finish = resolve; });
  const pending = screen.scores().download();
  await new Promise(setImmediate);
  let blurred = true;
  Object.defineProperty(screen.reader, 'focused', { get() {
    if (!blurred) return true;
    blurred = false;
    return false;
  } });
  finish({ status: 200, data: initial, error: null });
  await pending;
  assert.equal(blurred, false);
  assert.deepEqual(screen.files, []);
  screen.close();
});

test('a same-user replacement starts a fresh credit workspace while refresh keeps the current workspace', async () => {
  const screen = await creditRoute();
  const originalScene = screen.scene();
  const navigation = originalScene.props.navigation;
  Object.assign(navigation, { y: 150, expanded: 'Equifax', choice: 'Experian/FICO_SCORE_8', limit: 20 });
  const editor = workspace(screen.scores().journal);
  await editor.press('Pressable', 'Edit score 700 on 2026-12-01');
  editor.query('Field', 'Credit score').onChangeText('742');

  screen.reader.journal = { ...initial, entries: [{ ...original, score: 731, revision: 2 }] };
  await screen.refresh();
  assert.equal(screen.scene().key, originalScene.key);
  assert.equal(screen.scene().props.navigation, navigation);
  assert.equal(screen.scene().props.navigation.limit, 20);
  editor.props.journal = screen.scores().journal;
  assert.equal(editor.props.journal.entries[0].score, 731);
  assert.equal(editor.query('Field', 'Credit score').value, '742');

  screen.reader.scope = {};
  assert.equal(screen.scores(), undefined);
  const replacement = screen.scene();
  assert.equal(replacement.props.viewer, originalScene.props.viewer);
  assert.notEqual(replacement.key, originalScene.key);
  assert.notEqual(replacement.props.navigation, navigation);
  assert.deepEqual(replacement.props.navigation, { y: 0, expanded: null, choice: '', limit: 8 });
  await new Promise(setImmediate);
  assert.ok(screen.scores());
  screen.close();
});

test('an export started in a retired workspace cannot finish through two quick session changes', async () => {
  const screen = await creditRoute({ platform: 'web' });
  const firstScope = screen.reader.scope;
  const firstKey = screen.scene().key;
  let finish;
  screen.reader.read = () => new Promise(resolve => { finish = resolve; });
  const stopped = assert.rejects(screen.scores().download(), /The export check ended/);
  await new Promise(setImmediate);
  assert.deepEqual(screen.reads, ['reader', 'reader']);
  screen.reader.read = undefined;

  screen.reader.scope = {};
  screen.render();
  const secondKey = screen.scene().key;
  screen.reader.scope = firstScope;
  screen.render();
  assert.notEqual(secondKey, firstKey);
  assert.notEqual(screen.scene().key, secondKey);
  assert.notEqual(screen.scene().key, firstKey);

  finish({ status: 200, data: initial, error: null });
  await stopped;
  await new Promise(setImmediate);
  assert.deepEqual(screen.files, []);
  assert.ok(screen.scores());
  await screen.scores().download();
  assert.equal(screen.files.length, 1);
  screen.close();
});

test('an export also retires after a native resume even if the workspace has not rerendered', async () => {
  const screen = await creditRoute();
  let finish;
  screen.reader.read = () => new Promise(resolve => { finish = resolve; });
  const pending = screen.scores().download();
  await new Promise(setImmediate);
  screen.reader.resume += 2;
  finish({ status: 200, data: initial, error: null });
  await pending;
  assert.deepEqual(screen.files, []);
  screen.close();
});
test('an in-flight or temporarily failed refresh pauses writes and export until a new private read succeeds', async () => {
  const screen = await creditRoute();
  let finish;
  screen.reader.read = () => new Promise(resolve => { finish = resolve; });
  await screen.refresh();
  assert.equal(screen.scores().refreshNeeded.pending, true);
  const change = { action: 'save', original, input: { ...original, score: 740 } };
  await assert.rejects(screen.scores().commit(change), /Check your latest/);
  finish({ status: 503, data: null, error: { message: 'private response' } });
  await new Promise(setImmediate);
  assert.equal(screen.scores().journal, initial);
  assert.equal(screen.scores().refreshNeeded.pending, false);
  assert.match(screen.find('ErrorNotice').message, /Showing your last checked history/);
  await assert.rejects(screen.scores().download(), /Check your latest/);
  assert.deepEqual(screen.writes, []);
  assert.deepEqual(screen.files, []);

  screen.reader.read = undefined;
  await screen.refresh();
  assert.equal(screen.scores().refreshNeeded, null);
  assert.equal(screen.find('ErrorNotice'), undefined);
  screen.close();
});

test('a permission failure or invalid journal clears private history and disables report editing', async () => {
  for (const reply of [
    { status: 403, data: null, error: { code: '42501', message: 'private response' } },
    { status: 503, data: null, error: { code: '42501', message: 'private response' } },
    { status: 200, data: { ...initial, userId: 'different-reader' }, error: null },
    { status: 200, data: { ...initial, entries: null }, error: null },
  ]) {
    const screen = await creditRoute();
    screen.reader.read = () => reply;
    await screen.refresh();
    assert.equal(screen.scores(), undefined);
    assert.equal(screen.find('CreditReports').journal, null);
    assert.match(screen.find('ErrorNotice').message, /official report links/);
    assert.deepEqual(screen.find('CardPaymentWhatIf'), {});
    assert.ok(screen.find('CreditScoreHelp'));
    assert.doesNotMatch(screen.find('ErrorNotice').message, /private response|different-reader/);
    screen.close();
  }
});

test('an acknowledged save with a failed refresh pauses further mutations without repeating the save', async () => {
  const screen = await creditRoute();
  const change = { action: 'save', original, input: { ...original, score: 740 } };
  screen.reader.read = () => ({ status: 0, data: null, error: { message: 'lost connection' } });
  await screen.scores().commit(change);
  assert.ok(findProps(screen.render(), element => element.type === 'Text' && element.props.children === 'Score saved.'));
  assert.equal(screen.scores().journal, initial);
  assert.equal(screen.scores().refreshNeeded.pending, false);
  await assert.rejects(screen.scores().commit(change), /Check your latest/);
  assert.equal(screen.writes.length, 1);

  screen.reader.journal = { ...initial, entries: [{ ...change.input, revision: 2 }] };
  screen.reader.read = undefined;
  await screen.refresh();
  assert.equal(screen.scores().journal.entries[0].score, 740);
  assert.equal(screen.scores().refreshNeeded, null);
  assert.equal(screen.writes.length, 1);
  screen.close();
});

test('a score edit with an outdated revision does not send a mutation', async () => {
  const screen = await creditRoute();
  screen.reader.journal = { ...initial, entries: [{ ...original, score: 725, revision: 2 }] };
  await screen.refresh();
  await assert.rejects(screen.scores().commit({ action: 'save', original, input: { ...original, score: 740 } }), /This score changed/);
  assert.deepEqual(screen.writes, []);
  assert.equal(screen.scores().journal.entries[0].score, 725);
  screen.close();
});

test('a private workspace stops displaying both histories when the session is no longer current', async () => {
  const screen = await creditRoute();
  assert.ok(screen.scores());
  screen.reader.current = false;
  assert.equal(screen.render(), null);
  screen.close();
});

test('the manual estimate opens without reading account data when the first journal request fails', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = await creditRoute({ platform, initialRead: () => ({ status: 503, data: null, error: { message: 'offline' } }) });
    assert.equal(screen.scores(), undefined);
    assert.deepEqual(screen.find('CardPaymentWhatIf'), {});
    assert.deepEqual(screen.writes, []);
    screen.reader.current = false;
    assert.equal(screen.render(), null);
    screen.close();
  }
});

test('the phone route offers a jump to free reports and disputes ahead of the saved scores', async () => {
  const screen = await creditRoute();
  const tree = screen.render();
  const jump = findProps(tree, element => element.type === 'Button' && element.props.label === 'Free reports and disputes');
  const content = findProps(tree, element => element.type === 'View' && element.props.collapsable === false);
  const [scoreColumn, reportColumn] = content.children;
  const [scoreSection, calculator] = scoreColumn.props.children;
  assert.equal(calculator.type, 'CardPaymentWhatIf');
  assert.deepEqual(calculator.props, {});
  const [reportSection] = reportColumn.props.children;
  assert.equal(scoreSection.type, 'CreditScores');
  assert.equal(reportSection.type, 'CreditReports');
  assert.strictEqual(reportSection.props.journal, initial);
  content.ref.current = {};
  const scrolls = [];
  screen.find('ScrollView').ref.current = { scrollTo: ({ y }) => scrolls.push(y) };
  const heading = { measureLayout: (_content, done) => done(0, 600) };
  reportSection.props.heading.current = heading;
  jump.onPress();
  assert.deepEqual(scrolls, [600]);
  assert.deepEqual(screen.focus, [[heading, 'focus']]);
  screen.close();
});

test('score history choices next to the chart identify each source and the age of its latest score', () => {
  const otherBureau = { ...original, id: 'equifax', bureau: 'Equifax', score: 734, asOf: initial.today };
  const otherModel = { ...original, id: 'vantage', model: 'VANTAGE_SCORE_4_0', score: 712, asOf: '2026-12-23' };
  const older = { ...original, id: 'older', score: 690, asOf: '2026-11-01' };
  const screen = workspace({ ...initial, entries: [original, otherBureau, otherModel, older] });
  const label = 'Score history by bureau and model';
  const choices = screen.query('CreditOptions', label);
  assert.equal(choices.current, 'Equifax/FICO_SCORE_8');
  assert.ok(screen.query('Text', 'Scores with the same bureau and model share one history, even when they come from different lenders.'));
  assert.deepEqual(choices.options, [
    { id: 'Equifax/FICO_SCORE_8', name: 'Equifax · FICO Score 8', description: 'Latest score 734 · 2026-12-24 · today' },
    { id: 'Experian/VANTAGE_SCORE_4_0', name: 'Experian · VantageScore 4.0', description: 'Latest score 712 · 2026-12-23 · 1 day old' },
    { id: 'Experian/FICO_SCORE_8', name: 'Experian · FICO Score 8', description: 'Latest score 700 · 2026-12-01 · 23 days old' },
  ]);
  choices.change('Experian/FICO_SCORE_8');
  assert.ok(screen.query('Text', 'Entered by you · Score dated 2026-12-01 · 23 days old'));
  assert.ok(screen.query('Pressable', 'Edit score 690 on 2026-11-01'));
  assert.equal(screen.query('Pressable', 'Edit score 712 on 2026-12-23'), undefined);

  const empty = workspace({ ...initial, entries: [] });
  assert.ok(empty.query('Text', 'Track your credit'));
  assert.equal(empty.query('CreditOptions', label), undefined);
});

test('historical score rows show changes against the previous dated score in the same history, across pages', async () => {
  const history = [715, 715, 716, 700, 707, 706, 706, 699, 680].map((score, index) => ({
    ...original, id: `history-${index}`, score, asOf: `2026-12-${String(19 - index * 2).padStart(2, '0')}`,
  }));
  const otherBureau = { ...original, id: 'equifax', bureau: 'Equifax', score: 739, asOf: '2026-12-18' };
  const otherModel = { ...original, id: 'vantage', model: 'VANTAGE_SCORE_4_0', score: 743, asOf: '2026-12-16' };
  const screen = workspace({ ...initial, entries: [otherBureau, ...history.toReversed(), otherModel] });

  assert.ok(screen.query('Text', 'No change'));
  assert.ok(screen.query('Text', 'From 715 on 2026-12-17'));
  assert.ok(screen.query('Text', 'No change from 715 on 2026-12-17'));
  assert.ok(screen.query('Text', 'Down 1 point from 716 on 2026-12-15'));
  assert.ok(screen.query('Text', 'Up 16 points from 700 on 2026-12-13'));
  assert.ok(screen.query('Text', 'Up 19 points from 680 on 2026-12-03'));
  assert.equal(screen.query('Pressable', 'Edit score 680 on 2026-12-03'), undefined);

  await screen.press('Button', 'Show older scores');
  assert.ok(screen.query('Pressable', 'Edit score 680 on 2026-12-03'));
  assert.ok(screen.query('Text', 'Earliest saved score'));
  assert.ok(screen.query('Text', 'Up 19 points from 680 on 2026-12-03'));

  screen.query('CreditOptions', 'Score history by bureau and model').change('Equifax/FICO_SCORE_8');
  assert.ok(screen.query('Text', 'Add another score from this bureau and model to see the change.'));
  assert.equal(screen.query('Text', 'From 715 on 2026-12-17'), undefined);
  assert.equal(screen.query('Text', 'Up 19 points from 680 on 2026-12-03'), undefined);
  assert.equal(screen.query('Text', 'Earliest saved score'), undefined);
  assert.deepEqual(screen.writes, []);
});

test('both comparison dates can change from a paged list at 320px with large text', async () => {
  const entries = Array.from({ length: 21 }, (_, index) => ({
    ...original, id: `entry-${index}`, score: 750 - index, asOf: `2026-12-${String(24 - index).padStart(2, '0')}`,
  }));
  const other = { ...original, id: 'other', score: 800, bureau: 'Equifax' };
  const otherModel = { ...original, id: 'vantage', score: 789, model: 'VANTAGE_SCORE_4_0' };
  for (const platform of ['web', 'ios', 'android']) {
    const screen = workspace({ ...initial, entries: [other, otherModel, ...entries] }, {}, platform, 2, 320);
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
    assert.ok(screen.query('Text', 'From 749 on 2026-12-23'));
    await screen.press('Button', 'Compare scores');
    const defaultDialog = screen.query('BudgetDialog', undefined);
    assert.equal(defaultDialog.title, 'Compare saved scores');
    assert.equal(defaultDialog.subtitle, 'Experian · FICO Score 8');
    assert.equal(defaultDialog.focusTarget, screen.query('Text',
      'Up 1 point\nEarlier saved score 749 on 2026-12-23\nLatest saved score 750 on 2026-12-24').ref);
    await screen.press('Button', 'Change earlier date');
    const firstPage = screen.query('BudgetDialog', undefined);
    const prompt = 'Choose a date to compare with 750 on 2026-12-24.';
    assert.equal(firstPage.focusTarget, screen.query('Text', `${prompt}\nPage 1 of 4`).ref);
    assert.notEqual(firstPage.focusKey, defaultDialog.focusKey);
    assert.equal(screen.query('Button', 'Newer scores').disabled, true);
    for (const label of ['750 on 2026-12-24', '800 on 2026-12-01', '789 on 2026-12-01', '730 on 2026-12-04']) {
      assert.equal(screen.query('Button', `Compare with ${label}`), undefined);
    }

    for (const page of [2, 3, 4]) {
      await screen.press('Button', 'Older scores');
      assert.ok(screen.query('Text', `${prompt}\nPage ${page} of 4`));
      assert.notEqual(screen.query('BudgetDialog', undefined).focusKey, firstPage.focusKey);
    }
    const lastPage = screen.query('BudgetDialog', undefined);
    assert.equal(screen.query('Button', 'Older scores').disabled, true);
    await screen.press('Button', 'Compare with 730 on 2026-12-04');
    const result = screen.query('Text', 'Up 20 points\nEarlier saved score 730 on 2026-12-04\nLatest saved score 750 on 2026-12-24');
    const dialog = screen.query('BudgetDialog', undefined);
    assert.equal(dialog.focusTarget, result.ref);
    assert.equal(result.accessibilityRole, 'header');
    assert.equal(result['aria-level'], 3);
    assert.equal(result.children, 'Up 20 points');
    assert.equal(result.accessibilityLabel, 'Up 20 points\nEarlier saved score 730 on 2026-12-04\nLatest saved score 750 on 2026-12-24');
    const table = findProps(dialog.children, ({ type, props }) => type === 'View' && props['aria-hidden'] === true);
    assert.equal(table.accessibilityElementsHidden, true);
    assert.equal(table.importantForAccessibility, 'no-hide-descendants');
    assert.deepEqual(table.children.map(({ props }) => {
      const [date, score] = props.children;
      return [...date.props.children.map(({ props }) => props.children), score.props.children];
    }), [['Earlier', '2026-12-04', 730], ['Latest', '2026-12-24', 750]]);
    assert.notEqual(dialog.focusKey, lastPage.focusKey);
    assert.equal(result.tabIndex, -1);
    assert.equal(result['aria-live'], 'polite');
    assert.equal(result['aria-atomic'], true);
    assert.equal(result.accessibilityLiveRegion, 'polite');
    assert.ok(screen.query('Text', 'From 749 on 2026-12-23'));
    assert.ok(screen.query('Button', 'Show older scores'));
    await screen.press('Button', 'Change earlier date');
    assert.ok(screen.query('Text', `${prompt}\nPage 4 of 4`));
    await screen.press('Button', 'Newer scores');
    assert.ok(screen.query('Text', `${prompt}\nPage 3 of 4`));
    await screen.press('Button', 'Back to comparison');
    await screen.press('Button', 'Change later date');
    const historicalPrompt = 'Choose a date to compare with 730 on 2026-12-04.';
    assert.ok(screen.query('Text', `${historicalPrompt}\nPage 1 of 4`));
    assert.equal(screen.query('Button', 'Compare with 730 on 2026-12-04'), undefined);
    await screen.press('Button', 'Older scores');
    await screen.press('Button', 'Compare with 741 on 2026-12-15');
    assert.ok(screen.query('Text', 'Up 11 points\nEarlier saved score 730 on 2026-12-04\nLater saved score 741 on 2026-12-15'));
    await screen.press('Button', 'Done');
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
    assert.deepEqual(screen.requests, []);
    assert.deepEqual(screen.writes, []);
    assert.equal(screen.props.navigation.limit, 8);
  }
});

test('the result sorts reversed dates and retires a selected entry that disappears', async () => {
  const latest = { ...original, id: 'latest', score: 742, asOf: '2026-12-24' };
  const older = { ...original, id: 'older', score: 730, asOf: '2026-11-11' };
  const screen = workspace({ ...initial, entries: [original, latest, older] });
  await screen.press('Button', 'Compare scores');
  await screen.press('Button', 'Change later date');
  await screen.press('Button', 'Compare with 730 on 2026-11-11');
  assert.ok(screen.query('Text', 'Down 30 points\nEarlier saved score 730 on 2026-11-11\nLater saved score 700 on 2026-12-01'));
  await screen.press('Button', 'Change earlier date');
  await screen.press('Button', 'Compare with 742 on 2026-12-24');
  assert.ok(screen.query('Text', 'Up 42 points\nEarlier saved score 700 on 2026-12-01\nLatest saved score 742 on 2026-12-24'));

  const revised = { ...original, revision: 2, score: 745, asOf: '2026-12-20' };
  const updated = 'Down 3 points\nEarlier saved score 745 on 2026-12-20\nLatest saved score 742 on 2026-12-24';
  screen.props.journal = { ...initial, entries: [revised, latest, older] };
  assert.ok(screen.query('Text', updated));
  const replacement = { ...revised, id: 'replacement', revision: 1 };
  screen.props.journal = { ...initial, entries: [replacement, latest, older] };
  const prompt = screen.query('Text', 'Choose a new comparison of your saved scores.');
  assert.equal(screen.query('BudgetDialog', undefined).focusTarget, prompt.ref);
  screen.props.journal = { ...initial, entries: [revised, latest, older] };
  assert.equal(screen.query('Text', updated), undefined);
  await screen.press('Button', 'Compare latest scores');
  assert.ok(screen.query('Text', updated));
});

test('refresh hides the old pair and comparison resumes only from verified scores', async () => {
  const latest = { ...original, id: 'latest', score: 742, asOf: '2026-12-24' };
  const older = { ...original, id: 'older', score: 730, asOf: '2026-11-11' };
  const screen = workspace({ ...initial, entries: [original, latest, older] });
  await screen.press('Button', 'Compare scores');
  await screen.press('Button', 'Change later date');
  await screen.press('Button', 'Compare with 730 on 2026-11-11');
  const previous = 'Down 30 points\nEarlier saved score 730 on 2026-11-11\nLater saved score 700 on 2026-12-01';
  assert.ok(screen.query('Text', previous));

  let checks = 0;
  screen.props.refreshNeeded = { pending: true, retry() { checks++; } };
  assert.equal(screen.query('Text', previous), undefined);
  assert.equal(screen.query('Text', 'Earlier'), undefined);
  assert.equal(screen.query('Text', 'Later'), undefined);
  assert.equal(screen.query('Button', 'Change earlier date'), undefined);
  assert.equal(screen.query('Button', 'Compare scores').disabled, true);
  assert.ok(screen.query('Text', 'Checking saved scores…'));
  assert.equal(checks, 0);
  screen.props.refreshNeeded.pending = false;
  assert.ok(screen.query('Text', 'Check your latest scores before comparing dates.'));
  await screen.press('Button', 'Check latest');
  assert.equal(checks, 1);

  screen.props.journal = { ...initial, entries: [{ ...original, revision: 2, score: 713 }, latest, older] };
  screen.props.refreshNeeded = null;
  assert.equal(screen.query('Text', previous), undefined);
  assert.ok(screen.query('Text', 'Choose a new comparison of your saved scores.'));
  await screen.press('Button', 'Compare latest scores');
  assert.ok(screen.query('Text', 'Up 29 points\nEarlier saved score 713 on 2026-12-01\nLatest saved score 742 on 2026-12-24'));
  assert.deepEqual(screen.requests, []);
  assert.deepEqual(screen.writes, []);
});

test('only one saved history can be compared and changing bureau or reader closes its comparison', async () => {
  const older = { ...original, id: 'older', asOf: '2026-11-01' };
  const other = { ...original, id: 'other', bureau: 'Equifax', asOf: '2026-11-15' };
  const comparison = 'No change\nEarlier saved score 700 on 2026-11-01\nLatest saved score 700 on 2026-12-01';
  assert.equal(workspace().query('Button', 'Compare scores'), undefined);
  for (const change of ['bureau', 'reader']) {
    const screen = workspace({ ...initial, entries: [original, older, other] }, {
      rememberDraft() { assert.fail('A comparison has no saved draft'); },
    });
    await screen.press('Button', 'Compare scores');
    assert.ok(screen.query('Text', comparison));
    if (change === 'bureau') {
      screen.query('CreditOptions', 'Score history by bureau and model').change('Equifax/FICO_SCORE_8');
      assert.equal(screen.query('Button', 'Compare scores'), undefined);
      screen.query('CreditOptions', 'Score history by bureau and model').change('Experian/FICO_SCORE_8');
    } else {
      screen.props.journal = { ...screen.props.journal, userId: 'another-reader' };
      assert.equal(screen.query('Text', comparison), undefined);
      screen.props.journal = { ...screen.props.journal, userId: initial.userId };
    }
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
    assert.equal(screen.query('Text', comparison), undefined);
  }
});

test('a comparison closes on unavailable account access or a new access revision', async () => {
  const older = { ...original, id: 'older', asOf: '2026-11-01' };
  for (const changed of [{ status: 'unavailable', revision: 1 }, { status: 'ready', revision: 2 }]) {
    const screen = workspace({ ...initial, entries: [original, older] });
    const initialAccess = { status: 'ready', revision: 1 };
    let snapshot = initialAccess;
    const monitor = { getSnapshot: () => snapshot };
    screen.setAccess({ ...snapshot, monitor, managed: true });
    const opener = screen.query('Button', 'Compare scores');
    await screen.press('Button', 'Compare scores');
    assert.ok(screen.query('BudgetDialog', undefined));

    snapshot = changed;
    screen.setAccess({ ...snapshot, monitor, managed: true });
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
    opener.onPress();
    assert.equal(screen.query('BudgetDialog', undefined), undefined);

    snapshot = initialAccess;
    screen.setAccess({ ...snapshot, monitor, managed: true });
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
    await screen.press('Button', 'Compare scores');
    assert.ok(screen.query('BudgetDialog', undefined));
    assert.deepEqual(screen.requests, []);
  }
});

test('showing older scores focuses the first newly visible comparison, including on the last page', async () => {
  const entries = Array.from({ length: 21 }, (_, index) => ({
    ...original, id: `entry-${index}`, score: 750 - index, asOf: `2026-12-${String(24 - index).padStart(2, '0')}`,
  }));
  for (const platform of ['web', 'ios', 'android']) {
    const screen = workspace({ ...initial, entries }, {}, platform, 2);
    for (const label of [
      'Score 742 on 2026-12-16, Up 1 point from 741 on 2026-12-15',
      'Score 730 on 2026-12-04, Earliest saved score',
    ]) {
      assert.equal(screen.query('Text', label), undefined);
      screen.document.activeElement = {};
      await screen.press('Button', 'Show older scores');
      const control = { focus() { screen.document.activeElement = control; } };
      assert.equal(screen.query('Text', label, control)?.tabIndex, -1);
      if (platform === 'web') assert.equal(screen.document.activeElement, control);
      else assert.deepEqual(screen.accessibilityFocus.at(-1), [control, 'focus']);
      const focusCount = screen.accessibilityFocus.length;
      screen.document.activeElement = {};
      screen.query('Text', label, control);
      assert.notEqual(screen.document.activeElement, control);
      assert.equal(screen.accessibilityFocus.length, focusCount);
    }
    assert.equal(screen.query('Button', 'Show older scores'), undefined);
    assert.deepEqual(screen.writes, []);
  }
});

test('score Help returns to the current control when the private workspace remounts', () => {
  const node = (type, props) => ({ type, props });
  let destination;
  const { CreditScoreHelp } = load('../apps/mintea/components/credit/CreditScores.tsx', {
    '../../lib/theme': { palette },
    react: {}, 'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Pressable: 'Pressable', Text: 'Text' }, 'expo-router': { Link: 'Link' },
    '@mintea/core': journalDomain, '../budget/BudgetDialog': {}, '../DateInput': {}, '../DialogFocusReturn': {},
    '../ui': {}, './CreditParts': {}, '../../lib/useInlineFocus': {}, '../../lib/accountAccessBoundary': {}, '../../lib/routeModal': {
      useRememberRouteModal: () => (href, opener, fallback) => { destination = { href, opener, fallback }; },
    },
  });
  const target = { current: { mounted: 'before' } };
  const link = CreditScoreHelp({ target });
  assert.equal(link.type, 'Link');
  assert.equal(link.props.asChild, true);
  assert.equal(link.props.onPress, undefined);
  assert.deepEqual(link.props.href, { pathname: '/help', params: { topic: 'credit-score' } });
  const trigger = link.props.children;
  assert.equal(trigger.props.ref, target);
  assert.equal(trigger.props.accessibilityRole, 'link');
  trigger.props.onPress({ currentTarget: target.current });
  assert.equal(destination.opener, target.current);
  assert.equal(destination.href, link.props.href);
  target.current = null;
  assert.equal(destination.fallback(), null);
  target.current = { mounted: 'after' };
  assert.equal(destination.fallback(), target.current);
});

test('score Help stays in the workspace while the private journal is reloading after navigation', async () => {
  const screen = await creditRoute();
  const trigger = screen.find('CreditScoreHelp').target;
  screen.reader.focused = false;
  assert.equal(screen.render(), null);
  screen.reader.read = () => new Promise(() => {});
  screen.reader.focused = true;
  assert.equal(screen.find('CreditScoreHelp').target, trigger);
  assert.ok(screen.find('Loading'));
  assert.equal(screen.scores(), undefined);
  screen.close();
});

test('refresh saved history reloads the signed-in journal without writing', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = await creditRoute({ platform });
    try {
      const before = screen.reads.length;
      assert.equal(screen.find('ModalHeader').action.label, 'Refresh saved history');
      await screen.refresh();
      assert.deepEqual(screen.reads.slice(before), [initial.userId]);
      assert.deepEqual(screen.writes, []);
    } finally {
      screen.close();
    }
  }
});

test('new entries stay independent of the selected score history', async () => {
  for (const journal of [initial, { ...initial, entries: [] }]) {
    const screen = workspace(journal);
    const addLabel = journal.entries.length ? 'Add for another bureau or model' : 'Add a score';
    const opener = screen.query('Pressable', addLabel);
    assert.equal(screen.query('Pressable', journal.entries.length ? 'Add a score' : 'Add for another bureau or model'), undefined);
    await screen.press('Pressable', addLabel);
    assert.equal(screen.query('DialogFocusReturn', undefined).fallback, opener.ref);
    assert.equal(screen.query('CreditOptions', 'Credit bureau').current, null);
    assert.equal(screen.query('CreditOptions', 'Scoring model').current, null);
    assert.equal(screen.query('DateInput', 'Score date').value, '');
    screen.query('Field', 'Credit score').onChangeText('742');
    await screen.press('Button', 'Save score');
    assert.ok(screen.query('Text', 'Choose the bureau and model printed with your score.'));
    screen.query('CreditOptions', 'Credit bureau').change('Equifax');
    screen.query('CreditOptions', 'Scoring model').change('FICO_SCORE_8');
    await screen.press('Button', 'Save score');
    assert.ok(screen.query('Text', 'Enter the date shown with the score. Choose Today only if the score is dated today.'));
    assert.deepEqual(screen.writes, []);
    screen.query('DateInput', 'Score date').onChange('2026-12-15');
    await screen.press('Button', 'Save score');
    assert.deepEqual(screen.writes, [{ action: 'save', original: null, input: {
      bureau: 'Equifax', model: 'FICO_SCORE_8', asOf: '2026-12-15', score: 742,
    } }]);
  }
});

test('a clearly named follow-up at phone widths fills only the current bureau and model', async () => {
  const other = { ...original, id: 'different-source', bureau: 'Equifax', model: 'VANTAGE_SCORE_4_0', asOf: '2026-12-22' };
  const sourceChoices = 'Score history by bureau and model';
  const addAnother = 'Add another score for Experian · FICO Score 8';
  for (const platform of ['web', 'ios', 'android']) {
    for (const [width, scale] of [[320, 2], [390, 1]]) {
      const screen = workspace({ ...initial, entries: [original, other] }, {}, platform, scale, width);
      screen.query('CreditOptions', sourceChoices).change('Experian/FICO_SCORE_8');
      const contextual = screen.query('Pressable', addAnother);
      const blank = screen.query('Pressable', 'Add for another bureau or model');
      assert.ok(contextual && blank);
      for (const action of [contextual, blank]) {
        assert.match(action.className, /min-h-\[48px\] min-w-\[48px\] max-w-full/);
        assert.equal(action.accessibilityRole, 'button');
      }
      for (const label of ['Add another score', 'Add for another bureau or model']) {
        assert.match(screen.query('Text', label).className, /overflow-wrap:anywhere/);
        assert.equal(screen.query('Text', label).numberOfLines, undefined);
      }
      await screen.press('Pressable', addAnother);
      const editor = screen.query('BudgetDialog', undefined);
      assert.equal(editor.title, 'Add a score');
      assert.equal(editor.focusTarget, screen.query('Field', 'Credit score').ref);
      assert.equal(screen.query('DialogFocusReturn', undefined).fallback, contextual.ref);
      assert.equal(screen.query('Field', 'Credit score').value, '');
      assert.equal(screen.query('DateInput', 'Score date').value, '');
      assert.equal(screen.query('CreditOptions', 'Credit bureau').current, 'Experian');
      assert.equal(screen.query('CreditOptions', 'Scoring model').current, 'FICO_SCORE_8');
      assert.equal(screen.query('CreditOptions', 'Credit bureau').disabled, false);
      assert.equal(screen.query('CreditOptions', 'Scoring model').disabled, false);
      assert.deepEqual(screen.writes, []);
      await screen.press('Button', 'Cancel');
      assert.equal(screen.query('BudgetDialog', undefined), undefined);
      const independent = workspace({ ...initial, entries: [original, other] }, {}, platform, scale, width);
      const independentOpener = independent.query('Pressable', 'Add for another bureau or model');
      await independent.press('Pressable', 'Add for another bureau or model');
      assert.equal(independent.query('DialogFocusReturn', undefined).fallback, independentOpener.ref);
      assert.equal(independent.query('CreditOptions', 'Credit bureau').current, null);
      assert.equal(independent.query('CreditOptions', 'Scoring model').current, null);
      assert.deepEqual(independent.writes, []);
    }
  }
});

test('an unsupported or unknown model clears the preselection and keeps the score draft editable', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const drafts = [];
    const screen = workspace(initial, { rememberDraft: draft => drafts.push(draft) }, platform);
    screen.props.commit = async change => { screen.writes.push(change); };
    await screen.press('Pressable', 'Add another score for Experian · FICO Score 8');
    screen.query('Field', 'Credit score').onChangeText('744');
    screen.query('DateInput', 'Score date').onChange('2026-12-19');

    const models = screen.query('CreditOptions', 'Scoring model');
    assert.equal(models.current, 'FICO_SCORE_8');
    assert.deepEqual(models.options.map(({ id }) => id), [...Object.keys(journalDomain.creditModels), 'other']);
    assert.deepEqual(models.options.filter(({ id }) => id.startsWith('FICO_')).map(({ name }) => name),
      ['FICO Score 8 (base)', 'FICO Score 9 (base)', 'FICO Score 10 (base)']);
    assert.match(models.instructions, /FICO Bankcard, FICO Auto, FICO Score 10 T, or a range other than 300–850/);
    models.change('other');
    assert.equal(screen.query('CreditOptions', 'Scoring model').current, 'other');
    const help = screen.query('Text',
      'Check the score details on your statement or on another device. If the exact model or range is missing, ask the provider that showed you the score.');
    assert.equal(help.accessibilityLiveRegion, 'polite');
    assert.equal(help['aria-live'], 'polite');
    assert.equal(screen.query('Button', 'Save score').disabled, true);
    await screen.press('Button', 'Save score');
    assert.deepEqual(screen.writes, []);
    assert.deepEqual(drafts.at(-1), { kind: 'score', original: null,
      fields: { bureau: 'Experian', model: 'other', date: '2026-12-19', score: '744' } });
    assert.equal(screen.query('Field', 'Credit score').value, '744');
    assert.equal(screen.query('DateInput', 'Score date').value, '2026-12-19');

    screen.query('CreditOptions', 'Scoring model').change('VANTAGE_SCORE_4_0');
    assert.equal(screen.query('Button', 'Save score').disabled, false);
    screen.query('Field', 'Credit score').onChangeText('900');
    await screen.press('Button', 'Save score');
    assert.deepEqual(screen.writes, []);
    assert.equal(screen.query('Field', 'Credit score').value, '900');
    screen.query('Field', 'Credit score').onChangeText('744');
    await screen.press('Button', 'Save score');
    assert.deepEqual(screen.writes, [{ action: 'save', original: null,
      input: { bureau: 'Experian', model: 'VANTAGE_SCORE_4_0', asOf: '2026-12-19', score: 744 } }]);
  }
});

test('both entry actions stay disabled until a fresh credit history read', async () => {
  const screen = workspace(initial, { refreshNeeded: { pending: true, retry() {} } });
  for (const label of ['Add another score for Experian · FICO Score 8', 'Add for another bureau or model']) {
    const action = screen.query('Pressable', label);
    assert.equal(action.disabled, true);
    assert.equal(action.accessibilityState.disabled, true);
    await screen.press('Pressable', label);
    assert.equal(screen.query('BudgetDialog', undefined), undefined);
  }
  assert.deepEqual(screen.writes, []);
});

test('a follow-up backfills the current history and can be edited to start an independent history', async () => {
  const drafts = [];
  const screen = workspace(initial, { rememberDraft: (draft) => drafts.push(draft) });
  screen.props.commit = async (change) => {
    screen.writes.push(change);
    screen.props.journal = { ...screen.props.journal, entries: [...screen.props.journal.entries,
      { ...change.input, revision: 1, id: 'score-' + (screen.writes.length + 1) }] };
  };
  const addAnother = 'Add another score for Experian · FICO Score 8';
  await screen.press('Pressable', addAnother);
  screen.query('Field', 'Credit score').onChangeText('680');
  screen.query('DateInput', 'Score date').onChange('2026-11-01');
  assert.deepEqual(drafts.at(-1), { kind: 'score', original: null, fields: {
    bureau: 'Experian', model: 'FICO_SCORE_8', score: '680', date: '2026-11-01',
  } });
  assert.deepEqual(screen.writes, []);
  await screen.press('Button', 'Save score');
  assert.deepEqual(screen.writes, [{ action: 'save', original: null, input: {
    bureau: 'Experian', model: 'FICO_SCORE_8', score: 680, asOf: '2026-11-01',
  } }]);
  assert.ok(screen.query('Text', 'Up 20 points'));
  assert.ok(screen.query('Text', 'From 680 on 2026-11-01'));
  assert.ok(screen.query('Text', 'Entered by you · Score dated 2026-12-01 · 23 days old'));

  await screen.press('Pressable', addAnother);
  screen.query('CreditOptions', 'Credit bureau').change('TransUnion');
  screen.query('CreditOptions', 'Scoring model').change('VANTAGE_SCORE_3_0');
  screen.query('Field', 'Credit score').onChangeText('745');
  screen.query('DateInput', 'Score date').onChange('2026-11-20');
  await screen.press('Button', 'Save score');
  assert.deepEqual(screen.writes[1], { action: 'save', original: null, input: {
    bureau: 'TransUnion', model: 'VANTAGE_SCORE_3_0', score: 745, asOf: '2026-11-20',
  } });
  assert.equal(screen.query('CreditOptions', 'Score history by bureau and model').current, 'TransUnion/VANTAGE_SCORE_3_0');
  assert.equal(screen.query('Button', 'Compare scores'), undefined);
  assert.equal(screen.query('Text', 'Up 20 points'), undefined);
  screen.query('CreditOptions', 'Score history by bureau and model').change('Experian/FICO_SCORE_8');
  assert.ok(screen.query('Text', 'Up 20 points'));
});

async function enterExistingDate(screen, score) {
  await screen.press('Pressable', screen.props.journal.entries.length ? 'Add for another bureau or model' : 'Add a score');
  screen.query('Field', 'Credit score').onChangeText(String(score));
  screen.query('CreditOptions', 'Credit bureau').change(original.bureau);
  screen.query('CreditOptions', 'Scoring model').change(original.model);
  screen.query('DateInput', 'Score date').onChange(original.asOf);
  await screen.press('Button', 'Save score');
}

test('a duplicate date can open the exact saved score from outside the visible history and keep the entered value', async () => {
  const moreRecent = Array.from({ length: 8 }, (_, index) => ({
    ...original, id: `newer-${index}`, asOf: `2026-12-${index + 10}`,
  }));
  const latestDrafts = [];
  const screen = workspace({ ...initial, entries: [...moreRecent, original] },
    { rememberDraft: draft => latestDrafts.push(draft) });
  screen.props.commit = async change => { screen.writes.push(change); };
  assert.equal(screen.query('Pressable', 'Edit score 700 on 2026-12-01'), undefined);
  await enterExistingDate(screen, 740);

  const comparison = screen.query('BudgetDialog', undefined);
  assert.equal(comparison.title, 'Review saved score');
  assert.equal(comparison.focusTarget,
    screen.query('Text', 'A score already exists for the selected bureau, model and date.').ref);
  assert.ok(screen.query('Text', 'Experian · FICO Score 8 · 2026-12-01'));
  assert.ok(screen.query('Text', 'Saved score 700'));
  assert.ok(screen.query('Text', 'Entered score 740'));
  assert.equal(screen.query('Button', 'Save score'), undefined);
  assert.deepEqual(screen.writes, []);

  await screen.press('Button', 'Back to draft');
  const draftScore = screen.query('Field', 'Credit score');
  assert.equal(draftScore.value, '740');
  assert.equal(screen.query('BudgetDialog', undefined).focusTarget, draftScore.ref);
  assert.ok(screen.query('Text', 'Review your draft before saving.'));
  assert.deepEqual(screen.writes, []);
  await screen.press('Button', 'Save score');
  await screen.press('Button', 'Edit saved score');
  assert.equal(screen.query('Field', 'Credit score').value, '740');
  assert.equal(screen.query('DateInput', 'Score date').value, original.asOf);
  assert.deepEqual(latestDrafts.at(-1)?.original, { id: original.id, revision: original.revision });
  assert.deepEqual(screen.writes, []);

  await screen.press('Button', 'Save changes');
  assert.deepEqual(screen.writes, [{ action: 'save', original, input: {
    score: 740, asOf: original.asOf, bureau: original.bureau, model: original.model,
  } }]);
});

test('an identical score already saved for the date needs no edit or write', async () => {
  const screen = workspace();
  await enterExistingDate(screen, original.score);
  assert.ok(screen.query('Text', 'You already recorded this score for the selected bureau, model and date.'));
  assert.ok(screen.query('Text', 'Saved score 700'));
  assert.ok(screen.query('Text', 'Entered score 700'));
  assert.equal(screen.query('Button', 'Edit saved score'), undefined);
  await screen.press('Button', 'Done');
  assert.deepEqual(screen.writes, []);
});

test('editing into another saved date never offers to overwrite that other score, even after a retry', async () => {
  const other = { ...original, asOf: '2026-12-02', id: 'other', score: 715 };
  const occupied = { ...initial, entries: [original, other] };
  for (const retry of [false, true]) {
    const drafts = [];
    const screen = workspace(retry ? initial : occupied, { rememberDraft: draft => drafts.push(draft) });
    await screen.press('Pressable', 'Edit score 700 on 2026-12-01');
    screen.query('Field', 'Credit score').onChangeText('742');
    screen.query('DateInput', 'Score date').onChange(other.asOf);
    await screen.press('Button', 'Save changes');
    if (retry) {
      screen.fresh.data = occupied;
      await screen.press('Button', 'Check latest');
    }
    assert.ok(screen.query('Text', 'A different score uses this bureau, model and date. Check the date and source on your statement.'));
    assert.equal(screen.query('Button', 'Edit saved score'), undefined);
    assert.equal(screen.query('Field', 'Credit score').value, '742');
    assert.equal(screen.query('DateInput', 'Score date').editable, true);
    assert.equal(drafts.at(-1).original.id, original.id);
    assert.equal(screen.writes.length, Number(retry));
    screen.query('DateInput', 'Score date').onChange('2026-12-03');
    await screen.press('Button', 'Save changes');
    assert.equal(screen.writes.at(-1).original.id, original.id);
    assert.equal(screen.writes.at(-1).input.asOf, '2026-12-03');
  }
});

test('a refreshed journal can invalidate an exact match without losing the score or accepting a stale Done', async () => {
  for (const retry of [false, true]) {
    for (const entries of [[], [{ ...original, revision: 2, score: 725 }], [{ ...original, asOf: '2026-12-02', revision: 2 }]]) {
      const screen = workspace(retry ? { ...initial, entries: [] } : initial);
      await enterExistingDate(screen, original.score);
      if (retry) await screen.press('Button', 'Check latest');
      const done = screen.query('Button', 'Done');
      assert.ok(done);
      screen.props.journal = { ...initial, entries };
      assert.equal(screen.query('Button', 'Done'), undefined);
      done.onPress();
      if (entries[0]?.asOf === original.asOf) {
        assert.ok(screen.query('Text', 'Saved score 725'));
        assert.ok(screen.query('Text', 'Entered score 700'));
        await screen.press('Button', 'Back to draft');
      }
      assert.equal(screen.query('Field', 'Credit score').value, '700');
      assert.equal(screen.query('DateInput', 'Score date').value, original.asOf);
      assert.ok(screen.query('Button', 'Save score'));
      assert.equal(screen.writes.length, Number(retry));
    }
  }
});

test('a changed comparison refocuses the review notice once, including when the new score matches the draft', async () => {
  const entered = 740;
  for (const updated of [
    { ...original, revision: 2, score: 730 },
    { ...original, revision: 2, score: entered },
    { ...original, id: 'replacement', score: entered },
  ]) {
    const screen = workspace();
    await enterExistingDate(screen, entered);
    const first = screen.query('BudgetDialog', undefined);
    const staleEdit = screen.query('Button', 'Edit saved score');
    screen.props.journal = { ...initial, entries: [updated] };
    const comparison = screen.query('BudgetDialog', undefined);
    staleEdit.onPress();
    const matches = updated.score === entered;
    const notice = screen.query('Text', matches ? 'You already recorded this score for the selected bureau, model and date.'
      : 'The saved score changed. Review this version before editing.');
    assert.equal(notice.tabIndex, -1);
    assert.equal(comparison.focusTarget, notice.ref);
    assert.notEqual(comparison.focusKey, first.focusKey);
    if (matches) {
      assert.equal(screen.query('Button', 'Edit saved score'), undefined);
      assert.ok(screen.query('Button', 'Done'));
    }

    screen.props.journal = structuredClone(screen.props.journal);
    const rerender = screen.query('BudgetDialog', undefined);
    assert.equal(rerender.focusKey, comparison.focusKey);
    assert.equal(rerender.focusTarget, comparison.focusTarget);
    assert.equal(rerender.title, comparison.title);
    assert.deepEqual(screen.writes, []);
  }
});

test('retry checks for an occupied date and a newer saved revision requires separate review', async () => {
  const drafts = [];
  const screen = workspace({ ...initial, entries: [] }, { rememberDraft: draft => drafts.push(draft) });
  await enterExistingDate(screen, 740);
  assert.deepEqual(screen.writes.map(change => change.original), [null]);
  assert.equal(drafts.at(-1), null);

  screen.fresh.data = initial;
  await screen.press('Button', 'Check latest');
  assert.ok(screen.query('Text', 'Saved score 700'));
  assert.ok(screen.query('Text', 'Entered score 740'));
  assert.deepEqual(drafts.at(-1), {
    kind: 'score', original: null,
    fields: { score: '740', date: original.asOf, bureau: original.bureau, model: original.model },
  });

  const changed = { ...original, revision: 2, score: 730 };
  screen.props.refreshNeeded = { pending: false, retry() {} };
  assert.equal(screen.query('Button', 'Edit saved score').disabled, true);
  await screen.press('Button', 'Edit saved score');
  assert.ok(screen.query('Text', 'Saved score 700'));
  assert.equal(screen.writes.length, 1);

  screen.props.refreshNeeded = null;
  screen.props.journal = { ...initial, entries: [changed] };
  assert.ok(screen.query('Text', 'The saved score changed. Review this version before editing.'));
  assert.ok(screen.query('Text', 'Saved score 730'));
  assert.ok(screen.query('Text', 'Entered score 740'));
  assert.equal(screen.query('Button', 'Save changes'), undefined);
  assert.equal(screen.writes.length, 1);

  await screen.press('Button', 'Edit saved score');
  assert.equal(screen.query('Field', 'Credit score').value, '740');
  assert.deepEqual(drafts.at(-1)?.original, { id: changed.id, revision: changed.revision });
  assert.equal(screen.writes.length, 1);
  await screen.press('Button', 'Save changes');
  assert.deepEqual(screen.writes[1], { action: 'save', original: changed, input: {
    score: 740, asOf: original.asOf, bureau: original.bureau, model: original.model,
  } });
});

test('editing a score retains the recorded source and date', async () => {
  const screen = workspace();
  await screen.press('Pressable', 'Edit score 700 on 2026-12-01');
  assert.equal(screen.query('CreditOptions', 'Credit bureau').current, original.bureau);
  assert.equal(screen.query('CreditOptions', 'Scoring model').current, original.model);
  assert.equal(screen.query('DateInput', 'Score date').value, original.asOf);
});

test('checking an edit re-reads the journal, preserves its draft and requires review of the current score', async () => {
  const screen = workspace();
  await screen.press('Pressable', 'Edit score 700 on 2026-12-01');
  screen.query('Field', 'Credit score').onChangeText('740');
  await screen.press('Button', 'Save changes');
  assert.equal(screen.query('Button', 'Save changes').disabled, true);

  screen.fresh.error = new Error('Couldn’t connect');
  await screen.press('Button', 'Check latest');
  assert.equal(screen.query('Field', 'Credit score').value, '740');
  assert.ok(screen.query('Button', 'Check latest'));

  const latest = { ...original, score: 730, revision: 2 };
  screen.fresh.data = { ...initial, entries: [latest] };
  screen.fresh.error = null;
  await screen.press('Button', 'Check latest');
  assert.deepEqual(screen.requests, [1, 2].map(() => ['read_credit_journal', { p_viewer: 'reader' }]));
  assert.ok(screen.query('Text', 'Your history now shows 730 from Experian · FICO Score 8 for 2026-12-01. Review this version before saving your draft.'));
  assert.equal(screen.query('Field', 'Credit score').value, '740');
  await screen.press('Button', 'Save changes');
  assert.equal(screen.writes.length, 1);
  await screen.press('Button', 'Keep my score draft');
  assert.equal(screen.query('Button', 'Save changes').disabled, false);
  await screen.press('Button', 'Save changes');
  assert.deepEqual(screen.writes.map(({ original: reviewed, input }) => [reviewed.revision, input.score]), [[1, 740], [2, 740]]);
});

test('a recovered score draft survives a brief tab switch only on the reviewed revision', async () => {
  for (const [editAgain, revisionChanges] of [[false, false], [true, false], [true, true]]) {
    const route = await creditRoute({ platform: 'web' });
    try {
      const scores = workspace(initial, { rememberDraft: value => route.scores().rememberDraft(value) });
      await scores.press('Pressable', 'Edit score 700 on 2026-12-01');
      scores.query('Field', 'Credit score').onChangeText('740');
      await scores.press('Button', 'Save changes');

      const reviewed = { ...original, score: 730, revision: 2 };
      route.reader.journal = scores.fresh.data = { ...initial, entries: [reviewed] };
      await scores.press('Button', 'Check latest');
      await scores.press('Button', 'Keep my score draft');
      if (editAgain) scores.query('Field', 'Credit score').onChangeText('741');
      const score = editAgain ? '741' : '740';
      assert.equal(scores.query('Field', 'Credit score').value, score);

      route.changeVisibility(false);
      assert.equal(route.render(), null);
      if (revisionChanges) route.reader.journal = { ...initial, entries: [{ ...reviewed, revision: 3 }] };
      route.changeVisibility(true);
      assert.equal(route.scores(), undefined);
      await new Promise(setImmediate);
      const restored = route.scores().restored;
      if (revisionChanges) {
        assert.equal(restored, undefined);
      } else {
        assert.deepEqual(restored, {
          ...manualDraft,
          fields: { ...manualDraft.fields, score },
          original: { id: reviewed.id, revision: reviewed.revision },
        });
        const reopened = workspace(route.reader.journal, { restored });
        assert.equal(reopened.query('Field', 'Credit score').value, score);
      }
      assert.deepEqual(route.reads, ['reader', 'reader']);
      assert.deepEqual(route.writes, []);
      assert.equal(scores.writes.length, 1);
    } finally {
      route.close();
    }
  }
});

test('a stale foreground snapshot keeps an edited score and review date in their drafts', async () => {
  const scores = workspace();
  await scores.press('Pressable', 'Edit score 700 on 2026-12-01');
  scores.query('Field', 'Credit score').onChangeText('740');
  scores.props.refreshNeeded = { pending: false, retry() {} };
  assert.equal(scores.query('Field', 'Credit score').value, '740');
  assert.equal(scores.query('DateInput', 'Score date').today, undefined);
  assert.equal(scores.query('Button', 'Save changes').disabled, true);
  await scores.press('Button', 'Save changes');
  assert.deepEqual(scores.writes, []);
  scores.props.refreshNeeded = null;
  assert.equal(scores.query('Field', 'Credit score').value, '740');
  assert.equal(scores.query('DateInput', 'Score date').today, initial.today);
  assert.equal(scores.query('Button', 'Save changes').disabled, false);

  const reports = reportWorkspace();
  await reports.press('Edit Equifax review date');
  reports.query('DateInput', 'Report review date').onChange('2026-12-12');
  reports.props.refreshNeeded = { pending: true, retry() {} };
  assert.equal(reports.query('DateInput', 'Report review date').value, '2026-12-12');
  assert.equal(reports.query('DateInput', 'Report review date').today, undefined);
  reports.props.refreshNeeded = null;
  await reports.press('Review date change');
  reports.props.refreshNeeded = { pending: false, retry() {} };
  assert.ok(reports.query('Text', 'Save 2026-12-12 as your review date?'));
  assert.equal(reports.query('Button', 'Save date').disabled, true);
  reports.query('Button', 'Save date').onPress();
  assert.deepEqual(reports.requests, []);
  reports.props.refreshNeeded = null;
  assert.equal(reports.query('Button', 'Save date').disabled, false);
});

test('checking a missing score settles removal without acting on a replacement with the same details', async () => {
  const screen = workspace();
  await screen.press('Pressable', 'Remove score 700 on 2026-12-01');
  await screen.press('Button', 'Remove score');
  screen.fresh.data = { ...initial, entries: [{ ...original, id: 'replacement' }] };
  await screen.press('Button', 'Check latest');
  assert.ok(screen.query('Text', 'The score you selected is no longer in your credit history.'));
  assert.equal(screen.query('Button', 'Remove score'), undefined);
  assert.deepEqual(screen.writes, [{ action: 'remove', original }]);
});

test('recheck uses the score ID for edits and every entered detail for matching new scores', () => {
  const { recheckScoreChange } = journalDomain;
  const input = { ...original, score: 742 };
  const save = { action: 'save', original, input };
  const snapshot = (row) => ({ ...initial, entries: [row] });
  assert.deepEqual(recheckScoreChange(snapshot({ ...input, revision: 2 }), save), { kind: 'matches' });
  assert.deepEqual(recheckScoreChange(snapshot({ ...input, id: 'replacement' }), save), { kind: 'missing' });
  const add = { ...save, original: null };
  assert.deepEqual(recheckScoreChange(snapshot({ ...input, id: 'new' }), add), { kind: 'matches' });
  assert.deepEqual(recheckScoreChange(snapshot({ ...input, score: 743 }), add), { kind: 'occupied' });
  assert.deepEqual(recheckScoreChange(snapshot({ ...input, bureau: 'Equifax' }), add), { kind: 'ready' });
});
