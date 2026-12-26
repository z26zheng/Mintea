/** Leave focus on the requested control while making its context visible. */
export function revealProfileIdentity(
  control: HTMLElement,
  card: HTMLElement | null,
  viewport: HTMLElement | undefined,
) {
  // Retained tabs keep their previous scroll position. Scrolling only the
  // buttons back into view can leave the signed-in email above the panel.
  const available = viewport?.clientHeight ?? 0;
  const actions = control.closest<HTMLElement>('#profile-session-actions');
  const fits = (node: HTMLElement) => node.clientHeight > 0 && node.clientHeight <= available;
  const target = card && card.contains(control) && fits(card) ? card
    : actions && (!available || fits(actions)) ? actions : control;
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
