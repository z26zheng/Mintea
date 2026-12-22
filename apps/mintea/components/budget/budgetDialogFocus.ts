/** Focus a mounted control in the active web dialog, using its DOM id when supplied. */
export function focusBudgetDialogTarget(panel: HTMLElement, target: unknown, targetId?: string): boolean {
  const doc = panel.ownerDocument;
  const Element = doc.defaultView?.HTMLElement;
  if (!Element || !panel.isConnected || !panel.closest('[aria-modal="true"][role="dialog"]')) return false;
  const control = targetId ? doc.getElementById(targetId) ?? target : target;
  if (!(control instanceof Element) || !panel.contains(control) ||
      control.closest(':disabled,[inert],[aria-hidden="true"]') || !control.getClientRects().length) return false;
  control.focus({ preventScroll: true });
  if (doc.activeElement !== control) return false;
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}
