import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as choiceKeyboard from '../apps/mintea/lib/choiceKeyboard.ts';

import { parseDelimitedCsvFile } from '../packages/core/src/domain/csvImport.ts';
import * as holdings from '../packages/core/src/domain/holdings.ts';

const csv = 'Name,Asset class,Quantity,Unit price,Price date,Symbol,Alternate symbol\n' +
  'Example Fund,fund,2,12,2026-12-20,OLD,NEW';
const accounts = ['First account', 'Second account'].map((name, id) => ({ id: String(id), name, currency: 'USD' }));

function compile(path) {
  const file = new URL(`../apps/mintea/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } });
  return new Function('require', 'exports', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', outputText);
}

const loadImport = compile('components/holdings/HoldingImport.tsx');
const loadFormat = compile('components/CsvNumberFormat.tsx');
const loadFocus = compile('lib/useInlineFocus.ts');

function workflow(platform = 'web', eligibleAccounts = accounts) {
  const state = [];
  const frames = new Map();
  const focus = [];
  const requests = [];
  const imported = [];
  let slot = 0;
  let frameId = 0;
  let effects = [];
  let closed = 0;
  let resolve;
  let pickedFile = { name: 'holdings.csv', text: csv };
  const body = {};
  const document = { body, activeElement: body, visibilityState: 'visible' };
  const nativeDocument = new Proxy({}, { get() { assert.fail('Native focus must not read the DOM'); } });
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
      },
      useRef(initial) { const index = slot++; return state[index] ??= { current: initial }; },
      useCallback: (callback) => callback,
      useMemo: (compute) => compute(),
      useEffect(effect, deps) {
        const index = slot++;
        const previous = state[index];
        if (deps && previous?.deps && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
        effects.push(() => { previous?.cleanup?.(); state[index] = { deps, cleanup: effect() }; });
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: platform }, View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
      KeyboardAvoidingView: 'KeyboardAvoidingView', AccessibilityInfo: { sendAccessibilityEvent: (node) => focus.push(node.name) },
    },
    '@expo/vector-icons/Ionicons': { default: 'Ionicons' },
    'expo-crypto': { randomUUID: () => 'receipt' },
    '@mintea/core': { ...holdings, parseDelimitedCsvFile },
    '@mintea/core/domain/holdings': holdings,
    '@mintea/core/db/holdings': { reviewInvestmentHoldingImport(_, input) {
      requests.push(input);
      return new Promise((complete) => { resolve = complete; });
    } },
    '../SceneModal': { SceneModal: 'SceneModal' },
    '../CsvNumberFormat': {},
    '../lib/choiceKeyboard': choiceKeyboard,
    '../../lib/choiceKeyboard': choiceKeyboard,
    '../../lib/pickCsvFile': { pickCsvFile: async () => pickedFile },
    '../../lib/saveFile': { saveTextFile: async () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useInlineFocus': {},
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice', ModalHeader: 'ModalHeader' },
  };
  const load = (code, exports) => code((id) => modules[id], exports, platform === 'web' ? document : nativeDocument,
    (callback) => { frames.set(++frameId, callback); return frameId; }, (id) => frames.delete(id));
  load(loadFocus, modules['../../lib/useInlineFocus']);
  load(loadFormat, modules['../CsvNumberFormat']);
  const exports = {};
  load(loadImport, exports);

  function render() {
    slot = 0;
    effects = [];
    const nodes = [];
    const hosts = new Map();
    const text = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node)
      ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      const ref = node.props.ref;
      const host = { name: node.props.label ?? text(node), focus() {
        document.activeElement = this;
        focus.push(this.name);
        node.props.onFocus?.();
      }, scrollTo() {} };
      hosts.set(node, host);
      if (typeof ref === 'function') ref(host);
      else if (ref) ref.current = host;
      visit(node.props.children);
    }
    const tree = exports.HoldingImport({ client: {}, accounts: eligibleAccounts, initialAccount: eligibleAccounts[0].id, today: '2026-12-21', visible: true,
      close: () => { closed++; }, opener: { current: null }, onImported: (...receipt) => imported.push(receipt) });
    visit(tree);
    // Detached choices lose focus before the hook's effect runs.
    if (![...hosts.values()].includes(document.activeElement)) document.activeElement = body;
    effects.forEach((run) => run());
    frames.forEach((run) => run());
    frames.clear();
    const find = (predicate) => nodes.find(predicate)?.props;
    const groupNode = nodes.find(({ props }) => props.accessibilityRole === 'radiogroup');
    function keyChoice(prefix, key) {
      const currentTarget = { querySelectorAll: () => radios };
      const radios = [groupNode.props.children].flat(Infinity).map((node) => {
        const host = hosts.get(node);
        return Object.assign(host, {
          tagName: 'DIV', ownerDocument: document, click: node.props.onPress,
          getAttribute: (name) => name === 'role' ? 'radio' : String(node.props[name]),
          closest: (selector) => selector === '[role="radiogroup"]' ? currentTarget : node.props.disabled ? host : null,
        });
      });
      const target = radios.find(({ name }) => name.startsWith(prefix));
      assert.ok(target, prefix);
      document.activeElement = target;
      const event = { key, currentTarget, target, nativeEvent: {}, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; } };
      if (key === ' ') choiceKeyboard.activateChoiceWithSpace(event);
      else groupNode.props.onKeyDown(event);
      assert.equal(event.defaultPrevented, true);
    }
    return {
      text: () => text(tree),
      close: find(({ type }) => type === 'ModalHeader').onClose,
      back: find(({ type }) => type === 'SceneModal').onRequestClose,
      button: (label) => find((node) => node.type === 'Button' && node.props.label === label),
      choice: (role, prefix) => find((node) => node.props.accessibilityRole === role && text(node).startsWith(prefix)),
      group: groupNode?.props.accessibilityLabel,
      tabStops: [groupNode?.props.children].flat(Infinity).filter((node) => node?.props.tabIndex === 0).map(text),
      keyChoice,
    };
  }

  return { render, focus, requests, imported, get closed() { return closed; },
    suspend() {
      for (const [index, slot] of state.entries()) {
        if (!slot || !Object.hasOwn(slot, 'cleanup')) continue;
        slot.cleanup?.();
        delete state[index];
      }
    },
    file: async () => { render().button('Choose CSV').onPress(); await new Promise(setImmediate); },
    async replace(file) {
      pickedFile = file;
      render().button('Choose another CSV').onPress();
      await new Promise(setImmediate);
    },
    finish: async (insertedCount = 0) => {
      resolve({ insertedCount, rows: [{ line: 2, status: 'ready' }], revision: 'reviewed', changed: false });
      await new Promise(setImmediate);
    },
  };
}

test('a holdings CSV arriving under an Android access cover still requires manual review', async () => {
  const flow = workflow('android', accounts.slice(0, 1));
  const picking = flow.file();
  assert.equal(flow.render().button('Choose CSV').loading, true);
  flow.suspend();
  await picking;
  const resumed = flow.render();
  assert.match(resumed.text(), /holdings\.csv/);
  assert.equal(resumed.button('Review import').disabled, false);
  assert.deepEqual(flow.requests, []);
  assert.deepEqual(flow.imported, []);
});

test('the number choice gates the review and expires on a replacement file', async () => {
  const flow = workflow('web', accounts.slice(0, 1));
  const file = { name: 'broker.csv', text: 'Name;Quantity;Price;Price date;Asset class\nFund;0,250;12,375;2026-12-20;ETF' };
  await flow.file();
  await flow.replace(file);
  const step = flow.render();
  assert.equal(step.group, 'CSV number format');
  assert.equal(step.button('Review import').disabled, true);
  step.button('Review import').onPress();
  assert.equal(flow.requests.length, 0);
  await new Promise(setImmediate);
  step.choice('radio', 'Decimal point').onPress();
  assert.equal(flow.render().button('Review import').disabled, true);
  flow.render().choice('radio', 'Decimal comma').onPress();
  assert.equal(flow.render().button('Review import').disabled, false);
  await flow.replace(file);
  assert.equal(flow.render().button('Review import').disabled, true);
  flow.render().choice('radio', 'Decimal comma').onPress();
  flow.render().button('Review import').onPress();
  assert.equal(flow.requests[0].rows[0].quantity_micros, 250000);
  assert.equal(flow.requests[0].rows[0].unit_price_micros, 12375000);
  await flow.finish();
});

test('a replacement holdings CSV needs a fresh destination and focuses its chooser', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const flow = workflow(platform);
    await flow.file();
    flow.render().button('First account · USD').onPress();
    flow.render().choice('radio', 'Second account').onPress();
    await flow.replace({ name: 'replacement.csv', text: csv.replace('Example Fund', 'Replacement Fund') });

    const mapping = flow.render();
    assert.match(mapping.text(), /replacement\.csv.*Choose a destination account for this CSV/);
    assert.equal(flow.focus.at(-1), 'Choose an investment account');
    assert.equal(mapping.button('Second account · USD'), undefined);
    assert.equal(mapping.button('Review import').disabled, true);
    assert.equal(flow.requests.length, 0);

    mapping.button('Choose an investment account').onPress();
    const picker = flow.render();
    assert.equal(picker.choice('radio', 'Second account').accessibilityState.checked, false);
    assert.deepEqual(picker.tabStops, platform === 'web' ? ['First account · USD'] : []);
    flow.render().choice('radio', 'First account').onPress();
    const remapped = flow.render();
    assert.equal(flow.focus.at(-1), 'Match CSV columns');
    assert.equal(remapped.button('Review import').disabled, false);
    remapped.button('Review import').onPress();
    assert.equal(flow.requests[0].accountId, '0');
    assert.equal(flow.requests[0].rows[0].name, 'Replacement Fund');
    await flow.finish();
  }
});

test('canceling or rejecting a replacement keeps the original holdings file and destination', async () => {
  const flow = workflow();
  await flow.file();
  flow.render().button('First account · USD').onPress();
  flow.render().choice('radio', 'Second account').onPress();
  for (const replacement of [null, { name: 'invalid.csv', text: 'Name' }]) {
    await flow.replace(replacement);
    const mapping = flow.render();
    assert.match(mapping.text(), /holdings\.csv/);
    assert.ok(mapping.button('Second account · USD'));
    assert.equal(mapping.button('Review import').disabled, false);
  }
});

test('a replacement with a single holdings destination keeps the account and focuses the new columns', async () => {
  const flow = workflow('web', accounts.slice(0, 1));
  await flow.file();
  await flow.replace({ name: 'replacement.csv', text: csv });
  const mapping = flow.render();
  assert.match(mapping.text(), /replacement\.csv/);
  assert.doesNotMatch(mapping.text(), /Choose a destination account for this CSV/);
  assert.ok(mapping.button('First account · USD'));
  assert.equal(mapping.button('Review import').disabled, false);
  assert.equal(flow.focus.at(-1), 'Match CSV columns');
});

test('holdings picker arrows skip assigned columns and only confirmation changes a choice', async () => {
  const flow = workflow();
  await flow.file();
  flow.render().button('First account · USD').onPress();
  const accountPicker = flow.render();
  assert.deepEqual(accountPicker.tabStops, ['First account · USD']);
  accountPicker.keyChoice('First account', 'ArrowDown');
  assert.equal(flow.focus.at(-1), 'Second account · USD');
  const secondFocused = flow.render();
  assert.equal(secondFocused.choice('radio', 'First account')['aria-checked'], true);
  assert.deepEqual(secondFocused.tabStops, ['Second account · USD']);
  accountPicker.keyChoice('Second account', ' ');
  assert.equal(flow.render().group, undefined);
  assert.equal(flow.focus.at(-1), 'Second account · USD');
  flow.render().button('Second account · USD').onPress();
  let reopened = flow.render();
  assert.deepEqual(reopened.tabStops, ['Second account · USD']);
  reopened.keyChoice('Second account', 'Home');
  assert.deepEqual(flow.render().tabStops, ['First account · USD']);
  flow.render().back();
  flow.render().button('Second account · USD').onPress();
  assert.deepEqual(flow.render().tabStops, ['Second account · USD']);
  flow.render().back();

  flow.render().choice('button', 'Ticker').onPress();
  const columns = flow.render();
  assert.equal(columns.choice('radio', '1. Name').disabled, true);
  assert.equal(columns.choice('radio', '1. Name').tabIndex, -1);
  assert.deepEqual(columns.tabStops, ['6. SymbolOLD']);
  columns.keyChoice('7. Alternate symbol', 'Home');
  assert.match(flow.focus.at(-1), /^6\. Symbol/);
  columns.keyChoice('6. Symbol', 'ArrowDown');
  assert.match(flow.focus.at(-1), /^7\. Alternate symbol/);
  const alternateFocused = flow.render();
  assert.equal(alternateFocused.choice('radio', '6. Symbol')['aria-checked'], true);
  assert.deepEqual(alternateFocused.tabStops, ['7. Alternate symbolNEW']);
  columns.keyChoice('7. Alternate symbol', ' ');
  assert.equal(flow.render().group, undefined);
  assert.match(flow.focus.at(-1), /Ticker.*7\. Alternate symbol/);
  flow.render().choice('button', 'Ticker').onPress();
  reopened = flow.render();
  assert.deepEqual(reopened.tabStops, ['7. Alternate symbolNEW']);
  reopened.keyChoice('7. Alternate symbol', 'End');
  const unmappedFocused = flow.render();
  assert.deepEqual(unmappedFocused.tabStops, ['Leave unmapped']);
  assert.equal(unmappedFocused.choice('radio', 'Leave unmapped')['aria-checked'], false);
  unmappedFocused.keyChoice('Leave unmapped', ' ');
  flow.render().choice('button', 'Ticker').onPress();
  assert.equal(flow.render().choice('radio', 'Leave unmapped')['aria-checked'], true);
  assert.deepEqual(flow.render().tabStops, ['Leave unmapped']);
  flow.render().choice('button', 'Currency').onPress();
  assert.equal(flow.render().choice('radio', 'Leave unmapped')['aria-checked'], true);
  assert.deepEqual(flow.render().tabStops, ['Leave unmapped']);
  assert.equal(flow.requests.length, 0);
});

test('a chooser closes before the import and returns focus to the control that opened it', async () => {
  const flow = workflow();
  await flow.file();
  flow.render().button('First account · USD').onPress();
  flow.render().choice('radio', 'Second account').onPress();
  assert.equal(flow.render().group, undefined);
  assert.equal(flow.focus.at(-1), 'Second account · USD');

  flow.render().choice('button', 'Ticker').onPress();
  assert.equal(flow.render().group, 'Ticker column');
  flow.render().back();
  assert.equal(flow.render().group, undefined);
  assert.match(flow.focus.at(-1), /Ticker.*6\. Symbol/);
  assert.equal(flow.closed, 0);

  flow.render().choice('button', 'Ticker').onPress();
  flow.render().choice('radio', '7. Alternate symbol').onPress();
  assert.equal(flow.render().group, undefined);
  assert.match(flow.focus.at(-1), /Ticker.*7\. Alternate symbol/);

  flow.render().back();
  assert.match(flow.render().text(), /selected CSV and column mappings.*will be lost/);
  assert.equal(flow.focus.at(-1), 'Keep editing');
  flow.render().button('Keep editing').onPress();
  assert.match(flow.render().text(), /holdings\.csv/);
  assert.equal(flow.focus.at(-1), 'Match CSV columns');
  flow.render().button('Review import').onPress();
  assert.equal(flow.requests[0].accountId, '1');
  assert.equal(flow.requests[0].rows[0].ticker, 'NEW');
  await flow.finish();
});

test('canceling discard preserves review and the pending import blocks dismissal or a duplicate submit', async () => {
  const flow = workflow();
  await flow.file();
  const mapping = flow.render();
  mapping.button('Review import').onPress();
  mapping.back();
  mapping.close();
  assert.equal(flow.closed, 0);
  assert.equal(flow.render().button('Keep editing'), undefined);
  await flow.finish();

  flow.render().close();
  assert.equal(flow.render().button('Add 1 holding'), undefined);
  flow.render().back();
  const review = flow.render();
  assert.equal(flow.focus.at(-1), 'Review holdings');
  review.button('Add 1 holding').onPress();
  review.button('Add 1 holding').onPress();
  review.back();
  review.close();
  assert.equal(flow.closed, 0);
  assert.equal(flow.requests.length, 2);
  assert.equal(flow.requests[1].approval.requestId, 'receipt');
  await flow.finish(1);
  assert.deepEqual(flow.imported, [[1, 'USD']]);
  flow.render().button('Done').onPress();
  assert.equal(flow.closed, 1);
});

test('native back dismisses an expanded choice and discards a file only on confirmation', async () => {
  const empty = workflow('android');
  empty.render().back();
  assert.equal(empty.closed, 1);

  const flow = workflow('android');
  await flow.file();
  flow.render().choice('button', 'Ticker').onPress();
  flow.render().back();
  assert.equal(flow.render().group, undefined);
  assert.match(flow.focus.at(-1), /Ticker.*6\. Symbol/);
  flow.render().back();
  flow.render().button('Discard import').onPress();
  assert.equal(flow.closed, 1);
});
