import assert from 'node:assert/strict';
import test from 'node:test';
import { createReceiptPdfRenderer } from '../apps/mintea/lib/receiptPdfRenderer.ts';

const jpeg = '/9j/4A==';
const page = { base64: jpeg, width: 900, height: 1800, pageCount: 3 };
const syntheticPdf = '%PDF-1.7\nSynthetic fixture bytes\n%%EOF\n';

function deviceReader(t) {
  const previous = globalThis.FileReader;
  const reads = [];
  const fixtures = new WeakMap();
  globalThis.FileReader = class {
    readAsDataURL(file) {
      reads.push(file);
      this.result = 'data:application/pdf;base64,' + fixtures.get(file).toString('base64');
      queueMicrotask(() => this.onload());
    }
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.FileReader;
    else globalThis.FileReader = previous;
  });
  return {
    reads,
    file(text = syntheticPdf) {
      const bytes = Buffer.from(text);
      // React Native's Blob can lack arrayBuffer. Only the size and
      // the native FileReader surface are needed by this bridge.
      const file = { size: bytes.length };
      fixtures.set(file, bytes);
      return file;
    },
  };
}

test('native receipt rendering returns only one bounded in-memory image and metadata', async (t) => {
  const { file, reads } = deviceReader(t);
  const source = file();
  const requests = [];
  const renderer = createReceiptPdfRenderer({
    async renderPdfPage(base64, pageNumber) {
      requests.push([base64, pageNumber]);
      return page;
    },
  });
  assert.equal(renderer.available, true);
  assert.deepEqual(await renderer.render(source, 2),
    { uri: `data:image/jpeg;base64,${jpeg}`, width: 900, height: 1800, pageCount: 3 });
  assert.deepEqual(reads, [source]);
  assert.deepEqual(requests, [[Buffer.from(syntheticPdf).toString('base64'), 2]]);
});

test('older native builds and invalid or oversized input do not start native rendering', async (t) => {
  const { file, reads } = deviceReader(t);
  const old = createReceiptPdfRenderer({});
  assert.equal(old.available, false);
  await assert.rejects(old.render(file(), 1), /unavailable in this build/);
  const renderer = createReceiptPdfRenderer({ renderPdfPage() { assert.fail('Invalid PDF reached native code'); } });
  await assert.rejects(renderer.render({ size: 5 * 1024 * 1024 + 1 }, 1), /Could not preview/);
  await assert.rejects(renderer.render(file(), 0), /Could not preview/);
  await assert.rejects(renderer.render(file(), 1.5), /Could not preview/);
  assert.equal(reads.length, 0);
  await assert.rejects(renderer.render(file('not a PDF'), 1), /Could not preview/);
  assert.equal(reads.length, 1);
});

test('invalid native page data and errors fail without leaking native details or private file paths', async (t) => {
  const { file } = deviceReader(t);
  let response = page;
  const renderer = createReceiptPdfRenderer({
    async renderPdfPage() {
      if (response instanceof Error) throw response;
      return response;
    },
  });
  for (const invalid of [null, { ...page, width: 1801 }, { ...page, height: Infinity }, { ...page, pageCount: 1 },
    { ...page, base64: 'file:///private/receipt.jpg' }, { ...page, base64: '/9j/4-==' },
    new Error('private renderer details')]) {
    response = invalid;
    await assert.rejects(renderer.render(file(), 2), { message: 'Could not preview this PDF.' });
  }
  response = page;
  assert.equal((await renderer.render(file(), 2)).pageCount, 3);
});

test('queued and in-flight pages are dropped after cancellation or a private scope change', async (t) => {
  const { file, reads } = deviceReader(t);
  const started = Promise.withResolvers();
  const firstPage = Promise.withResolvers();
  const requests = [];
  const renderer = createReceiptPdfRenderer({
    async renderPdfPage(_base64, pageNumber) {
      requests.push(pageNumber);
      if (pageNumber === 1) {
        started.resolve();
        return firstPage.promise;
      }
      return page;
    },
  });
  let current = true;
  const active = renderer.render(file(), 1, () => current);
  await started.promise;
  const queued = renderer.render(file(), 2, () => current);
  current = false;
  const next = renderer.render(file(), 3);
  assert.equal(reads.length, 1);
  firstPage.resolve(page);
  assert.equal(await active, null);
  assert.equal(await queued, null);
  assert.equal((await next).pageCount, 3);
  assert.deepEqual(requests, [1, 3]);
  assert.equal(reads.length, 2);
});
