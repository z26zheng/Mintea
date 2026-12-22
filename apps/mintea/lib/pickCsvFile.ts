import { checkedCsv, MAX_CSV_BYTES } from './filePolicy';
import { readPickedDocument } from './nativeFiles';

export const canPickCsvFiles = true;
export type PickedCsvFile = { name: string; text: string };

export async function pickCsvFile(): Promise<PickedCsvFile | null> {
  return readPickedDocument({
    // Some statement providers report .csv as plain text or spreadsheet data.
    types: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel', 'application/csv'],
    limit: MAX_CSV_BYTES,
    kind: 'csv',
  }, async (copy, { name }) => {
    const text = await copy.text().catch(() => { throw new Error('Could not read the selected CSV file.'); });
    return { name, text: checkedCsv(name, text) };
  });
}
