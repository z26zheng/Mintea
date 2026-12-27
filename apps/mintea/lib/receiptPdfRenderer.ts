export type ReceiptPdfPage = { uri: string; width: number; height: number; pageCount: number };

export type NativeReceiptPdf = {
  renderPdfPage?(base64: string, pageNumber: number): Promise<unknown>;
};

const maxPdfBytes = 5 * 1024 * 1024;
const maxJpegBytes = 2 * 1024 * 1024;
const maxEdge = 1800;
const unavailable = 'PDF preview is unavailable in this build.';
const failed = 'Could not preview this PDF.';

function base64Size(input: unknown, limit: number): number | undefined {
  if (typeof input !== 'string' || !input.length || input.length % 4 || input.length > 4 * Math.ceil(limit / 3)) return;
  const padding = input.endsWith('==') ? 2 : input.endsWith('=') ? 1 : 0;
  const size = input.length / 4 * 3 - padding;
  if (size <= limit && !/[^A-Za-z0-9+/]/.test(input.slice(0, input.length - padding))) return size;
}

function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error(failed));
    reader.onerror = fail;
    reader.onabort = fail;
    reader.onload = () => {
      const url = reader.result;
      const separator = typeof url === 'string' && url.startsWith('data:') ? url.indexOf(';base64,') : -1;
      if (separator === -1 || typeof url !== 'string') return fail();
      const base64 = url.slice(separator + ';base64,'.length);
      if (base64Size(base64, maxPdfBytes) !== file.size || !base64.startsWith('JVBERi0')) return fail();
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

function pageFromNative(input: unknown, pageNumber: number): ReceiptPdfPage {
  if (!input || typeof input !== 'object') throw new Error(failed);
  const { base64, width, height, pageCount } = input as Record<string, unknown>;
  const validEdge = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= maxEdge;
  if (!validEdge(width) || !validEdge(height) || typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount) ||
    pageCount < pageNumber || pageCount > 2_147_483_647 || typeof base64 !== 'string' || !base64.startsWith('/9j/') ||
    !base64Size(base64, maxJpegBytes)) throw new Error(failed);
  return { uri: `data:image/jpeg;base64,${base64}`, width, height, pageCount };
}

export function createReceiptPdfRenderer(native: NativeReceiptPdf | null) {
  let queue = Promise.resolve();
  function render(file: Blob, pageNumber: number, isCurrent = () => true): Promise<ReceiptPdfPage | null> {
    const task = queue.then(async () => {
      if (!isCurrent()) return null;
      if (!native?.renderPdfPage) throw new Error(unavailable);
      if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > maxPdfBytes ||
        !Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 2_147_483_647) throw new Error(failed);
      try {
        const base64 = await readBase64(file);
        if (!isCurrent()) return null;
        const result = await native.renderPdfPage(base64, pageNumber);
        return isCurrent() ? pageFromNative(result, pageNumber) : null;
      } catch {
        if (!isCurrent()) return null;
        throw new Error(failed);
      }
    });
    // A new page does not allocate a second native bitmap while the first
    // finishes. A retired request is dropped before reading its Blob.
    queue = task.then(() => {}, () => {});
    return task;
  }
  return { available: typeof native?.renderPdfPage === 'function', render };
}
