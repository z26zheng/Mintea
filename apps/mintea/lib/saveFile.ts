import { Platform } from 'react-native';
import { downloadWebFile } from './webDownload';

/** Thrown when there is no way to hand the user a file on this platform. */
export class FileSaveUnsupportedError extends Error {
  constructor() {
    super('Exporting is only available in the web app right now.');
    this.name = 'FileSaveUnsupportedError';
  }
}

export const canSaveFiles = Platform.OS === 'web';

/**
 * Hands a generated file to the user.
 *
 * Web only for now. The native route needs expo-file-system to write into the
 * cache and expo-sharing to surface a share sheet, and neither is installed —
 * adding them means a native rebuild, so rather than ship a path that would
 * fail the first time someone tapped it, native says so plainly and the button
 * is disabled with an explanation.
 */
export async function saveTextFile(
  filename: string,
  contents: string,
  isCurrent: () => boolean,
  mimeType = 'text/csv',
): Promise<boolean> {
  if (!canSaveFiles) throw new FileSaveUnsupportedError();

  const blob = new Blob([contents], { type: `${mimeType};charset=utf-8` });
  return downloadWebFile(filename, blob, isCurrent);
}
