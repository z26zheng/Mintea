import { requireOptionalNativeModule } from 'expo';
import { createReceiptTextReader, type NativeReceiptText } from './receiptScanData';

export { canReadReceiptImage } from './receiptScanData';

export const receiptTextReader = createReceiptTextReader(
  requireOptionalNativeModule<NativeReceiptText>('MinteaReceiptText'),
);
