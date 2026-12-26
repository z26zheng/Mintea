import type { PickedCsvFile, PickedStatementFile } from './pickCsvFile';
import { checkedCsv, checkFileSize, MAX_CSV_BYTES, readCamtText, readOfxText, statementFileFormat } from './filePolicy';

export const canPickCsvFiles = true;

async function readSelection(file: File): Promise<PickedCsvFile> {
  checkFileSize(file.size, MAX_CSV_BYTES, 'csv');
  const text = await file.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
  // Blob.text() replaces malformed UTF-8 with U+FFFD. Reject it before previewing any rows.
  return { name: file.name, text: checkedCsv(file.name, text) };
}

function pickFile<T>(accept: string, read: (file: File) => Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.hidden = true;
    document.body.appendChild(input);

    const cleanup = () => input.remove();
    input.addEventListener('cancel', () => { cleanup(); resolve(null); }, { once: true });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) { resolve(null); return; }
      void read(file).then(resolve, reject);
    }, { once: true });
    try {
      input.click();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function pickCsvFile(): Promise<PickedCsvFile | null> {
  return pickFile('.csv,text/csv', readSelection);
}

export function pickStatementFile(): Promise<PickedStatementFile | null> {
  return pickFile('.csv,.ofx,.qfx,.qbo,.xml,.camt,text/csv,application/xml,text/xml', async (file) => {
    const format = statementFileFormat(file.name);
    if (format === 'csv') return readSelection(file);
    checkFileSize(file.size, MAX_CSV_BYTES, 'statement');
    const buffer = await file.arrayBuffer().catch(() => { throw new Error('Could not read the selected statement file.'); });
    const bytes = new Uint8Array(buffer);
    return { name: `statement.${format}`, format, text: format === 'camt' ? readCamtText(bytes) : readOfxText(bytes) };
  });
}
