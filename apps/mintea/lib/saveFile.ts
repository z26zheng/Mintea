import { sharePrivateFile } from './nativeFiles';
import type { FileHandoff, FileVerification } from './fileHandoff';

export const canSaveFiles = true;

export async function saveTextFile(filename: string, contents: string, mimeType = 'text/csv',
  isCurrent?: () => boolean, verifyBeforeHandoff?: FileVerification, handoff?: FileHandoff) {
  return sharePrivateFile(filename, contents, mimeType, { isCurrent, verifyBeforeHandoff, handoff });
}
