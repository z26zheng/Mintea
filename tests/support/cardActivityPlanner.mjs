import palette from '../../apps/mintea/lib/palette.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import ts from 'typescript';
import * as calendar from '../../packages/core/src/domain/cardCalendar.ts';
import { formatFullDate, formatShortDate } from '../../packages/core/src/domain/dates.ts';
import { addBillDays } from '../../packages/core/src/domain/recurring.ts';
import * as ics from '../../apps/mintea/lib/creditCheckInCalendar.ts';
import { moveInlineRadio } from '../../apps/mintea/lib/choiceKeyboard.ts';

const components = new Map();
function load(file, modules, document) {
  if (!components.has(file)) {
    const path = new URL('../../apps/mintea/' + file, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { fileName: path.pathname, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } });
    components.set(file, new Function('require', 'exports', 'document', outputText));
  }
  const exports = {};
  components.get(file)(name => {
    assert.ok(Object.hasOwn(modules, name), 'Unexpected dependency ' + name);
    return modules[name];
  }, exports, document);
  return exports;
}

export function calendarDraft() {
  const state = [null];
  state.push(update => { state[0] = typeof update === 'function' ? update(state[0]) : update; });
  return state;
}

// Render the planner and its option/focus controls. The enclosing fixture supplies the
// signed-in route props and file adapter in the integrated tests.
export function mountPlanner(t, { platform, draftState, prepareHandoff, today = () => '2028-01-24',
  getProps = () => ({ draftState, prepareHandoff }), saveTextFile, watchBrowserFileHandoff = () => {} }) {
  const hooks = [];
  const effects = [];
  const listeners = new Set();
  const focus = [];
  const announcements = [];
  let appState = 'active';
  const document = { body: {}, visibilityState: 'visible' };
  document.activeElement = document.body;
  let index = 0;
  function useEffect(effect, deps) {
    const slot = index++;
    if (deps && hooks[slot]?.deps?.every((previous, i) => Object.is(previous, deps[i]))) return;
    effects.push(() => {
      hooks[slot]?.cleanup?.();
      hooks[slot] = { deps, cleanup: effect() };
    });
  }
  const elements = new Proxy({}, { get: (_, name) => name });
  const node = (type, props) => ({ type, props });
  const core = { ...calendar, addBillDays, todayIso: today, formatFullDate, formatShortDate };
  const runtime = {
    '../../lib/theme': { palette, useTheme: () => ({ colors: { accent: palette.mint[600] } }) },
    react: {
      useEffect, useLayoutEffect: useEffect, useCallback: callback => callback, useId: () => 'fixture-planner',
      useRef: current => hooks[index++] ??= { current },
      useState(initial) {
        const slot = hooks[index++] ??= { value: typeof initial === 'function' ? initial() : initial };
        return [slot.value, update => { slot.value = typeof update === 'function' ? update(slot.value) : update; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': {
      Platform: { OS: platform }, Text: 'Text', View: 'View', Pressable: 'Pressable',
      AccessibilityInfo: {
        sendAccessibilityEvent: (control, event) => focus.push([control.label, event]),
        announceForAccessibilityWithOptions: (message, options) => announcements.push({ message, options }),
      },
      AppState: {
        get currentState() { return appState; },
        addEventListener(event, listener) {
          assert.equal(event, 'change');
          listeners.add(listener);
          return { remove: () => listeners.delete(listener) };
        },
      },
    },
    '@mintea/core': core, '../ui': elements,
  };
  const inlineFocus = load('lib/useInlineFocus.ts', runtime, document);
  const creditParts = load('components/credit/CreditParts.tsx', {
    ...runtime, 'react-native-svg': {}, 'expo-router': {},
    '../../lib/choiceKeyboard': { moveInlineRadio }, '../../lib/useMotionAllowed': {},
  }, document);
  const { CardActivityPlanner } = load('components/cardSchedules/CardActivityPlanner.tsx', {
    ...runtime, 'expo-crypto': { randomUUID },
    '../../lib/creditCheckInCalendar': ics, '../../lib/fileHandoff': { watchBrowserFileHandoff },
    '../../lib/saveFile': { saveTextFile }, '../../lib/useInlineFocus': inlineFocus,
    '../credit/CreditParts': creditParts, '../DateInput': elements,
  }, document);
  function nodes() {
    index = 0;
    const props = getProps();
    if (!props) { unmount(); return []; }
    const tree = CardActivityPlanner(props);
    const visible = [];
    function visit(child) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (typeof child?.type === 'function') visit(child.type(child.props));
      else if (child?.props) {
        visible.push(child);
        if (typeof child.props.ref === 'function') {
          const control = { label: child.props.label ?? child.props.children, focus() {
            document.activeElement = control;
            focus.push([control.label, 'focus']);
          } };
          child.props.ref(control);
        }
        visit(child.props.children);
      }
    }
    visit(tree);
    for (const effect of effects.splice(0)) effect();
    return visible;
  }
  const match = predicate => nodes().find(node => predicate(node.props, node.type))?.props;
  const field = () => match((_, type) => type === 'DateInput');
  const button = label => match((props, type) => type === 'Button' && props.label === label);
  const status = () => match(props => props.role === 'status');
  const radios = () => nodes().filter(node => node.props.accessibilityRole === 'radio').map(node => node.props);
  const press = async label => {
    const target = button(label);
    assert.ok(target && !target.disabled, 'Expected enabled action ' + label);
    target.onPress();
    await nextTurn();
  };
  function frequencyKey(key) {
    const group = match(props => props.accessibilityRole === 'radiogroup');
    const choices = radios();
    const controls = choices.map(props => ({
      closest: selector => selector === '[role="radiogroup"]' ? groupNode : props.disabled ? {} : null,
      getAttribute: () => String(props.accessibilityState.checked),
      click: props.onPress, focus: () => focus.push([props.accessibilityLabel, 'focus']),
    }));
    const groupNode = { querySelectorAll: () => controls };
    let handled = false;
    const target = controls[choices.findIndex(props => props.accessibilityState.checked)];
    group.onKeyDown({ key, currentTarget: groupNode, target, nativeEvent: {}, preventDefault() { handled = true; } });
    return handled;
  }
  // A hidden React Activity disconnects effects without discarding state or refs.
  // The next render reconnects the effects for the same mounted planner.
  function cover() {
    for (const [i, hook] of hooks.entries()) {
      if (hook && Object.hasOwn(hook, 'cleanup')) {
        hook.cleanup?.();
        hooks[i] = undefined;
      }
    }
    assert.equal(listeners.size, 0);
  }
  function unmount() {
    cover();
    hooks.length = 0;
  }
  t.after(unmount);
  return { button, field, press, cover, unmount, focus, announcements, match, radios, status, frequencyKey,
    escape: () => match(props => props.onKeyUp).onKeyUp({ key: 'Escape', preventDefault() {}, stopPropagation() {} }),
    appState: value => {
      appState = value;
      for (const listener of [...listeners]) listener(value);
    },
    hasText: pattern => Boolean(match((props, type) => type === 'Text' && typeof props.children === 'string' && pattern.test(props.children))),
  };
}
