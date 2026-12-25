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

export function checkFileSize(size: number, limit: number, kind: 'csv' | 'receipt' | 'statement') {
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Choose a file with content.');
  if (size > limit) throw new Error(kind === 'csv'
    ? 'Choose a CSV file up to 10 MB or split it into smaller files.'
    : kind === 'statement' ? 'Choose a statement file up to 10 MB or export a shorter date range.' : 'Receipt files can be up to 5 MB.');
}

export function checkedCsv(name: string, text: string): string {
  if (!/\.csv$/i.test(name) || !text.trim() || text.includes('\0') || text.includes('\uFFFD')) {
    throw new Error('Choose a readable UTF-8 CSV file with a header row.');
  }
  return text.replace(/^\uFEFF/, '');
}

export type BankStatementFileFormat = 'ofx' | 'qfx' | 'qbo' | 'camt';

export function statementFileFormat(name: string): 'csv' | BankStatementFileFormat {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (name.includes('.')) {
    if (extension === 'xml' || extension === 'camt') return 'camt';
    if (extension === 'csv' || extension === 'ofx' || extension === 'qfx' || extension === 'qbo') return extension;
  }
  throw new Error('Choose a CSV, OFX, QFX, QBO or CAMT.053 bank statement file.');
}

const windows1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

function ofxEncoding(label: string | undefined) {
  if (!label) return undefined;
  if (['ascii', 'us-ascii', 'usascii'].includes(label)) return 'ascii';
  if (['utf-8', 'utf8', '65001'].includes(label)) return 'utf-8';
  if (['1252', 'cp1252', 'windows-1252'].includes(label)) return 'windows-1252';
  if (['latin1', 'iso-8859-1', '28591'].includes(label)) return 'iso-8859-1';
  return null;
}

export function readOfxText(bytes: Uint8Array) {
  const error = () => new Error('Could not read the OFX, QFX or QBO text. Download a UTF-8, Windows-1252 or CSV export.');
  const prefix = String.fromCharCode(...bytes.subarray(0, 1024)).split(/<OFX\s*>/i)[0]!;
  const charsetLabel = /^CHARSET:[^\S\r\n]*([^\s]+)/im.exec(prefix)?.[1]?.toLowerCase();
  const legacyLabel = /^ENCODING:[^\S\r\n]*([^\s]+)/im.exec(prefix)?.[1]?.toLowerCase();
  const charset = charsetLabel === 'none' ? undefined : ofxEncoding(charsetLabel);
  const legacy = legacyLabel === 'unicode' ? 'utf-8' : ofxEncoding(legacyLabel);
  const xml = ofxEncoding(/<\?xml\s+[^?]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/i.exec(prefix)?.[1]?.toLowerCase());
  // OFX 1.x uses USASCII as the envelope for legacy code pages. A more
  // specific CHARSET is authoritative there, as in USASCII with CHARSET 1252.
  if (charset === null || legacy === null || xml === null ||
      (charset && legacy && legacy !== 'ascii' && legacy !== charset) ||
      (xml && (charset || legacy))) throw error();
  const encoding = xml ?? charset ?? legacy ?? 'utf-8';
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (utf8Bom && encoding !== 'utf-8') throw error();
  if (encoding === 'windows-1252' || encoding === 'iso-8859-1') {
    const chunks: string[] = [];
    for (let start = 0; start < bytes.length; start += 8192) {
      chunks.push(Array.from(bytes.subarray(start, start + 8192), (byte) =>
        byte >= 128 && byte < 160 && encoding !== 'iso-8859-1' ? windows1252[byte - 128]! : String.fromCharCode(byte)).join(''));
    }
    const text = chunks.join('');
    if (/[\u0000\u0080-\u009f]/.test(text)) throw error();
    return text;
  }
  if (encoding === 'ascii' && bytes.some((byte) => byte > 0x7f)) throw error();
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0') || text.includes('\uFFFD')) throw error();
    return text;
  } catch {
    throw error();
  }
}

export function readCamtText(bytes: Uint8Array) {
  const error = () => new Error('Could not read this CAMT.053 file as UTF-8. Download a UTF-8 statement or a CSV export.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw error();
  }
  if (!text.trim() || /[\u0000\uFFFD]/.test(text)) throw error();
  return text;
}

const formats = {
  'text/csv': { extension: 'csv', UTI: 'public.comma-separated-values-text' },
  'text/calendar': { extension: 'ics', UTI: 'com.apple.ical.ics' },
  'text/plain': { extension: 'txt', UTI: 'public.plain-text' },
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
