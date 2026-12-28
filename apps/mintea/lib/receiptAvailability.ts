// Keep the picker and recognition module out of this launch even if a
// previous build profile still supplies both switches. Review separately.
const fileIntakeApproved: boolean = false;
const recognitionApproved: boolean = false;
export const receiptUploadsEnabled = fileIntakeApproved && process.env.EXPO_PUBLIC_MINTEA_RECEIPT_UPLOADS === 'true';
export const receiptOcrEnabled = recognitionApproved && process.env.EXPO_PUBLIC_MINTEA_RECEIPT_OCR === 'true';
