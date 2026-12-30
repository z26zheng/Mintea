import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const fileName = 'FamilyBillSchedules.tsx';
const source = readFileSync(new URL(`../apps/mintea/components/${fileName}`, import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function* elements(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child);
  } else if (node?.props) {
    yield node;
    yield* elements(node.props.children);
  }
}

const bill = { id: 'bill', name: 'Internet', amount_cents: 4321, currency: 'CAD', cadence: 'monthly', next_due_on: '2026-12-31' };

function familyBillView() {
  const slots = [];
  let index = 0;
  let tree;
  let online = true;
  let submitted;
  const shares = { isSuccess: true, data: [{ ...bill, id: 'share', mine: false, status: 'shared' }] };
  const recipients = [
    { user_id: 'alex', membership_token: 'alex-token', display_name: 'Alex', email: 'alex@example.test' },
    { user_id: 'jordan', membership_token: 'jordan-token', display_name: 'Jordan', email: 'jordan@example.test' },
  ];
  function useState(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
  }
  const focus = { last: null, request(id) { this.last = id; }, target() { return () => {}; }, cancel() { this.last = null; } };
  const review = { ...bill, revision: 'reviewed-revision', recipients };
  const imports = {
    '../lib/useInlineFocus': { useInlineFocus: () => focus },
    react: {
      useState,
      useRef: (current) => useState({ current })[0],
      useEffect() {},
      useSyncExternalStore: (_, read) => read(),
    },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online },
      useQueryClient: () => ({}),
      useQuery: ({ queryKey: [key] }) => key === 'family-bill-shares' ? shares : {
        isSuccess: true,
        data: key === 'family-bill-share-options' ? [bill] : key === 'family-bill-share-preview'
          ? review : { id: 'reader', household_id: 'household' },
      },
      useMutation: () => ({ reset() {}, mutate: (input) => { submitted = input; } }),
    },
    '@mintea/core': { profileQuery: () => ({ queryKey: ['profile'] }), formatMoney: () => '$43.21', formatFullDate: (date) => date },
    '../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => imports[name] ??
    (name.startsWith('.') ? new Proxy({}, { get: (_, key) => key }) : require(name)), exports);
  return {
    shares, review, focus,
    render(compact = false) {
      const props = { focused: true, disabled: false, compact };
      const section = exports.FamilyBillSchedules(props);
      index = 0;
      tree = section.type(section.props);
    },
    find(check) { return [...elements(tree)].find(check); },
    button(label) { return this.find(({ type, props }) => type === 'Button' && props.label === label); },
    disconnect() { online = false; },
    submitted: () => submitted,
  };
}

test('the Family bills trigger keeps its dialog and return target when the header changes size', () => {
  const screen = familyBillView();
  screen.render(true);
  const compact = screen.button('Family bills').props;
  assert.equal(compact.compact, true);
  assert.equal(compact.className, 'flex-1');
  compact.onPress();
  screen.render(false);
  const wide = screen.button('Family bills').props;
  assert.equal(wide.compact, false);
  assert.equal(wide.className, undefined);
  assert.equal(wide.ref, compact.ref);
  assert.equal(screen.find(({ type }) => type === 'DialogFocusReturn').props.fallback, compact.ref);
  const dialog = screen.find(({ type }) => type === 'LedgerActionDialog');
  assert.equal(dialog.props.visible, true);
  dialog.props.onClose();
  screen.render(false);
  assert.equal(screen.find(({ type }) => type === 'LedgerActionDialog'), undefined);
});

test('a recipient sees a read-only card only during a verified, connected read', () => {
  const screen = familyBillView();
  screen.render();
  screen.button('Family bills').props.onPress();
  screen.render();
  const card = screen.find(({ type }) => type?.name === 'ShareCard');
  assert.equal(card.props.share.name, 'Internet');
  assert.equal(card.props.onReview, undefined);
  screen.shares.isFetching = true;
  screen.render();
  assert.equal(screen.find(({ type }) => type?.name === 'ShareCard'), undefined);
  screen.shares.isFetching = false;
  screen.shares.isSuccess = false;
  screen.shares.isError = true;
  screen.render();
  assert.equal(screen.find(({ type }) => type?.name === 'ShareCard'), undefined);
  screen.shares.isError = false;
  screen.shares.isSuccess = true;
  screen.disconnect();
  screen.render();
  assert.equal(screen.find(({ type }) => type?.name === 'ShareCard'), undefined);
});

test('publication uses the reviewed revision and only explicitly selected membership tokens', () => {
  const screen = familyBillView();
  screen.render();
  screen.button('Family bills').props.onPress();
  screen.render();
  screen.button('Share a bill schedule').props.onPress();
  screen.render();
  screen.find(({ props }) => props.accessibilityLabel?.startsWith('Review sharing for Internet,')).props.onPress();
  screen.render();
  assert.equal(screen.button('Review share').props.disabled, true);
  screen.find(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'checkbox').props.onPress();
  screen.render();
  screen.button('Review share').props.onPress();
  screen.render();
  screen.button('Share schedule').props.onPress();
  const submitted = screen.submitted();
  assert.equal(submitted.review.revision, 'reviewed-revision');
  assert.deepEqual(submitted.recipients.map(({ user_id, membership_token }) => [user_id, membership_token]), [['alex', 'alex-token']]);
});

function chooseSchedule(screen) {
  screen.render();
  screen.button('Family bills').props.onPress();
  screen.render();
  screen.button('Share a bill schedule').props.onPress();
  screen.render();
  screen.find(({ props }) => props.accessibilityLabel?.startsWith('Review sharing for Internet,')).props.onPress();
  screen.render();
}

test('checked state is exposed to web and native, survives Back and is reset on a new revision', () => {
  const screen = familyBillView();
  chooseSchedule(screen);
  const alex = () => screen.find(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'checkbox');
  alex().props.onPress();
  screen.render();
  assert.equal(alex().props['aria-checked'], true);
  assert.equal(alex().props.accessibilityState.checked, true);
  screen.button('Review share').props.onPress();
  screen.render();
  assert.equal(screen.focus.last, 'confirm');
  screen.button('Change recipients').props.onPress();
  screen.render();
  assert.equal(screen.focus.last, 'audience');
  assert.equal(alex().props['aria-checked'], true);
  assert.equal(screen.button('Review share').props.disabled, false);
  screen.review.revision = 'someone-rejoined';
  screen.review.recipients[0].membership_token = 'new-seat';
  screen.render();
  assert.equal(alex().props['aria-checked'], false);
  assert.equal(screen.button('Review share').props.disabled, true);
});

test('changing an existing audience shows who loses access and only submits the new recipients', () => {
  const screen = familyBillView();
  screen.review.recipients[0].already_shared = true;
  chooseSchedule(screen);
  const pick = (id) => screen.find(({ type, props, key }) => type === 'Pressable' && props.accessibilityRole === 'checkbox' && key === id);
  assert.equal(pick('alex').props['aria-checked'], true);
  assert.equal(screen.button('Review share').props.disabled, true);
  pick('alex').props.onPress();
  screen.render();
  pick('jordan').props.onPress();
  screen.render();
  screen.button('Review share').props.onPress();
  screen.render();
  assert.ok(screen.find(({ props }) => props.children === 'Will lose access'));
  screen.button('Share schedule').props.onPress();
  assert.deepEqual(screen.submitted().recipients.map((r) => r.user_id), ['jordan']);
});
