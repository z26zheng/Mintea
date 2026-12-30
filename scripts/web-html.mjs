export function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

// Both standalone email pages pin this inline sheet in their CSP. Keep
// fonts and the leaf local to the document, even before a link is cleared.
export const emailActionStyles = `
  :root { color-scheme: light dark; --bg:#fffcf4; --paper:#fff; --ink:#17271b; --detail:#465643; --line:#e0e4d7; --accent:#1a3c25; --on:#fff; --tint:#f1f6e8 }
  @media (prefers-color-scheme:dark) {
    :root { --bg:#0d1810; --paper:#17271b; --ink:#fffcf4; --detail:#c9d2bf; --line:#354735; --accent:#d1ebad; --on:#102b1b; --tint:#283629 }
  }
  * { box-sizing:border-box }
  body { margin:0; min-height:100vh; min-height:100svh; padding:clamp(12px,5vw,48px); display:grid; place-items:center;
    color:var(--ink); background:var(--bg); font:1rem/1.55 system-ui,sans-serif; overflow-wrap:anywhere }
  main { width:min(100%,29rem); min-width:0; padding:clamp(20px,6vw,40px); border-radius:1.75rem;
    background:var(--paper); border:1px solid var(--line); box-shadow:0 20px 66px #052f1b0a }
  strong { display:flex; align-items:center; gap:.55rem; color:var(--accent); font-size:1.3rem; letter-spacing:-.04em }
  strong::before { content:''; width:1.05em; height:.78em; background:currentColor; border-radius:100% 0 100% 0; transform:rotate(-13deg) }
  h1 { font-size:clamp(1.7rem,7vw,2.25rem); line-height:1.1; letter-spacing:-.045em; margin:2rem 0 .85rem; text-wrap:balance }
  p { color:var(--detail); margin:0 }
  button { color:var(--on); background:var(--accent); border:2px solid transparent; border-radius:2rem; min-height:48px; font:inherit; font-weight:650;
    width:100%; padding:.9rem 1rem; margin-top:1.5rem; cursor:pointer; overflow-wrap:anywhere }
  [role=status]:not(:empty) { margin-top:1rem; padding:1rem; border-radius:1rem; background:var(--tint); color:var(--ink) }
  :focus-visible { outline:3px solid var(--accent); outline-offset:4px }
  button:disabled { cursor:wait }
  footer { display:grid; grid-template-columns:minmax(0,1fr); justify-items:start;
    border-top:1px solid var(--line); padding-top:1.25rem; margin-top:1.5rem; font-size:.9375rem }
  footer p { margin-bottom:.35rem }
  a { display:inline-flex; max-width:100%; align-items:center; min-height:44px; padding-block:.4rem;
    color:var(--accent); font-weight:600; text-underline-offset:.2em }
`;
