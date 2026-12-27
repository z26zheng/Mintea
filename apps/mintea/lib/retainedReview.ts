/** Keep an open editor mounted during a transient check, without showing its previous record. */
export function retainedReview<Row extends { id: string }>(
  opened: Row | null,
  verified: boolean,
  current: Row | undefined,
): { record: Row; visible: boolean } | null {
  if (!opened) return null;
  if (!verified) return { record: opened, visible: false };
  return current?.id === opened.id ? { record: current, visible: true } : null;
}
