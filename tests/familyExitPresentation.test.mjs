import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function familyExit({ exit, onLeave }) {
  const source = new URL('../apps/mintea/components/family/FamilySeparationReview.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  let expanded = false;
  let position = 0;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useId: () => 'separation',
      useRef(current) { const slot = position++; return state[slot] ??= { current }; },
      useState(initial) {
        const slot = position++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': {
      useQuery: ({ enabled }) => ({ data: enabled ? { inventory: {}, exit } : undefined, refetch() {} }),
    },
    '@mintea/core': {},
    'expo-router': { useRouter: () => ({ push() {} }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': Object.fromEntries(['Button', 'Card', 'DecorativeIcon', 'ErrorNotice'].map((name) => [name, name])),
    '../LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);

  return function render(checking = false) {
    position = 0;
    const elements = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports.FamilySeparationReview({
      client: {}, readerId: 'reader', householdId: 'family', checking, expanded,
      onExpandedChange(next) { expanded = next; }, onSharing() {}, onLeave,
    }));
    return {
      headings: elements.filter(({ props }) => props.accessibilityRole === 'header')
        .map(({ props }) => [props['aria-level'], props.children]),
      find(type, label) {
        return elements.find((node) => node.type === type && (label === undefined || node.props.label === label))?.props;
      },
      text: elements.flatMap(({ props }) => [props.label, ...[props.children].flat(Infinity)]
        .filter((part) => typeof part === 'string')).join(' ').replace(/\s+/g, ' ').trim(),
    };
  };
}

test('opening a review and confirmation makes no changes and a busy confirmation cannot submit twice', async () => {
  const calls = [];
  const request = Promise.withResolvers();
  const render = familyExit({
    exit: { status: 'ready', revision: 'reviewed-state', currency: 'CAD', timezone: 'America/Toronto', blockers: [] },
    onLeave: (revision) => { calls.push(revision); return request.promise; },
  });
  render().find('Pressable').onPress();
  assert.deepEqual(render().headings, [[3, 'You can start a personal workspace']]);
  assert.match(render().text, /You keep your Mintea sign-in.*The Family keeps its shared accounts and history\. You lose access to them\./);
  render().find('Button', 'Review leaving Family').onPress();
  assert.deepEqual(calls, []);
  assert.equal(render().find('LedgerActionDialog').headingLevel, 2);
  assert.match(render().text, /CAD.*America\/Toronto.*remaining members receive a notice.*stops old Family alerts/);
  const confirm = render().find('Button', 'Confirm leaving Family');
  confirm.onPress();
  confirm.onPress();
  render().find('LedgerActionDialog').onClose();
  assert.deepEqual(calls, ['reviewed-state']);
  assert.ok(render().find('LedgerActionDialog'));
  request.reject(new Error('Your separation review changed.'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(render().find('ErrorNotice').message, 'Your separation review changed.');
  render().find('Button', 'Check again').onPress();
  assert.equal(render().find('LedgerActionDialog'), undefined);
});

test('a blocked separation gives useful reasons with no eligible exit control', () => {
  const render = familyExit({
    exit: { status: 'blocked', revision: null, blockers: ['accounts', 'shared_work'] },
    onLeave: () => assert.fail('blocked member cannot leave'),
  });
  render().find('Pressable').onPress();
  assert.match(render().text, /Accounts and related history.*Family reports, goals, assignments/);
  assert.equal(render().find('Button', 'Review leaving Family'), undefined);
  assert.equal(render().find('LedgerActionDialog'), undefined);
});

test('unfinished bank work links to Bank connections, support and a fresh separation check', () => {
  const render = familyExit({
    exit: { status: 'blocked', revision: null, blockers: ['banks'] },
    onLeave: () => assert.fail('unfinished bank work blocks separation'),
  });
  render().find('Pressable').onPress();
  const review = render();
  assert.match(review.text, /have a bank connection or unfinished setup.*Contact Mintea support/);
  for (const label of ['Open Bank connections', 'Open Mintea support', 'Check again']) assert.ok(review.find('Button', label));
  assert.equal(review.find('Button', 'Review leaving Family'), undefined);
});
