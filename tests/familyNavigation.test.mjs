import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../apps/mintea/app/family/index.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { FamilyScreen };', {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function familyScreen({ solo = false, fontScale = 1, shared = [] } = {}) {
  const state = [];
  const focused = [];
  const rechecks = [];
  const pushed = [];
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
  const node = (type, props) => ({ type, props });
  const component = new Proxy({}, { get: (_, name) => name });
  const modules = {
    react: { Activity: 'Activity', useEffect() {}, useState, useRef: (current) => useState({ current })[0] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, ScrollView: 'ScrollView', Text: 'Text', View: 'View', useWindowDimensions: () => ({ width: 390, fontScale }) },
    'expo-router': { useRouter: () => ({ push: (...args) => pushed.push(args) }) },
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
  new Function('require', 'exports', outputText)((id) => modules[id] ?? component, exports);
  return {
    access, focused, rechecks, pushed,
    render() {
      position = 0;
      const tree = exports.FamilyScreen({ readerId: reader.user_id });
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
