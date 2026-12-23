import { sharePrivateFile } from './nativeFiles';

export const canSaveFiles = true;

export async function saveTextFile(filename: string, contents: string, mimeType = 'text/csv',
  isCurrent?: () => boolean, verifyBeforeHandoff?: () => Promise<void>) {
  return sharePrivateFile(filename, contents, mimeType, { isCurrent, verifyBeforeHandoff });
}
