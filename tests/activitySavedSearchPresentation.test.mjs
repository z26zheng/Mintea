import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../apps/mintea/components/ActivitySavedSearches.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function savedSearchPicker() {
  const original = { id: 'saved', name: 'First name', revision: 'reviewed', settings: {} };
  const current = { ...original, name: 'Renamed elsewhere', revision: 'current' };
  const slots = [];
  let cursor = 0;
  const request = {};
  let catalog = [original];
  const node = (type, props) => ({ type, props });
  const react = {
    useEffect() {},
    useState(initial) {
      const id = cursor++;
      if (!(id in slots)) slots[id] = initial;
      return [slots[id], (next) => { slots[id] = next; }];
    },
    useRef(initial) { return react.useState({ current: initial })[0]; },
  };
  const modules = {
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': {
      useQuery: () => ({ isSuccess: true, data: catalog }),
      useQueryClient: () => ({ invalidateQueries: async () => { catalog = [current]; } }),
      useMutation: (options) => ({ mutate: (action) => { Object.assign(request, { options, action }); } }),
    },
    '@mintea/core': { ACTIVITY_SAVED_SEARCH_LIMIT: 20 },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Field: 'Field', IconButton: 'IconButton' },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './PickerModal': { usePickerReturnFocus() {} },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports);
  function flatten(element) {
    if (Array.isArray(element)) return element.flatMap(flatten);
    return element?.props ? [element.props, ...flatten(element.props.children)] : [];
  }
  return {
    current,
    request,
    render() {
      cursor = 0;
      const tree = exports.ActivitySavedSearches({ visible: true, offline: false, draft: {}, summarize: () => 'Coffee' });
      return {
        title: tree.props.title,
        control: (label) => flatten(tree).find((props) => props.label === label || props.accessibilityLabel === label),
        error: (label) => flatten(tree).find((props) => props.message === label),
      };
    },
  };
}

test('a concurrent saved-search rename returns to the refreshed list for a fresh review', async () => {
  const picker = savedSearchPicker();
  picker.render().control('Manage First name').onPress();
  picker.render().control('Rename').onPress();
  picker.render().control('Search name').onChangeText('My name');
  picker.render().control('Save name').onPress();
  assert.equal(picker.request.action.search.revision, 'reviewed');

  const error = Object.assign(new Error('This saved search changed. Reopen it before making changes.'), { code: '40001' });
  await picker.request.options.onError(error, picker.request.action);
  picker.request.options.onSettled();
  const list = picker.render();
  assert.equal(list.title, 'Saved searches');
  assert.ok(list.error(error.message));
  assert.equal(list.control('Save name'), undefined);
  list.control('Manage Renamed elsewhere').onPress();
  picker.render().control('Rename').onPress();
  picker.render().control('Search name').onChangeText('A reviewed name');
  picker.render().control('Save name').onPress();
  assert.deepEqual(picker.request.action.search, picker.current);
});
