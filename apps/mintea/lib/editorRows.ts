/** Keep a draft or confirmation in reach when a new search resets the page.
 * Always use the current list. A deleted or inaccessible record stays gone. */
export function editorRows<T extends { id: string }>(
  rows: readonly T[],
  limit: number,
  activeId?: string,
): T[] {
  const page = rows.slice(0, limit);
  if (activeId && rows.length > limit && !page.some(({ id }) => id === activeId)) {
    const active = rows.find(({ id }) => id === activeId);
    if (active) page.unshift(active);
  }
  return page;
}
