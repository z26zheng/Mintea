import { downloadWebFile } from './webDownload';
import { prepareFileHandoff, type FileHandoff, type FileVerification } from './fileHandoff';

export const canSaveFiles = true;

export async function saveTextFile(filename: string, contents: string, mimeType = 'text/csv',
  isCurrent?: () => boolean, verifyBeforeHandoff?: FileVerification, handoff?: FileHandoff) {
  const current = handoff ? () => !handoff.signal.aborted && (isCurrent?.() ?? true) : isCurrent;
  if (current && !current()) return false;
  if (verifyBeforeHandoff) await prepareFileHandoff(verifyBeforeHandoff, handoff);
  if (current && !current()) return false;
  const blob = new Blob([contents], { type: `${mimeType};charset=utf-8` });
  return downloadWebFile(filename, blob, current, handoff?.onHandoff);
}
