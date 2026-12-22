import type { Href, ImperativeRouter } from 'expo-router';

// These modal routes protect unsaved changes with usePreventRemove. Pushing a
// second tab navigator above them skips that check and strands the draft.
const editors = new Set([
  'transaction/new', 'transaction/[id]', 'account/new', 'account/[id]',
  'account/history', 'account/reconcile', 'account/new-property', 'import', 'import/index',
]);

export function openNativeTab(
  router: Pick<ImperativeRouter, 'navigate' | 'dismissTo'>,
  segments: readonly string[],
  destination: Href,
) {
  // POP_TO goes through the same discard decision as Back. If the editor
  // was the initial route, Expo replaces it after the same check.
  if (editors.has(segments.join('/'))) router.dismissTo(destination);
  else router.navigate(destination);
}
