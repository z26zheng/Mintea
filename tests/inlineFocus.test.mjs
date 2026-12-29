import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/useInlineFocus.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
});

function createFocus(platform = 'web') {
  const exports = {};
  let afterCommit;
  const events = [];
  const document = { body: {}, activeElement: {}, visibilityState: 'visible' };
  const modules = {
    react: {
      useCallback: (callback) => callback,
      useRef: (current) => ({ current }),
      useEffect: (effect) => { afterCommit = effect; },
    },
    'react-native': {
      Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (node, event) => events.push([node.label, event]) },
    },
  };
  new Function('require', 'exports', 'document', outputText)((name) => modules[name], exports, document);
  const control = (label) => ({ label, focus: () => events.push(label) });
  return { ...exports.useInlineFocus(), escape: exports.inlineEscape, control, document, events, commit: () => afterCommit() };
}

test('Escape from a portal reaches its dialog without dismissing the inline controls underneath', () => {
  const editor = createFocus();
  const events = [];
  const handlers = editor.escape(() => events.push('close'));
  const opener = {};
  const dialog = {};
  const event = {
    key: 'Escape', target: dialog, currentTarget: { contains: (node) => node === opener },
    preventDefault: () => events.push('prevent'), stopPropagation: () => events.push('stop'),
  };
  handlers.onKeyDown(event);
  handlers.onKeyUp(event);
  assert.deepEqual(events, []);
  handlers.onKeyUp({ ...event, target: opener });
  assert.deepEqual(events, ['prevent', 'stop', 'close']);
});

test('an inline editor follows a requested destination once and keeps the field ref current', () => {
  const editor = createFocus();
  const ref = { current: null };
  const amount = editor.control('amount');
  editor.target('first')(editor.control('first'));
  editor.commit();
  editor.request('field');
  editor.target('first')(editor.control('first'));
  editor.commit();
  editor.target('field', ref)(amount);
  editor.commit();
  editor.commit();
  assert.equal(ref.current, amount);
  editor.target('field', ref)(null);
  assert.equal(ref.current, null);
  editor.request('review');
  editor.document.activeElement = editor.document.body;
  editor.target('review')(editor.control('review'));
  editor.commit();
  assert.deepEqual(editor.events, ['amount', 'review']);
});

test('late results respect subsequent focus, cancellation and a hidden app', () => {
  const editor = createFocus();
  editor.request('summary');
  editor.document.activeElement = { other: true };
  editor.target('summary')(editor.control('summary'));
  editor.commit();
  editor.request('history');
  editor.cancel();
  editor.target('history')(editor.control('history'));
  editor.commit();
  editor.request('end');
  editor.document.visibilityState = 'hidden';
  editor.target('end')(editor.control('end'));
  editor.commit();
  editor.document.visibilityState = 'visible';
  editor.commit();
  assert.deepEqual(editor.events, []);
});

test('a file result can choose its heading after the picker closes without stealing newer focus', () => {
  const editor = createFocus();
  const opener = editor.captureOrigin();
  editor.document.activeElement = { other: true };
  editor.request('checklist', opener);
  editor.target('checklist')(editor.control('checklist'));
  editor.commit();
  assert.deepEqual(editor.events, []);
  editor.document.activeElement = editor.document.body;
  editor.request('file', opener);
  editor.target('file')(editor.control('statement'));
  editor.commit();
  assert.deepEqual(editor.events, ['statement']);
});

test('a native step focuses the input and announces the next heading without a keyboard', () => {
  const editor = createFocus('ios');
  editor.request('amount');
  editor.target('amount', { current: null })(editor.control('amount'));
  editor.commit();
  editor.request('balance');
  editor.target('balance')(editor.control('balance'));
  editor.commit();
  assert.deepEqual(editor.events, ['amount', ['balance', 'focus']]);
  assert.deepEqual(editor.escape(() => assert.fail()), {});
});

test('a saved heading remains an accessibility target when it also serves as a return point', () => {
  for (const os of ['ios', 'android', 'web']) {
    const editor = createFocus(os);
    const ref = { current: null };
    const heading = editor.control('review');
    const bind = editor.target('response', ref, 'heading');
    editor.request('response');
    bind(heading);
    editor.commit();
    assert.equal(ref.current, heading);
    assert.deepEqual(editor.events, os === 'web' ? ['review'] : [['review', 'focus']]);
    bind(null);
    assert.equal(ref.current, null);
  }
});

test('Escape respects the calendar and input composition, then closes exactly one step on keyup', () => {
  const scope = createFocus();
  const events = [];
  const handler = scope.escape(() => events.push('close'));
  const event = { key: 'Escape', preventDefault: () => events.push('prevent'), stopPropagation: () => events.push('stop') };
  handler.onKeyUp({ ...event, key: 'Enter' });
  handler.onKeyUp({ ...event, nativeEvent: { isComposing: true } });
  handler.onKeyUp({ ...event, defaultPrevented: true });
  assert.deepEqual(events, []);
  handler.onKeyDown(event);
  assert.deepEqual(events, ['prevent', 'stop']);
  handler.onKeyUp(event);
  assert.deepEqual(events, ['prevent', 'stop', 'prevent', 'stop', 'close']);
});
