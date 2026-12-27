export function newlyRevealedRows(before: readonly string[], after: readonly string[]) {
  const displayed = new Set(before);
  return [...new Set(after)].filter((id) => !displayed.has(id));
}

/** Move off the load button, or off the page when the last page removed it. */
export function focusRevealedFamilyRow(target: unknown, opener: unknown, doc: Document = document): boolean {
  const Element = doc.defaultView?.HTMLElement;
  if (!Element || !(target instanceof Element) || target.ownerDocument !== doc || doc.visibilityState !== 'visible' ||
      (doc.activeElement !== doc.body && doc.activeElement !== opener) || !target.isConnected ||
      target.closest('[hidden], [inert], [aria-hidden="true"]') || !target.getClientRects().length) return false;

  target.focus({ preventScroll: true });
  if (doc.activeElement !== target) return false;
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}
