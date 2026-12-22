import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { dismissalHarness } from './support/iosDismissal.mjs';

const source = readFileSync(new URL('../apps/mintea/components/budget/useBudgetDialogHandoff.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

// React Activity retains state and refs, but disconnects layout effects
// before the platform finishes dismissing the outgoing window.
function screen(platform = 'ios') {
  const dismissal = dismissalHarness(platform);
  const slots = [];
  let cursor;
  let cleanup;
  let connect;
  function useState(initial) {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = initial;
    return [slots[slot], (next) => { slots[slot] = next; }];
  }
  const modules = {
    '../../lib/useIosDismissalRecovery': dismissal.hook,
    'react-native': { Platform: { OS: platform } },
    react: {
      useState,
      useRef: (initial) => useState({ current: initial })[0],
      useLayoutEffect(effect) { connect = effect; },
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((path) => modules[path], exports);
  return {
    render() {
      cursor = 0;
      const current = exports.useBudgetDialogHandoff();
      if (!cleanup && connect) cleanup = connect();
      return current;
    },
    dismissal,
    suspend() { cleanup?.(); cleanup = null; dismissal.suspend(); },
  };
}

test('iOS cancels interrupted budget switches without losing the source or accepting a stale callback', () => {
  for (const source of ['categories', 'options', 'target']) {
    const dialog = screen();
    const opened = [];
    const original = dialog.render();
    original.handoff(source, () => opened.push('old'));
    const interrupted = dialog.render();
    assert.equal(interrupted.dismissing, source);
    dialog.suspend();
    assert.equal(dialog.render().dismissing, null);
    dialog.render().handoff(source, () => opened.push('current'));
    const current = dialog.render();
    current.handoff(source, () => opened.push('duplicate'));
    original.didDismiss(source);
    interrupted.didDismiss(source);
    assert.deepEqual(opened, []);
    assert.equal(dialog.render().dismissing, source);
    current.didDismiss(source);
    current.didDismiss(source);
    assert.deepEqual(opened, ['current']);
    assert.equal(dialog.render().dismissing, null);
  }
});

test('a missing native dismissal restores the source and cannot advance a retry', () => {
  const dialog = screen();
  const { timers } = dialog.dismissal;
  let opened = 0;
  const start = () => dialog.render().handoff('target', () => { opened++; });
  start();
  const stalled = dialog.render();
  const first = [...timers.values()][0];
  assert.equal(first.delay, 1_000);
  dialog.render();
  assert.equal([...timers.values()][0], first, 'an unrelated render cannot restart the wait');
  dialog.dismissal.expire();
  assert.equal(dialog.render().dismissing, null);
  start();
  const retry = dialog.render();
  first.callback();
  stalled.didDismiss('target');
  assert.equal(opened, 0);
  assert.equal(dialog.render().dismissing, 'target');
  retry.didDismiss('target');
  dialog.render();
  assert.equal(timers.size, 0);
  assert.equal(opened, 1);
});

test('a late dismissal while the scene is hidden cannot start an editor', () => {
  const dialog = screen();
  dialog.render().handoff('categories', () => assert.fail('opened while locked'));
  const interrupted = dialog.render();
  dialog.suspend();
  interrupted.didDismiss('categories');
  assert.equal(dialog.render().dismissing, null);
  dialog.render().handoff('options', () => assert.fail('opened before dismissal'));
  dialog.suspend();
  assert.equal(dialog.render().dismissing, null);
});

test('Android and web still switch immediately without waiting for a system callback', () => {
  for (const platform of ['android', 'web']) {
    const dialog = screen(platform);
    let opened = 0;
    dialog.render().handoff('target', () => { opened++; });
    assert.equal(opened, 1);
    assert.equal(dialog.render().dismissing, null);
  }
});
