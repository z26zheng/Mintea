import assert from 'node:assert/strict';
import { handler } from '../_shared/http.ts';
import type { Caller } from '../_shared/supabase.ts';
import { uploadReceipt } from './upload.ts';

function fixture({ initialError, recoveryError, phase = 'uploading', mark = true, removalError, legacy = false,
  edgeEnabled = true, intakeOpen = true, intakeError = false }: {
  initialError?: string;
  recoveryError?: string;
  phase?: 'uploading' | 'available';
  mark?: boolean;
  removalError?: 'storage' | 'database';
  legacy?: boolean;
  edgeEnabled?: boolean;
  intakeOpen?: boolean | null;
  intakeError?: boolean;
} = {}) {
  const receiptId = 'synthetic-receipt';
  const events: string[] = [];
  let reservations = 0;
  let intakeReads = 0;
  const admin = {
    rpc(name: string) {
      if (name === 'read_receipt_attachment_intake') {
        intakeReads += 1;
        return { data: intakeOpen, error: intakeError ? { code: 'PGRST202' } : null };
      }
      events.push(name);
      if (name === 'reserve_transaction_receipt_upload_v2') {
        const initial = reservations++ === 0;
        const code = initial ? initialError : recoveryError;
        return { single: () => code ? { data: null, error: { code } } : {
          data: { receipt_id: receiptId, phase: initial ? 'reserved' : phase }, error: null,
        } };
      }
      if (name === 'reserve_transaction_receipt') {
        return { data: initialError ? null : receiptId, error: initialError ? { code: initialError } : null };
      }
      if (name === 'mark_transaction_receipt_for_removal') return { data: mark, error: null };
      assert.equal(name, 'finish_transaction_receipt_removal');
      return { error: removalError === 'database' ? new Error('Private fixture information') : null };
    },
    storage: { from: () => ({
      upload: () => { events.push('upload'); return { error: new Error('Private fixture information') }; },
      remove: () => {
        events.push('remove');
        return { error: removalError === 'storage' ? new Error('Private fixture information') : null };
      },
    }) },
  } as unknown as Caller['admin'];
  const caller = { userId: 'synthetic-user', householdId: 'synthetic-household', admin };
  const request = new Request('https://receipt.example.test', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' },
    body: Uint8Array.of(0xff, 0xd8, 0xff, 0) });
  const run = () => handler((req) => uploadReceipt(req, caller, 'synthetic-transaction', legacy ? null : 'synthetic-request', edgeEnabled))(
    request,
  );
  return { events, run, request, get intakeReads() { return intakeReads; } };
}

const retired = {
  code: 'receipt_upload_retired',
  error: 'The upload was cleared. Choose Save receipt to start a new upload.',
};

Deno.test('legacy and gallery hold checks precede all body consumption and Storage', async () => {
  for (const legacy of [false, true]) {
    for (const options of [{ edgeEnabled: false }, { intakeOpen: false }, { intakeOpen: null }, { intakeError: true }]) {
      const held = fixture({ ...options, legacy });
      const response = await held.run();
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'receipt_upload_paused');
      assert.equal(held.request.bodyUsed, false);
      assert.equal(held.intakeReads, options.edgeEnabled === false ? 0 : 1);
      assert.deepEqual(held.events, []);
    }
  }
});

Deno.test('a failed gallery upload signals retirement after Storage and database cleanup', async () => {
  const { events, run } = fixture();
  const response = await run();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), retired);
  assert.deepEqual(events, ['reserve_transaction_receipt_upload_v2', 'upload', 'reserve_transaction_receipt_upload_v2',
    'mark_transaction_receipt_for_removal', 'remove', 'finish_transaction_receipt_removal']);
});

Deno.test('gallery upload retries recognize a retired request without confusing ordinary conflicts', async () => {
  for (const [initialError, reply] of [
    ['MTR01', retired],
    ['40001', { error: 'Choose the receipt again before uploading.' }],
  ] as const) {
    const { events, run } = fixture({ initialError });
    const response = await run();
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), reply);
    assert.deepEqual(events, ['reserve_transaction_receipt_upload_v2']);
  }
});

Deno.test('gallery upload recovery recognizes a request retired by completed removal', async () => {
  const { events, run } = fixture({ recoveryError: 'MTR01' });
  const response = await run();
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), retired);
  assert.deepEqual(events, ['reserve_transaction_receipt_upload_v2', 'upload', 'reserve_transaction_receipt_upload_v2']);
});

Deno.test('a capacity rejection pauses a new gallery or legacy upload before touching Storage', async () => {
  for (const legacy of [false, true]) {
    const { events, run } = fixture({ initialError: 'MTR02', legacy });
    const response = await run();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      code: 'receipt_upload_paused',
      error: 'Adding new receipt attachments is paused. You can still open existing receipts.',
    });
    assert.deepEqual(events, [legacy ? 'reserve_transaction_receipt' : 'reserve_transaction_receipt_upload_v2']);
  }
});

Deno.test('a capacity response during recovery keeps an earlier upload unconfirmed', async () => {
  const { events, run } = fixture({ recoveryError: 'MTR02' });
  const response = await run();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Receipt status could not be confirmed. Refresh before trying again.' });
  assert.deepEqual(events, ['reserve_transaction_receipt_upload_v2', 'upload', 'reserve_transaction_receipt_upload_v2']);
});

Deno.test('committed or unconfirmed gallery uploads do not signal retirement', async () => {
  const committed = fixture({ phase: 'available' });
  const response = await committed.run();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { receiptId: 'synthetic-receipt' });
  assert.equal(committed.events.includes('remove'), false);

  for (const options of [{ recoveryError: '40001' }, { mark: false },
    { removalError: 'storage' as const }, { removalError: 'database' as const }]) {
    const failed = await fixture(options).run();
    assert.equal(failed.status, 503);
    const body = await failed.json();
    assert.equal(body.code, undefined);
    assert.doesNotMatch(body.error, /Private fixture information/);
  }
});
