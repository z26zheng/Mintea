import { sharePrivateFile } from '../../lib/nativeFiles';

export function saveInvestmentStatement(filename: string, csv: string, isCurrent: () => boolean) {
  return sharePrivateFile(filename, csv, 'text/csv', { isCurrent });
}
