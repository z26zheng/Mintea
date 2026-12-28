import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';

function setup(familyScope = { familySharingOpen: true }) {
  const file = new URL('../apps/mintea/components/family/NewAccountAudience.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const query = { data: [], isSuccess: true, isFetchedAfterMount: true };
  const element = (type, props) => ({ type, props });
  let confirmed = null;
  let queryOptions;
  const modules = {
    react: {
      useState: () => [confirmed, (next) => { confirmed = typeof next === 'function' ? next(confirmed) : next; }],
      useEffect: (fn) => fn(),
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': { Text: 'Text', Pressable: 'Pressable', View: 'View' },
    '@tanstack/react-query': { useQuery: (options) => { queryOptions = options; return query; } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' }, '@mintea/core': {
      fetchFamilyReportRecipients: () => assert.fail('Unexpected audience query'),
    }, '../ui': { ErrorNotice: 'ErrorNotice' },
    '../../lib/familyLaunchScope': familyScope,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((key) => modules[key], exports);
  function read(visibility = 'family', id = 'reader') {
    return exports.useNewAccountAudience({}, { id, household_id: 'home' }, visibility);
  }
  return { query, read, get options() { return queryOptions; },
    render: (busy) => exports.NewAccountAudience({ audience: read(), busy, records: 'this address' }) };
}

test('the released account audience ignores an old Family draft and skips the recipient lookup', async () => {
  const held = setup(familyLaunchScope);
  held.query.data = [{ display_name: 'Fictional reader', membership_token: 'fixture' }];
  assert.equal(held.read().names, undefined);
  assert.equal(held.options.enabled, false);
  assert.deepEqual(await held.options.queryFn({}), []);
  assert.equal(held.render(false), null);
});

test('new account sharing binds confirmation to the reader and membership instances across a refresh', () => {
  const { query, read, render } = setup();
  query.data = [{ display_name: 'Riley', membership_token: 'b' }, { email: 'sam@example.test', membership_token: 'a' }];
  assert.deepEqual(read().names, ['Riley', 'sam@example.test']);
  const box = render(false).props.children[1];
  assert.equal(box.props.accessibilityRole, 'checkbox');
  assert.equal(box.props.accessibilityState.checked, false);
  assert.equal(read().expectedReaders, undefined);
  box.props.onPress();
  assert.equal(render(true).props.children[1].props.disabled, true);
  assert.deepEqual(read().expectedReaders, ['a', 'b']);
  query.isFetching = true;
  assert.equal(read().expectedReaders, undefined);
  query.isFetching = false;
  query.data.reverse();
  assert.deepEqual(read().expectedReaders, ['a', 'b']);
  query.data[0].membership_token = 'c';
  assert.equal(read().expectedReaders, undefined);
  read().toggle();
  assert.deepEqual(read().expectedReaders, ['b', 'c']);
  assert.equal(read('family', 'new-reader').expectedReaders, undefined);
  assert.equal(read().checked, false);
});

test('solo households review future sharing, and stale or offline reads never count as approval', () => {
  const { query, read } = setup();
  assert.equal(read().expectedReaders, undefined);
  read().toggle();
  assert.deepEqual(read().expectedReaders, []);
  read('private');
  assert.equal(read().checked, false);
  for (const key of ['isPaused', 'isFetchedAfterMount', 'isSuccess']) {
    read().toggle();
    assert.deepEqual(read().expectedReaders, []);
    query[key] = key === 'isPaused';
    assert.equal(read().expectedReaders, undefined);
    query[key] = key !== 'isPaused';
    assert.equal(read().checked, false);
  }
});
