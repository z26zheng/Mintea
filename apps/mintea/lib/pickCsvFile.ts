import { Platform } from 'react-native';
import { checkedCsv, MAX_CSV_BYTES } from './filePolicy';
import { readPickedDocument } from './nativeFiles';

export const canPickCsvFiles = true;
export type PickedCsvFile = { name: string; text: string };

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
