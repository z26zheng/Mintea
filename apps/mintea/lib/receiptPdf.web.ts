import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { version } from 'pdfjs-dist/package.json';

type Reader = typeof import('pdfjs-dist');

export function loadReceiptPdf(file: Blob, onReady: (pdf: PDFDocumentProxy) => void, onError: () => void) {
  const base = new URL('/static/pdfjs/' + version + '/', window.location.origin).href;
  let task: ReturnType<Reader['getDocument']> | undefined;
  let disposed = false;
  async function load() {
    const [reader, data]: [Reader, ArrayBuffer] = await Promise.all([
      import(/* @metro-ignore */ base + 'pdf.js'), file.arrayBuffer(),
    ]);
    if (disposed) return;
    reader.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.js';
    task = reader.getDocument({
      data, verbosity: reader.VerbosityLevel.ERRORS,
      cMapUrl: base + 'cmaps/', iccUrl: base + 'iccs/', standardFontDataUrl: base + 'standard_fonts/',
      wasmUrl: base + 'wasm/', useWorkerFetch: true, disableWorkerRendering: true,
      maxImageSize: 16_777_216, canvasMaxAreaInBytes: 64 * 1024 * 1024, stopAtErrors: true,
    });
    const pdf = await task.promise;
    if (!disposed) onReady(pdf);
  }
  void load().catch(() => { if (!disposed) onError(); });
  return () => {
    disposed = true;
    void task?.destroy().catch(() => {});
  };
}

// Render a single bounded canvas. Never run document actions, launch links or
// insert PDF content as markup. A late page must not reach the next reader.
export function renderReceiptPage(pdf: PDFDocumentProxy, number: number, canvas: HTMLCanvasElement,
  ready: () => void, textReady: (text: string) => void, onError: () => void,
) {
  let disposed = false;
  let task: RenderTask | undefined;
  async function render() {
    const page = await pdf.getPage(number);
    if (disposed) return;
    const size = page.getViewport({ scale: 1 });
    const scale = 1800 / Math.max(size.width, size.height);
    if (!(scale > 0 && Number.isFinite(scale))) throw new Error('Invalid receipt dimensions.');
    const viewport = page.getViewport({ scale });
    if (![viewport.width, viewport.height].every((value) => value > 0 && value <= 1801)) {
      throw new Error('Invalid receipt dimensions.');
    }
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    task = page.render({ canvas, viewport });
    await task.promise;
    if (disposed) return;
    ready();
    // Scanned receipts have no text layer. Text extraction must not prevent
    // a reader from viewing a successfully rendered image.
    const content = await page.getTextContent().catch(() => null);
    if (disposed) return;
    page.cleanup();
    if (!content) return;
    const text = content.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
    if (text) textReady(text);
  }
  void render().catch(() => { if (!disposed) onError(); });
  return () => {
    disposed = true;
    task?.cancel();
    canvas.width = canvas.height = 0;
  };
}
