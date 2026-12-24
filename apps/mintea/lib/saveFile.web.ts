import { downloadWebFile } from './webDownload';

export const canSaveFiles = true;

export async function saveTextFile(filename: string, contents: string, mimeType = 'text/csv',
  isCurrent?: () => boolean, verifyBeforeHandoff?: () => Promise<void>) {
  if (isCurrent && !isCurrent()) return false;
  if (verifyBeforeHandoff) await verifyBeforeHandoff();
  if (isCurrent && !isCurrent()) return false;
  const blob = new Blob([contents], { type: `${mimeType};charset=utf-8` });
  return downloadWebFile(filename, blob, isCurrent);
}
