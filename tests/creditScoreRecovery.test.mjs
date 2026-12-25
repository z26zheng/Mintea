import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as creditAccess from '../apps/mintea/lib/creditAccess.ts';
import * as journalDomain from '../packages/core/src/domain/creditJournal.ts';

const original = { id: 'score-1', revision: 1, score: 700, asOf: '2026-12-01', bureau: 'Experian', model: 'FICO_SCORE_8' };
const initial = { userId: 'reader', today: '2026-12-24', entries: [original], reviewed: {}, reviewRevisions: {} };

function load(path, modules) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return exports;
}

function findProps(element, matches) {
  if (Array.isArray(element)) return element.map(child => findProps(child, matches)).find(Boolean);
  if (!element?.props) return;
  if (typeof element.type === 'function') return findProps(element.type(element.props), matches);
  if (matches(element)) return element.props;
  return findProps(element.props.children, matches) ?? findProps(element.props.footer, matches);
}

function workspace(journal = initial, children) {
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  const node = (type, props) => ({ type, props });
  const { CreditScores } = load('../apps/mintea/components/credit/CreditScores.tsx', {
    react: {
      useRef(initialValue) {
        const slot = refIndex++;
        return refs[slot] ?? (refs[slot] = { current: initialValue });
      },
      useState(initialValue) {
        const slot = stateIndex++;
        if (!(slot in states)) states[slot] = initialValue;
        return [states[slot], (value) => { states[slot] = value; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable', useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    '@mintea/core': { ...journalDomain, formatFullDate: (value) => value },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DateInput': { DateInput: 'DateInput' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon', Field: 'Field' },
    './CreditParts': { CreditOptions: 'CreditOptions', ScoreLine: 'ScoreLine', Section: 'Section', ReportIllustration: 'ReportIllustration' },
  });
  const { getCreditJournal } = load('../packages/core/src/db/creditJournal.ts', { '../domain/creditJournal': journalDomain });

  const fresh = { data: initial, error: null };
  const requests = [];
  const writes = [];
  const props = {
    journal, children, navigation: { choice: '', limit: 8 }, busy: false,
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
    return CreditScores(props);
  }

  function query(type, label) {
    return findProps(render(), element => element.type === type &&
      [element.props.label, element.props.accessibilityLabel, element.props.children].includes(label));
  }

  async function press(type, label) {
    query(type, label).onPress();
    await new Promise(setImmediate);
  }
  return { fresh, requests, writes, query, press, render };
}

function reportWorkspace() {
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
    './CreditParts': { OfficialLink: 'OfficialLink', Section: 'Section' },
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
    journal: fresh, busy: false, navigation: { expanded: 'Equifax' },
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

test('report edits keep their reviewed revision and require a new confirmation after a check', async () => {
  const screen = reportWorkspace();
  await screen.press('Edit Equifax review date');
  assert.equal(screen.query('DateInput', 'Report review date').value, '2026-12-01');
  screen.query('DateInput', 'Report review date').onChange('2026-12-25');
  assert.equal(screen.query('Button', 'Review date change').disabled, true);
  screen.query('DateInput', 'Report review date').onChange('2024-02-29');
  await screen.press('Review date change');
  assert.deepEqual(screen.requests, []);
  screen.remote.data = { ...screen.props.journal, reviewed: { Equifax: '2026-12-20' }, reviewRevisions: { Equifax: 2 } };
  screen.props.journal = screen.remote.data; // A passive refresh did not rebind the confirmation.
  await screen.press('Save date');
  assert.deepEqual(screen.requests, [['set_credit_review_date', {
    p_viewer: 'reader', p_bureau: 'Equifax', p_reviewed_on: '2024-02-29', p_expected_revision: 1,
  }]]);
  assert.equal(screen.query('Button', 'Save date'), undefined);

  await screen.press('Check latest');
  assert.deepEqual(screen.requests[1], ['read_credit_journal', { p_viewer: 'reader' }]);
  assert.equal(screen.requests.length, 2);
  assert.ok(screen.query('Text', 'Saved review date: 2026-12-20.'));
  screen.remote.writeError = null;
  await screen.press('Save date');
  assert.deepEqual(screen.requests[2], ['set_credit_review_date', {
    p_viewer: 'reader', p_bureau: 'Equifax', p_reviewed_on: '2024-02-29', p_expected_revision: 2,
  }]);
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

async function testReportWorkspace(responses) {
  const states = [];
  const effects = [];
  const requests = [];
  let mounting = true;
  let stateIndex = 0;
  const node = (type, props) => ({ type, props });
  const client = { functions: { async invoke(name, { body }) {
    assert.equal(name, 'credit-report');
    requests.push(body);
    assert.ok(responses.length, 'unexpected test report request');
    return responses.shift();
  } } };
  const { CreditReportSession } = load('../apps/mintea/components/credit/CreditReportSession.tsx', {
    react: {
      useState(value) {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof value === 'function' ? value() : value;
        return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
      },
      useRef: value => ({ current: value }),
      useCallback: callback => callback,
      useEffect(effect) { if (mounting) effects.push(effect); },
      useLayoutEffect() {},
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
    '@mintea/core': { formatFullDate: date => date },
    '../../lib/auth': { useAuth: () => ({ client, isCurrentSession: () => true }) },
    '../../lib/creditAccess': creditAccess,
    '../../lib/receiptFile': {},
    '../ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon', Field: 'Field' },
    './CreditParts': { CreditOptions: 'CreditOptions', OfficialLink: 'OfficialLink', Section: 'Section' },
  });
  function render() {
    stateIndex = 0;
    return CreditReportSession({ viewer: 'test-reader', reveal() {} });
  }
  assert.equal(render(), null);
  mounting = false;
  effects.forEach(effect => effect());
  await new Promise(setImmediate);
  return {
    render, requests,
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

test('the test-report card stays hidden until the reader has verified test access', async () => {
  for (const initialStatus of [
    lostReply, reportStatus({ phase: 'off', mode: null }), reportStatus({ phase: 'off', mode: 'unexpected' }),
    reportStatus({ mode: 'simulator' }), reportStatus({ phase: 'close', mode: 'simulator' }),
  ]) {
    const screen = await testReportWorkspace([initialStatus]);
    assert.equal(screen.render(), null);
    assert.deepEqual(screen.requests, [{ viewer: 'test-reader', action: 'status' }]);
  }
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

async function exportWorkspace() {
  const state = [];
  const refs = [];
  const mount = [];
  const reads = [];
  const files = [];
  const reader = { journal: initial, availability: Promise.resolve() };
  let stateIndex;
  let refIndex;
  const node = (type, props) => ({ type, props });
  const requestDeadline = load('../apps/mintea/lib/requestDeadline.ts', {});
  const { prepareFileHandoff } = load('../apps/mintea/lib/fileHandoff.ts', { './requestDeadline': requestDeadline });
  const { saveTextFile } = load('../apps/mintea/lib/saveFile.ts', {
    './nativeFiles': {
      async sharePrivateFile(name, contents, mime, { isCurrent, verifyBeforeHandoff, handoff }) {
        await prepareFileHandoff(async signal => {
          await reader.availability;
          if (!signal.aborted && isCurrent()) await verifyBeforeHandoff(signal);
        }, handoff);
        if (!isCurrent() || handoff.signal.aborted) return false;
        handoff.onHandoff();
        files.push({ name, contents, mime });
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
        return [state[index], next => { state[index] = next; }];
      },
      useCallback: callback => callback,
      useLayoutEffect: effect => mount.push(effect),
      useEffect() {},
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { AppState: { currentState: 'active' }, Platform: { OS: 'ios' }, ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    '@tanstack/react-query': { useQuery: () => ({}), onlineManager: { isOnline: () => true } },
    'expo-router': { useIsFocused: () => true },
    '@mintea/core': {
      ...journalDomain, profileQuery() {}, async getCreditJournal(_client, viewer) {
        reads.push(viewer);
        return reader.journal;
      },
    },
    '../components/credit/CreditReportSession': { CreditReportSession: 'CreditReportSession' },
    '../components/credit/CreditReports': { CreditReports: 'CreditReports' },
    '../components/credit/CreditScores': { CreditScores: 'CreditScores' },
    '../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../components/ui': { ErrorNotice: 'ErrorNotice', Loading: 'Loading', ModalHeader: 'ModalHeader', Screen: 'Screen' },
    '../lib/auth': { useAuth: () => ({ client: {}, queryViewer: initial.userId, session: { user: { id: initial.userId } }, isCurrentSession: () => true }) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width: 320, fontScale: 1 }) },
    '../lib/deviceLock': { useDeviceLock: () => null },
    '../lib/deviceLockState': {},
    '../lib/requestDeadline': requestDeadline,
    '../lib/saveFile': { saveTextFile },
    '../lib/useDismiss': { useDismiss: () => () => {} },
  });

  function scores() {
    stateIndex = 0;
    refIndex = 0;
    mount.length = 0;
    const access = Credit().props.children;
    const body = access.type(access.props);
    return findProps(body.type(body.props), element => element.type === 'CreditScores');
  }
  scores();
  const close = mount[0]();
  await new Promise(setImmediate);
  return { reader, reads, files, scores, close };
}

test('a credit export checks the journal immediately before handoff and rejects a newly changed copy', async () => {
  const screen = await exportWorkspace();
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

test('leaving the credit workspace cancels export preparation before any new private read or handoff', async () => {
  const screen = await exportWorkspace();
  let makeAvailable;
  screen.reader.availability = new Promise(resolve => { makeAvailable = resolve; });
  const stopped = assert.rejects(screen.scores().download(), /The export check ended/);
  screen.close();
  makeAvailable();
  await stopped;
  assert.deepEqual(screen.reads, ['reader']);
  assert.deepEqual(screen.files, []);
});

test('score history choices next to the chart identify each source and the age of its latest score', () => {
  const otherBureau = { ...original, id: 'equifax', bureau: 'Equifax', score: 734, asOf: initial.today };
  const otherModel = { ...original, id: 'vantage', model: 'VANTAGE_SCORE_4_0', score: 712, asOf: '2026-12-23' };
  const older = { ...original, id: 'older', score: 690, asOf: '2026-11-01' };
  const reports = { type: 'Reports', props: {} };
  const screen = workspace({ ...initial, entries: [original, otherBureau, otherModel, older] }, reports);
  const label = 'Score history by bureau and model';
  const choices = screen.query('CreditOptions', label);
  assert.equal(screen.render().props.children[2], reports);
  assert.equal(choices.current, 'Equifax/FICO_SCORE_8');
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
