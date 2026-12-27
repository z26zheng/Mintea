import { withBrowserAuthLock } from './webAuthStorage';

/** Preparing a file can take time. Hold the credential lock only for the
 * last synchronous check and browser click, never during data fetching. */
export async function downloadWebFile(filename: string, contents: Blob, isCurrent?: () => boolean, onHandoff?: () => void) {
  if (isCurrent && !isCurrent()) return false;
  const link = document.createElement('a');
  const url = URL.createObjectURL(contents);
  let started = false;
  try {
    link.href = url;
    link.download = filename;
    const handoff = () => {
      if (isCurrent && !isCurrent()) return false;
      document.body.appendChild(link);
      try {
        link.click();
        started = true;
        onHandoff?.();
        return true;
      } finally {
        link.remove();
      }
    };
    // Generic templates have no private records or session dependency.
    return isCurrent ? await withBrowserAuthLock(handoff) : handoff();
  } finally {
    // Some browsers consume the URL asynchronously after the click.
    if (started) window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    else URL.revokeObjectURL(url);
  }
}
