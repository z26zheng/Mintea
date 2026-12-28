import { requireOptionalNativeModule } from 'expo';
import { receiptOcrEnabled } from './receiptAvailability';
import { createReceiptTextReader, type NativeReceiptText } from './receiptScanData';

export { canReadReceiptImage } from './receiptScanData';

export const receiptTextReader = createReceiptTextReader(
  receiptOcrEnabled ? requireOptionalNativeModule<NativeReceiptText>('MinteaReceiptText') : null,
);
