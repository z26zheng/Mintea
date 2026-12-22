import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { authKeyboardSubmission } from '../apps/mintea/lib/authFlow.ts';

const app = new URL('../apps/mintea/', import.meta.url);
const require = createRequire(import.meta.url);
const read = (file) => readFileSync(new URL(file, app), 'utf8');

function load(file, mocks) {
  const { outputText } = ts.transpileModule(read(file), { fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => mocks[name] ?? require(name), exports);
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
  for (const [file, count] of [
    ['app/transaction/[id].tsx', 2], ['app/transaction/new.tsx', 2],
    ['app/account/[id].tsx', 2], ['app/account/history.tsx', 3], ['app/account/new-property.tsx', 3],
    ['app/account/duplicates.tsx', 1], ['app/account/reconcile.tsx', 2], ['app/account/statement.tsx', 2],
  ]) {
    assert.deepEqual(headingLevels(file), Array(count).fill('{2}'), file);
  }
});

test('a picker backdrop stays pointer-dismissable without taking keyboard or initial trap focus', () => {
  const Platform = { OS: 'web' };
  const { PickerBackdrop } = load('components/PickerModal.tsx', {
    'react-native': { Platform, View: 'view', Pressable: 'pressable' },
    'react-native-safe-area-context': {},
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

test('transaction confirmation exposes its title as the dialog name and a level 2 heading', () => {
  const { LedgerActionDialog } = load('components/LedgerActionDialog.tsx', {
    'react-native': { Platform: { OS: 'web' }, View: 'view', Pressable: 'pressable', ScrollView: 'scroll', Text: 'text' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal' },
  });
  const dialog = LedgerActionDialog({ title: 'Remove this transaction?', onClose() {} });
  assert.equal(dialog.props['aria-label'], 'Remove this transaction?');
  assert.equal(find(dialog, ({ accessibilityRole }) => accessibilityRole === 'header')['aria-level'], 2);
});

test('web report dialogs name the focus trap, fit short content and scroll longer reviews', () => {
  const { ReportDialog } = load('components/reports/ReportControls.tsx', {
    react: { useRef: () => ({ current: null }) },
    'react-native': { Platform: { OS: 'web' }, Modal: 'modal', ScrollView: 'scroll', Text: 'text', View: 'view' },
    '../SceneModal': { SceneModal: 'modal' },
    'react-native-safe-area-context': {}, '@mintea/core': {}, '@expo/vector-icons/Ionicons': {},
    '../../lib/formKeyboard': {}, '../../lib/theme': {}, '../../lib/breakpoints': {},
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

test('clearing merchant search returns focus to the input and dismissal restores the picker opener', () => {
  let query = 'grocer';
  let focused = 0;
  let restored = 0;
  const { MerchantPicker } = load('components/SmartTransactions.tsx', {
    react: { useEffect() {}, useMemo: (derive) => derive(), useState: () => [query, (value) => { query = value; }],
      useRef: () => ({ current: { focus() { focused++; } } }) },
    'react-native': { Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1024, height: 768 }),
      View: 'view', Pressable: 'pressable', FlatList: 'flatlist', Text: 'text', TextInput: 'input' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'icon' },
    './Switch': {},
    './ui': { Divider: 'divider' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': { PickerBackdrop: 'backdrop', PickerModal: 'modal',
      usePickerReturnFocus: () => () => { restored++; } },
  });
  const dialog = MerchantPicker({ visible: true, merchants: [], selectedId: null, onSelect() {}, onClose() {} });
  assert.equal(dialog.props['aria-label'], 'Choose merchant');
  find(dialog, ({ accessibilityLabel }) => accessibilityLabel === 'Clear merchant search').onPress();
  assert.equal(query, '');
  assert.equal(focused, 1);
  dialog.props.onDismiss();
  assert.equal(restored, 1);
});

test('authentication submissions preserve editable web focus and can dismiss the native keyboard', () => {
  const Platform = { OS: 'web' };
  let dismissals = 0;
  const { dismissNativeAuthKeyboard } = load('components/auth/AuthFrame.tsx', {
    'react-native': { Platform, Keyboard: { dismiss() { dismissals++; } } },
    'expo-router': {}, '@expo/vector-icons/Ionicons': {}, 'react-native-safe-area-context': {}, 'react-native-svg': {},
    '../BrandMark': {}, '../ui': {}, '../../lib/theme': {}, '../../lib/formKeyboard': {},
    '../../lib/authFlow': { authKeyboardSubmission },
  });
  dismissNativeAuthKeyboard();
  assert.equal(dismissals, 0);
  Platform.OS = 'android';
  dismissNativeAuthKeyboard();
  assert.equal(dismissals, 1);
  assert.match(read('app/(auth)/sign-in.tsx'), /if \(!start\('password'\)\) return;\s+dismissNativeAuthKeyboard\(\);/);
});
