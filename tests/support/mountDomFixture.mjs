import { act } from 'react';
import { createRoot } from 'react-dom/client';

// React owns commits, refs, keyed children and Activity cleanup. This in-memory
// host supplies the DOM operations needed by mounted control tests.
export function mountDomFixture(t) {
  class Element {
    nodeType = 1;
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    children = [];
    attributes = new Map();
    style = { setProperty(name, value) { this[name] = value; } };
    constructor(tag, ownerDocument) {
      this.nodeName = this.tagName = tag.toUpperCase();
      this.ownerDocument = ownerDocument;
    }
    get firstChild() { return this.children[0] ?? null; }
    get textContent() { return this.children.map((child) => child.textContent).join(''); }
    set textContent(value) {
      this.children = [];
      if (value) this.appendChild(this.ownerDocument.createTextNode(value));
    }
    appendChild(child) { return this.insertBefore(child, null); }
    insertBefore(child, next) {
      child.parentNode?.removeChild(child);
      child.parentNode = this;
      const index = next ? this.children.indexOf(next) : this.children.length;
      this.children.splice(index, 0, child);
      return child;
    }
    removeChild(child) {
      this.children.splice(this.children.indexOf(child), 1);
      child.parentNode = null;
      for (let node = this.ownerDocument.activeElement; node; node = node.parentNode) {
        if (node !== child) continue;
        this.ownerDocument.activeElement = this.ownerDocument.body;
        break;
      }
      return child;
    }
    addEventListener() {}
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() { this.ownerDocument.activeElement = this; }
  }
  const document = {
    nodeType: 9,
    createElement(tag) { return new Element(tag, this); },
    createTextNode(text) {
      return { nodeType: 3, nodeValue: text, get textContent() { return this.nodeValue; } };
    },
    addEventListener() {},
  };
  document.body = document.createElement('body');
  document.activeElement = document.body;
  const window = { document, HTMLIFrameElement: class {} };
  document.defaultView = window;
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
  const root = createRoot(document.body);
  t.after(async () => {
    await act(() => root.unmount());
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  function visibleNodes(element = document.body) {
    if (!element.children || element.style.display === 'none') return [];
    return [element, ...element.children.flatMap(visibleNodes)];
  }
  return { root, document, visibleNodes };
}
