import { receiptFileSizeLimit, receiptFileTypes, type ReceiptContentType } from '@mintea/core';
import type { PickedReceiptFile } from './receiptFile';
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

export function pickReceiptFile(): Promise<PickedReceiptFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = [...Object.keys(receiptFileTypes), '.jpg', '.jpeg', '.png', '.pdf'].join(',');
    input.hidden = true;
    document.body.appendChild(input);

    input.addEventListener('cancel', () => {
      input.remove();
      resolve(null);
    }, { once: true });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      void readSelection(file).then(resolve, reject);
    }, { once: true });

    try {
      input.click();
    } catch {
      input.remove();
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

export async function saveReceiptFile(filename: string, file: Blob, contentType: ReceiptContentType, isCurrent?: () => boolean) {
  const download = await checkedDownload(file, contentType);
  if (isCurrent && !isCurrent()) return;
  const url = URL.createObjectURL(download);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export async function prepareReceiptView(file: Blob, contentType: ReceiptContentType) {
  const url = URL.createObjectURL(await checkedDownload(file, contentType));
  let opened = false;
  return {
    imageUri: contentType === 'application/pdf' ? undefined : url,
    openDocument: contentType === 'application/pdf' ? () => {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      try {
        link.click();
        opened = true;
      } finally {
        link.remove();
      }
    } : undefined,
    dispose: () => {
      if (opened) window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      else URL.revokeObjectURL(url);
    },
  };
}
