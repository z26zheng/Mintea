import { createHash } from 'node:crypto';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import project from './production-supabase.json' with { type: 'json' };

export const authActionPath = '/auth/confirm';
export const authActionFile = 'static/auth/confirm.html';
export const authActionUrl = canonicalMinteaOrigin + authActionPath;
export const hostedAction = authActionUrl + '#{{ .ConfirmationURL | urlquery }}';
export const verificationEndpoint = `https://${project.projectRef}.supabase.co/auth/v1/verify`;

// This function also runs verbatim inside the isolated confirmation document.
// Reconstruct the request from a closed set of fields. Never navigate to the
// supplied URL or rely on a shared Supabase project's broader redirect list.
export function readAuthAction(fragment, endpoint, sites) {
  if (typeof fragment !== 'string' || fragment.length > 2048 || !fragment.startsWith('#')) return null;
  try {
    const source = decodeURIComponent(fragment.slice(1));
    if (!source.startsWith(endpoint + '?') || /[^\x21-\x7e]|#/.test(source)) return null;
    const query = new URLSearchParams(source.slice(endpoint.length + 1));
    const type = query.get('type');
    const token = query.get('token');
    const target = query.get('redirect_to');
    if (query.size !== 3 || !type || !token || !target) return null;
    if (type === 'invite') {
      // Admin invitations have no originating PKCE attempt. The landing page
      // discards the implicit reply and guides the reader to request a reset.
      if (!/^[a-f0-9]{56}$/.test(token) || !sites.some(site => target === site || target === site + '/')) return null;
    } else {
      if (!/^pkce_[a-f0-9]{56}$/.test(token)) return null;
      const base = [...sites.map(site => site + '/'), 'mintea://'].find(prefix => target.startsWith(prefix));
      if (!base) return null;
      const path = target.slice(base.length);
      if (type === 'email_change') {
        if (path !== 'auth/email-change') return null;
      } else {
        const prefix = type === 'signup' ? 'auth/callback?flow=signup&attempt=' :
          type === 'recovery' ? 'reset-password?flow=recovery&attempt=' : null;
        if (!prefix || !path.startsWith(prefix)) return null;
        const attempt = path.slice(prefix.length);
        if (!/^(?:mail|signed-in)\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(attempt) ||
          (type === 'signup' && !attempt.startsWith('mail.'))) return null;
      }
    }
    return { type, native: target.startsWith('mintea://'),
      url: endpoint + '?' + new URLSearchParams({ token, type, redirect_to: target }) };
  } catch {
    return null;
  }
}

function confirmationPage(parse, page, endpoint, sites) {
  const choices = {
    signup: ['Confirm your email', 'Use the same browser profile or private window where you requested this confirmation email. On a different device, choose “Resend confirmation” on the Mintea sign-in screen.', 'Confirm email'],
    recovery: ['Choose a Mintea password', 'Open this link in the same browser profile or private window where you requested it. Continue to set your first Mintea password or replace your current one.', 'Continue to Mintea'],
    email_change: ['Confirm your email change', 'Confirm the change in both inboxes. Your current sign-in email stays active until you confirm both.', 'Confirm email change'],
    invite: ['Accept your invitation', 'After you accept, choose “Set a Mintea password” and enter the email that received this invitation. On the sign-in screen, choose “Forgot your password?”', 'Accept invitation'],
  };
  const appInstructions = {
    signup: 'Use the device where you requested this confirmation email in the Mintea app. On a different device, choose “Resend confirmation” on the Mintea sign-in screen.',
    recovery: 'Use the device where you requested this link in the Mintea app. Continue to open Mintea and choose a password.',
  };
  let action = null;
  let traversingHash = false;
  let overlappedHashes = false;

  function showFragment(accept) {
    action = null;
    try {
      const href = location.href;
      history.replaceState(null, '', location.pathname);
      if (accept && window.top === window && href.startsWith(page + '#') && location.href === page) {
        action = parse(href.slice(page.length), endpoint, sites);
      }
    } catch { /* No scrub, no action. */ }
    draw();
  }

  function draw() {
    const previous = document.querySelector('button');
    if (!previous) return;
    // A new link gets a new button. Focus or a queued gesture on the old
    // control cannot carry over to a different confirmation.
    const button = previous.cloneNode(false);
    previous.replaceWith(button);
    const [heading, message, label] = action ? choices[action.type] : [
      'Open your latest email',
      'Reopen the link in the original message. If it no longer works, request a new one in Mintea.',
      '',
    ];
    document.querySelector('h1').textContent = heading;
    document.querySelector('#message').textContent = action?.native && appInstructions[action.type]
      ? appInstructions[action.type] : message;
    button.textContent = label;
    button.disabled = false;
    button.hidden = !action;
    if (action) button.addEventListener('click', confirm);
  }

  function confirm(event) {
    const button = event.currentTarget;
    if (!event.isTrusted || button !== document.querySelector('button') || !action ||
        location.href !== page || window.top !== window) return;
    const destination = action.url;
    action = null;
    button.disabled = true;
    button.textContent = 'Opening Mintea…';
    try { location.replace(destination); } catch { draw(); }
  }

  // History entries already presented by this page have no fragment. If
  // changes overlap, an earlier entry may have escaped scrubbing. Require a
  // fresh document in that case, and keep Back/Forward visits disarmed.
  const traversal = window.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'back_forward';
  showFragment(!traversal);
  window.addEventListener('DOMContentLoaded', draw, { once: true });
  window.navigation?.addEventListener('navigate', event => {
    if (event.navigationType === 'traverse' && event.hashChange) traversingHash = true;
  });
  window.addEventListener('hashchange', event => {
    if (!event.isTrusted) return;
    if (event.newURL !== location.href || (location.href !== page && event.oldURL !== page)) overlappedHashes = true;
    showFragment(!overlappedHashes && !traversingHash);
    traversingHash = false;
  });
  window.addEventListener('popstate', () => {
    if (location.href === page) {
      action = null;
      draw();
    }
  });
  window.addEventListener('pagehide', () => {
    action = null;
    draw();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    traversingHash = false;
    showFragment(false);
  });
}

const styles = `
  :root { color-scheme: light dark; --bg:#f3f7f4; --paper:#fff; --ink:#142a20; --detail:#4b6056; --line:#d8e4dc; --accent:#006342; --on:#fff }
  @media (prefers-color-scheme:dark) {
    :root { --bg:#0d1411; --paper:#15231d; --ink:#f1faf5; --detail:#b9cec2; --line:#31493e; --accent:#9ceac8; --on:#0f3425 }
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
  button { color:var(--on); background:var(--accent); border:0; border-radius:1rem; font:inherit; font-weight:650;
    width:100%; padding:.9rem 1rem; margin-top:1.5rem; cursor:pointer; overflow-wrap:anywhere }
  button:focus-visible,a:focus-visible { outline:3px solid var(--accent); outline-offset:4px }
  button:disabled { cursor:wait }
  footer { border-top:1px solid var(--line); padding-top:1.25rem; margin-top:1.5rem; font-size:.92rem }
  a { display:inline-flex; align-items:center; min-height:44px; color:var(--accent); font-weight:600; text-underline-offset:.2em }
`;

function clearPreviewLink() {
  const clear = () => {
    try { history.replaceState(null, '', location.pathname); } catch { /* The demo has no action. */ }
  };
  clear();
  window.addEventListener('hashchange', clear);
}

export function authActionHtml({ preview = false } = {}) {
  const script = preview ? `(${clearPreviewLink})();`
    : `(${confirmationPage})(${readAuthAction},${JSON.stringify(authActionUrl)},${JSON.stringify(verificationEndpoint)},${JSON.stringify([canonicalMinteaOrigin, legacyMinteaOrigin])});`;
  const hash = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; script-src ${hash(script)}; style-src ${hash(styles)}`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Confirm your request · Mintea</title>
<script>${script}</script>
<style>${styles}</style>
</head><body>
<main>
  <strong>Mintea</strong>
  <h1>${preview ? 'This is a preview' : 'Open your latest email'}</h1>
  <p id="message">${preview ? 'To confirm a real request, open the newest link on the device where you requested the email.' :
    'Reopen the link in the original message. If it no longer works, request a new one in Mintea.'}</p>
  <noscript><p>Enable JavaScript before reopening the email link.</p></noscript>
  <button type="button" hidden></button>
  <footer><p>If you weren’t expecting this email, close this page. Keep the email link private.</p>
    <a href="/help" rel="noreferrer">Get help</a></footer>
</main>
</body></html>
`;
}
