import { corsHeaders, handler, HttpError, json, readJson } from '../_shared/http.ts';
import { MAX_RECEIPT_BYTES, readReceiptUpload, RECEIPT_BUCKET, receiptUploadFingerprint, removeReceiptObject } from '../_shared/receiptStorage.ts';
import { requireCaller } from '../_shared/supabase.ts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
type Body = { action?: unknown; receiptId?: unknown; confirm?: unknown };
type Reservation = { receipt_id: string; phase: 'available' | 'uploading' | 'deleting' | 'reserved' };

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  const { userId, householdId, admin } = await requireCaller(req);
  const params = new URL(req.url).searchParams;
  const transactionId = params.get('transaction');
  const uploadRequestId = params.get('request');

  if (transactionId !== null) {
    if (!uuid.test(transactionId)) throw new HttpError(400, 'Transaction not found.');
    if (uploadRequestId !== null && !uuid.test(uploadRequestId)) throw new HttpError(400, 'Choose the receipt again.');
    const { contentType, size, file } = await readReceiptUpload(req);
    const scope = {
      p_user_id: userId,
      p_household_id: householdId,
      p_transaction_id: transactionId,
      p_content_type: contentType,
      p_size_bytes: size,
    };
    const galleryRequest = uploadRequestId === null ? null : {
      ...scope, p_upload_request_id: uploadRequestId, p_sha256: await receiptUploadFingerprint(file),
    };
    const reserveGallery = (args: NonNullable<typeof galleryRequest>) =>
      admin.rpc('reserve_transaction_receipt_upload_v2', args).single<Reservation>();
    let receiptId: string;
    if (galleryRequest) {
      const { data, error } = await reserveGallery(galleryRequest);
      if (error?.code === 'P0002') throw new HttpError(404, 'Transaction not found.');
      if (error?.code === '40001') throw new HttpError(409, 'Choose the receipt again before uploading.');
      if (error || !data) throw new HttpError(503, 'Could not start the receipt upload. Try again.');
      if (data.phase === 'available') return json({ receiptId: data.receipt_id });
      if (data.phase === 'uploading') {
        throw new HttpError(409, 'This upload is still unfinished. Refresh or remove the unfinished receipt before retrying.');
      }
      if (data.phase === 'deleting') throw new HttpError(409, 'Finish removing this receipt before retrying.');
      receiptId = data.receipt_id;
    } else {
      const { data, error } = await admin.rpc('reserve_transaction_receipt', scope);
      if (error?.code === '23505') throw new HttpError(409, 'Remove the existing receipt before adding another.');
      if (error?.code === 'P0002') throw new HttpError(404, 'Transaction not found.');
      if (error || typeof data !== 'string') throw new HttpError(503, 'Could not start the receipt upload. Try again.');
      receiptId = data;
    }

    try {
      const { error: uploadError } = await admin.storage.from(RECEIPT_BUCKET).upload(receiptId, file, {
        contentType,
        cacheControl: '0',
        upsert: false,
      });
      if (uploadError) throw new HttpError(503, 'Could not upload the receipt. Try again.');

      const { error } = await admin.rpc('activate_transaction_receipt', {
        p_user_id: userId,
        p_receipt_id: receiptId,
      });
      if (error) throw new HttpError(503, 'Could not confirm the receipt upload. Try again.');
      return json({ receiptId }, 201);
    } catch {
      if (galleryRequest) {
        const { data: recovered, error: recoveryError } = await reserveGallery(galleryRequest);
        if (recovered?.phase === 'available') return json({ receiptId: recovered.receipt_id });
        if (recoveryError || !recovered || recovered.receipt_id !== receiptId) {
          throw new HttpError(503, 'Receipt status could not be confirmed. Refresh before trying again.');
        }
      }
      const { data: marked, error } = await admin.rpc('mark_transaction_receipt_for_removal', {
        p_user_id: userId,
        p_receipt_id: receiptId,
        p_after_upload_failure: true,
      });
      if (error) throw new HttpError(503, 'Receipt status could not be confirmed. Refresh before trying again.');
      if (marked) await removeReceiptObject(admin, receiptId);
      throw new HttpError(503, 'Could not confirm the receipt upload. Refresh before trying again.');
    }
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
