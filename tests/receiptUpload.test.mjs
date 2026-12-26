import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_RECEIPT_BYTES, readReceiptUpload, receiptUploadFingerprint, removeReceiptObject } from '../supabase/functions/_shared/receiptStorage.ts';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const upload = (body, type = 'image/png') => new Request('https://example.test/receipt', {
  method: 'POST', headers: { 'content-type': type }, body, duplex: 'half',
});

test('receipt upload accepts only matched JPEG, PNG, and PDF content types', async () => {
  const result = await readReceiptUpload(upload(png));
  assert.equal(result.contentType, 'image/png');
  assert.deepEqual(new Uint8Array(result.file), png);

  await readReceiptUpload(upload(new Uint8Array([0xff, 0xd8, 0xff, 0]), 'image/jpeg'));
  await readReceiptUpload(upload(new TextEncoder().encode('%PDF-1.7'), 'application/pdf'));
  await assert.rejects(readReceiptUpload(upload(png, 'image/svg+xml')), /Choose a JPEG/);
  await assert.rejects(readReceiptUpload(upload(png, 'application/pdf')), /does not match/);
  await assert.rejects(readReceiptUpload(upload(new Uint8Array())), /does not match/);
});

test('receipt uploads enforce the size limit without relying on content length', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(png);
      controller.enqueue(new Uint8Array(MAX_RECEIPT_BYTES));
      controller.close();
    },
  });
  await assert.rejects(readReceiptUpload(upload(stream)), { status: 413 });
});

test('retries bind to the actual received file bytes', async () => {
  const edited = png.slice();
  edited[edited.length - 1] = 1;
  const first = await readReceiptUpload(upload(png));
  const same = await readReceiptUpload(upload(png.slice()));
  const different = await readReceiptUpload(upload(edited));
  assert.equal(first.size, different.size);
  assert.equal(first.contentType, different.contentType);
  assert.equal(await receiptUploadFingerprint(first.file), await receiptUploadFingerprint(same.file));
  assert.notEqual(await receiptUploadFingerprint(first.file), await receiptUploadFingerprint(different.file));
});

test('receipt removal keeps metadata on Storage failure and can retry the same object', async () => {
  const events = [];
  let storageFails = true;
  const admin = {
    storage: { from: (bucket) => ({ remove: async (paths) => {
      events.push([bucket, paths]);
      return { error: storageFails ? new Error('Storage was unavailable') : null };
    } }) },
    rpc: async (name, body) => { events.push([name, body]); return { error: null }; },
  };
  await assert.rejects(removeReceiptObject(admin, 'receipt-1'), /removal is pending/);
  assert.deepEqual(events, [['transaction-receipts', ['receipt-1']]]);
  storageFails = false;
  await removeReceiptObject(admin, 'receipt-1');
  assert.deepEqual(events.slice(1), [
    ['transaction-receipts', ['receipt-1']],
    ['finish_transaction_receipt_removal', { p_receipt_id: 'receipt-1' }],
  ]);
});
