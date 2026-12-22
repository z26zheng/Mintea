import type { PickedCsvFile } from './pickCsvFile';
import { MAX_CSV_BYTES } from './filePolicy';

export const canPickCsvFiles = true;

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
      if (file.size > MAX_CSV_BYTES) {
        reject(new Error('Choose a CSV file up to 10 MB or split it into smaller files.'));
        return;
      }
      void file.text().then((text) => resolve({ name: file.name, text }), () => {
        reject(new Error('Could not read the selected file.'));
      });
    }, { once: true });
    try {
      input.click();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
