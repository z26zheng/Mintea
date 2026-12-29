import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { alertBrowserWithdrawalPublicPath, emailWithdrawalPageFile } from '../supabase/functions/_shared/withdrawalPaths.mjs';
import { httpsSiteOrigin } from '../apps/mintea/lib/siteUrl.js';
import { escapeHtml } from './web-html.mjs';

const stylesheet = `
  :root { color-scheme: light dark }
  body { margin: 0; background: #f5f7f6; color: #17221e; font: 1rem/1.55 system-ui, sans-serif }
  main { max-width: 38rem; margin: auto; padding: clamp(1rem, 5vw, 3rem); overflow-wrap: anywhere }
  h1 { font-size: clamp(1.6rem, 6vw, 2.2rem); line-height: 1.19 }
  button { background: #006342; color: white; font: inherit; font-weight: 650; padding: .7rem 1rem;
    min-height: 44px; border: 2px solid transparent; border-radius: .55rem; cursor: pointer }
  button:disabled { opacity: .78; cursor: default }
  a { color: #006342; display: inline-flex; align-items: center; min-height: 44px }
  :focus-visible { outline: .15rem solid currentColor; outline-offset: .22rem }
  button:focus-visible { outline-color: #006342 }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1411; color: #edfaf3 }
    a { color: #8ce6bc }
    button { background: #8ce6bc; color: #0e3725 }
    button:focus-visible { outline-color: #8ce6bc }
  }`;

// Runs in the standalone page. A tab can open several email links without
// reloading the document. Never reuse the previous confirmation or its reply.
function withdrawalClient(endpoint) {
  const page = location.origin + location.pathname;
  const status = document.getElementById('result');
  let active;
  let overlapping = false;
  let traversing = false;

  function present(accept) {
    active = undefined;
    const fragment = location.hash;
    const token = accept && endpoint && !location.search && /^#token=([0-9a-f]{64})$/.exec(fragment)?.[1];
    if (fragment || location.search) {
      try {
        history.replaceState(null, '', location.pathname);
      } catch {
        accept = false;
      }
    }

    // A pending click or keyboard focus on a previous button must not
    // carry over to the next link.
    const previous = document.getElementById('withdraw');
    const button = previous.cloneNode(true);
    previous.replaceWith(button);
    button.disabled = false;
    button.hidden = true;
    if (!accept || !token || location.href !== page) {
      status.textContent = endpoint
        ? 'Open the link in your email to turn off optional alerts. You can also use Unsubscribe in your inbox or get help below.'
        : 'This page cannot change your email preferences. Choose Unsubscribe in your inbox or get help below.';
      return;
    }
    status.textContent = '';
    active = button;
    button.hidden = false;
    button.addEventListener('click', async (event) => {
      if (!event.isTrusted || active !== button || location.href !== page || button.disabled) return;
      button.disabled = true;
      status.textContent = 'Saving your request…';
      let timeout;
      try {
        const controller = new AbortController();
        timeout = setTimeout(() => controller.abort(), 15000);
        const response = await fetch(endpoint, {
          method: 'POST', body: new URLSearchParams({ token }), credentials: 'omit',
          cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
          signal: controller.signal,
        });
        if (response.status !== 200) throw new Error();
        if (active !== button || location.href !== page) return;
        active = undefined;
        status.textContent = 'Request received. If this email link is still valid, the choices it covers are off. You can sign in below to check your current choices, or contact Mintea for help.';
        status.focus();
        button.hidden = true;
        button.replaceWith(button.cloneNode(true));
      } catch {
        if (active !== button || location.href !== page) return;
        status.textContent = 'We couldn’t confirm your request. Try again or get help below.';
        button.disabled = false;
        button.focus();
      } finally {
        clearTimeout(timeout);
      }
    });
  }

  present(window.performance?.getEntriesByType?.('navigation')?.[0]?.type !== 'back_forward');
  window.navigation?.addEventListener('navigate', event => {
    if (event.navigationType === 'traverse' && event.hashChange) traversing = true;
  });
  window.addEventListener('hashchange', event => {
    if (!event.isTrusted) return;
    if (event.newURL !== location.href || (location.href !== page && event.oldURL !== page)) overlapping = true;
    present(!overlapping && !traversing);
    traversing = false;
  });
  window.addEventListener('popstate', () => {
    if (location.href === page) present(false);
  });
  window.addEventListener('pagehide', () => present(false));
  window.addEventListener('pageshow', event => {
    if (event.persisted) present(false);
  });
}

const cspHash = (source) => "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";

export function optionalEmailWithdrawalHtml({ projectUrl, supportEmail } = {}) {
  const origin = httpsSiteOrigin(projectUrl);
  if (projectUrl && !origin) throw new Error('Use a public HTTPS origin for the email withdrawal endpoint.');
  const endpoint = origin ? origin + alertBrowserWithdrawalPublicPath : null;
  const script = '(' + withdrawalClient + ')(' + JSON.stringify(endpoint) + ');';
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'",
    'script-src ' + cspHash(script), 'style-src ' + cspHash(stylesheet),
    'connect-src ' + (origin ?? "'none'"),
  ].join('; ');
  const contact = supportEmail
    ? `<p>Contact Mintea at <a href="mailto:${escapeHtml(encodeURIComponent(supportEmail).replace('%40', '@'))}">${escapeHtml(supportEmail)}</a>.</p>`
    : '';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<title>Stop optional alert emails · Mintea</title>
<style>${stylesheet}</style>
</head><body><main>
<h1>Stop optional alert emails</h1>
<p>Turn off optional alert emails for free without signing in. This link works while the receiving address is your sign-in address and covers topics you have kept on since the email. Security and access notices continue.</p>
<button id="withdraw" type="button" hidden>Turn off optional alert emails</button>
<p id="result" role="status" tabindex="-1"></p>
<noscript><p>Enable JavaScript to use this page or choose Unsubscribe in your inbox. For help, use the contact below.</p></noscript>
<p>For an older link, a new address or a later email choice, <a href="/notifications?pane=preferences">sign in to manage email preferences</a>.</p>
${contact}
<a href="/help">Get help with email preferences</a>
</main><script>${script}</script></body></html>`;
}

export async function writeOptionalEmailWithdrawalPage(root, options) {
  const file = path.join(root, emailWithdrawalPageFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, optionalEmailWithdrawalHtml(options));
}
