import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as choiceKeyboard from '../apps/mintea/lib/choiceKeyboard.ts';

const node = (type, props) => ({ type, props });
const elements = (...names) => Object.fromEntries(names.map((name) => [name, name]));

function renderComponent(name, platform, modules = {}) {
  const file = new URL(`../apps/mintea/components/${name}.tsx`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  let cursor = 0;
  const imports = {
    react: {
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = next; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { ...elements('Pressable', 'Text', 'View'), Platform: { OS: platform } },
    '../lib/choiceKeyboard': choiceKeyboard,
    ...modules,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => {
    assert.ok(Object.hasOwn(imports, id), id);
    return imports[id];
  }, exports);
  return (props) => {
    cursor = 0;
    const nodes = [];
    function collect(value) {
      if (Array.isArray(value)) return value.forEach(collect);
      if (!value?.props) return;
      nodes.push(value.props);
      collect(value.props.children);
    }
    collect(exports[name](props));
    return {
      group: nodes.find(({ accessibilityRole }) => accessibilityRole === 'radiogroup'),
      radios: nodes.filter(({ accessibilityRole }) => accessibilityRole === 'radio'),
      find: (label) => nodes.find((props) => props.label === label),
    };
  };
}

function pressArrow({ group, radios }, key, from) {
  let focused = from;
  const groupElement = { querySelectorAll: () => options };
  const options = radios.map((props, index) => ({
    closest(selector) { return selector === '[role="radiogroup"]' ? groupElement : props.disabled ? this : null; },
    getAttribute(name) { return name === 'aria-checked' ? String(props['aria-checked']) : null; },
    focus() { focused = index; },
    click: props.onPress,
  }));
  const event = {
    key, currentTarget: groupElement, target: options[from], nativeEvent: {}, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  group.onKeyDown?.(event);
  return { focused, prevented: event.defaultPrevented };
}

test('merchant arrows change the draft action and keep focus when the search remounts', () => {
  const render = renderComponent('LedgerMerchantReview', 'web', {
    '@tanstack/react-query': { useQuery: () => ({ data: [], isSuccess: true }) },
    '@mintea/core': { normalizeBulkMerchantName: (name) => name.trim() },
    './ui': elements('Button', 'ErrorNotice', 'Field', 'Skeleton'),
    './LedgerActionDialog': elements('LedgerActionChoice', 'LedgerActionDialog'),
    './TransactionAmount': elements('TransactionAmount'),
  });
  const props = {
    account: { id: 'account', label: 'Checking' }, rows: [], skipped: 0, otherAccounts: 0,
    apply: () => assert.fail('Arrow navigation must not apply a merchant change'),
  };
  let screen = render(props);
  assert.equal(screen.find('Merchant name').autoFocus, true);
  assert.deepEqual(screen.radios.map(({ tabIndex }) => tabIndex), [0, -1]);
  assert.deepEqual(pressArrow(screen, 'ArrowRight', 0), { focused: 1, prevented: true });
  screen = render(props);
  assert.equal(screen.find('Merchant name'), undefined);
  assert.deepEqual(screen.radios.map(({ tabIndex }) => tabIndex), [-1, 0]);
  assert.deepEqual(pressArrow(screen, 'ArrowRight', 1), { focused: 0, prevented: true });
  screen = render(props);
  assert.equal(screen.find('Merchant name').autoFocus, false);
  assert.deepEqual(screen.radios.map(({ tabIndex }) => tabIndex), [0, -1]);

  screen = render({ ...props, disabled: true });
  assert.ok(screen.radios.every(({ disabled, tabIndex }) => disabled && tabIndex === -1));
  assert.deepEqual(pressArrow(screen, 'End', 0), { focused: 0, prevented: false });
});

test('CSV number format offers a web tab stop before selection and leaves native navigation alone', () => {
  const sample = { raw: '1.234', field: 'quantity', line: 2, point: '1.234', comma: '1234' };
  let selected;
  const props = { sample, disabled: false, onChange: (value) => { selected = value; } };
  const render = renderComponent('CsvNumberFormat', 'web');
  let screen = render(props);
  assert.deepEqual(screen.radios.map(({ tabIndex }) => tabIndex), [0, -1]);
  assert.ok(screen.radios.every((radio) => !radio['aria-checked']));
  assert.deepEqual(pressArrow(screen, 'End', 0), { focused: 1, prevented: true });
  assert.equal(selected, 'decimal-comma');
  screen = render({ ...props, selected });
  assert.deepEqual(screen.radios.map(({ tabIndex }) => tabIndex), [-1, 0]);
  assert.equal(screen.radios[1]['aria-checked'], true);
  screen = render({ ...props, selected, disabled: true });
  assert.ok(screen.radios.every(({ disabled, tabIndex }) => disabled && tabIndex === -1));
  assert.deepEqual(pressArrow(screen, 'Home', 1), { focused: 1, prevented: false });
  assert.equal(selected, 'decimal-comma');

  const native = renderComponent('CsvNumberFormat', 'ios')(props);
  assert.equal(native.group.onKeyDown, undefined);
  assert.ok(native.radios.every(({ tabIndex }) => tabIndex === undefined));
});
