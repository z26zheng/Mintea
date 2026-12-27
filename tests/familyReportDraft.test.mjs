import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as reports from '../packages/core/src/domain/reports.ts';

const require = createRequire(import.meta.url);
const account = '22222222-2222-4222-8222-222222222222';
const recipient = { user_id: 'partner', membership_token: 'first', display_name: 'Sam' };

function component(name, mocks) {
  const file = new URL('../apps/mintea/components/reports/' + name + '.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((id) => mocks[id] ?? require(id), exports);
  return exports;
}

function controls(node, result = []) {
  if (Array.isArray(node)) node.forEach((child) => controls(child, result));
  else if (node?.props) {
    result.push(node);
    controls(node.props.children, result);
  }
  return result;
}

function sharing() {
  // The session survives a suspended scene, but the system window remounts.
  const session = [];
  const window = [];
  let slots;
  let i;
  const writes = [];
  const members = { data: [recipient] };
  const mocks = {
    react: {
      useState(initial) {
        const state = slots;
        const index = i++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => {
          state[index] = typeof next === 'function' ? next(state[index]) : next;
        }];
      },
      useRef(current) { return slots[i++] ??= { current }; },
      useEffect() {}, useImperativeHandle() {},
    },
    'react-native': { Text: 'text', View: 'view', Pressable: 'press' },
    '@expo/vector-icons/Ionicons': {},
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useQuery: ({ queryKey }) => queryKey[1] === 'family-recipients' ? members : { data: [], isSuccess: true },
      useMutation: (options) => ({ isPending: false, reset() {}, mutate(input) { writes.push({ options, input }); } }),
    },
    '@mintea/core': reports,
    '../../lib/theme': {}, '../ui': { SegmentedControl: 'segment', Field: 'field', Button: 'button' },
    './ReportControls': { ReportDialog: 'dialog', reportPeriodLabel: () => 'This month' },
    './reportFocus': {}, './ReportList': { ReportList: 'list' },
  };
  const family = component('FamilyReports', mocks);
  const { SavedReports } = component('SavedReports', { ...mocks, './FamilyReports': family });
  const props = {
    client: {}, scope: { userId: 'reader', householdId: 'home' },
    view: { period: { preset: 'thisMonth' }, currency: 'USD', grouping: 'category', filters: reports.EMPTY_REPORT_FILTERS },
    familyAccounts: [{ id: account, label: 'Shared account · Ending in 1234' }], categories: [], tags: [],
  };
  function render() {
    slots = session;
    i = 0;
    const items = controls(SavedReports(props));
    const panel = items.find(({ type }) => type === family.FamilyReports);
    if (panel) {
      slots = window;
      i = 0;
      controls(family.FamilyReports(panel.props), items);
    }
    return (key) => items.find(({ type, props }) => type === key || props.label === key)?.props;
  }
  render()('segment').onChange('family');
  render()('Share current view').onPress();
  render()('Accounts').toggle(account);
  render()('Recipients').toggle(recipient.user_id);
  render()('View name').onChangeText('Groceries');
  render()('Review sharing').onPress();
  assert.ok(render()('Publish Family view'));
  return { render, writes, members, suspend: () => { window.length = 0; } };
}

test('recovery keeps Family choices but requires a new review and accepts a single publication', async () => {
  const { render, writes, members, suspend } = sharing();
  suspend();
  members.isFetching = true;
  assert.equal(render()('Publish Family view'), undefined);
  assert.equal(render()('Review sharing').disabled, true);
  assert.equal(render()('Remove unavailable selections'), undefined);
  members.isFetching = false;
  const restored = render();
  assert.equal(restored('View name').value, 'Groceries');
  assert.equal(restored('Accounts').isChecked(account), true);
  assert.equal(restored('Recipients').isChecked(recipient.user_id), true);
  restored('Review sharing').onPress();
  assert.equal(writes.length, 0);
  const publish = render()('Publish Family view').onPress;
  publish();
  publish();
  assert.equal(writes.length, 1);
  const { options, input } = writes[0];
  assert.deepEqual(input.audience, [{ user_id: 'partner', membership_token: 'first' }]);
  assert.deepEqual(input.reviewed.filters.accountIds, [account]);
  assert.doesNotMatch(JSON.stringify(input), /Shared account|Ending in|1234/);
  suspend();
  await options.onSuccess(null, input);
  options.onSettled();
  assert.ok(render()('Share current view'));
});

test('a replacement membership cannot inherit a selection from the previous one', () => {
  const { render, writes, members, suspend } = sharing();
  suspend();
  members.data = [{ ...recipient, membership_token: 'replacement' }];
  assert.equal(render()('Recipients').isChecked(recipient.user_id), false);
  assert.equal(render()('Recipients').selected, 0);
  render()('Review sharing').onPress();
  assert.equal(render()('Publish Family view'), undefined);
  render()('Remove unavailable selections').onPress();
  assert.equal(render()('Recipients').selected, 0);
  assert.deepEqual(writes, []);
});
