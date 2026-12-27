import { Platform } from 'react-native';
import { checkedCsv, MAX_CSV_BYTES, readCamtText, readOfxText, statementFileFormat, type BankStatementFileFormat } from './filePolicy';
import { readPickedDocument } from './nativeFiles';

export const canPickCsvFiles = true;
export type PickedCsvFile = { name: string; text: string };
export type PickedStatementFile = PickedCsvFile & { format?: BankStatementFileFormat };
const csvTypes = ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel', 'application/csv'];

export async function pickCsvFile(): Promise<PickedCsvFile | null> {
  return readPickedDocument({
    // Android providers can report an exported .csv as generic data. The
    // filename, file size and decoded text are checked independently below.
    types: [...csvTypes, ...(Platform.OS === 'android' ? ['application/octet-stream'] : [])],
    limit: MAX_CSV_BYTES,
    kind: 'csv',
  }, async (copy, { name }) => {
    const text = await copy.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
    return { name, text: checkedCsv(name, text) };
  });
}

export async function pickStatementFile(): Promise<PickedStatementFile | null> {
  // Some providers report these statements as generic data or as an unknown
  // UTI. Check the extension and contents of the private copy.
  const types = Platform.OS === 'android' ? [...csvTypes, 'application/xml', 'text/xml', 'application/ofx',
    'application/x-ofx', 'application/vnd.intu.qfx', 'application/x-qfx',
    'application/vnd.intu.qbo', 'application/qbo', 'application/x-qbo', 'application/octet-stream'] : ['*/*'];
  return readPickedDocument({ types, limit: MAX_CSV_BYTES, kind: 'statement' }, async (copy, { name }) => {
    const format = statementFileFormat(name);
    if (format === 'csv') {
      const text = await copy.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
      return { name, text: checkedCsv(name, text) };
    }
    const bytes = await copy.bytes().catch(() => { throw new Error('Could not read the selected statement file.'); });
    return { name: `statement.${format}`, format, text: format === 'camt' ? readCamtText(bytes) : readOfxText(bytes) };
  });
}
