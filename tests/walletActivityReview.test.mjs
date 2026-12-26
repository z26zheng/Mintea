import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate } from '../packages/core/src/domain/dates.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';

const file = new URL('../apps/mintea/components/WalletActivityReview.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function walletView({ available = true, ...initial } = {}) {
  const props = { scope: 'reader-a:household-a:session-1', timeZone: 'America/Los_Angeles', disabled: false, isAccessCurrent: () => true, ...initial };
  const calls = [];
  const requests = [];
  const focusEvents = [];
  const appListeners = new Set();
  const blurListeners = new Set();
  const frames = new Map();
  let focused = true;
  let scene;
  let slot = 0;
  let effects;
  let frameId = 0;

  function disconnect() {
    scene?.hooks.forEach((hook, index) => {
      if (!hook?.effect) return;
      hook.cleanup?.();
      scene.hooks[index] = undefined;
    });
  }
  function useEffect(run, deps) {
    const index = slot++;
    const previous = scene.hooks[index];
    if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
    effects.push(() => {
      previous?.cleanup?.();
      scene.hooks[index] = { effect: true, deps, cleanup: run() };
    });
  }

  const navigation = {
    isFocused: () => focused,
    addListener: (event, listener) => {
      assert.equal(event, 'blur');
      blurListeners.add(listener);
      return () => blurListeners.delete(listener);
    },
  };
  const appState = {
    currentState: 'active',
    addEventListener: (event, listener) => {
      assert.equal(event, 'change');
      appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    },
  };
  const node = (type, props, key) => ({ type, props, key });
  const modules = {
    react: {
      useCallback(callback, deps) {
        const index = slot++;
        const previous = scene.hooks[index];
        if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return previous.callback;
        scene.hooks[index] = { callback, deps };
        return callback;
      },
      useState(initialValue) {
        const entry = scene.hooks[slot++] ??= { value: initialValue };
        return [entry.value, (value) => { entry.value = typeof value === 'function' ? value(entry.value) : value; }];
      },
      useRef: (current) => scene.hooks[slot++] ??= { current },
      useEffect, useLayoutEffect: useEffect,
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'expo-router': { useNavigation: () => navigation, useIsFocused: () => focused },
    'react-native': {
      Text: 'Text', View: 'View', AppState: appState,
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => focusEvents.push([target, event]) },
    },
    '@mintea/core': { formatExactMoney, formatFullDate },
    '../lib/walletPicker': {
      walletPickerAvailable: () => available,
      chooseWalletTransactions: (timeZone) => {
        calls.push(['choose', timeZone]);
        const request = Promise.withResolvers();
        requests.push(request);
        return request.promise;
      },
      dismissWalletPicker: () => calls.push(['dismiss']),
    },
    './ui': { Button: 'Button', Card: 'Card' },
  };
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)((id) => {
    assert.ok(Object.hasOwn(modules, id), `Unexpected dependency ${id}`);
    return modules[id];
  }, exports, (callback) => { frames.set(++frameId, callback); return frameId; }, (id) => frames.delete(id));

  return {
    calls, requests, focusEvents, appListeners,
    suspend: disconnect,
    changeFocus(value) {
      focused = value;
      if (!value) blurListeners.forEach((listener) => listener());
    },
    changeAppState(value) {
      appState.currentState = value;
      appListeners.forEach((listener) => listener(value));
    },
    render(overrides = {}) {
      Object.assign(props, overrides);
      const wrapper = exports.WalletActivityReview(props);
      if (wrapper?.key !== scene?.key) {
        disconnect();
        scene = wrapper ? { key: wrapper.key, hooks: [] } : undefined;
      }
      const elements = [];
      const text = [];
      slot = 0;
      effects = [];
      function collect(element) {
        if (Array.isArray(element)) return element.forEach(collect);
        if (typeof element === 'string' || typeof element === 'number') text.push(element);
        if (!element?.props) return;
        elements.push(element);
        const { ref, label, accessibilityLabel, children } = element.props;
        if (ref) ref.current = accessibilityLabel ?? label ?? (Array.isArray(children) ? children.join('') : children);
        collect(children);
      }
      collect(wrapper?.type(wrapper.props));
      effects.forEach((effect) => effect());
      for (const [id, frame] of frames) {
        frames.delete(id);
        frame();
      }
      return {
        tree: elements,
        button: (label) => elements.find(({ type, props }) => type === 'Button' && props.label === label)?.props,
        text: text.join(' ').replace(/\s+/g, ' '),
      };
    },
  };
}

function selection(labels) {
  return {
    status: 'selected',
    rows: labels.map((label, index) => ({
      label, cents: index === 0 ? 175 : 250, direction: index === 0 ? 'debit' : 'credit',
      postingDay: '2026-12-22', transactionDay: index === 0 ? '2026-12-19' : '2026-12-22',
    })),
    pending: 2, unsupported: 1, debitCents: labels.length ? 175n : 0n,
    creditCents: 250n * BigInt(Math.max(0, labels.length - 1)),
  };
}

test('Wallet review offers no action without the native picker or a verified enabled scene', () => {
  const unavailable = walletView({ available: false });
  assert.deepEqual(unavailable.render().tree, []);
  assert.equal(unavailable.appListeners.size, 0);
  const view = walletView({ disabled: true });
  const choose = view.render().button('Choose Wallet transactions');
  assert.equal(choose.disabled, true);
  choose.onPress();
  view.changeFocus(false);
  assert.deepEqual(view.render({ disabled: false }).tree, []);
  assert.deepEqual(view.calls, []);
});

test('access changes between renders prevent opening the picker and discard a late result', async () => {
  let ready = true;
  const view = walletView({ isAccessCurrent: () => ready });
  const open = view.render().button('Choose Wallet transactions');
  ready = false;
  open.onPress();
  assert.deepEqual(view.calls, []);
  ready = true;
  open.onPress();
  ready = false;
  view.requests[0].resolve(selection(['Private transaction']));
  await Promise.resolve();
  ready = true;
  assert.doesNotMatch(view.render().text, /Private transaction|Wallet selection/);
});

test('the local review shows posted USD amounts, both dates, skipped counts, pages and a way to clear', async () => {
  const view = walletView();
  const open = view.render().button('Choose Wallet transactions');
  open.onPress();
  open.onPress();
  assert.deepEqual(view.calls, [['choose', 'America/Los_Angeles']]);
  assert.equal(view.render().button('Choose Wallet transactions').loading, true);
  view.requests[0].resolve(selection(Array.from({ length: 12 }, (_, index) => `Sample entry ${index + 1} end`)));
  await Promise.resolve();
  const review = view.render();
  assert.match(review.text, /12 posted USD transactions.*Debits\s+\$1\.75.*Credits\s+\$27\.50/);
  assert.match(review.text, /2\s+pending skipped.*1\s+unsupported skipped/);
  assert.match(review.text, /Debit\s+\$1\.75.*Posted December 22, 2026.*Transaction date December 19, 2026.*Credit\s+\$2\.50/);
  assert.match(review.text, /Sample entry 10 end/);
  assert.doesNotMatch(review.text, /Sample entry 11 end/);
  assert.deepEqual(view.focusEvents.at(-1), ['Wallet selection, 12 posted USD transactions', 'focus']);
  assert.equal(review.button('Previous transactions').disabled, true);

  review.button('Next transactions').onPress();
  const last = view.render();
  assert.match(last.text, /Sample entry 11 end.*Sample entry 12 end/);
  assert.doesNotMatch(last.text, /Sample entry 1 end/);
  assert.equal(last.button('Next transactions').disabled, true);
  assert.deepEqual(view.focusEvents.at(-1), ['Transactions 11–12 of 12', 'focus']);
  last.button('Clear review').onPress();
  assert.doesNotMatch(view.render().text, /Sample entry|Wallet selection|\$27\.50/);
  assert.deepEqual(view.focusEvents.at(-1), ['Choose Wallet transactions', 'focus']);
  assert.equal(view.calls.length, 1);
});

test('a native picker result waits through inactive, and background retires both visible and pending selections', async () => {
  const view = walletView();
  view.render().button('Choose Wallet transactions').onPress();
  view.changeAppState('inactive');
  assert.deepEqual(view.render().tree, []);
  view.requests[0].resolve(selection(['From the system picker']));
  await Promise.resolve();
  assert.deepEqual(view.render().tree, []);
  assert.deepEqual(view.calls, [['choose', 'America/Los_Angeles']]);
  view.changeAppState('active');
  assert.match(view.render().text, /From the system picker/);
  view.changeAppState('inactive');
  view.changeAppState('active');
  assert.doesNotMatch(view.render().text, /From the system picker/);

  view.render().button('Choose Wallet transactions').onPress();
  view.changeAppState('inactive');
  view.changeAppState('background');
  view.changeAppState('active');
  assert.deepEqual(view.calls.at(-1), ['dismiss']);
  view.render().button('Choose Wallet transactions').onPress();
  view.requests[1].resolve(selection(['Late result before background']));
  await Promise.resolve();
  assert.equal(view.render().button('Choose Wallet transactions').loading, true);
  view.requests[2].resolve(selection(['Fresh after background']));
  await Promise.resolve();
  const fresh = view.render().text;
  assert.match(fresh, /Fresh after background/);
  assert.doesNotMatch(fresh, /Late result before background/);
});

test('route blur, device-lock suspension, scope replacement and disabling retire the picker and discard its result', async () => {
  for (const change of [
    (view) => { view.changeFocus(false); view.render(); view.changeFocus(true); },
    (view) => view.suspend(),
    (view) => view.render({ scope: 'reader-b:household-b:session-2' }),
    (view) => view.render({ timeZone: 'UTC' }),
    (view) => view.render({ disabled: true }),
    (view) => view.render().button('Cancel selection').onPress(),
  ]) {
    const view = walletView();
    view.render().button('Choose Wallet transactions').onPress();
    change(view);
    assert.deepEqual(view.calls.at(-1), ['dismiss']);
    view.requests[0].resolve(selection(['Retired Wallet row']));
    await Promise.resolve();
    const reopened = view.render({ disabled: false });
    assert.doesNotMatch(reopened.text, /Retired Wallet row/);
    assert.equal(reopened.button('Choose Wallet transactions').loading, false);
    assert.equal(view.focusEvents.some(([target]) => target.includes('Wallet selection')), false);
  }
});

test('cancelled picks stay silent and errors or empty reviews provide a way to choose again', async () => {
  const view = walletView();
  for (const [status, message] of [
    ['cancelled', null], ['mixed_accounts', /one Wallet account/], ['too_many', /up to 100/], ['unavailable', /unavailable on this iPhone/],
  ]) {
    view.render().button('Choose Wallet transactions').onPress();
    view.requests.at(-1).resolve({ status });
    await Promise.resolve();
    const alert = view.render().tree.find(({ props }) => props.accessibilityRole === 'alert');
    if (message) assert.match(alert.props.children, message);
    else assert.equal(alert, undefined);
  }
  view.render().button('Choose Wallet transactions').onPress();
  view.requests.at(-1).reject(new Error('private provider detail'));
  await Promise.resolve();
  assert.doesNotMatch(view.render().text, /private provider detail/);
  view.render().button('Choose Wallet transactions').onPress();
  view.requests.at(-1).resolve(selection([]));
  await Promise.resolve();
  const empty = view.render();
  assert.match(empty.text, /No posted USD transactions.*pending skipped.*unsupported skipped/);
  assert.ok(empty.button('Choose again'));
  assert.ok(empty.button('Clear review'));
});
