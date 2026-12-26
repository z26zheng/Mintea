import { MAX_RECEIPT_PASTE_CHARS, MAX_RECEIPT_PASTE_LINES, receiptFileSizeLimit } from '@mintea/core';
import { receiptFormat } from './filePolicy';

export type ReceiptScanImage = { file: Blob | ArrayBuffer; contentType: string };
export type ReceiptScanPicture = { uri: string; width: number; height: number };
export type ReceiptScanResult = { text: string; picture?: ReceiptScanPicture };
export type NativeReceiptText = {
  available: boolean;
  recognize(bytes: Uint8Array): Promise<unknown>;
  recognizeWithPicture?(bytes: Uint8Array): Promise<unknown>;
};

type Line = { text: string; x: number; y: number; width: number; height: number };

const maxRegions = 300;
const maxPictureEdge = 2400;
const maxPictureBytes = 2 * 1024 * 1024;
const unavailable = 'On-device picture reading is unavailable in this build.';
const scanFailed = 'Could not read item prices. Try a clearer picture or enter the prices yourself.';

function position(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -0.1 && value <= 1.1;
}

function length(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1.2;
}

function readLine(region: unknown): Line {
  if (!region || typeof region !== 'object') throw new Error(scanFailed);
  const { text, x, y, width, height } = region as Record<string, unknown>;
  if (typeof text !== 'string' || text.length > MAX_RECEIPT_PASTE_CHARS || !position(x) || !position(y) ||
    !length(width) || !length(height)) throw new Error(scanFailed);
  // Preserve grouping evidence (including malformed groups) inside numbers.
  // Elsewhere OCR spacing must not turn “Grand total” into a purchasable item.
  const normalized = text.replace(/\s+/gu, (space: string, start: number) =>
    /[\u00a0\u202f]/.test(space) && /\p{Nd}/u.test(text[start - 1] ?? '') &&
    /\p{Nd}/u.test(text[start + space.length] ?? '') ? space : ' ');
  return { text: normalized.trim(), x, y, width, height };
}

function overlapsRow(line: Line, anchor: Line) {
  const overlap = Math.min(line.y + line.height, anchor.y + anchor.height) - Math.max(line.y, anchor.y);
  const distance = Math.abs(line.y + line.height / 2 - anchor.y - anchor.height / 2);
  return overlap >= Math.min(line.height, anchor.height) * 0.55 && distance <= Math.max(line.height, anchor.height) * 0.45;
}

/** Rejoin left-hand labels and right-hand prices without inventing or correcting amounts. */
export function receiptTextFromRegions(input: unknown): string {
  if (!Array.isArray(input) || input.length > maxRegions) throw new Error(scanFailed);
  const regions = input.map(readLine).filter(({ text }) => text).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Line[][] = [];
  for (const line of regions) {
    const row = rows.findLast(([anchor]) => overlapsRow(line, anchor!));
    if (row) row.push(line);
    else rows.push([line]);
  }
  const text = rows.map((row) => row.sort((a, b) => a.x - b.x).map((line) => line.text).join(' ')).join('\n');
  if (!text || rows.length > MAX_RECEIPT_PASTE_LINES || text.length > MAX_RECEIPT_PASTE_CHARS) throw new Error(scanFailed);
  return text;
}

export function canReadReceiptImage(image: ReceiptScanImage): boolean {
  return image.file instanceof ArrayBuffer && image.file.byteLength > 0 && image.file.byteLength <= receiptFileSizeLimit &&
    (image.contentType === 'image/jpeg' || image.contentType === 'image/png');
}

function pictureDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= maxPictureEdge;
}

function readPicture(input: unknown): ReceiptScanPicture | undefined {
  if (!input || typeof input !== 'object') return;
  const { base64, width, height } = input as Record<string, unknown>;
  if (!pictureDimension(width) || !pictureDimension(height) || typeof base64 !== 'string' ||
    base64.length < 8 || base64.length > Math.ceil(maxPictureBytes / 3) * 4 || base64.length % 4 ||
    !base64.startsWith('/9j/')) return;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if (base64.length / 4 * 3 - padding > maxPictureBytes || /[^A-Za-z0-9+/]/.test(base64.slice(0, base64.length - padding))) return;
  return { uri: `data:image/jpeg;base64,${base64}`, width, height };
}

export function createReceiptTextReader(native: NativeReceiptText | null) {
  const available = native?.available === true;
  let queue = Promise.resolve();

  async function recognize(image: ReceiptScanImage, isCurrent: () => boolean): Promise<ReceiptScanResult | null> {
    if (!isCurrent()) return null;
    if (!available || !native) throw new Error(unavailable);
    if (!canReadReceiptImage(image) || !(image.file instanceof ArrayBuffer)) {
      throw new Error('Choose a JPEG or PNG receipt up to 5 MB.');
    }
    try {
      const bytes = new Uint8Array(image.file);
      if (receiptFormat(bytes, image.contentType) !== image.contentType) throw new Error(scanFailed);
      // The local module accepts bytes, never a URI, and never uses an upload client.
      if (!native.recognizeWithPicture) {
        const regions = await native.recognize(bytes);
        return isCurrent() ? { text: receiptTextFromRegions(regions) } : null;
      }
      const response = await native.recognizeWithPicture(bytes);
      if (!isCurrent()) return null;
      if (!response || typeof response !== 'object') throw new Error(scanFailed);
      const { regions, picture } = response as Record<string, unknown>;
      const text = receiptTextFromRegions(regions);
      const source = readPicture(picture);
      return source ? { text, picture: source } : { text };
    } catch {
      if (!isCurrent()) return null;
      throw new Error(scanFailed);
    }
  }

  function read(image: ReceiptScanImage, isCurrent = () => true) {
    // The native reader is shared by every receipt scene. An interrupted
    // request can release its UI while the native operation is still running.
    const task = queue.then(() => recognize(image, isCurrent));
    queue = task.then(() => {}, () => {});
    return task;
  }

  return { available, read };
}
