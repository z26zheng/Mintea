import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hookUrl = new URL('../apps/mintea/lib/useEvidenceFocus.ts', import.meta.url).href;
const stubs = {
  react: `
    export const useId = () => 'evidence';
    export const useCallback = (fn) => fn;
    export const useRef = () => globalThis.evidenceFocusFixture.pending;
    export const useState = () => [0, () => {}];
    export const useLayoutEffect = (effect) => globalThis.evidenceFocusFixture.layout(effect);
  `,
  'expo-router': `
    export const useIsFocused = () => globalThis.evidenceFocusFixture.focused;
    export const useNavigation = () => globalThis.evidenceFocusFixture.navigation;
  `,
  'react-native': `
    export const Platform = { get OS() { return globalThis.evidenceFocusFixture.platform; } };
    export const AccessibilityInfo = { sendAccessibilityEvent: (...args) => globalThis.evidenceFocusFixture.nativeEvents.push(args) };
  `,
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === hookUrl && specifier in stubs) {
    return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
  }
  return nextResolve(context.parentURL === hookUrl && specifier === './modalRouteFocus' ? './modalRouteFocus.ts' : specifier, context);
} });
const { useEvidenceFocus } = await import(hookUrl);
hooks.deregister();

function fixture(t) {
  const controls = new Map();
  const body = {};
  const document = { body, activeElement: body, visibilityState: 'visible', getElementById: (id) => controls.get(id), querySelectorAll: () => [] };
  class Control {
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; }
    scrollIntoView() { this.scrolled = true; }
  }
  document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  const fallback = { current: new Control() };
  const frames = new Map();
  const listeners = new Set();
  let frameId = 0;
  let cleanup;
  const state = {
    pending: { current: null },
    focused: true,
    platform: 'web',
    nativeEvents: [],
    layout(effect) { cleanup?.(); cleanup = effect(); },
    navigation: { addListener(event, listener) {
      assert.equal(event, 'blur');
      listeners.add(listener);
      return () => listeners.delete(listener);
    } },
  };
  Object.assign(globalThis, {
    document, evidenceFocusFixture: state,
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  t.after(() => {
    cleanup?.();
    for (const key of ['document', 'evidenceFocusFixture', 'requestAnimationFrame', 'cancelAnimationFrame']) delete globalThis[key];
  });
  return {
    document, fallback: fallback.current, state,
    render: (ready, scope = 'reader:household', nativeTarget) => useEvidenceFocus(scope, ready, fallback, nativeTarget),
    blur() { for (const listener of listeners) listener(); },
    control(id) { const control = new Control(); controls.set(id, control); return control; },
    paint() { for (const [id, fn] of [...frames]) { frames.delete(id); fn(); } },
  };
}

test('returns to the remounted evidence control after verification even when no blurred render ran', (t) => {
  const view = fixture(t);
  const { idFor, remember } = view.render(true);
  const id = idFor('weekly:duplicate:2');
  const opener = view.control(id);
  opener.focus();
  remember('weekly:duplicate:2');
  view.blur();
  opener.isConnected = false;
  view.document.activeElement = view.document.body;
  view.render(false);
  view.paint();
  assert.equal(view.document.activeElement, view.document.body);

  const remounted = view.control(id);
  view.render(true);
  view.paint();
  assert.equal(view.document.activeElement, remounted);
  assert.equal(remounted.scrolled, true);
});

test('clears pending focus across household changes and uses the heading for removed alerts', (t) => {
  const view = fixture(t);
  const { idFor, remember } = view.render(true);
  remember('alert');
  view.blur();
  view.control(idFor('alert'));
  const { restoreAfterUpdate } = view.render(true, 'reader:other-household');
  view.paint();
  assert.equal(view.document.activeElement, view.document.body);

  restoreAfterUpdate('removed-alert');
  view.render(true, 'reader:other-household');
  view.paint();
  assert.equal(view.document.activeElement, view.fallback);
});

test('returns to the disclosure when a read alert moves into a collapsed group', (t) => {
  const view = fixture(t);
  const { idFor, remember } = view.render(true);
  const opener = view.control(idFor('bill'));
  opener.focus();
  remember('bill', 'group:read:bill-due:info');
  view.blur();
  opener.isConnected = false;
  view.document.activeElement = view.document.body;

  const disclosure = view.control(idFor('group:read:bill-due:info'));
  view.render(true);
  view.paint();
  assert.equal(view.document.activeElement, disclosure);
});

test('sends native focus to a verified disclosure after the original card has disappeared', (t) => {
  const view = fixture(t);
  view.state.platform = 'ios';
  const controls = new Map();
  const scope = 'reader:household';
  const nativeTarget = (key) => controls.get(key);
  const { remember } = view.render(true, scope, nativeTarget);
  remember('bill', 'read-bills');
  view.blur();
  const disclosure = {};
  controls.set('read-bills', disclosure);
  view.render(false, scope, nativeTarget);
  view.paint();
  assert.deepEqual(view.state.nativeEvents, []);

  view.render(true, scope, nativeTarget);
  view.paint();
  assert.deepEqual(view.state.nativeEvents, [[disclosure, 'focus']]);
  view.render(true, scope, nativeTarget);
  view.paint();
  assert.equal(view.state.nativeEvents.length, 1);
});

test('restores native focus to the new instance of a movement row after access is verified', (t) => {
  const view = fixture(t);
  view.state.platform = 'ios';
  const scope = 'reader:household';
  const key = 'movements:split';
  const controls = new Map([[key, {}], ['movements', {}]]);
  const nativeTarget = (id) => controls.get(id);
  const { remember } = view.render(true, scope, nativeTarget);
  remember(key, 'movements');
  view.blur();
  controls.delete(key);
  view.render(false, scope, nativeTarget);
  view.paint();
  assert.deepEqual(view.state.nativeEvents, []);

  const remountedRow = {};
  controls.set(key, remountedRow);
  view.render(true, scope, nativeTarget);
  view.paint();
  assert.deepEqual(view.state.nativeEvents, [[remountedRow, 'focus']]);
});
