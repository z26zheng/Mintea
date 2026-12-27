import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const jsx = (type, props) => ({ type, props });

function load(path, imports) {
  const source = new URL(`../apps/mintea/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  }, exports);
  return exports;
}

function lazyModules() {
  const loaders = [];
  const lazy = (loader) => {
    loaders.push(loader);
    return 'Deferred screen';
  };
  return {
    loaders,
    imports: {
      react: { lazy, Suspense: 'Suspense' },
      'react/jsx-runtime': { jsx },
      'react-native': { Text: 'Text' },
    },
  };
}

test('Account Activity has a web load status and retains the existing native screen', async () => {
  const { imports, loaders } = lazyModules();
  let requests = 0;
  const TransactionsRoute = () => {};
  Object.defineProperty(imports, '../app/(tabs)/transactions', {
    get() { requests++; return { __esModule: true, default: TransactionsRoute }; },
  });
  const { default: Activity } = load('components/AccountActivityContent.web.tsx', imports);
  assert.equal(requests, 0);
  const accountActivity = { id: 'card', back: () => {}, close: () => {} };
  const screen = Activity({ accountActivity });
  assert.equal(screen.type, 'Suspense');
  assert.equal(screen.props.fallback.props.role, 'status');
  assert.equal(screen.props.fallback.props.children, 'Loading activity…');
  assert.equal(screen.props.children.props.accountActivity, accountActivity);
  assert.equal(requests, 0);
  assert.equal((await loaders[0]()).default, TransactionsRoute);
  assert.equal(requests, 1);
  assert.equal(load('components/AccountActivityContent.tsx', imports).default, TransactionsRoute);
});

test('Help and Privacy use the same deferred web Guide and direct native Guide', async () => {
  const { imports, loaders } = lazyModules();
  let requests = 0;
  const Guide = () => {};
  Object.defineProperty(imports, './Guide', {
    get() { requests++; return { Guide }; },
  });
  const { PublicGuide } = load('components/PublicGuide.web.tsx', imports);
  for (const [kind, label] of [['help', 'Loading Help…'], ['privacy', 'Loading Privacy policy…']]) {
    const route = load(`app/${kind}.tsx`, { ...imports, '../components/PublicGuide': { PublicGuide } });
    const entry = route.default();
    assert.equal(entry.type, PublicGuide);
    const screen = entry.type(entry.props);
    assert.equal(screen.type, 'Suspense');
    assert.equal(screen.props.fallback.props.role, 'status');
    assert.equal(screen.props.fallback.props.children, label);
    assert.equal(screen.props.children.props.kind, kind);
  }
  assert.equal(requests, 0);
  assert.equal(loaders.length, 1);
  assert.equal((await loaders[0]()).default, Guide);
  assert.equal(requests, 1);
  assert.equal(load('components/PublicGuide.tsx', imports).PublicGuide, Guide);
});

test('deferred import errors reach the existing route error boundary', async () => {
  const { imports, loaders } = lazyModules();
  const missing = Object.assign(new Error('Script could not load'), { name: 'AsyncRequireError' });
  for (const [file, module] of [
    ['AccountActivityContent.web.tsx', '../app/(tabs)/transactions'],
    ['PublicGuide.web.tsx', './Guide'],
  ]) {
    Object.defineProperty(imports, module, { get() { throw missing; } });
    load(`components/${file}`, imports);
    await assert.rejects(loaders.at(-1)(), (caught) => caught === missing);
  }
});
