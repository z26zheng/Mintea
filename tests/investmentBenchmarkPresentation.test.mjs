import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as model from '../packages/core/src/domain/investmentReturn.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { decimalFormAmount } from '../apps/mintea/lib/formKeyboard.ts';

const start = '2026-11-20';
const end = '2026-12-20';
const props = { client: {}, accountLabel: 'Brokerage', account: { id: 'account', name: 'Brokerage', household_id: 'home', currency: 'USD',
  visibility: 'private', owner_user_id: 'reader' }, viewer: 'reader', today: '2026-12-21', visible: true, close() {} };
const balance = (date, balanceCents) => ({ date, balanceCents, currency: 'USD' });
const snapshot = (close = 121_000, flows = []) => ({ snapshots: [balance(end, close), balance(start, 100_000)], flows });

function returnDialog(t, initial = snapshot()) {
  const source = readFileSync(new URL('../apps/mintea/components/holdings/InvestmentReturn.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'InvestmentReturn.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const virtual = (type, props) => ({ type, props });
  const data = { snapshot: initial, fetchStatus: 'idle', refetches: 0 };
  const slots = [];
  const effects = [];
  const announcements = [];
  const focusEvents = [];
  const frames = new Map();
  let nextFrame = 0;
  let slot = 0;
  let pending;
  const showAfterRender = [];
  const modules = {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useRef(value) {
        const index = slot++;
        return slots[index] ??= { current: value };
      },
      useMemo(read) { return read(); },
      useEffect(effect, deps) {
        const index = slot++;
        const previous = effects[index];
        if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) {
          showAfterRender.push(() => { previous?.cleanup?.(); effects[index] = { deps, cleanup: effect() }; });
        }
      },
    },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': {
      View: 'View', Text: 'Text', ScrollView: 'ScrollView', Pressable: 'Pressable', Modal: 'Modal', KeyboardAvoidingView: 'KeyboardAvoidingView',
      Keyboard: { dismiss() {} }, Platform: { OS: 'ios' },
      AccessibilityInfo: { announceForAccessibilityWithOptions: (message) => announcements.push(message),
        sendAccessibilityEvent: (element, event) => focusEvents.push([element.label, event]) },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '../SceneModal': { SceneModal: 'Modal' },
    '@tanstack/react-query': {
      useQuery: () => ({ data: data.snapshot, isSuccess: true, isFetchedAfterMount: true,
        fetchStatus: data.fetchStatus, isPaused: data.fetchStatus === 'paused',
        refetch() { data.refetches += 1; return Promise.resolve({ data: data.snapshot }); },
      }),
      useMutation: ({ mutationFn, onSuccess, onSettled }) => ({ reset() {}, mutate(value) {
        pending = Promise.resolve().then(() => mutationFn(value)).then(onSuccess).finally(onSettled);
      } }),
    },
    '@mintea/core': { ...model, formatFullDate: (date) => date, formatMoney, isValidIsoDate },
    '../../lib/formKeyboard': { decimalFormAmount }, '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../DateInput': { DateInput: 'DateInput' },
    '../ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Field: 'Field', IconButton: 'IconButton',
      Money: 'Money', SegmentedControl: 'SegmentedControl', Skeleton: 'Skeleton' },
  };
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    (name) => modules[name], exports,
    (callback) => { const id = ++nextFrame; frames.set(id, callback); return id; },
    (id) => frames.delete(id),
  );
  t.after(() => effects.forEach(({ cleanup }) => cleanup?.()));

  function render(overrides = {}) {
    slot = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      if (node.type === 'Text' && node.props.ref) node.props.ref.current = { label: node.props.children };
      visit(node.props.children);
      visit(node.props.accessory);
    }
    visit(exports.InvestmentReturn({ ...props, ...overrides }));
    showAfterRender.splice(0).forEach((effect) => effect());
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback());
    const find = (type, label) => nodes.find((node) => node.type === type && (label === undefined || node.props.label === label ||
      node.props.accessibilityLabel === label ||
      [node.props.children].flat().some((child) => child?.props?.children === label)))?.props;
    return { find, text: nodes.flatMap(({ props }) => [props.children].flat(Infinity).filter((child) =>
      typeof child === 'string' || typeof child === 'number')).join(' ').replace(/\s+/g, ' ') };
  }
  return { render, data, announcements, focusEvents, settled: () => pending };
}

const cashReview = 'I confirm every external transfer in this period was a cash deposit or withdrawal and is recorded.';
const timingReview = 'I verified that the opening, closing, and cash-flow-day balances reflect the end of each day and include its transfers. I confirmed that transfers occurred at day end.';
const benchmarkReview = 'I checked that the benchmark matches these dates, currency, and total-return basis.';
const comparison = 'Compare a benchmark';

async function reviewTimeWeighted(dialog) {
  dialog.render().find('Pressable', cashReview).onPress();
  await dialog.settled();
  dialog.render().find('Pressable', timingReview).onPress();
  await dialog.settled();
}

test('the account return dialog focuses its heading when opened', (t) => {
  const dialog = returnDialog(t);
  dialog.render({ visible: false });
  assert.deepEqual(dialog.focusEvents, []);
  dialog.render();
  dialog.render();
  assert.deepEqual(dialog.focusEvents, [['Account return', 'focus']]);
});

test('a reviewed time-weighted return compares a signed benchmark locally after explicit alignment', async (t) => {
  const dialog = returnDialog(t);
  assert.equal(dialog.render().find('Pressable', comparison), undefined);
  assert.match(dialog.render().text, /Benchmark comparison becomes available after you review the time-weighted return/);
  await reviewTimeWeighted(dialog);
  dialog.render().find('Pressable', comparison).onPress();
  assert.match(dialog.render().text, /2026-11-20 to 2026-12-20 · USD/);
  assert.equal(dialog.render().find('Button', 'Compare returns').disabled, true);
  dialog.render().find('IconButton', 'Make benchmark return negative').onPress();
  assert.equal(dialog.render().find('Field', 'Benchmark return (%)').value, '-');
  dialog.render().find('Field', 'Benchmark return (%)').onChangeText('-100.01');
  assert.match(dialog.render().find('Field', 'Benchmark return (%)').error, /at least −100%/);
  dialog.render().find('Field', 'Benchmark return (%)').onChangeText('-8,25');
  assert.equal(dialog.render().find('Button', 'Compare returns').disabled, true);
  dialog.render().find('Pressable', benchmarkReview).onPress();
  dialog.render().find('Button', 'Compare returns').onPress();
  assert.match(dialog.render().text, /29.25 percentage points above the benchmark.*Account \+21.00%.*Entered benchmark −8.25%/);
  assert.deepEqual(dialog.announcements, ['29.25 percentage points above the benchmark']);
  assert.equal(dialog.data.refetches, 2);
  dialog.render().find('Field', 'Benchmark return (%)').onChangeText('25');
  assert.doesNotMatch(dialog.render().text, /percentage points above the benchmark/);
  assert.equal(dialog.render().find('Button', 'Compare returns').disabled, true);
  dialog.render().find('Pressable', benchmarkReview).onPress();
  dialog.render().find('Button', 'Compare returns').onPress();
  assert.match(dialog.render().text, /4.00 percentage points below the benchmark/);
  assert.equal(dialog.data.refetches, 2);
});

test('an unchanged recheck preserves the comparison but corrected evidence and closing clear it', async (t) => {
  const dialog = returnDialog(t);
  await reviewTimeWeighted(dialog);
  dialog.render().find('Pressable', comparison).onPress();
  dialog.render().find('Field', 'Benchmark return (%)').onChangeText('21');
  dialog.render().find('Pressable', benchmarkReview).onPress();
  dialog.render().find('Button', 'Compare returns').onPress();
  assert.match(dialog.render().text, /0.00 percentage points · Matched the benchmark/);
  dialog.data.fetchStatus = 'fetching';
  assert.doesNotMatch(dialog.render().text, /Entered benchmark/);
  dialog.data.fetchStatus = 'idle';
  assert.match(dialog.render().text, /Matched the benchmark/);
  dialog.data.snapshot = snapshot(121_001);
  assert.equal(dialog.render().find('Pressable', comparison), undefined);
  assert.match(dialog.render().text, /previous benchmark draft was cleared/);
  await reviewTimeWeighted(dialog);
  dialog.render().find('Pressable', comparison).onPress();
  assert.equal(dialog.render().find('Field', 'Benchmark return (%)').value, '');
  dialog.render().find('Field', 'Benchmark return (%)').onChangeText('25');
  dialog.render({ visible: false });
  assert.equal(dialog.render().find('Pressable', comparison), undefined);
  await reviewTimeWeighted(dialog);
  dialog.render().find('Pressable', comparison).onPress();
  assert.equal(dialog.render().find('Field', 'Benchmark return (%)').value, '');
});

test('a Dietz estimate alone never offers a benchmark comparison', async (t) => {
  const dialog = returnDialog(t, snapshot(121_000, [{ id: 'deposit', direction: 'deposit', amount_cents: 10_000,
    flow_date: '2026-12-03', currency: 'USD' }]));
  dialog.render().find('Pressable', cashReview).onPress();
  await dialog.settled();
  assert.match(dialog.render().text, /Modified Dietz estimate/);
  assert.match(dialog.render().text, /Time-weighted return needs a recorded balance/);
  assert.equal(dialog.render().find('Pressable', comparison), undefined);
});

test('the review keeps account fees in the return and asks readers to verify transfer timing', async (t) => {
  const deposit = { id: 'deposit', direction: 'deposit', amount_cents: 10_000, flow_date: end, currency: 'USD' };
  const dialog = returnDialog(t, snapshot(109_000, [deposit]));
  assert.match(dialog.render().text, /Investment fees charged to the account are part of its return/);
  dialog.render().find('Pressable', cashReview).onPress();
  await dialog.settled();
  assert.match(dialog.render().text, /Modified Dietz estimate −1\.00%/);
  assert.doesNotMatch(dialog.render().text, /Time-weighted return −1\.00%/);
  dialog.render().find('Pressable', timingReview).onPress();
  await dialog.settled();
  assert.match(dialog.render().text, /Time-weighted return −1\.00%/);
});

test('the return picker omits unusable dates and preserves the chosen period until a replacement is accepted', (t) => {
  const older = '2026-11-01';
  const dialog = returnDialog(t, { snapshots: [
    balance('2026-12-21', 131_000), balance(end, 121_000), balance('2026-12-14', -1),
    balance('2026-12-13', Number.NaN), balance('2026-12-12', 100_001), balance('2026-12-12', 100_002),
    balance(start, 100_000), balance(older, 95_000),
  ], flows: [] });
  dialog.render().find('Pressable', 'Opening balance, 2026-11-20, $1,000.00').onPress();
  const picker = dialog.render();
  for (const date of ['2026-12-21', '2026-12-14', '2026-12-13', '2026-12-12']) {
    assert.equal(picker.find('Pressable', date), undefined);
  }
  picker.find('Pressable', older).onPress();
  dialog.data.snapshot = snapshot();
  const unavailable = dialog.render();
  assert.match(unavailable.text, /Selected period unavailable 2026-11-01 to 2026-12-20/);
  assert.equal(unavailable.find('Pressable', cashReview), undefined);
  unavailable.find('Button', 'Use suggested dates').onPress();
  assert.match(dialog.render().text, /Recorded balances Opening 2026-11-20 Closing 2026-12-20/);
  assert.ok(dialog.render().find('Pressable', cashReview));
});

test('reviewing suggested dates keeps the period fixed as newer evidence arrives', async (t) => {
  const dialog = returnDialog(t);
  await reviewTimeWeighted(dialog);
  dialog.data.snapshot = { ...snapshot(), snapshots: [balance('2026-12-21', 160_000), ...snapshot().snapshots] };
  const reviewed = dialog.render({ today: '2026-12-22' });
  assert.match(reviewed.text, /Opening 2026-11-20 Closing 2026-12-20/);
  assert.match(reviewed.text, /Time-weighted return \+21\.00%/);
});
