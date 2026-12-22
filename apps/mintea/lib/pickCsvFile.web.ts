import type { PickedCsvFile } from './pickCsvFile';
import { checkedCsv, checkFileSize, MAX_CSV_BYTES } from './filePolicy';

export const canPickCsvFiles = true;

async function readSelection(file: File): Promise<PickedCsvFile> {
  checkFileSize(file.size, MAX_CSV_BYTES, 'csv');
  const text = await file.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
  // Blob.text() replaces malformed UTF-8 with U+FFFD. Reject it before previewing any rows.
  return { name: file.name, text: checkedCsv(file.name, text) };
}

export function pickCsvFile(): Promise<PickedCsvFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.hidden = true;
    document.body.appendChild(input);

    const cleanup = () => input.remove();
    input.addEventListener('cancel', () => { cleanup(); resolve(null); }, { once: true });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) { resolve(null); return; }
      void readSelection(file).then(resolve, reject);
    }, { once: true });
    try {
      input.click();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
