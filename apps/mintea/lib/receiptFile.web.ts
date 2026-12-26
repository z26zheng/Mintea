import { downloadWebFile } from './webDownload';
import { receiptFileSizeLimit, receiptFileTypes, type ReceiptContentType } from '@mintea/core';
import type { CameraRequestState, PickedReceiptFile, ReceiptSource } from './receiptFile';
import { prepareFileHandoff, type FileHandoff, type FileVerification } from './fileHandoff';
import { checkFileSize, receiptFormat } from './filePolicy';

export const canUseReceiptFiles = true;
export const canCaptureReceipt = false;

async function readSelection(file: File): Promise<PickedReceiptFile> {
  checkFileSize(file.size, receiptFileSizeLimit, 'receipt');
  const bytes = await file.arrayBuffer().catch(() => {
    throw new Error('Could not read the selected receipt.');
  });
  const contentType = receiptFormat(new Uint8Array(bytes), file.type);
  return { file, name: file.name, contentType };
}

export function pickReceiptFile(_source?: ReceiptSource, _cameraRequestState?: () => CameraRequestState,
  signal?: AbortSignal): Promise<PickedReceiptFile | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = [...Object.keys(receiptFileTypes), '.jpg', '.jpeg', '.png', '.pdf'].join(',');
    input.hidden = true;
    document.body.appendChild(input);

    function cleanup() {
      input.remove();
      signal?.removeEventListener('abort', cancel);
    }
    function cancel() {
      cleanup();
      resolve(null);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    input.addEventListener('cancel', cancel, { once: true });
    input.addEventListener('change', () => {
      if (signal?.aborted) return;
      const file = input.files?.[0];
      input.remove();
      if (!file) { cancel(); return; }
      void readSelection(file).then(resolve, reject).finally(cleanup);
    }, { once: true });

    try {
      input.click();
    } catch {
      cleanup();
      reject(new Error('Could not open the file chooser.'));
    }
  });
}

async function checkedDownload(file: Blob, contentType: ReceiptContentType): Promise<Blob> {
  checkFileSize(file.size, receiptFileSizeLimit, 'receipt');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (receiptFormat(bytes) !== contentType) throw new Error('The receipt download does not match its saved format.');
  return file.slice(0, file.size, contentType);
}

export async function saveReceiptFile(filename: string, file: Blob, contentType: ReceiptContentType,
  isCurrent?: () => boolean, verifyBeforeHandoff?: FileVerification, handoff?: FileHandoff) {
  const current = handoff ? () => !handoff.signal.aborted && isCurrent?.() !== false : isCurrent;
  if (handoff && current?.() === false) return false;
  const download = await checkedDownload(file, contentType);
  if (current?.() === false) return false;
  if (verifyBeforeHandoff) await prepareFileHandoff(verifyBeforeHandoff, handoff);
  return downloadWebFile(filename, download, current, handoff?.onHandoff);
}

export async function prepareReceiptView(file: Blob, contentType: ReceiptContentType) {
  const download = await checkedDownload(file, contentType);
  // A PDF opened in a new browser tab outlives sign-out. Pass the verified
  // bytes only to the in-app viewer and leave Download as an explicit action.
  if (contentType === 'application/pdf') return { pdfFile: download };
  const imageUri = URL.createObjectURL(download);
  return { imageUri, dispose: () => URL.revokeObjectURL(imageUri) };
}
