// Storage and page restoration callbacks run outside React events. Commit the
// exit before the browser can paint another frame with the previous ledger.
const { flushSync } = require('react-dom') as { flushSync(commit: () => void): void };

export function commitSessionExit(commit: () => void) {
  flushSync(commit);
}
