import assert from 'node:assert/strict';
import test from 'node:test';
import { editorBrowserEntry, editorHistoryReturn, guardEditorHistory, trackEditorBrowserHistory, transactionEditorExit } from '../apps/mintea/lib/transactionEditorExit.ts';

test('clean exits are allowed and only unsaved drafts require discard confirmation', () => {
  assert.equal(transactionEditorExit({ unsaved: false, blocked: false }), 'leave');
  assert.equal(transactionEditorExit({ unsaved: true, blocked: false }), 'confirm');
});

test('a save or a child editor in progress takes precedence over leaving a dirty draft', () => {
  for (const unsaved of [false, true]) {
    assert.equal(transactionEditorExit({ unsaved, blocked: true }), 'stay');
  }
});

test('cancelling browser Back restores the editor entry without overwriting other history', () => {
  const editor = { href: 'http://example.test/transaction/1', index: 5 };
  assert.equal(editorHistoryReturn(editor, { ...editor }), 0);
  assert.equal(editorHistoryReturn(editor, { href: 'http://example.test/transactions', index: 4 }), 1);
  assert.equal(editorHistoryReturn(editor, { href: 'http://example.test/accounts', index: 2 }), 3);
  assert.equal(editorHistoryReturn(editor, { href: 'http://example.test/reports', index: 6 }), -1);
  assert.equal(editorHistoryReturn({}, {}), null);
});

test('browser Back is intercepted before a root reset and the requested destination survives until discard', () => {
  const entries = ['/dashboard', '/reports', '/transaction/1', '/categories'];
  const listeners = [];
  const attempts = [];
  const resets = [];
  let index = 2;
  const target = {
    addEventListener(name, listener, capture) {
      assert.equal(name, 'popstate');
      if (capture) listeners.unshift(listener);
      else listeners.push(listener);
    },
    removeEventListener(name, listener, capture) {
      assert.equal(name, 'popstate');
      assert.equal(capture, true);
      listeners.splice(listeners.indexOf(listener), 1);
    },
    history: {
      go(distance) {
        index += distance;
        let stopped = false;
        for (const listener of listeners) {
          listener({ stopImmediatePropagation: () => { stopped = true; } });
          if (stopped) break;
        }
      },
    },
  };
  target.addEventListener('popstate', () => resets.push(entries[index]));
  const release = guardEditorHistory(target, () => ({ href: entries[index], index }), (step) => attempts.push(step));
  for (const distance of [-1, 1, -2]) {
    target.history.go(distance);
    assert.equal(index, 2);
    assert.equal(attempts.at(-1), distance);
    assert.deepEqual(resets, []);
  }
  assert.deepEqual(attempts, [-1, 1, -2]);
  release();
  target.history.go(attempts.at(-1));
  assert.deepEqual(resets, ['/dashboard']);
  assert.equal(editorHistoryReturn({ index: 3, href: '/transaction/1' }, { index: 2, href: '/transaction/1' }), 1);
});

test('a cancellable Navigation API traversal is blocked before Expo can remove the editor', () => {
  const target = new EventTarget();
  target.navigation = new EventTarget();
  target.history = { go: () => assert.fail('a prevented traversal never moved the address') };
  const attempts = [];
  const release = guardEditorHistory(target, () => ({ index: 4, href: '/transaction/1' }), (step) => attempts.push(step));
  const navigate = (index, navigationType = 'traverse', sameDocument = true, cancelable = true) =>
    target.navigation.dispatchEvent(Object.assign(new Event('navigate', { cancelable }), {
      destination: { index, sameDocument }, navigationType,
    }));
  assert.equal(navigate(2), false);
  assert.equal(navigate(5), false);
  assert.equal(navigate(4), true);
  assert.equal(navigate(2, 'replace'), true);
  assert.equal(navigate(1, 'traverse', false), true);
  assert.equal(navigate(2, 'traverse', true, false), true);
  release();
  assert.equal(navigate(1), true);
  assert.deepEqual(attempts, [-2, 1]);
});

function legacyHistory() {
  const stack = [{ path: '/overview', state: { id: 'overview', application: { value: 1 } } }];
  const listeners = [];
  const calls = [];
  const pending = [];
  let index = 0;
  const history = {
    get state() { return stack[index].state; },
    scrollRestoration: 'auto',
    pushState(state, title, path) {
      assert.equal(this, history);
      calls.push(['push', state, title, path]);
      stack.splice(index + 1, Infinity, { state, path });
      index++;
    },
    replaceState(state, title, path) {
      assert.equal(this, history);
      calls.push(['replace', state, title, path]);
      stack[index] = { state, path };
    },
    go(distance) { pending.push(distance); },
  };
  const browser = {
    history,
    get path() { return stack[index].path; },
    addEventListener(name, listener, capture) {
      assert.equal(name, 'popstate');
      if (capture) listeners.unshift(listener);
      else listeners.push(listener);
    },
    removeEventListener(_name, listener) { listeners.splice(listeners.indexOf(listener), 1); },
  };
  const delivered = [];
  browser.addEventListener('popstate', () => delivered.push(browser.path));
  function pop(distance = pending.shift()) {
    assert.ok(distance !== undefined && index + distance >= 0 && index + distance < stack.length);
    index += distance;
    let stopped = false;
    for (const listener of listeners) {
      listener({ stopImmediatePropagation() { stopped = true; } });
      if (stopped) break;
    }
  }
  return { browser, history, delivered, stack, calls, pending, pop };
}

test('legacy editors restore exact Back and Forward entries before prompting and replay only a confirmed exit', () => {
  const { browser, history, delivered, stack, calls, pending, pop } = legacyHistory();
  const originalPush = history.pushState;
  const originalReplace = history.replaceState;
  const detach = trackEditorBrowserHistory(browser);
  assert.equal(trackEditorBrowserHistory(browser), undefined);
  const budgets = { id: 'budget', arbitraryState: ['keep', 123] };
  history.pushState(budgets, 'Budget title', '/budget');
  history.pushState({ id: 'earlier-editor' }, '', '/transaction/1');
  history.pushState({ id: 'later-page' }, '', '/reports');
  pop(-1);
  delivered.length = 0;

  const attempts = [];
  const release = guardEditorHistory(browser, () => editorBrowserEntry(browser), (distance) => attempts.push(distance),
    () => browser.path === '/transaction/1');
  for (const distance of [-2, -1, 1]) {
    const count = attempts.length;
    pop(distance);
    assert.equal(attempts.length, count, 'wait for the original entry before prompting');
    assert.deepEqual(pending, [-distance]);
    pop();
    assert.equal(browser.path, '/transaction/1');
    assert.equal(attempts.at(-1), distance);
    assert.deepEqual(delivered, []);
    assert.deepEqual(pending, [], 'canceling leaves the editor and browser entry in place');
  }
  release();
  history.go(attempts.at(-1));
  pop();
  assert.deepEqual(delivered, ['/reports']);
  assert.equal(stack[1].state, budgets);
  assert.deepEqual(calls[0], ['push', budgets, 'Budget title', '/budget']);
  assert.equal(history.scrollRestoration, 'auto');
  detach();
  detach();
  assert.equal(history.pushState, originalPush);
  assert.equal(history.replaceState, originalReplace);
});

test('a late editor URL is captured by its own commit, and an unknown entry goes through normally', () => {
  const { browser, history, delivered, pending, pop } = legacyHistory();
  history.pushState({ id: 'unobserved' }, '', '/earlier');
  history.pushState({ id: 'activity' }, '', '/transactions');
  const detach = trackEditorBrowserHistory(browser);
  const attempts = [];
  const release = guardEditorHistory(browser, () => editorBrowserEntry(browser), (distance) => attempts.push(distance),
    () => browser.path === '/transaction/new');
  const state = { id: 'editor', metadata: { retained: true } };
  history.pushState(state, '', '/transaction/new');
  history.replaceState(state, 'Retain title and metadata', '/transaction/new');
  pop(-1);
  pop();
  assert.deepEqual(attempts, [-1]);
  assert.deepEqual(delivered, []);

  pop(-2);
  assert.deepEqual(pending, []);
  assert.deepEqual(delivered, ['/earlier']);
  assert.deepEqual(attempts, [-1]);
  release();
  detach();
});
