import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/lib/useAccountSaveFocus.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
);

function form(platform) {
  const calls = [], refs = [];
  const opener = {};
  const document = { body: {}, activeElement: opener, visibilityState: 'visible' };
  let previous, cleanup, paint, slot;
  const modules = {
    react: {
      useRef(initial) { return refs[slot++] ??= { current: initial }; },
      useLayoutEffect(effect, deps) {
        if (previous?.every((value, i) => value === deps[i])) return;
        previous = deps;
        cleanup?.();
        cleanup = effect();
      },
    },
    'react-native': {
      Platform: { OS: platform },
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => calls.push([target.label, event]) },
    },
  };
  const exports = {};
  new Function('exports', 'require', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    exports, (spec) => modules[spec], document, (callback) => { paint = callback; return 1; }, () => { paint = null; },
  );
  function render(step, focused = true) {
    slot = 0;
    const result = exports.useAccountSaveFocus(focused, step);
    result.scroll.current = { scrollTo: (options) => calls.push(options) };
    result.message.current = { label: step, focus: () => calls.push(step) };
    return result;
  }
  return { render, calls, document, paint: () => paint?.() };
}

test('an interrupted save reveals the review above long account forms once, then the decision', () => {
  for (const platform of ['web', 'android', 'ios']) {
    const ui = form(platform);
    ui.render().request();
    ui.document.activeElement = ui.document.body;
    const check = ui.render('unconfirmed');
    ui.paint();
    ui.render('unconfirmed');
    ui.paint();
    assert.deepEqual(ui.calls, [{ y: 0, animated: false }, platform === 'web' ? 'unconfirmed' : ['unconfirmed', 'focus']]);
    check.request();
    ui.render();
    ui.render('saved');
    ui.paint();
    assert.equal(ui.calls.length, 4);
    assert.deepEqual(ui.calls.at(-1), platform === 'web' ? 'saved' : ['saved', 'focus']);
  }
});

test('restoring a marker, visiting a different control, switching tabs or leaving the route does not take focus', () => {
  for (const reason of ['restore', 'move', 'hidden', 'blur']) {
    const ui = form('web');
    const start = ui.render();
    if (reason !== 'restore') start.request();
    ui.render('unconfirmed');
    if (reason === 'move') ui.document.activeElement = {};
    if (reason === 'hidden') ui.document.visibilityState = 'hidden';
    if (reason === 'blur') {
      ui.render('unconfirmed', false);
      ui.render('unconfirmed', true);
    }
    ui.paint();
    assert.deepEqual(ui.calls, [], reason);
  }
});
