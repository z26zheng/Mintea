import { corsHeaders, handler, HttpError, json, readJson } from '../_shared/http.ts';
import { MAX_RECEIPT_BYTES, RECEIPT_BUCKET, removeReceiptObject } from '../_shared/receiptStorage.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { uploadReceipt } from './upload.ts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
type Body = { action?: unknown; receiptId?: unknown; confirm?: unknown };

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  const caller = await requireCaller(req);
  const { userId, householdId, admin } = caller;
  const params = new URL(req.url).searchParams;
  const transactionId = params.get('transaction');
  const uploadRequestId = params.get('request');

  if (transactionId !== null) {
    if (!uuid.test(transactionId)) throw new HttpError(400, 'Transaction not found.');
    if (uploadRequestId !== null && !uuid.test(uploadRequestId)) throw new HttpError(400, 'Choose the receipt again.');
    return uploadReceipt(req, caller, transactionId, uploadRequestId, Deno.env.get('MINTEA_RECEIPT_UPLOADS_ENABLED') === 'true');
  }

  const body = await readJson<Body | null>(req);
  const receiptId = body?.receiptId;
  if (typeof receiptId !== 'string' || !uuid.test(receiptId)) throw new HttpError(400, 'Receipt not found.');

  if (body?.action === 'delete') {
    if (body.confirm !== true) throw new HttpError(400, 'Confirm receipt removal.');
    const { data: marked, error } = await admin.rpc('mark_transaction_receipt_for_removal', {
      p_user_id: userId,
      p_receipt_id: receiptId,
    });
    if (error) throw new HttpError(503, 'Could not begin receipt removal. Try again.');
    if (!marked) throw new HttpError(404, 'Receipt not found.');
    await removeReceiptObject(admin, receiptId);
    return json({ removed: true });
  }

  if (body?.action !== 'download') throw new HttpError(400, 'Choose an action for this receipt.');

  async function confirmRead() {
    const { data, error } = await admin.rpc('read_transaction_receipt', {
      p_user_id: userId,
      p_household_id: householdId,
      p_receipt_id: receiptId,
    });
    if (error) throw new HttpError(503, 'Could not verify receipt access. Try again.');
    if (!data) throw new HttpError(404, 'Receipt not found.');
  }

  await confirmRead();
  const { data: file, error } = await admin.storage.from(RECEIPT_BUCKET).download(receiptId);
  if (error || !file) throw new HttpError(404, 'Receipt not found.');
  if (file.size < 1 || file.size > MAX_RECEIPT_BYTES) throw new HttpError(409, 'The stored receipt cannot be opened.');
  await confirmRead();

  return new Response(file, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="receipt"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}));
