import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/receiptPdf.web.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const origin = 'https://mintea.example.test';
const base = origin + '/static/pdfjs/6.0.0/';
const flush = () => new Promise((resolve) => setImmediate(resolve));

function readerFixture() {
  const callbacks = [];
  const imports = [];
  const loaded = Promise.withResolvers();
  const viewer = {
    GlobalWorkerOptions: {},
    VerbosityLevel: { ERRORS: 0 },
    getDocument(options) {
      callbacks.push(['document', options]);
      return { promise: loaded.promise, destroy: async () => { callbacks.push(['destroy']); } };
    },
  };
  const exports = {};
  const load = (path) => {
    if (path === 'pdfjs-dist/package.json') return { version: '6.0.0' };
    imports.push(path);
    assert.equal(path, base + 'pdf.js');
    return viewer;
  };
  new Function('require', 'exports', 'window', outputText)(load, exports, { location: { origin } });
  const open = (file) => exports.loadReceiptPdf(file, () => callbacks.push(['ready']), () => callbacks.push(['error']));
  return { ...exports, open, viewer, imports, callbacks, loaded };
}

test('the receipt reader loads same-origin versioned assets only on demand and tears down on close', async () => {
  const f = readerFixture();
  assert.deepEqual(f.imports, []);
  const close = f.open(new Blob(['%PDF']));
  await flush();
  assert.deepEqual(f.imports, [base + 'pdf.js']);
  assert.equal(f.viewer.GlobalWorkerOptions.workerSrc, base + 'pdf.worker.js');
  const [[, options]] = f.callbacks;
  assert.deepEqual([...new Uint8Array(options.data)], [37, 80, 68, 70]);
  assert.equal(options.url, undefined);
  assert.equal(options.verbosity, 0);
  for (const key of ['cMapUrl', 'standardFontDataUrl', 'iccUrl', 'wasmUrl']) {
    assert.ok(options[key].startsWith(base) && options[key].endsWith('/'));
  }
  f.loaded.resolve({});
  await flush();
  close();
  assert.deepEqual(f.callbacks.map(([event]) => event), ['document', 'ready', 'destroy']);
});

test('leaving the session before a file or worker finishes cannot reveal that receipt', async () => {
  const before = readerFixture();
  const file = Promise.withResolvers();
  before.open({ arrayBuffer: () => file.promise })();
  file.resolve(new ArrayBuffer(4));
  await flush();
  assert.deepEqual(before.callbacks, []);

  for (const outcome of ['resolve', 'reject']) {
    const f = readerFixture();
    const close = f.open(new Blob(['%PDF']));
    await flush();
    close();
    f.loaded[outcome]({});
    await flush();
    assert.deepEqual(f.callbacks.map(([event]) => event), ['document', 'destroy']);
  }
});

test('a malformed PDF reports a recoverable error without returning document data', async () => {
  const f = readerFixture();
  const close = f.open(new Blob(['%PDF']));
  await flush();
  f.loaded.reject(new Error('private document details'));
  await flush();
  assert.deepEqual(f.callbacks.at(-1), ['error']);
  close();
});

function pageFixture() {
  const { renderReceiptPage } = readerFixture();
  const painting = Promise.withResolvers();
  const text = Promise.withResolvers();
  const canvas = { width: 0, height: 0 };
  const events = [];
  const page = {
    getViewport: ({ scale }) => ({ width: 4000 * scale, height: 8000 * scale }),
    render(data) {
      assert.equal(data.canvas, canvas);
      return { promise: painting.promise, cancel() { events.push('cancelled'); } };
    },
    getTextContent: () => text.promise,
    cleanup() { events.push('cleaned'); },
  };
  const pdf = { getPage: async (number) => { assert.equal(number, 2); return page; } };
  const show = () => renderReceiptPage(pdf, 2, canvas, () => events.push('ready'), (value) => events.push(value),
    () => events.push('error'));
  return { painting, text, canvas, events, page, show };
}

test('the selected page is bounded, readable as plain text, and cleared on exit', async () => {
  const f = pageFixture();
  const close = f.show();
  f.painting.resolve();
  f.text.resolve({ items: [{ str: 'Total', hasEOL: true }, { str: '$12.34' }, { type: 'endMarkedContent' }] });
  await flush();
  assert.deepEqual(f.canvas, { width: 900, height: 1800 });
  assert.deepEqual(f.events, ['ready', 'cleaned', 'Total\n$12.34']);
  close();
  assert.deepEqual(f.canvas, { width: 0, height: 0 });
});

test('leaving mid-render cancels drawing and drops late page text', async () => {
  for (const drawn of [false, true]) {
    const f = pageFixture();
    const close = f.show();
    if (drawn) f.painting.resolve();
    await flush();
    close();
    f.painting.resolve();
    f.text.resolve({ items: [{ str: 'Previous account' }] });
    await flush();
    assert.deepEqual(f.events, drawn ? ['ready', 'cancelled'] : ['cancelled']);
    assert.deepEqual(f.canvas, { width: 0, height: 0 });
  }
});

test('a missing text layer preserves the rendered page and releases its resources', async () => {
  const f = pageFixture();
  const close = f.show();
  f.painting.resolve();
  await flush();
  f.text.reject(new Error('No text layer'));
  await flush();
  assert.deepEqual(f.events, ['ready', 'cleaned']);
  assert.equal(f.canvas.height, 1800);
  close();
});

test('invalid page bounds never allocate an oversized canvas', async () => {
  for (const height of [NaN, 0, -1, Infinity, 20000]) {
    const f = pageFixture();
    f.page.getViewport = () => ({ width: 1800, height });
    const close = f.show();
    await flush();
    assert.deepEqual(f.events, ['error']);
    assert.deepEqual(f.canvas, { width: 0, height: 0 });
    close();
  }
});
