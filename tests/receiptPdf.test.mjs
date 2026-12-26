import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import { Activity, Suspense, act, createElement, startTransition, use } from 'react';
import { createRoot } from 'react-dom/client';
import * as jsxRuntime from 'react/jsx-runtime';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/lib/receiptPdf.web.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const origin = 'https://mintea.example.test';
const base = origin + '/static/pdfjs/6.0.0/';
const flush = () => new Promise((resolve) => setImmediate(resolve));

function loadReceiptPdfHelpers(viewer, imports = []) {
  const exports = {};
  new Function('require', 'exports', 'window', outputText)((id) => {
    if (id === 'pdfjs-dist/package.json') return { version: '6.0.0' };
    imports.push(id);
    assert.equal(id, base + 'pdf.js');
    return viewer;
  }, exports, { location: { origin } });
  return exports;
}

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
  const helpers = loadReceiptPdfHelpers(viewer, imports);
  const open = (file) => helpers.loadReceiptPdf(file, () => callbacks.push(['ready']), () => callbacks.push(['error']));
  return { ...helpers, open, viewer, imports, callbacks, loaded };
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

// React owns commits, refs, keyed children and Activity cleanup. This in-memory
// host supplies the few DOM operations needed by the preview and its controls.
function previewHost(t) {
  class Element {
    nodeType = 1;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    children = [];
    attributes = new Map();
    style = { setProperty(name, value) { this[name] = value; } };
    constructor(tag, ownerDocument) {
      this.nodeName = this.tagName = tag.toUpperCase();
      this.ownerDocument = ownerDocument;
    }
    get firstChild() { return this.children[0] ?? null; }
    get textContent() { return this.children.map((child) => child.textContent).join(''); }
    set textContent(value) {
      this.children = [];
      if (value) this.appendChild(this.ownerDocument.createTextNode(value));
    }
    appendChild(child) { return this.insertBefore(child, null); }
    insertBefore(child, next) {
      child.parentNode?.removeChild(child);
      child.parentNode = this;
      const index = next ? this.children.indexOf(next) : this.children.length;
      this.children.splice(index, 0, child);
      return child;
    }
    removeChild(child) {
      this.children.splice(this.children.indexOf(child), 1);
      child.parentNode = null;
      return child;
    }
    addEventListener() {}
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() { this.ownerDocument.activeElement = this; }
  }
  const document = {
    nodeType: 9,
    createElement(tag) { return new Element(tag, this); },
    createTextNode(text) {
      return { nodeType: 3, nodeValue: text, get textContent() { return this.nodeValue; } };
    },
    addEventListener() {},
  };
  document.body = document.createElement('body');
  document.activeElement = document.body;
  const window = { document, HTMLIFrameElement: class {} };
  document.defaultView = window;
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const root = createRoot(document.body);
  t.after(async () => {
    await act(() => root.unmount());
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  function visibleNodes(element = document.body) {
    if (!element.children || element.style.display === 'none') return [];
    return [element, ...element.children.flatMap(visibleNodes)];
  }
  return { root, document, visibleNodes };
}

const { outputText: previewCode } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/PdfReceiptPreview.web.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
);

function previewFixture(t) {
  const host = previewHost(t);
  const loads = [];
  const reader = {
    GlobalWorkerOptions: {},
    VerbosityLevel: { ERRORS: 0 },
    getDocument({ data }) {
      const load = { bytes: new TextDecoder().decode(data), ...Promise.withResolvers(), destroyed: false };
      loads.push(load);
      return { promise: load.promise, destroy: async () => { load.destroyed = true; } };
    },
  };
  const exports = {};
  const components = {
    react: React,
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Text: ({ accessibilityLiveRegion, ...props }) => createElement('span', { ...props, 'aria-live': accessibilityLiveRegion }), View: 'div' },
    './ui': {
      Button: control, IconButton: control,
      ErrorNotice: ({ message }) => createElement('div', { role: 'alert' }, message),
    },
    '../lib/receiptPdf.web': loadReceiptPdfHelpers(reader),
  };
  function control({ label, onPress, disabled }) {
    return createElement('button', { disabled, ref: (node) => {
      if (node) node.press = disabled ? undefined : onPress;
    } }, label);
  }
  new Function('require', 'exports', 'document', previewCode)((id) => {
    assert.ok(id in components, id);
    return components[id];
  }, exports, host.document);
  const preview = (file, label) => createElement(exports.PdfReceiptPreview, { file, label });
  const show = async (element) => {
    await act(async () => { host.root.render(element); });
    await act(flush);
  };
  const action = (label) => host.visibleNodes().find((node) => node.tagName === 'BUTTON' && node.textContent === label);
  const press = (label) => act(async () => {
    const button = action(label);
    assert.equal(typeof button?.press, 'function', label);
    button.press();
  });
  const region = () => host.visibleNodes().find((node) => node.getAttribute('role') === 'region');
  return { loads, preview, show, action, press, region, host, get text() { return host.document.body.textContent; } };
}

function previewDocument(pages) {
  const paints = [];
  const document = {
    numPages: pages,
    async getPage(number) {
      assert.ok(number >= 1 && number <= pages);
      const paint = { number, image: Promise.withResolvers(), text: Promise.withResolvers(), cancelled: false };
      paints.push(paint);
      return {
        getViewport: ({ scale }) => ({ width: 60 * scale, height: 90 * scale }),
        render({ canvas }) {
          paint.canvas = canvas;
          return { promise: paint.image.promise, cancel() { paint.cancelled = true; } };
        },
        getTextContent: () => paint.text.promise,
        cleanup() {},
      };
    },
  };
  const draw = (paint, text) => act(async () => {
    paint.image.resolve();
    if (text) paint.text.resolve({ items: [{ str: text }] });
  });
  return { document, paints, draw };
}

test('replacing the web preview clears page two and text while the next receipt loads', async (t) => {
  const f = previewFixture(t);
  const first = previewDocument(2);
  const second = previewDocument(2);
  await f.show(f.preview(new Blob(['first']), 'Parking'));
  await act(async () => f.loads[0].resolve(first.document));
  await first.draw(first.paints[0], 'Parking page one');
  await f.press('Next page');
  await first.draw(first.paints[1], 'Parking page two');
  await f.press('Show text');
  assert.equal(f.region().getAttribute('aria-label'), 'Parking, page 2 of 2');
  assert.equal(f.region().textContent, 'Parking page two');

  await f.show(f.preview(new Blob(['interrupted']), 'Bridge'));
  assert.ok(f.loads[0].destroyed);
  assert.equal(first.paints[1].canvas.width, 0);
  assert.match(f.text, /Opening PDF/);
  assert.doesNotMatch(f.text, /Parking page two|Page 2/);
  assert.equal(f.region(), undefined);

  await f.show(f.preview(new Blob(['second']), 'Cafe'));
  assert.ok(f.loads[1].destroyed);
  await act(async () => f.loads[2].resolve(second.document));
  await second.draw(second.paints[0], 'Cafe page one');
  await act(async () => f.loads[1].resolve(first.document));
  assert.deepEqual(f.loads.map(({ bytes }) => bytes), ['first', 'interrupted', 'second']);
  assert.deepEqual(second.paints.map(({ number }) => number), [1]);
  assert.equal(f.region().getAttribute('aria-label'), 'Cafe, page 1 of 2');
  assert.equal(f.action('Show page'), undefined);
  await f.press('Show text');
  assert.equal(f.region().textContent, 'Cafe page one');
});

test('a suspended web preview drops late render and text callbacks for the same file', async (t) => {
  const f = previewFixture(t);
  const original = previewDocument(2);
  const reopened = previewDocument(2);
  const file = new Blob(['same']);
  const show = (mode) => f.show(createElement(Activity, { mode }, f.preview(file, 'Parking')));
  await show('visible');
  await act(async () => f.loads[0].resolve(original.document));
  await original.draw(original.paints[0], 'Original page one');
  await f.press('Next page');
  const pendingPage = original.paints[1];
  await original.draw(pendingPage);
  assert.equal(f.region().getAttribute('aria-label'), 'Parking, page 2 of 2');
  await show('hidden');
  assert.ok(pendingPage.cancelled);
  assert.equal(pendingPage.canvas.width, 0);
  assert.ok(f.loads[0].destroyed);
  assert.equal(f.region(), undefined);
  await show('visible');
  await act(async () => pendingPage.text.resolve({ items: [{ str: 'Late private text' }] }));
  assert.match(f.text, /Opening PDF/);
  assert.doesNotMatch(f.text, /Late private text|Page 2/);
  await act(async () => f.loads[1].resolve(reopened.document));
  assert.deepEqual(reopened.paints.map(({ number }) => number), [1]);
  await reopened.draw(reopened.paints[0], 'Reopened page one');
  await f.press('Show text');
  assert.equal(f.region().textContent, 'Reopened page one');
});

test('an abandoned concurrent file change keeps the committed preview until it is hidden', async (t) => {
  const f = previewFixture(t);
  const current = previewDocument(2);
  const reopened = previewDocument(2);
  const file = new Blob(['original']);
  const wait = Promise.withResolvers();
  function Gate({ pending }) {
    if (pending) use(pending);
    return null;
  }
  const scene = (selected, pending) => createElement(Suspense, { fallback: 'Checking access…' },
    f.preview(selected, 'Receipt'), createElement(Gate, { pending }));
  await f.show(scene(file));
  await act(async () => f.loads[0].resolve(current.document));
  await current.draw(current.paints[0], 'Page one');
  await f.press('Next page');

  await act(async () => {
    startTransition(() => f.host.root.render(scene(new Blob(['never committed']), wait.promise)));
  });
  assert.equal(f.loads.length, 1);
  assert.equal(f.loads[0].destroyed, false);
  assert.match(f.text, /Preparing page 2/);
  await current.draw(current.paints[1], 'Committed page two');
  await f.press('Show text');
  assert.equal(f.region().textContent, 'Committed page two');

  await f.show(scene(file, wait.promise));
  assert.match(f.text, /Checking access/);
  assert.equal(f.region(), undefined);
  assert.ok(f.loads[0].destroyed);
  assert.equal(current.paints[1].canvas.width, 0);
  await act(async () => wait.resolve());
  await act(flush);
  assert.equal(f.loads.length, 2);
  assert.equal(f.loads[1].bytes, 'original');
  assert.match(f.text, /Opening PDF/);
  assert.doesNotMatch(f.text, /Committed page two|Page 2 of 2/);

  await act(async () => f.loads[1].resolve(reopened.document));
  const pendingPage = reopened.paints[0];
  assert.equal(pendingPage.number, 1);
  await f.show(null);
  assert.ok(f.loads[1].destroyed);
  assert.ok(pendingPage.cancelled);
  assert.equal(pendingPage.canvas.width, 0);
  await f.show(scene(file));
  await reopened.draw(pendingPage, 'Unmounted page one');
  assert.match(f.text, /Opening PDF/);
  assert.doesNotMatch(f.text, /Unmounted page one/);
  assert.equal(f.region(), undefined);
  const fresh = previewDocument(2);
  await act(async () => f.loads[2].resolve(fresh.document));
  await fresh.draw(fresh.paints[0], 'Fresh page one');
  await f.press('Show text');
  assert.equal(f.region().getAttribute('aria-label'), 'Receipt, page 1 of 2');
  assert.equal(f.region().textContent, 'Fresh page one');
});
