import { HttpError, json } from '../_shared/http.ts';
import { readReceiptUpload, RECEIPT_BUCKET, receiptUploadFingerprint, removeReceiptObject } from '../_shared/receiptStorage.ts';
import type { Caller } from '../_shared/supabase.ts';

const retiredUpload = () => json({
  code: 'receipt_upload_retired',
  error: 'The upload was cleared. Choose Save receipt to start a new upload.',
}, 409);

const pausedUpload = () => json({
  code: 'receipt_upload_paused',
  error: 'Adding new receipt attachments is paused. You can still open existing receipts.',
}, 503);

type Reservation = { receipt_id: string; phase: 'available' | 'uploading' | 'deleting' | 'reserved' };

export async function uploadReceipt(
  req: Request, { userId, householdId, admin }: Caller, transactionId: string, uploadRequestId: string | null, uploadsEnabled: boolean,
): Promise<Response> {
  if (!uploadsEnabled) return pausedUpload();
  const { data: intakeOpen, error: intakeError } = await admin.rpc('read_receipt_attachment_intake');
  if (intakeError || intakeOpen !== true) return pausedUpload();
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
    if (error?.code === 'MTR01') return retiredUpload();
    if (error?.code === 'MTR02') return pausedUpload();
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
    if (error?.code === 'MTR02') return pausedUpload();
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
      if (recoveryError?.code === 'MTR01') return retiredUpload();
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
    if (marked) {
      await removeReceiptObject(admin, receiptId);
      if (galleryRequest) return retiredUpload();
    }
    throw new HttpError(503, 'Could not confirm the receipt upload. Refresh before trying again.');
  }
}
