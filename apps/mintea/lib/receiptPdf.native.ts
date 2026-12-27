import { requireOptionalNativeModule } from 'expo';
import { createReceiptPdfRenderer, type NativeReceiptPdf } from './receiptPdfRenderer';

export type { ReceiptPdfPage } from './receiptPdfRenderer';
export const receiptPdfRenderer = createReceiptPdfRenderer(requireOptionalNativeModule<NativeReceiptPdf>('MinteaReceiptText'));
