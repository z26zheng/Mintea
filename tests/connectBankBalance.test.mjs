import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

async function compile(path) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const [source, inlineFocus] = await Promise.all([
  compile('../apps/mintea/components/settings/ConnectBankBalance.tsx'),
  compile('../apps/mintea/lib/useInlineFocus.ts'),
]);
const resetAt = '2099-01-01T00:00:00Z';

function reviewFixture(platform) {
  const slots = [];
  const events = [];
  const requests = [];
  let statusChecks = 0;
  let cursor;
  let effects;
  let allowed = true;
  let scope = {};
  let label = 'Example Bank · Connection 2';
  const jsx = (type, props) => ({ type, props });
  const native = { Platform: { OS: platform }, Text: 'Text', View: 'View' };
  const react = {
    useId: () => 'review-period',
    useRef: (initial) => slots[cursor++] ??= { current: initial },
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], (next) => { slots[slot] = next; }];
    },
    useLayoutEffect(effect, deps) {
      const slot = cursor++;
      const prior = slots[slot];
      if (prior && deps.every((dep, i) => Object.is(dep, prior.deps[i]))) return;
      effects.push(() => {
        prior?.cleanup?.();
        slots[slot] = { deps, cleanup: effect() };
      });
    },
  };
  const inline = {};
  new Function('require', 'exports', inlineFocus)((id) => id === 'react-native' ? native : react, inline);
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': native,
    '../../lib/useConnectBalance': {},
    '../../lib/useInlineFocus': {
      inlineEscape: inline.inlineEscape,
      useInlineFocus: () => ({
        request: (key) => events.push(key),
        target: () => () => {},
      }),
    },
    '../ui': { Button: 'Button' },
  };
  const loaded = {};
  new Function('require', 'exports', source)((id) => modules[id], loaded);
  const ready = {
    state: { kind: 'ready', resetAt },
    request: (reset, maySend) => requests.push({ reset, maySend }),
    checkStatus: () => { statusChecks++; },
  };
  function render(balance = ready) {
    cursor = 0;
    effects = [];
    const tree = loaded.ConnectBalanceReview({ balance, mayAct: () => allowed, scope, label });
    effects.forEach((effect) => effect());
    const nodes = [];
    function collect(node) {
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node === 'string') return node;
      if (Array.isArray(node)) return node.map(collect).join(' ');
      nodes.push(node);
      if (node.type === 'Text' && Array.isArray(node.props.children)) return node.props.children.map(collect).join('');
      return [node.props.label, collect(node.props.children)].filter(Boolean).join(' ');
    }
    const text = collect(tree).replace(/\s+/g, ' ').trim();
    return {
      text,
      button: (label) => nodes.find((node) => node.type === 'Button' && node.props.label === label)?.props,
      escape: nodes.find((node) => node.props.onAccessibilityEscape)?.props,
    };
  }
  return {
    render, ready, requests, events, statusChecks: () => statusChecks,
    setAllowed: (value) => { allowed = value; },
    changeScope: () => { scope = {}; },
    changeBank: () => { label = 'Another Bank'; },
    unmount: () => slots.forEach((slot) => slot?.cleanup?.()),
  };
}

test('a confirmation open across the UTC rollover only checks status', (t) => {
  let now = Date.parse(resetAt) - 1;
  t.mock.method(Date, 'now', () => now);
  const view = reviewFixture('web');
  view.render().button('Review current balance check').onPress();
  const confirm = view.render().button('Use household balance check');
  now++;
  confirm.onPress();
  assert.deepEqual(view.requests, []);
  assert.equal(view.statusChecks(), 1);
  assert.equal(view.render().button('Use household balance check'), undefined);
});

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform}: review identifies the selected bank and consumes a check only after one confirmation`, () => {
    const view = reviewFixture(platform);
    const initial = view.render();
    assert.deepEqual(view.requests, []);
    initial.button('Review current balance check').onPress();
    const reviewed = view.render();
    assert.match(reviewed.text, /Check the current balance at Example Bank · Connection 2\?/);
    assert.match(reviewed.text, /1 current balance check remains for your household\. Resets Jan 1, 2099 \(UTC\)/);
    assert.match(reviewed.text, /from Example Bank · Connection 2 only\. Transactions update separately/);
    const confirm = reviewed.button('Use household balance check');
    assert.equal(confirm.describedBy, 'review-period');
    if (platform !== 'web') assert.match(confirm.accessibilityHint, /Example Bank · Connection 2 only/);
    confirm.onPress();
    confirm.onPress();
    assert.deepEqual(view.events, ['review', 'status']);
    assert.equal(view.requests.length, 1);
    assert.equal(view.requests[0].reset, resetAt);
    assert.equal(view.requests[0].maySend(), true);
    assert.match(view.render().text, /Requesting the current balance/);
    view.unmount();
    assert.equal(view.requests[0].maySend(), false);
  });

  test(`${platform}: the confirmation cancels by keyboard or accessibility escape and restores its opener`, () => {
    const view = reviewFixture(platform);
    view.render().button('Review current balance check').onPress();
    const review = view.render();
    if (platform === 'web') {
      let prevented = 0;
      let stopped = 0;
      const event = { key: 'Escape', preventDefault: () => { prevented++; }, stopPropagation: () => { stopped++; } };
      review.escape.onKeyDown(event);
      review.escape.onKeyUp(event);
      assert.equal(prevented, 2);
      assert.equal(stopped, 2);
    } else review.escape.onAccessibilityEscape();
    assert.ok(view.render().button('Review current balance check'));
    review.button('Use household balance check').onPress();
    assert.deepEqual(view.events, ['review', 'open']);
    assert.deepEqual(view.requests, []);
  });

  test(`${platform}: a changed reader, selected bank, allowance period, or stale saved scope retires the review`, () => {
    for (const change of ['reader', 'bank', 'period', 'saved scope', 'retained status']) {
      const view = reviewFixture(platform);
      view.render().button('Review current balance check').onPress();
      const oldConfirm = view.render().button('Use household balance check');
      if (change === 'reader') view.changeScope();
      else if (change === 'bank') view.changeBank();
      else if (change === 'saved scope') view.setAllowed(false);
      const balance = change === 'period' ? { ...view.ready, state: { kind: 'ready', resetAt: '2099-02-01T00:00:00Z' } }
        : change === 'retained status' ? { ...view.ready, stale: true } : view.ready;
      const current = view.render(balance);
      if (change !== 'saved scope') assert.equal(current.button('Use household balance check'), undefined);
      oldConfirm.onPress();
      assert.deepEqual(view.requests, []);
    }
  });

  test(`${platform}: free or gated views are silent and outcomes leave ordinary refresh available`, () => {
    const view = reviewFixture(platform);
    assert.equal(view.render({ ...view.ready, state: { kind: 'off' } }).text, '');
    const uncertain = view.render({ ...view.ready, state: { kind: 'uncertain' } });
    assert.match(uncertain.text, /Couldn’t confirm.*Check its status before trying again/);
    uncertain.button('Check balance request status').onPress();
    assert.equal(view.statusChecks(), 1);
    const failed = view.render({ ...view.ready, state: { kind: 'failed', resetAt } });
    assert.match(failed.text, /didn’t use your household’s check/);
    assert.match(failed.text, /Refresh banks.*check this bank directly/);
    assert.equal(failed.button('Use household balance check'), undefined);
    assert.match(view.render({ state: { kind: 'used', resetAt } }).text, /already used its current balance check/);
    assert.match(view.render({ state: { kind: 'updated', resetAt, observedAt: '2098-12-01T16:30:00Z' } }).text,
      /Current balance updated\. Bank observation Dec 1, 2098.*UTC.*Resets Jan 1, 2099/);
    assert.deepEqual(view.requests, []);
  });
}
