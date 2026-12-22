import type { ReceiptContentType } from '@mintea/core';

export const MAX_CSV_BYTES = 10 * 1024 * 1024;
const signatures: Record<ReceiptContentType, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
};

export function receiptFormat(bytes: Uint8Array, announced?: string): ReceiptContentType {
  const type = (Object.keys(signatures) as ReceiptContentType[]).find((key) => {
    const prefix = signatures[key];
    return bytes.length > prefix.length && prefix.every((byte, index) => bytes[index] === byte);
  });
  const mime = announced?.trim().toLowerCase();
  if (!type || (mime && mime !== 'application/octet-stream' && mime !== type && !(type === 'image/jpeg' && mime === 'image/jpg'))) {
    throw new Error('Choose a JPEG, PNG, or PDF that matches its file type.');
  }
  return type;
}

export function checkFileSize(size: number, limit: number, kind: 'csv' | 'receipt') {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Choose a file with content.');
  if (size > limit) throw new Error(kind === 'csv'
    ? 'Choose a CSV file up to 10 MB or split it into smaller files.'
    : 'Receipt files can be up to 5 MB.');
}

export function checkedCsv(name: string, text: string): string {
  if (!/\.csv$/i.test(name) || !text.trim() || text.includes('\0') || text.includes('\uFFFD')) {
    throw new Error('Choose a readable UTF-8 CSV file with a header row.');
  }
  return text.replace(/^\uFEFF/, '');
}

const formats = {
  'text/csv': { extension: 'csv', UTI: 'public.comma-separated-values-text' },
  'text/calendar': { extension: 'ics', UTI: 'com.apple.ical.ics' },
  'application/json': { extension: 'json', UTI: 'public.json' },
  'application/pdf': { extension: 'pdf', UTI: 'com.adobe.pdf' },
  'image/jpeg': { extension: 'jpg', UTI: 'public.jpeg' },
  'image/png': { extension: 'png', UTI: 'public.png' },
} as const;

/** FileProvider and the share sheet must receive an app-generated basename. */
export function shareOptions(name: string, mime: string) {
  if (!Object.hasOwn(formats, mime)) throw new Error('Unsupported export format.');
  const format = formats[mime as keyof typeof formats];
  if (!/^(mintea-[a-zA-Z0-9-]+|receipt)\.[a-z]+$/.test(name) || !name.endsWith('.' + format.extension)) {
    throw new Error('Invalid export filename.');
  }
  return { mimeType: mime, UTI: format.UTI, dialogTitle: 'Save or share a copy' };
}

// Expo gives DocumentPicker copies a UUID followed by the original file extension.
// iOS appends a period even when there is no extension, and may URI-encode it.
const documentCopy = /^DocumentPicker\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.([^/?#\\]*))?$/i;

/** Never delete a file from the user's library, document provider or other app. */
export function ownsPickerCopy(uri: string, cache: string): boolean {
  const root = cache.replace(/\/+$/, '') + '/';
  if (!root.startsWith('file:///') || !uri.startsWith(root)) return false;
  const path = uri.slice(root.length);
  if (path.startsWith('DocumentPicker/')) {
    const match = documentCopy.exec(path);
    if (!match) return false;
    try {
      const extension = decodeURIComponent(match[1] ?? '');
      return !/[/\\%\u0000-\u001f\u007f]/.test(extension);
    } catch {
      return false;
    }
  }
  return /^(?:(?:ImagePicker|ImageManipulator)\/[a-zA-Z0-9_-]+|[a-fA-F0-9-]{36})(?:\.[a-zA-Z0-9_-]+)?$/.test(path);
}
