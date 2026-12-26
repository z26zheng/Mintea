import { HttpError } from './http.ts';
import type { SupabaseClient } from './supabase.ts';

export const RECEIPT_BUCKET = 'transaction-receipts';
export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;

const signatures = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
} as const;

export type ReceiptContentType = keyof typeof signatures;

export function isReceiptContentType(value: string): value is ReceiptContentType {
  return Object.hasOwn(signatures, value);
}

export function matchesReceiptType(contents: Uint8Array, contentType: ReceiptContentType): boolean {
  const signature = signatures[contentType];
  return contents.length > signature.length && signature.every((byte, index) => contents[index] === byte);
}

export async function receiptUploadFingerprint(file: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', file));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function readReceiptUpload(req: Request) {
  const contentType = req.headers.get('content-type') ?? '';
  if (!isReceiptContentType(contentType)) throw new HttpError(415, 'Choose a JPEG, PNG, or PDF receipt.');
  const declaredLength = Number(req.headers.get('content-length'));
  if (declaredLength > MAX_RECEIPT_BYTES) throw new HttpError(413, 'Receipt files can be up to 5 MB.');
  if (!req.body) throw new HttpError(400, 'Choose a receipt file.');

  const reader = req.body.getReader();
  const bytes = new Uint8Array(MAX_RECEIPT_BYTES);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > MAX_RECEIPT_BYTES) {
        await reader.cancel();
        throw new HttpError(413, 'Receipt files can be up to 5 MB.');
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const file = bytes.slice(0, size);
  if (!matchesReceiptType(file, contentType)) {
    throw new HttpError(415, 'This file does not match the selected receipt format.');
  }
  return { contentType, size, file: file.buffer };
}

/** The receipt is already marked deleting. Keep its row if Storage fails. */
export async function removeReceiptObject(admin: SupabaseClient, receiptId: string) {
  const { error: storageError } = await admin.storage.from(RECEIPT_BUCKET).remove([receiptId]);
  if (storageError) throw new HttpError(503, 'Receipt removal is pending. Try again.');
  const { error } = await admin.rpc('finish_transaction_receipt_removal', { p_receipt_id: receiptId });
  if (error) throw new HttpError(503, 'Receipt removal is pending. Try again.');
}
