import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../apps/mintea/app/family/index.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { FamilyScreen };', {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function familyScreen({ solo = false, fontScale = 1, shared = [], platform = 'web', task } = {}) {
  const state = [];
  const focused = [];
  const rechecks = [];
  const pushed = [];
  const params = [];
  const effects = [];
  const frames = new Map();
  const blurListeners = new Set();
  const nativeEvents = [];
  let nextFrame = 0;
  let routeFocused = true;
  const reader = { user_id: 'reader', role: solo ? 'owner' : 'member' };
  const members = solo ? [reader] : [reader, { user_id: 'owner', role: 'owner' }];
  const access = {
    data: { workspace: { household: { id: 'household', name: 'Home', timezone: 'UTC' }, members }, reader, shared, owned: [] },
    verified: true,
    async refetch(options) { rechecks.push(options); },
  };
  let position = 0;
  function useState(initial) {
    const index = position++;
    if (!(index in state)) state[index] = initial;
    return [state[index], (next) => { state[index] = next; }];
  }
  function changed(previous, deps) {
    return !previous || !deps || deps.some((dep, index) => !Object.is(dep, previous[index]));
  }
  function useEffect(effect, deps) {
    const slot = position++;
    if (changed(state[slot]?.deps, deps)) effects.push(() => {
      state[slot]?.cleanup?.();
      state[slot] = { deps, cleanup: effect() };
    });
  }
  function useCallback(callback, deps) {
    const slot = position++;
    if (changed(state[slot]?.deps, deps)) state[slot] = { deps, callback };
    return state[slot].callback;
  }
  const navigation = {
    isFocused: () => routeFocused,
    addListener(event, listener) {
      assert.equal(event, 'blur');
      blurListeners.add(listener);
      return () => blurListeners.delete(listener);
    },
  };
  const router = { push: (...args) => pushed.push(args), setParams: (next) => { params.push(next); task = next.task; } };
  const node = (type, props) => ({ type, props });
  const component = new Proxy({}, { get: (_, name) => name });
  const modules = {
    react: { Activity: 'Activity', useEffect, useEffectEvent: (callback) => callback, useCallback, useState, useRef: (current) => useState({ current })[0] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: platform }, ScrollView: 'ScrollView', Text: 'Text', View: 'View',
      useWindowDimensions: () => ({ width: 390, fontScale }),
      AccessibilityInfo: { sendAccessibilityEvent: (target, event) => nativeEvents.push([event, target]) },
    },
    'expo-router': { useIsFocused: () => routeFocused, useLocalSearchParams: () => ({ task }),
      useNavigation: () => navigation, useRouter: () => router },
    '@tanstack/react-query': { useMutation: () => ({ mutateAsync: () => assert.fail('navigation must never leave the Family') }), useQueryClient: () => ({}) },
    '@mintea/core': {},
    '../../lib/auth': { useClient: () => ({}) },
    '../../lib/routeModal': { useRouteModal: () => (...args) => pushed.push(args) },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useFamilyMoney': { useFamilyAccess: () => access },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => undefined },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ request: (target) => focused.push(target), cancel() {}, target() {} }) },
    '../../components/WorkspacePage': { useWorkspaceSidebar: () => false },
  };
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    (id) => modules[id] ?? component, exports,
    (callback) => { frames.set(++nextFrame, callback); return nextFrame; },
    (frame) => frames.delete(frame),
  );
  return {
    access, focused, rechecks, pushed, nativeEvents, params,
    openTask(next) { task = next; },
    blur() {
      routeFocused = false;
      for (const listener of blurListeners) listener();
    },
    refocus() { routeFocused = true; },
    runFrame() {
      for (const [id, callback] of [...frames]) {
        if (frames.delete(id)) callback();
      }
    },
    render() {
      position = 0;
      const tree = exports.FamilyScreen({ readerId: reader.user_id });
      for (const effect of effects.splice(0)) effect();
      function find(type, label, includeHidden = false) {
        function* visit(item) {
          if (Array.isArray(item)) {
            for (const child of item) yield* visit(child);
          } else if (item?.props && (includeHidden || item.type !== 'Activity' || item.props.mode === 'visible')) {
            yield item;
            yield* visit(item.props.children);
          }
        }
        return [...visit(tree)].find((item) => item.type === type && (label === undefined || item.props.label === label))?.props;
      }
      return find;
    },
  };
}

function openNativeReview(screen) {
  screen.render()('SegmentedControl').onChange('sharing');
  const find = screen.render();
  const scroll = find('ScrollView');
  const content = {};
  scroll.innerViewRef.current = content;
  scroll.ref.current = { scrollTo: (options) => screen.nativeEvents.push(['scroll', options]) };
  find('FamilyVisibility').onReviewSeparation();
  return content;
}

test('a solo owner can go straight to account sharing or invitations, including after marking an account Family', () => {
  const screen = familyScreen({ solo: true, shared: [{ id: 'shared' }] });
  let find = screen.render();
  let tasks = find('SegmentedControl');
  assert.equal(tasks.value, 'money');
  assert.deepEqual(tasks.options.map(({ label }) => label), ['Shared money', 'Account sharing', 'People', 'Invitations']);
  assert.equal(tasks.columns, 2);
  assert.ok(find('FamilyMoney'));
  find('Button', 'Choose account access').onPress();
  find = screen.render();
  assert.ok(find('FamilyVisibility'));
  assert.equal(find('FamilyVisibility').onReviewSeparation, undefined);
  assert.equal(find('FamilyPeople'), undefined);
  find('SegmentedControl').onChange('money');
  screen.render()('Button', 'Invite someone').onPress();
  find = screen.render();
  assert.equal(find('FamilyPeople').section, 'invitations');
  assert.equal(find('FamilyPeople').afterMembers, null);
  assert.deepEqual(screen.focused, ['sharing', 'invitations']);
  assert.equal(screen.rechecks.length, 3);
});

test('the account sharing task opens the visibility panel and can be used again', () => {
  for (const platform of ['web', 'android', 'ios']) {
    const screen = familyScreen({ platform, task: 'account-sharing' });
    let find = screen.render();
    assert.ok(find('FamilyVisibility'));
    assert.equal(find('FamilyMoney'), undefined);
    assert.equal(find('SegmentedControl').value, 'sharing');
    assert.deepEqual(screen.params, [{ task: undefined }]);

    find('SegmentedControl').onChange('people');
    assert.equal(screen.render()('SegmentedControl').value, 'people');
    screen.openTask('account-sharing');
    screen.render();
    find = screen.render();
    assert.equal(find('SegmentedControl').value, 'sharing');
    assert.equal(find('FamilyVisibility').reviewVisible, true);
    assert.deepEqual(screen.focused, ['sharing', 'sharing']);
    assert.deepEqual(screen.params, [{ task: undefined }, { task: undefined }]);
    assert.deepEqual(screen.pushed, []);
  }

  const malformed = familyScreen({ task: ['account-sharing'] });
  assert.equal(malformed.render()('SegmentedControl').value, 'money');
  assert.deepEqual(malformed.params, []);
});

test('a member can open Separation review from Account sharing without starting an exit', () => {
  const screen = familyScreen({ fontScale: 2 });
  let find = screen.render();
  assert.equal(find('SegmentedControl').columns, 1);
  find('SegmentedControl').onChange('people');
  assert.equal(screen.render()('FamilyPeople').afterMembers.props.expanded, false);
  screen.render()('SegmentedControl').onChange('sharing');
  screen.render()('FamilyVisibility').onReviewSeparation();
  find = screen.render();
  const review = find('FamilyPeople').afterMembers.props;
  assert.equal(find('SegmentedControl').value, 'people');
  assert.equal(review.expanded, true);
  assert.equal(review.householdId, 'household');
  assert.deepEqual(screen.focused, ['separation']);
  review.onSharing();
  assert.equal(screen.render()('SegmentedControl').value, 'sharing');
  assert.deepEqual(screen.focused, ['separation', 'sharing']);
  assert.deepEqual(screen.rechecks, Array.from({ length: 4 }, () => ({ cancelRefetch: false })));
});

test('the native shortcut waits for verified access and review layout before scrolling and focusing once', () => {
  const screen = familyScreen({ platform: 'ios', fontScale: 2 });
  const content = openNativeReview(screen);
  screen.access.isFetching = true;
  let review = screen.render()('FamilyPeople').afterMembers.props;
  assert.equal(review.expanded, true);
  assert.equal(review.onTriggerLayout, undefined);
  screen.runFrame();
  assert.deepEqual(screen.nativeEvents, []);

  screen.access.isFetching = false;
  review = screen.render()('FamilyPeople').afterMembers.props;
  let height = 0;
  const trigger = {
    measureLayout(relativeTo, success) {
      assert.equal(relativeTo, content);
      success(0, 840, 320, height);
    },
  };
  review.triggerRef.current = trigger;
  screen.runFrame();
  assert.deepEqual(screen.nativeEvents, []);

  height = 112;
  review.onTriggerLayout();
  review.onTriggerLayout();
  screen.runFrame();
  assert.deepEqual(screen.nativeEvents, [
    ['scroll', { y: 832, animated: false }], ['focus', trigger],
  ]);
  assert.deepEqual(screen.focused, []);

  const expected = [...screen.nativeEvents];
  screen.render()('SegmentedControl').onChange('sharing');
  review.triggerRef.current = null;
  screen.render()('FamilyVisibility').onReviewSeparation();
  screen.render()('FamilyPeople').afterMembers.props.triggerRef.current = trigger;
  screen.runFrame();
  assert.deepEqual(screen.nativeEvents, [
    ...expected, ['scroll', { y: 0, animated: false }], ...expected,
  ]);
});

for (const [action, interrupt] of Object.entries({
  collapse: (_screen, _find, review) => review.onExpandedChange(false),
  dismissal: (_screen, find) => find('ModalHeader').onClose(),
  blur: (screen) => { screen.blur(); screen.refocus(); },
  'panel change': (_screen, find) => find('SegmentedControl').onChange('invitations'),
})) {
  test(`pending native review positioning is discarded after ${action}`, () => {
    const screen = familyScreen({ platform: 'android' });
    const content = openNativeReview(screen);
    const find = screen.render();
    const review = find('FamilyPeople').afterMembers.props;
    let finishMeasurement;
    review.triggerRef.current = {
      measureLayout(relativeTo, success) {
        assert.equal(relativeTo, content);
        finishMeasurement = success;
      },
    };
    screen.runFrame();
    assert.ok(finishMeasurement);
    interrupt(screen, find, review);
    finishMeasurement(0, 840, 320, 112);
    assert.deepEqual(screen.nativeEvents, []);
  });
}

test('an invitation editor stays mounted but hidden while Family access is rechecked', () => {
  const screen = familyScreen({ solo: true });
  screen.render()('SegmentedControl').onChange('invitations');
  screen.render();
  screen.access.verified = false;
  const find = screen.render();
  assert.equal(find('FamilyPeople'), undefined);
  assert.equal(find('FamilyPeople', undefined, true).section, 'invitations');
  assert.equal(find('FamilyPeople', undefined, true).checking, true);
  screen.access.verified = true;
  assert.equal(screen.render()('FamilyPeople').section, 'invitations');
});

test('Join a family opens the existing invitation review without including an invitation or changing membership', () => {
  const screen = familyScreen({ solo: true });
  const find = screen.render();
  const heading = find('Text');
  const opener = {};
  const fallback = {};
  heading.ref.current = fallback;
  assert.equal(heading.tabIndex, -1);
  find('Button', 'Join a family').onPress({ currentTarget: opener });
  assert.equal(screen.pushed.length, 1);
  const [[route, target, resolveFallback]] = screen.pushed;
  assert.equal(route, '/family/accept');
  assert.equal(target, opener);
  assert.equal(resolveFallback(), fallback);
});
