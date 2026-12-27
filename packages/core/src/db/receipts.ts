import { invokeFunction, unwrap, type MinteaClient } from './client';
import { readExportPages } from '../domain/exportPages';
import type { ReceiptContentType, TransactionReceiptRow } from '../types/database';

export const receiptFileTypes: Record<ReceiptContentType, { label: string; extension: string }> = {
  'image/jpeg': { label: 'JPEG image', extension: 'jpg' },
  'image/png': { label: 'PNG image', extension: 'png' },
  'application/pdf': { label: 'PDF document', extension: 'pdf' },
};

export const receiptFileSizeLimit = 5 * 1024 * 1024;

export async function fetchTransactionReceipt(client: MinteaClient, transactionId: string) {
  const result = await client.from('transaction_receipts').select('*').eq('transaction_id', transactionId).maybeSingle();
  if (result.error) unwrap(result);
  return result.data;
}

export function uploadTransactionReceipt(
  client: MinteaClient,
  transactionId: string,
  file: Blob | ArrayBuffer,
  contentType: ReceiptContentType,
) {
  return invokeFunction<{ receiptId: string }>(client,
    `transaction-receipt?transaction=${encodeURIComponent(transactionId)}`, file,
    { 'Content-Type': contentType });
}

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchTransactionReceipts(client: MinteaClient, transactionId: string, signal?: RequestSignal) {
  const receipts = await readExportPages(async (cursor, size) => {
    let query = client.rpc('list_transaction_receipts', { p_transaction_id: transactionId }).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  }, undefined, { pageSize: 100 });
  return receipts.sort((first, second) => second.created_at.localeCompare(first.created_at) || first.id.localeCompare(second.id));
}

export function uploadGalleryReceipt(
  client: MinteaClient, transactionId: string, requestId: string, file: Blob | ArrayBuffer, contentType: ReceiptContentType,
  signal?: RequestSignal,
) {
  return invokeFunction<{ receiptId: string }>(client,
    `transaction-receipt?transaction=${encodeURIComponent(transactionId)}&request=${encodeURIComponent(requestId)}`,
    file, { 'Content-Type': contentType }, signal);
}

export async function setReceiptDescription(client: MinteaClient, receipt: TransactionReceiptRow, description: string) {
  const { error } = await client.rpc('set_transaction_receipt_description', {
    p_receipt_id: receipt.id,
    p_description: description.trim() || null,
    p_expected_description: receipt.description,
  });
  if (error) throw new Error(error.message);
}

export function downloadTransactionReceipt(client: MinteaClient, id: string, signal?: RequestSignal) {
  return invokeFunction<Blob>(client, 'transaction-receipt', { action: 'download', receiptId: id }, undefined, signal);
}

export function deleteTransactionReceipt(client: MinteaClient, id: string, signal?: RequestSignal) {
  return invokeFunction<{ removed: true }>(client, 'transaction-receipt',
    { action: 'delete', receiptId: id, confirm: true }, undefined, signal);
}

export function receiptFileName(receipt: TransactionReceiptRow): string {
  return `mintea-receipt-${receipt.id.slice(0, 8).toLowerCase()}.${receiptFileTypes[receipt.content_type].extension}`;
}
