import { Platform } from 'react-native';
import { checkedCsv, MAX_CSV_BYTES, readOfxText, statementFileFormat } from './filePolicy';
import { readPickedDocument } from './nativeFiles';

export const canPickCsvFiles = true;
export type PickedCsvFile = { name: string; text: string };
export type PickedStatementFile = PickedCsvFile & { format?: 'ofx' | 'qfx' };

export async function pickCsvFile(): Promise<PickedCsvFile | null> {
  return readPickedDocument({
    // Android providers can report an exported .csv as generic data. The
    // filename, file size and decoded text are checked independently below.
    types: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel', 'application/csv',
      ...(Platform.OS === 'android' ? ['application/octet-stream'] : [])],
    limit: MAX_CSV_BYTES,
    kind: 'csv',
  }, async (copy, { name }) => {
    const text = await copy.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
    return { name, text: checkedCsv(name, text) };
  });
}

export async function pickStatementFile(): Promise<PickedStatementFile | null> {
  // Providers often give OFX/QFX an unknown MIME type or UTI. Validate the
  // extension and content after picking one app-owned, size-checked copy.
  return readPickedDocument({ types: ['*/*'], limit: MAX_CSV_BYTES, kind: 'statement' }, async (copy, { name }) => {
    const format = statementFileFormat(name);
    if (format === 'csv') {
      const text = await copy.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
      return { name, text: checkedCsv(name, text) };
    }
    const bytes = await copy.bytes().catch(() => { throw new Error('Could not read the selected statement file.'); });
    return { name: `statement.${format}`, format, text: readOfxText(bytes) };
  });
}
