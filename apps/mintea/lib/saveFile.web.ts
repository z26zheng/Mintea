export const canSaveFiles = true;

export async function saveTextFile(filename: string, contents: string, mimeType = 'text/csv',
  isCurrent?: () => boolean, verifyBeforeHandoff?: () => Promise<void>) {
  if (isCurrent && !isCurrent()) return false;
  if (verifyBeforeHandoff) await verifyBeforeHandoff();
  if (isCurrent && !isCurrent()) return false;
  const url = URL.createObjectURL(new Blob([contents], { type: `${mimeType};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
    return true;
  } finally {
    link.remove();
    // Some browsers consume the object URL asynchronously after the click.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
