import { createReceiptPdfRenderer } from './receiptPdfRenderer';

export type { ReceiptPdfPage } from './receiptPdfRenderer';
export const receiptPdfRenderer = createReceiptPdfRenderer(null);
