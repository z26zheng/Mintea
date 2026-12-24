import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as journalDomain from '../packages/core/src/domain/creditJournal.ts';

const original = { id: 'score-1', revision: 1, score: 700, asOf: '2026-12-01', bureau: 'Experian', model: 'FICO_SCORE_8' };
const initial = { userId: 'reader', today: '2026-12-24', entries: [original], reviewed: {} };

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

function workspace() {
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
    journal: initial, navigation: { choice: '', limit: 8 }, busy: false,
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

  function query(type, label) {
    stateIndex = 0;
    refIndex = 0;
    function find(element) {
      if (Array.isArray(element)) return element.map(find).find(Boolean);
      if (!element?.props) return;
      if (typeof element.type === 'function') return find(element.type(element.props));
      if (element.type === type && [element.props.label, element.props.accessibilityLabel, element.props.children].includes(label)) return element.props;
      return find(element.props.children);
    }
    return find(CreditScores(props));
  }

  async function press(type, label) {
    query(type, label).onPress();
    await new Promise(setImmediate);
  }
  return { fresh, requests, writes, query, press };
}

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
