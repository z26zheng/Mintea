export type BillDialogNavigation = 'new' | 'push' | 'replace';
export type BillDialogLayer<Dialog> = { id: number; dialog: Dialog };
export type BillDialogStack<Dialog> = { scope: string; layers: BillDialogLayer<Dialog>[] };

export function openBillDialog<Dialog>(
  previous: BillDialogStack<Dialog> | null,
  scope: string,
  next: BillDialogLayer<Dialog>,
  navigation: BillDialogNavigation,
): BillDialogStack<Dialog> {
  if (navigation === 'new' || previous?.scope !== scope) return { scope, layers: [next] };
  if (navigation === 'push') return { scope, layers: [...previous.layers, next] };
  const active = previous.layers.at(-1);
  // Reloading an open editor keeps its local inputs and uses the current reviewed data.
  return { scope, layers: [...previous.layers.slice(0, -1), { ...next, id: active?.id ?? next.id }] };
}

export function closeBillDialog<Dialog>(
  previous: BillDialogStack<Dialog> | null,
  scope: string,
  activeId: number | undefined,
): BillDialogStack<Dialog> | null {
  if (!previous || previous.scope !== scope || previous.layers.at(-1)?.id !== activeId) return previous;
  const parents = previous.layers.slice(0, -1);
  return parents.length ? { scope, layers: parents } : null;
}
