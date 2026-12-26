import { saveTextFile } from '../../lib/saveFile';

export async function saveInvestmentStatement(filename: string, csv: string, isCurrent: () => boolean) {
  if (isCurrent()) await saveTextFile(filename, csv, 'text/csv', isCurrent);
}
