// The browser implementation flushes a cross-tab exit before the next paint.
export function commitSessionExit(commit: () => void) {
  commit();
}
