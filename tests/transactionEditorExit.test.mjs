import assert from 'node:assert/strict';
import test from 'node:test';
import { editorHistoryReturn, guardEditorHistory, transactionEditorExit } from '../apps/mintea/lib/transactionEditorExit.ts';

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
  assert.equal(editorHistoryReturn({ href: editor.href }, { href: 'http://example.test/transactions' }), 1);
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
