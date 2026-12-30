import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { enterPickerResults, moveInlineRadio, movePickerRadioFocus } from '../apps/mintea/lib/choiceKeyboard.ts';
import { authKeyboardSubmission } from '../apps/mintea/lib/authFlow.ts';
import { formKeyboardDismissMode } from '../apps/mintea/lib/formKeyboard.ts';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import * as tags from '../packages/core/src/domain/tags.ts';

const app = new URL('../apps/mintea/', import.meta.url);
const require = createRequire(import.meta.url);
const read = (file) => readFileSync(new URL(file, app), 'utf8');

function load(file, mocks, globals = {}, extraSource = '') {
  const { outputText } = ts.transpileModule(read(file) + extraSource, { fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)(
    (name) => mocks[name] ?? require(name), exports, ...Object.values(globals));
  return exports;
}

function headingLevels(file) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const levels = [];
  function inspect(node) {
    if (ts.isJsxOpeningElement(node)) {
      const attribute = (name) => node.attributes.properties.find((property) =>
        ts.isJsxAttribute(property) && property.name.getText(source) === name)?.initializer?.getText(source);
      if (attribute('accessibilityRole') === '"header"') levels.push(attribute('aria-level'));
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
  return levels;
}

function find(element, predicate) {
  if (Array.isArray(element)) {
    for (const child of element) {
      const match = find(child, predicate);
      if (match) return match;
    }
  } else if (element?.props) {
    if (predicate(element.props)) return element.props;
    return find(element.props.children, predicate);
  }
}

test('entry and authentication titles are level 1 and the transaction and account sections are level 2', () => {
  for (const file of ['components/TransactionFormHeader.tsx', 'components/auth/AuthFrame.tsx']) {
    assert.deepEqual(headingLevels(file), ['{1}'], file);
  }
  assert.match(read('components/ui.tsx'), /function ModalHeader\(\{[\s\S]*?headingLevel = 1/);
  // The conditional CSV format question lives inside Record a past balance.
  assert.deepEqual(headingLevels('app/account/history.tsx'), ['{2}', '{3}', '{2}']);
  // A linked transaction's Bank import heading is a subsection of Details.
  assert.deepEqual(headingLevels('app/transaction/[id].tsx'), ['{2}', '{3}', '{2}']);
  for (const [file, count] of [
    // Preview, account setup and the focusable validation summary sit below the form title.
    ['app/transaction/new.tsx', 3],
    // The direct balance editor names the selected account below its page title.
    ['app/account/[id].tsx', 3], ['components/accounts/BalanceHistorySummary.tsx', 1],
    ['app/account/new-property.tsx', 3],
    ['app/account/duplicates.tsx', 1], ['app/account/reconcile.tsx', 2], ['app/account/statement.tsx', 2],
  ]) {
    assert.deepEqual(headingLevels(file), Array(count).fill('{2}'), file);
  }
});

test('screen sections cannot silently become additional page titles on the web', () => {
  // React Native Web renders a header with no level as an h1.
  for (const folder of ['app', 'components', 'lib']) {
    for (const path of readdirSync(new URL(folder, app), { recursive: true })) {
      if (!path.endsWith('.tsx')) continue;
      const file = `${folder}/${path}`;
      if (!read(file).includes('accessibilityRole="header"')) continue;
      assert.ok(!headingLevels(file).includes(undefined), `Give each header in ${file} an explicit level`);
    }
  }
  assert.deepEqual(headingLevels('components/ui.tsx'), ['{1}', '{2}', '{headingLevel}']);
  assert.deepEqual(headingLevels('components/settings/SettingsLinks.tsx'), ['{3}']);
  assert.deepEqual(headingLevels('components/settings/PlaidActivityReviews.tsx'), ['{4}']);
  assert.deepEqual(headingLevels('app/export/index.tsx'), ['{2}', '{2}', '{2}', '{3}']);
});

test('transaction forms keep Close, title and submit in order as browser and Android text enlarge', () => {
  const platform = { OS: 'web' };
  const dimensions = { width: 320, fontScale: 1 };
  const states = [];
  let stateIndex = 0;
  let focusEffect;
  const events = new Map();
  const calls = [];
  const { TransactionFormHeader } = load('components/TransactionFormHeader.tsx', {
    react: {
      useCallback: (callback) => callback,
      useRef: (current) => ({ current }),
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = value; }];
      },
    },
    'expo-router': { useFocusEffect: (effect) => { focusEffect = effect; } },
    'react-native': { Platform: platform, Pressable: 'button', Text: 'text', View: 'view', useWindowDimensions: () => dimensions },
    '@expo/vector-icons/Ionicons': { default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './ui': { Button: 'submit' },
  }, { window: {
    addEventListener: (name, listener) => events.set(name, listener),
    removeEventListener: (name) => events.delete(name),
  } });
  function render(title, label, extra = {}) {
    stateIndex = 0;
    return TransactionFormHeader({ title, subtitle: 'Posted activity', label,
      onClose: () => calls.push('close'), onSave: () => calls.push('save'), ...extra });
  }
  const normal = render('Add activity', 'Record');
  const [probe, , , inline] = normal.props.children;
  assert.match(inline.props.className, /max-w-\[45%\]/);
  probe.props.onLayout({ nativeEvent: { layout: { width: 32 } } });

  const zoomed = render('Edit transaction', 'Save');
  const [, close, heading, save] = zoomed.props.children;
  assert.equal(close.props.accessibilityLabel, 'Close Edit transaction');
  assert.equal(heading.props.children[0].props['aria-level'], 1);
  assert.match(save.props.className, /w-full items-end/);
  assert.equal(save.props.children.props.label, 'Save');
  const cleanup = focusEffect();
  events.get('keydown')({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  events.get('keyup')({ key: 'Escape' });
  assert.deepEqual(calls, ['save', 'close']);
  cleanup();
  assert.equal(events.size, 0);

  states.length = 0;
  platform.OS = 'android';
  dimensions.fontScale = 2;
  const [nativeProbe, nativeClose, , nativeRecord] = render('Add activity', 'Recording…', { busy: true }).props.children;
  assert.equal(nativeProbe, null);
  assert.match(nativeClose.props.className, /android:h-\[48px\] android:w-\[48px\]/);
  assert.match(nativeRecord.props.className, /w-full items-end/);
  assert.equal(nativeRecord.props.children.props.loading, true);
  assert.equal(nativeRecord.props.children.props.disabled, true);
});

test('shared modal headers keep Close and the title together when a long action reflows', () => {
  const platform = { OS: 'web' };
  const direction = { isRTL: false };
  const dimensions = { width: 1280, fontScale: 1 };
  const states = [];
  let slot = 0;
  const { ModalHeader } = load('components/ui.tsx', {
    react: { useState: (initial) => {
      const index = slot++;
      states[index] ??= initial;
      return [states[index], (value) => { states[index] = value; }];
    } },
    'react-native': { Animated: { View: 'animated' }, I18nManager: direction, Platform: platform, Pressable: 'button',
      Text: 'text', View: 'view', useWindowDimensions: () => dimensions },
    'react-native-safe-area-context': {}, '@expo/vector-icons/Ionicons': {}, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/segmentStyles': {}, '../lib/useMotionAllowed': {}, '../lib/formKeyboard': {},
  });
  const close = () => {};
  const save = () => {};
  const titleRef = { current: null };
  const label = 'Save these account changes';
  const action = { label, onPress: save };
  function render(overrides = {}) {
    slot = 0;
    return ModalHeader({ title: 'Edit account', titleRef, subtitle: 'Fictional checking', onClose: close, action, ...overrides });
  }
  const desktop = render();
  const [probe, , desktopAction] = desktop.props.children;
  assert.match(desktop.props.className, /flex-row items-center/);
  assert.match(desktopAction.props.className, /max-w-\[40%\]/);
  probe.props.onLayout({ nativeEvent: { layout: { width: 32 } } });

  for (const width of [320, 390]) {
    desktop.props.onLayout({ nativeEvent: { layout: { width } } });
    const compact = render();
    const [, titleRow, longAction] = compact.props.children;
    const [closeButton, titleGroup] = titleRow.props.children;
    const [title, subtitle] = titleGroup.props.children;
    assert.doesNotMatch(compact.props.className, /flex-row/);
    assert.match(titleRow.props.className, /flex-row.*w-full/);
    assert.match(closeButton.props.className, /h-\[44px\] w-\[44px\]/);
    assert.equal(closeButton.props.accessibilityLabel, 'Close Edit account');
    assert.equal(closeButton.props.onPress, close);
    assert.equal(title.props['aria-level'], 1);
    assert.equal(title.props.tabIndex, -1);
    assert.equal(title.props.ref, titleRef);
    assert.equal(subtitle.props.children, 'Fictional checking');
    assert.match(longAction.props.className, /max-w-full self-end/);
    assert.equal(longAction.type, desktopAction.type);
    assert.equal(longAction.props.accessibilityLabel, label);
    assert.equal(longAction.props.onPress, save);
    assert.equal(longAction.props.children.props.numberOfLines, undefined);
  }

  states.length = 0;
  platform.OS = 'android';
  direction.isRTL = true;
  Object.assign(dimensions, { width: 390, fontScale: 2 });
  const [nativeProbe, nativeTitle, nativeAction] = render({ backLabel: 'Back to Accounts', action: { ...action, disabled: true } }).props.children;
  const [nativeBack] = nativeTitle.props.children;
  assert.equal(nativeProbe, null);
  assert.equal(nativeBack.props.accessibilityLabel, 'Back to Accounts');
  assert.equal(nativeBack.props.children.props.name, 'arrow-forward');
  assert.match(nativeBack.props.className, /android:min-h-\[48px\]/);
  assert.match(nativeAction.props.className, /max-w-full self-end/);
  assert.equal(nativeAction.props.accessibilityState.disabled, true);
  assert.equal(render({ action: undefined }).props.children[2], null);
});

test('a picker backdrop stays pointer-dismissable without taking keyboard or initial trap focus', () => {
  const Platform = { OS: 'web' };
  const { PickerBackdrop } = load('components/PickerModal.tsx', {
    'react-native': { Platform, View: 'view', Pressable: 'pressable' },
    'react-native-safe-area-context': {},
    '../lib/breakpoints': { BREAKPOINTS: { md: 768 } },
    '../lib/useWebVisualViewport': { useWebVisualViewport: () => undefined },
    '../lib/modalRouteFocus': {},
    './SceneModal': { SceneModal: 'modal' },
  });
  let dismissed = 0;
  const args = { onPress: () => { dismissed++; } };
  const web = PickerBackdrop(args);
  assert.equal(web.type, 'view');
  assert.equal(web.props['aria-hidden'], true);
  assert.equal(web.props.tabIndex, undefined);
  web.props.onClick();
  Platform.OS = 'ios';
  const native = PickerBackdrop(args);
  assert.equal(native.props.focusable, false);
  assert.equal(native.props.accessibilityElementsHidden, true);
  native.props.onPress();
  assert.equal(dismissed, 2);
});

test('editable sheets opt into Android modal keyboard padding and scroll with the keyboard open', () => {
  const Platform = { OS: 'android' };
  const { PickerModal } = load('components/PickerModal.tsx', {
    'react-native': { Platform, KeyboardAvoidingView: 'keyboard' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area', SafeAreaProvider: 'provider' },
    '../lib/breakpoints': { BREAKPOINTS: { md: 768 } },
    '../lib/useWebVisualViewport': {},
    '../lib/modalRouteFocus': {},
    './SceneModal': { SceneModal: 'modal' },
  });
  const { BudgetDialog } = load('components/budget/BudgetDialog.tsx', {
    react: { useCallback: (callback) => callback, useEffect() {}, useId: () => 'id', useRef: () => ({}),
      useState: (initial) => [initial, () => {}] },
    'react-native': { Platform, Text: 'text', View: 'view', ScrollView: 'scroll',
      useWindowDimensions: () => ({ height: 520, fontScale: 2 }) },
    '../../lib/formKeyboard': { formKeyboardDismissMode },
    '../../lib/householdCalendar': { useHouseholdCalendarReady: () => true },
    '../PickerModal': { PickerModal },
    '../ui': { IconButton: 'icon' },
    './budgetDialogFocus': {},
  });
  for (const [platform, optIn, behavior, dismissMode] of [
    ['android', false, undefined, 'on-drag'],
    ['android', true, 'padding', 'none'],
    ['ios', false, 'padding', 'interactive'],
    ['ios', true, 'padding', 'interactive'],
    ['web', false, undefined, 'none'],
    ['web', true, undefined, 'none'],
  ]) {
    Platform.OS = platform;
    const dialog = BudgetDialog({ title: 'Editable sheet', close() {}, avoidAndroidKeyboard: optIn, children: 'Bill terms' });
    const modal = dialog.type(dialog.props);
    const { children } = modal.props;
    const keyboard = platform === 'web' ? undefined : children.props.children.props.children;
    if (keyboard) assert.equal(keyboard.type, 'keyboard');
    else assert.equal(children.type, 'view');
    assert.equal(keyboard?.props.behavior, behavior, `${platform} / ${optIn}`);
    const scroll = find(children, (props) => props.keyboardShouldPersistTaps === 'handled');
    assert.equal(scroll.keyboardDismissMode, dismissMode, `${platform} / ${optIn}`);
  }
});

function filterPickers(OS, focused = []) {
  const Platform = { OS };
  const mocks = {
    react: {
      forwardRef: (render) => render,
      useLayoutEffect() {},
      useMemo: (compute) => compute(),
      useRef: (current) => ({ current }),
      useState: (value) => [value, () => {}],
    },
    'react-native': {
      Platform, Pressable: 'pressable', View: 'view', Text: 'text', TextInput: 'input',
      ScrollView: 'scroll', SectionList: 'sectionList', KeyboardAvoidingView: 'keyboard',
      StyleSheet: { absoluteFill: {} }, useWindowDimensions: () => ({ width: 1200, height: 800 }),
    },
    'react-native-safe-area-context': { SafeAreaProvider: 'safeAreaProvider', SafeAreaView: 'safeAreaView' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './SceneModal': { SceneModal: 'modal' },
    './PickerModal': { PickerBackdrop: 'backdrop' },
    '../lib/choiceKeyboard': { movePickerRadioFocus },
    './ui': { DecorativeIcon: 'icon' },
  };
  const sheet = load('components/FilterSheet.tsx', mocks);
  const desktop = load('components/DesktopFilterDropdown.tsx', { ...mocks, './FilterSheet': sheet });
  function render(element) {
    if (Array.isArray(element)) return element.map(render);
    if (!element?.props) return element;
    if (typeof element.type === 'function') return render(element.type(element.props));
    const { ref, accessibilityLabel, children } = element.props;
    if (ref) ref.current = { focus: () => focused.push(accessibilityLabel) };
    return { ...element, props: { ...element.props, children: render(children) } };
  }
  return { ...sheet, ...desktop, render };
}

const periodOptions = ['This month', 'Last month', 'Quarter to date', 'This year', 'All time', 'Custom dates']
  .map((label) => ({ value: label, label }));

for (const OS of ['web', 'ios', 'android']) {
  test(`${OS} short filter choices use a bounded bottom sheet and long lists stay scrollable`, () => {
    const { ChoiceSheet, render } = filterPickers(OS);
    const calls = [];
    const args = { title: 'Period', visible: true, value: 'Last month', options: periodOptions,
      onChange: (value) => calls.push(value), onClose: () => calls.push('closed') };
    const short = render(ChoiceSheet(args));
    assert.equal(short.props.accessibilityLabel, 'Period filter');
    assert.equal(short.props.transparent, true);
    assert.ok(find(short, (props) => props.className?.includes('max-h-[82%]')));
    if (OS !== 'web') {
      assert.deepEqual(find(short, (props) => props.edges).edges, ['left', 'right', 'bottom']);
    }
    assert.deepEqual(find(short, (props) => props.keyboardShouldPersistTaps).style, { flexGrow: 0, flexShrink: 1 });
    const { children: choices } = find(short, (props) => props.accessibilityRole === 'radiogroup');
    assert.equal(choices.length, 6);
    assert.deepEqual(choices.filter(({ props }) => props['aria-checked']).map(({ props }) => props.accessibilityLabel), ['Last month']);
    choices.at(-1).props.onPress();
    assert.deepEqual(calls, ['Custom dates', 'closed']);
    short.props.onRequestClose();
    assert.equal(calls.at(-1), 'closed');

    const long = render(ChoiceSheet({ ...args, options: [...periodOptions,
      ...Array.from({ length: 5 }, (_, i) => ({ value: `other-${i}`, label: `Other ${i}` }))] }));
    assert.equal(long.props.transparent, false);
    assert.equal(find(long, (props) => props.edges), undefined);
    assert.equal(find(long, (props) => props.keyboardShouldPersistTaps).style, undefined);
    assert.equal(find(long, (props) => props.accessibilityRole === 'radiogroup').children.length, 11);
  });
}

test('desktop filters name the dialog and focus the selected option, search or the first amount field', (t) => {
  const frames = [];
  const focused = [];
  const originalFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  t.after(() => { globalThis.requestAnimationFrame = originalFrame; });
  const { DesktopChoiceDropdown, DesktopMultiSelectDropdown, DesktopAmountDropdown, render } = filterPickers('web', focused);
  let closed = 0;
  const args = { title: 'Period', visible: true, anchor: { x: 30, y: 720, width: 120, height: 40 },
    onClose: () => { closed++; }, onChange() {} };
  const choices = render(DesktopChoiceDropdown({ ...args, options: periodOptions, value: 'Last month' }));
  const panel = find(choices, ({ testID }) => testID === 'desktop-filter-dropdown-period');
  assert.equal(choices.props.accessibilityLabel, 'Period filter');
  assert.equal(panel.accessibilityRole, undefined);
  assert.equal(panel.style.bottom, 88);
  assert.ok(panel.style.maxHeight > 0);
  assert.equal(panel.style.height, undefined);
  assert.ok(find(panel.children, ({ accessibilityLabel }) => accessibilityLabel === 'Close Period filter'));
  const radioGroup = find(choices, ({ accessibilityRole }) => accessibilityRole === 'radiogroup');
  assert.equal(radioGroup.accessibilityLabel, 'Period');
  assert.equal(radioGroup.onKeyDown, movePickerRadioFocus);
  assert.deepEqual(radioGroup.children.map(({ props }) => props.tabIndex), [-1, 0, -1, -1, -1, -1]);
  choices.props.onShow();
  assert.deepEqual(focused, []);
  frames.shift()();
  assert.deepEqual(focused, ['Last month']);
  choices.props.onRequestClose();
  assert.equal(closed, 1);

  const multi = render(DesktopMultiSelectDropdown({ ...args, title: 'Accounts', options: [
    { id: 'a', label: 'Checking', group: 'Checking' }, { id: 'b', label: 'Savings', group: 'Savings' },
  ], selected: ['a'], searchPlaceholder: 'Search accounts' }));
  multi.props.onShow();
  frames.shift()();
  assert.equal(focused.at(-1), 'Search accounts');
  const sections = find(multi, (props) => props.sections);
  assert.deepEqual(sections.sections.map(({ title }) => title), ['Checking', 'Savings']);
  assert.equal(sections.renderItem({ item: sections.sections[0].data[0] }).props.accessibilityRole, 'checkbox');
  assert.equal(sections.keyboardShouldPersistTaps, 'handled');

  const amount = render(DesktopAmountDropdown({ ...args, min: '', max: '' }));
  amount.props.onShow();
  frames.shift()();
  assert.equal(focused.at(-1), 'At least');
  assert.ok(find(amount, ({ accessibilityLabel }) => accessibilityLabel === 'At most'));
});

test('a hidden scene cannot recreate a portal over recovery, and visibility changes still reach the system dialog', () => {
  let state;
  let connect;
  let dismissals = 0;
  const { SceneModal } = load('components/SceneModal.tsx', {
    'react-native': { Modal: 'modal' },
    '../lib/useMotionAllowed': {},
    react: {
      useState(value) { state ??= value; return [state, (next) => { state = next; }]; },
      useLayoutEffect(effect) { connect = effect; },
    },
  });
  const draft = { visible: true, onDismiss() { dismissals++; }, children: 'Household draft' };
  assert.equal(SceneModal(draft), null);
  const suspend = connect();
  assert.equal(SceneModal(draft).props.children, draft.children);
  suspend();
  assert.equal(SceneModal({ ...draft, children: 'Updated hidden draft' }), null);
  assert.equal(dismissals, 0);
  connect();
  assert.equal(SceneModal(draft).props.visible, true);
  const closing = SceneModal({ ...draft, visible: false });
  assert.equal(closing.props.visible, false);
  closing.props.onDismiss();
  assert.equal(dismissals, 1);
});

function sceneTransition() {
  let connected;
  let connect;
  let attached = false;
  let transition;
  let allowed = true;
  const { SceneModal } = load('components/SceneModal.tsx', {
    'react-native': { Modal: 'modal' },
    '../lib/useMotionAllowed': { useMotionAllowed: (enabled, readOnMount) => {
      assert.equal(readOnMount, true);
      return enabled && allowed;
    } },
    react: {
      useState(initial) {
        if (attached) {
          transition ??= initial();
          return [transition, (next) => { transition = next; }];
        }
        connected ??= initial;
        return [connected, (next) => { connected = next; }];
      },
      useLayoutEffect(effect) { connect = effect; },
    },
  });
  function render(props) {
    attached = false;
    const scene = SceneModal(props);
    if (!scene) { transition = undefined; return null; }
    attached = true;
    const modal = scene.type(scene.props);
    assert.equal(modal.type, 'modal');
    return modal.props;
  }
  return { mount: () => connect(), render, motion: (value) => { allowed = value; } };
}

for (const style of ['fade', 'slide']) {
  test(`${style} dialogs hold a stable mode in flight and apply the live preference at the next visibility edge`, () => {
    const scene = sceneTransition();
    const events = [];
    const callbacks = { onShow: () => events.push('shown'), onDismiss: () => events.push('dismissed'),
      onRequestClose: () => events.push('requested close') };
    let lastVisible = false;
    let awaitEnd;
    const update = (visible, animationType = style) => {
      const props = scene.render({ visible, animationType, children: 'Focused dialog controls', ...callbacks });
      if (props) {
        assert.equal(props.onRequestClose, callbacks.onRequestClose);
        assert.equal(props.children, 'Focused dialog controls');
        if (props.visible !== lastVisible) {
          // RNW calls its completion handler immediately for a non-animated
          // visibility edge, or waits for animationend for fade and slide.
          awaitEnd = visible ? props.onShow : props.onDismiss;
          if (props.animationType === 'none') finish();
        }
        lastVisible = props.visible;
      }
      return props;
    };
    function finish() { const callback = awaitEnd; awaitEnd = undefined; callback?.(); }

    assert.equal(update(false), null);
    const suspend = scene.mount();
    assert.equal(update(true).animationType, style);
    scene.motion(false);
    assert.equal(update(true).animationType, style);
    finish();
    assert.deepEqual(events, ['shown']);
    assert.equal(update(false).animationType, 'none');
    assert.deepEqual(events, ['shown', 'dismissed']);

    assert.equal(update(true).animationType, 'none');
    scene.motion(true);
    assert.equal(update(true).animationType, 'none');
    assert.equal(update(false).animationType, style);
    scene.motion(false);
    assert.equal(update(false, style === 'slide' ? 'fade' : 'slide').animationType, style);
    assert.deepEqual(events, ['shown', 'dismissed', 'shown']);
    finish();
    assert.deepEqual(events, ['shown', 'dismissed', 'shown', 'dismissed']);

    const open = update(true, 'none');
    open.onRequestClose();
    assert.deepEqual(events.slice(-2), ['shown', 'requested close']);
    suspend();
    assert.equal(scene.render({ visible: true, ...callbacks }), null);
    assert.deepEqual(events.slice(-2), ['shown', 'requested close']);
  });
}

const dialogReact = {
  createContext: () => ({ Provider: 'entryFocusProvider' }),
  useCallback: (callback) => callback,
  useState: (value) => [value, () => {}],
};
const unusedViewport = { useWebVisualViewport: () => undefined };

test('transaction confirmation activates Escape before the web surface animates and has a named heading', () => {
  const Platform = { OS: 'web' };
  const { LedgerActionDialog } = load('components/LedgerActionDialog.tsx', {
    react: dialogReact,
    'react-native': { Platform, View: 'view', Pressable: 'pressable', ScrollView: 'scroll', Text: 'text' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useWebVisualViewport': unusedViewport,
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal' },
  });
  let closed = 0;
  const options = { title: 'Remove this transaction?', onClose() { closed++; } };
  const dialog = LedgerActionDialog(options);
  assert.equal(dialog.props.animationType, 'none');
  assert.equal(dialog.props.surface, 'bg-ink-950/45');
  assert.ok(find(dialog, (props) => props.dataSet?.ledgerDialog === 'surface'));
  dialog.props.onRequestClose();
  assert.equal(closed, 1);
  const share = (visible = true) => LedgerActionDialog({ ...options, title: 'Share report image', concealBackground: true, visible });
  const shield = 'bg-ink-100 dark:bg-ink-950';
  assert.equal(find(share(), (props) => props.className?.startsWith('absolute inset-0')).className, `absolute inset-0 ${shield}`);
  const isolation = (tree) => find(tree, (props) => props.hidden && props.ref)?.ref;
  assert.equal(isolation(dialog), undefined);
  assert.equal(isolation(share(false)), undefined);
  const attributes = new Map();
  const page = {
    inert: false, contains: () => false,
    getAttribute: key => attributes.get(key) ?? null,
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: key => attributes.delete(key),
  };
  const marker = { ownerDocument: { getElementById: id => id === 'root' ? page : null } };
  const shieldPage = isolation(share());
  const restore = shieldPage(marker);
  assert.equal(page.inert, true);
  assert.equal(page.getAttribute('aria-hidden'), 'true');
  assert.equal(shieldPage(marker), undefined, 'leave an already shielded root alone');
  restore();
  assert.equal(page.inert, false);
  assert.equal(page.getAttribute('aria-hidden'), null);
  page.inert = true;
  page.setAttribute('aria-hidden', 'false');
  const keepInert = shieldPage(marker);
  assert.equal(page.getAttribute('aria-hidden'), 'true');
  keepInert();
  assert.equal(page.getAttribute('aria-hidden'), 'false');
  assert.equal(page.inert, true);
  page.inert = false;
  page.contains = (node) => node === marker;
  assert.equal(shieldPage(marker), undefined, 'an inline dialog must never disable itself');
  assert.equal(page.inert, false);
  for (const os of ['ios', 'android']) {
    Platform.OS = os;
    assert.equal(isolation(share()), undefined);
    assert.equal(LedgerActionDialog(options).props.animationType, 'fade');
    assert.equal(share().props.surface, shield);
    assert.equal(share().props.animationType, 'none');
  }
  assert.equal(dialog.props['aria-label'], 'Remove this transaction?');
  assert.equal(find(dialog, ({ accessibilityRole }) => accessibilityRole === 'header')['aria-level'], 2);
});

test('a protected receipt backdrop keeps the dim surface without dismissing through it', () => {
  const { LedgerActionDialog } = load('components/LedgerActionDialog.tsx', {
    react: dialogReact,
    'react-native': { Platform: { OS: 'web' }, View: 'view', Pressable: 'pressable', ScrollView: 'scroll', Text: 'text' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useWebVisualViewport': unusedViewport,
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal' },
  });
  const onClose = () => {};
  const backdropProps = (dialog) => find(dialog, ({ className }) => className?.startsWith('absolute inset-0'));
  const ordinary = LedgerActionDialog({ title: 'Receipts', onClose });
  assert.equal(backdropProps(ordinary).onPress, onClose);
  const protectedDialog = LedgerActionDialog({ title: 'Add a receipt', onClose, dismissOnBackdrop: false });
  assert.match(backdropProps(protectedDialog).className, /bg-ink-950\/45/);
  assert.equal(backdropProps(protectedDialog).onPress, undefined);
  assert.equal(protectedDialog.props.onRequestClose, onClose);
  assert.equal(find(protectedDialog, (props) => props.accessibilityLabel === 'Close').onPress, onClose);
});

test('Android form dialog Close targets the current entry control and clears it when hidden or detached', () => {
  let registeredTag = null;
  const Platform = { OS: 'android' };
  const { LedgerActionDialog } = load('components/LedgerActionDialog.tsx', {
    react: { ...dialogReact, useState: () => [registeredTag, (value) => {
      registeredTag = typeof value === 'function' ? value(registeredTag) : value;
    }] },
    'react-native': { Platform, View: 'view', Pressable: 'pressable', ScrollView: 'scroll', Text: 'text' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useWebVisualViewport': unusedViewport,
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal' },
  });
  const render = (form = true, visible = true) => LedgerActionDialog({ title: 'Receipts', onClose() {}, form, visible, children: 'Receipt form' });
  const close = (dialog) => find(dialog, (props) => props.accessibilityLabel === 'Close');
  const before = render();
  assert.equal(close(before).nextFocusForward, undefined);
  const target = find(before, (props) => typeof props.value === 'function');
  assert.equal(target.children, 'Receipt form');
  const removeOriginal = target.value(47);
  assert.equal(close(render()).nextFocusForward, 47);
  const removeReplacement = target.value(51);
  removeOriginal();
  assert.equal(close(render()).nextFocusForward, 51);
  const removeReused = target.value(51);
  removeReplacement();
  assert.equal(close(render()).nextFocusForward, 51);
  assert.equal(close(render(false)).nextFocusForward, undefined);
  assert.equal(close(render(true, false)).nextFocusForward, undefined);
  for (const platform of ['ios', 'web']) {
    Platform.OS = platform;
    assert.equal(close(render()).nextFocusForward, undefined, platform);
  }
  Platform.OS = 'android';
  removeReused();
  assert.equal(close(render()).nextFocusForward, undefined);
});

test('a web form dialog follows the visual viewport as the keyboard resizes and pans it', (context) => {
  const events = new Map();
  const visualViewport = {
    width: 390, height: 640, offsetTop: 0, offsetLeft: 0,
    addEventListener(name, callback) { events.set(name, callback); },
    removeEventListener(name, callback) {
      assert.equal(events.get(name), callback);
      events.delete(name);
    },
  };
  let bounds;
  let effect;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { visualViewport }, configurable: true });
  context.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });
  const react = { ...dialogReact, useEffect(setup) { effect = setup; }, useState: () => [bounds, (value) => { bounds = value; }] };
  const viewportModule = load('lib/useWebVisualViewport.ts', { react });
  const { LedgerActionDialog } = load('components/LedgerActionDialog.tsx', {
    react,
    'react-native': { Platform: { OS: 'web' }, View: 'view', Pressable: 'pressable', ScrollView: 'scroll', Text: 'text' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useWebVisualViewport': viewportModule,
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal' },
  });
  const modal = LedgerActionDialog({ title: 'Review receipt items', form: true, onClose() {} });
  const viewport = modal.props.children;
  const render = () => viewport.type(viewport.props);
  render();
  const cleanup = effect();
  assert.deepEqual(render().props.style, { position: 'absolute', top: 0, left: 0, width: 390, height: 640 });
  visualViewport.height = 244;
  events.get('resize')();
  visualViewport.offsetTop = 60;
  visualViewport.offsetLeft = 15;
  events.get('scroll')();
  assert.deepEqual(render().props.style, { position: 'absolute', top: 60, left: 15, width: 390, height: 244 });
  cleanup();
  assert.equal(events.size, 0);
});

test('web report dialogs name the focus trap, fit short content and scroll longer reviews', () => {
  const { ReportDialog } = load('components/reports/ReportControls.tsx', {
    react: { useRef: () => ({ current: null }) },
    'react-native': { Platform: { OS: 'web' }, Modal: 'modal', ScrollView: 'scroll', Text: 'text', View: 'view' },
    '../SceneModal': { SceneModal: 'modal' },
    'react-native-safe-area-context': {}, '@mintea/core': {}, '@expo/vector-icons/Ionicons': {},
    '../../lib/formKeyboard': {}, '../../lib/theme': {}, '../../lib/breakpoints': {},
    '../../lib/useIosDismissalRecovery': {},
    '../DateInput': {}, '../DesktopFilterDropdown': {}, '../FilterSheet': {}, '../ui': { IconButton: 'close' },
  });
  for (const title of ['Custom dates', 'Saved reports', 'Ask Mintea']) {
    let closed = 0;
    const props = { title, close: () => { closed++; }, children: 'Report controls' };
    const dialog = ReportDialog(props);
    assert.equal(dialog.props['aria-label'], title);
    assert.equal(find(dialog, (node) => node.accessibilityRole === 'header')['aria-level'], 2);
    const scroll = find(dialog, (node) => node.keyboardShouldPersistTaps === 'handled');
    assert.deepEqual(scroll.style, { flexGrow: 0, flexShrink: 1 });
    const sheet = find(dialog, (node) => node.accessibilityViewIsModal);
    assert.match(sheet.className, /max-h-\[90%\]/);
    assert.equal(find(scroll.children, (node) => node.label?.startsWith('Close')), undefined);
    assert.ok(find(sheet.children, (node) => node.label?.startsWith('Close')));
    dialog.props.onRequestClose();
    ReportDialog({ ...props, busy: true }).props.onRequestClose();
    assert.equal(closed, 1);
  }
});

test('report dates resolve the opener after dismissal and fall back to the period if the suggestion disappeared', () => {
  const Platform = { OS: 'web' };
  const queued = [];
  const returned = [];
  const originalFrame = globalThis.requestAnimationFrame;
  const { focusReportControl } = load('components/reports/reportFocus.ts', {
    'react-native': { Platform, AccessibilityInfo: { sendAccessibilityEvent: (target, event) => returned.push([target, event]) } },
    '../../lib/modalRouteFocus': { focusReturnedControl: ({ opener, fallback }) => returned.push([opener, fallback()]) },
  });
  const suggestion = { current: 'Choose dates' };
  const period = { current: 'Report period' };
  try {
    globalThis.requestAnimationFrame = (fn) => queued.push(fn);
    focusReportControl(suggestion, period);
    assert.deepEqual(returned, []);
    queued.shift()();
    focusReportControl(suggestion, period);
    suggestion.current = null;
    period.current = 'Restored period';
    queued.shift()();
    Platform.OS = 'ios';
    focusReportControl(suggestion, period);
    queued.shift()();
    assert.deepEqual(returned, [
      ['Choose dates', 'Report period'], [null, 'Restored period'], ['Restored period', 'focus'],
    ]);
  } finally {
    if (originalFrame) globalThis.requestAnimationFrame = originalFrame;
    else delete globalThis.requestAnimationFrame;
  }
});

test('merchant search is named, clears back to its input and restores the picker opener on dismissal', () => {
  let query = 'grocer';
  let focused = 0;
  let restored = 0;
  const { MerchantPicker } = load('components/SmartTransactions.tsx', {
    react: { useEffect() {}, useMemo: (derive) => derive(), useState: () => [query, (value) => { query = value; }],
      useRef: () => ({ current: { focus() { focused++; } } }) },
    'react-native': { Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1024, height: 768 }),
      View: 'view', Pressable: 'pressable', FlatList: 'flatlist', Text: 'text', TextInput: 'input' },
    './Switch': {},
    './ui': { DecorativeIcon: 'decorative-icon', Divider: 'divider' },
    '../lib/choiceKeyboard': { enterPickerResults, movePickerRadioFocus },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal',
      usePickerReturnFocus: () => () => { restored++; } },
  });
  const dialog = MerchantPicker({ visible: true, merchants: [], selectedId: null, onSelect() {}, onClose() {} });
  assert.equal(dialog.props['aria-label'], 'Choose merchant');
  assert.equal(find(dialog, ({ testID }) => testID === 'merchant-picker').onKeyDownCapture, enterPickerResults);
  const search = find(dialog, ({ accessibilityLabel }) => accessibilityLabel === 'Search or create a merchant');
  assert.equal(search.value, 'grocer');
  assert.notEqual(search.placeholder, search.accessibilityLabel);
  const frame = find(dialog, ({ className }) => className?.includes('focus-within:ring-2'));
  assert.ok(frame);
  find(dialog, ({ accessibilityLabel }) => accessibilityLabel === 'Clear merchant search').onPress();
  assert.equal(query, '');
  assert.equal(focused, 1);
  dialog.props.onDismiss();
  assert.equal(restored, 1);
});

test('merchant actions and transaction rule glyphs use the shared decorative icon', () => {
  const source = read('components/SmartTransactions.tsx');
  assert.doesNotMatch(source, /@expo\/vector-icons|<Ionicons\b/);
  const { DecorativeIcon } = load('components/ui.tsx', {
    'react-native': { Animated: { View: 'animated' } }, 'react-native-safe-area-context': {},
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' }, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': {},
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': {}, '../lib/segmentStyles': {},
  });
  const icon = DecorativeIcon({ name: 'search' });
  assert.equal(icon.props['aria-hidden'], true);
  assert.equal(icon.props.accessible, false);
  assert.equal(icon.props.accessibilityElementsHidden, true);
  assert.equal(icon.props.importantForAccessibility, 'no-hide-descendants');
});

test('tag colours are named swatches with one web Tab stop and an announced selection', () => {
  const platform = { OS: 'web' };
  const { ColorPicker } = load('app/tags/index.tsx', {
    'react-native': { Platform: platform, Pressable: 'pressable', View: 'view', Text: 'text' },
    '@expo/vector-icons/Ionicons': { default: 'icon' }, '@tanstack/react-query': {}, '@mintea/core': tags,
    '../../lib/auth': {}, '../../lib/breakpoints': {}, '../../lib/useDismiss': {}, '../../lib/theme': { palette },
    '../../lib/choiceKeyboard': { moveInlineRadio }, '../../lib/managementStyles': {}, '../../lib/editorRows': {},
    '../../components/ui': {}, '../../components/RequireAuth': {},
  }, {}, '\nexport { ColorPicker };');
  const picked = [];
  const render = (value, disabled, label) => ColorPicker({ value, onChange: (color) => picked.push(color), disabled, label });
  const initial = render('legacy-unknown');
  const group = find(initial, ({ accessibilityRole }) => accessibilityRole === 'radiogroup');
  assert.equal(group.onKeyDown, moveInlineRadio);
  assert.equal(group.accessibilityLabel, 'Tag colour');
  const edit = render('#CA8A04', false, 'Colour for Trip');
  assert.ok(find(edit, ({ accessibilityLabel }) => accessibilityLabel === 'Colour for Trip'));
  const choices = group.children.map(({ props }) => props);
  assert.deepEqual(choices.map(({ accessibilityLabel }) => accessibilityLabel), ['Slate', 'Mint', 'Blue', 'Violet', 'Pink', 'Red', 'Orange', 'Amber']);
  assert.deepEqual(choices.filter(({ tabIndex }) => tabIndex === 0).map(({ accessibilityLabel }) => accessibilityLabel), ['Slate']);
  choices[7].onPress();
  assert.deepEqual(picked, ['#CA8A04']);

  const disabled = render(picked[0], true);
  const amber = find(disabled, ({ accessibilityLabel }) => accessibilityLabel === 'Amber');
  assert.deepEqual(amber.accessibilityState, { checked: true, disabled: true });
  assert.equal(amber.tabIndex, -1);
  assert.equal(find(disabled, ({ name }) => name === 'checkmark')['aria-hidden'], true);
  assert.equal(find(disabled, ({ name }) => name === 'checkmark').color, palette.ink[950]);
  assert.equal(find(render('#2563EB'), ({ name }) => name === 'checkmark').color, palette.white);
  assert.match(amber.className, /android:h-\[48px\] android:w-\[48px\]/);
  assert.deepEqual(disabled.props.children[0].props.children, ['Colour · ', 'Amber']);

  platform.OS = 'android';
  const mobile = render(picked[0]);
  assert.equal(find(mobile, ({ accessibilityRole }) => accessibilityRole === 'radiogroup').onKeyDown, undefined);
  assert.equal(find(mobile, ({ accessibilityLabel }) => accessibilityLabel === 'Amber').accessibilityState.checked, true);
});

test('transaction rule switches keep their name across states and identify the funding account', () => {
  const platform = { OS: 'web' };
  const { TransactionRuleCard } = load('components/SmartTransactions.tsx', {
    'react-native': { Platform: platform, Pressable: 'pressable', View: 'view', Text: 'text' },
    './Switch': { Switch: 'switch' }, '../lib/choiceKeyboard': {}, '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': {}, './ui': { Badge: 'badge', Button: 'button', Card: 'card', DecorativeIcon: 'icon', Divider: 'line', IconBadge: 'icon' },
  });
  const toggles = [];
  const render = (enabled, account = 'Checking', changes = {}) => TransactionRuleCard({
    rule: { id: 'rule', match_description: 'CORNER SHOP', flag_for_review: true, enabled, ...changes }, accountName: account,
    conditionLabel: 'Any matching amount', busy: false, onToggle: (value) => toggles.push(value),
  });
  const getSwitch = (tree) => find(tree, ({ onValueChange }) => onValueChange);
  const active = getSwitch(render(true));
  const paused = getSwitch(render(false));
  assert.equal(active.accessibilityLabel, 'Rule for CORNER SHOP on Checking');
  assert.equal(paused.accessibilityLabel, active.accessibilityLabel);
  assert.equal(active.value, true);
  assert.equal(paused.value, false);
  assert.equal(paused.accessibilityState, undefined); // React Native Web names and checks its internal switch.
  assert.notEqual(getSwitch(render(false, 'Business card')).accessibilityLabel, active.accessibilityLabel);
  paused.onValueChange(true);
  assert.deepEqual(toggles, [true]);

  platform.OS = 'ios';
  const unavailable = render(false, 'Checking', { flag_for_review: false });
  assert.deepEqual(getSwitch(unavailable).accessibilityState, { checked: false, disabled: true });
  assert.ok(find(unavailable, ({ children }) => children === 'Add an action before enabling this rule.'));
  assert.deepEqual(getSwitch(render(true)).accessibilityState, { checked: true, disabled: false });
});

test('compact tab headers wrap before hiding a profile action and preserve heading focus', () => {
  const { PageHeader, Title, compactPageRow, compactPageTitle } = load('components/ui.tsx', {
    'react-native': { Animated: { View: 'animated' }, Text: 'text', View: 'view' }, 'react-native-safe-area-context': {},
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' }, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': {},
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': {}, '../lib/segmentStyles': {},
  });
  const titleRef = { current: null };
  const header = PageHeader({ title: 'Accounts', titleRef, compact: true, action: 'Profile & sign out' });
  const [heading, actions] = header.props.children;
  assert.ok(header.props.className.includes(compactPageRow));
  assert.match(compactPageRow, /flex-wrap/);
  assert.match(actions.props.className, /max-w-full/);
  assert.equal(actions.props.children, 'Profile & sign out');
  const title = Title(heading.props.children[1].props);
  assert.equal(title.props.className, compactPageTitle);
  assert.match(compactPageTitle, /web:!text-\[[0-9.]+rem\]/);
  assert.equal(title.props['aria-level'], 1);
  assert.equal(title.props.ref, titleRef);
  assert.equal(title.props.tabIndex, -1);
  assert.doesNotMatch(Title({ children: 'Accounts' }).props.className, /web:!text-/);
});

test('scrolling forms keep the close header above the scroll and handle action taps with the keyboard open', () => {
  const platform = { OS: 'ios' };
  const { Screen } = load('components/ui.tsx', {
    'react-native': { Animated: { View: 'animated' }, Platform: platform, ScrollView: 'scroll', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' }, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': {},
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': { formKeyboardDismissMode }, '../lib/segmentStyles': {},
  });
  const header = 'fixed close';
  const children = 'form content';
  for (const [os, dismissMode, adjustInsets] of [
    ['ios', 'interactive', true], ['android', 'on-drag', false], ['web', 'none', false],
  ]) {
    platform.OS = os;
    assert.deepEqual(Screen({ children, standalone: true }).props.edges,
      os === 'web' ? ['top'] : ['top', 'right', 'bottom', 'left']);
    assert.deepEqual(Screen({ children }).props.edges, os === 'web' ? ['top'] : ['top', 'right']);
    const [fixed, scroll] = Screen({ children, header, scroll: 'form' }).props.children.props.children;
    assert.equal(fixed, header);
    assert.equal(scroll.type, 'scroll');
    assert.equal(scroll.props.children, children);
    assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
    assert.equal(scroll.props.keyboardDismissMode, dismissMode);
    assert.equal(scroll.props.automaticallyAdjustKeyboardInsets, adjustInsets);
  }
  const [, ordinary] = Screen({ children, scroll: true }).props.children.props.children;
  assert.equal(ordinary.props.keyboardShouldPersistTaps, undefined);
});

test('authentication submissions preserve editable web focus and can dismiss the native keyboard', () => {
  const Platform = { OS: 'web' };
  let dismissals = 0;
  const { dismissNativeAuthKeyboard } = load('components/auth/AuthFrame.tsx', {
    'react-native': { Platform, Keyboard: { dismiss() { dismissals++; } } },
    'expo-router': {}, '@expo/vector-icons/Ionicons': {}, 'react-native-safe-area-context': {}, 'react-native-svg': {},
    '../BrandMark': {}, '../ui': {}, '../../lib/theme': {}, '../../lib/formKeyboard': {},
    '../../lib/authFlow': { authKeyboardSubmission }, '../../lib/useUnobscuredWindowHeight': {},
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
  });
  dismissNativeAuthKeyboard();
  assert.equal(dismissals, 0);
  Platform.OS = 'android';
  dismissNativeAuthKeyboard();
  assert.equal(dismissals, 1);
});

test('fields use distinct boundaries and focus while keeping errors and read-only inputs legible', () => {
  const Platform = { OS: 'web' };
  const { Field } = load('components/ui.tsx', {
    react: { useId: () => 'email-feedback' },
    'react-native': { Animated: { View: 'animated' }, Platform, TextInput: 'input', Text: 'text', View: 'view' },
    'react-native-safe-area-context': {}, '@expo/vector-icons/Ionicons': {}, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': { formSubmitProps: () => ({}) }, '../lib/segmentStyles': {},
  });
  const inspect = (options) => find(Field({ label: 'Email address', ...options }), ({ accessibilityLabel }) => accessibilityLabel === 'Email address');
  for (const os of ['web', 'ios', 'android']) {
    Platform.OS = os;
    const editable = inspect({});
    assert.match(editable.className, /bg-white dark:bg-ink-900/);
    assert.match(editable.className, /border-field-outline focus:border-mint-600 dark:focus:border-mint-300/);
    for (const props of [{ readOnly: true }, { editable: false }]) {
      const readOnly = inspect(props);
      assert.match(readOnly.className, /bg-ink-100 dark:bg-ink-800/);
      assert.match(readOnly.className, /border-field-outline/);
      for (const [name, value] of Object.entries(props)) assert.equal(readOnly[name], value);
    }
    const invalid = inspect({ error: 'Enter a valid email address.' });
    assert.match(invalid.className, /border-negative dark:border-red-300/);
    assert.doesNotMatch(invalid.className, /focus:border-mint/);
    assert.match(invalid.className, /focus-visible:ring-mint-600.*dark:focus-visible:ring-mint-300/);
    assert.equal(invalid.accessibilityHint, 'Enter a valid email address.');
    assert.equal(invalid['aria-invalid'], os === 'web' ? true : undefined);
    assert.equal(invalid['aria-describedby'], os === 'web' ? 'email-feedback' : undefined);
  }
});

test('the password visibility button keeps its input outline while the form is disabled', () => {
  const { AuthPasswordField } = load('components/auth/AuthPasswordField.tsx', {
    react: { useState: (initial) => [initial, () => {}], useEffect: () => {} },
    'react-native': { Pressable: 'pressable', View: 'view', Text: 'text' },
    '../ui': { Field: 'field', DecorativeIcon: 'icon' }, '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    './AuthFrame': { authKeyboardSubmit: {} }, './useClearOnLeave': { useClearOnLeave: () => {} },
  });
  for (const editable of [true, false]) {
    const field = AuthPasswordField({ label: 'Password', editable });
    const control = field.props.accessory.props;
    assert.equal(control.accessibilityLabel, 'Show password');
    assert.equal(control.disabled, !editable);
    assert.match(control.className, /border-field-outline/);
    assert.match(control.className, /focus-visible:ring-mint-600.*dark:focus-visible:ring-mint-300/);
    assert.match(control.className, editable ? /bg-white hover:bg-ink-100 dark:bg-ink-900/ : /bg-ink-100 dark:bg-ink-800/);
  }
});

test('the calendar cell announced as today and the shortcut both request a verified date', () => {
  const today = '2026-12-25';
  const { DateInput } = load('components/DateInput.tsx', {
    react: { useId: () => 'calendar', useRef: (current) => ({ current }), useState: () => [today, () => {}], useEffect() {} },
    'react-native': { Platform: { OS: 'web' }, Text: 'text', Pressable: 'button', View: 'view' },
    '@expo/vector-icons/Ionicons': { default: 'icon' },
    '@mintea/core': { formatFullDate: (date) => date, formatMonthLabel: (date) => date },
    '../lib/theme': { useTheme: () => ({ colors: {} }) }, './billCalendarView': {},
    './dateChooser': load('components/dateChooser.ts', { '@mintea/core': { isValidIsoDate: () => true } }),
    './ui': { Field: 'field' },
  });
  const changes = [];
  const props = { label: 'Score date', value: '', today, max: today, onChange: date => changes.push(['date', date]) };
  const input = DateInput({ ...props, onChooseToday: date => changes.push(['today', date]) });
  const current = find(input, control => control['aria-current'] === 'date');
  assert.equal(current.accessibilityLabel, today + ', today');
  current.onPress();
  find(input, control => control.accessibilityLabel === 'Use today for score date').onPress();
  find(input, control => control.accessibilityLabel === '2026-12-24').onPress();
  find(input, control => control.label === 'Score date').onChangeText(today);
  find(DateInput(props), control => control['aria-current'] === 'date').onPress();
  assert.deepEqual(changes, [
    ['today', today], ['today', today], ['date', '2026-12-24'], ['date', today], ['date', today],
  ]);
});

test('compact date fields reserve width for the full entered date and keep the calendar target', () => {
  const Platform = { OS: 'web' };
  const { Field } = load('components/ui.tsx', {
    react: { useId: () => 'date-feedback' },
    'react-native': { Animated: { View: 'animated' }, Platform, TextInput: 'input', Text: 'text', View: 'view' },
    'react-native-safe-area-context': {}, '@expo/vector-icons/Ionicons': {}, '@mintea/core': {},
    nativewind: { cssInterop: (component) => component }, '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useMotionAllowed': {}, '../lib/formKeyboard': { formSubmitProps: () => ({}) }, '../lib/segmentStyles': {},
  });
  const { DateInput } = load('components/DateInput.tsx', {
    react: { useId: () => 'date', useRef: (current) => ({ current }), useState: (initial) => [initial, () => {}], useEffect() {} },
    'react-native': { Platform, Text: 'text', Pressable: 'button', View: 'view' },
    '@expo/vector-icons/Ionicons': { default: 'icon' }, '@mintea/core': {},
    '../lib/theme': { useTheme: () => ({ colors: {} }) }, './billCalendarView': {},
    './dateChooser': { validChooserDate: (value) => Boolean(value), initialChooserDate: (value) => value },
    './ui': { Field },
  });
  for (const compact of [false, true]) {
    const date = DateInput({ label: 'Transaction date', value: '2026-12-25', onChange() {}, compact }).props.children[0];
    assert.equal(date.props.compact, compact);
    const field = Field(date.props);
    const input = find(field, ({ accessibilityLabel }) => accessibilityLabel === 'Transaction date, year month day');
    const calendar = find(field, ({ accessibilityLabel }) => accessibilityLabel === 'Open calendar for transaction date');
    assert.equal(input.value, '2026-12-25');
    assert.match(input.className, compact ? /w-full min-w-0 px-\[10px\]/ : /min-h-12 px-4/);
    assert.match(calendar.className, compact ? /h-\[44px\] w-\[44px\] android:h-\[48px\] android:w-\[48px\]/ : /h-12 w-12/);
  }
});
