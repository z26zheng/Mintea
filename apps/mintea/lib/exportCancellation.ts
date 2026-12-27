/** React Native's AbortSignal has 'aborted' but may lack throwIfAborted and reason. */
export function checkExportActive(signal: AbortSignal) {
  if (!signal.aborted) return;
  throw signal.reason ?? Object.assign(new Error('Export cancelled.'), { name: 'AbortError' });
}
