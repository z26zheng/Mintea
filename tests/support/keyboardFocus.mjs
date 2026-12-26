export function keyboardFocus() {
  const body = {};
  const document = {
    body,
    activeElement: body,
    visibilityState: 'visible',
    defaultView: { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) },
    querySelectorAll: () => [],
  };
  function Control() {
    this.isConnected = true;
    this.ownerDocument = document;
    this.getClientRects = () => [1];
    this.closest = () => null;
    this.focus = () => { document.activeElement = this; };
    this.scrollIntoView = () => {};
  }
  return { document, Control };
}
