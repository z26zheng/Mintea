import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { alertBrowserWithdrawalPublicPath, emailWithdrawalPageFile } from '../supabase/functions/_shared/withdrawalPaths.mjs';
import { httpsSiteOrigin } from '../apps/mintea/lib/siteUrl.js';
import { emailActionStyles as stylesheet, escapeHtml } from './web-html.mjs';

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
    ? `<a href="mailto:${escapeHtml(encodeURIComponent(supportEmail).replace('%40', '@'))}">${escapeHtml(supportEmail)}</a>`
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
<strong>Mintea</strong>
<h1>Stop optional alert emails</h1>
<p>Turn off optional alert emails for free without signing in. This link works while the receiving address is your sign-in address and covers topics you have kept on since the email. Security and access notices continue.</p>
<button id="withdraw" type="button" hidden>Turn off optional alert emails</button>
<p id="result" role="status" tabindex="-1"></p>
<noscript><p>Enable JavaScript to use this page or choose Unsubscribe in your inbox. For help, use the contact below.</p></noscript>
<footer>
<p>Using an older link, a new email address or different alert settings?</p>
<a href="/notifications?pane=preferences">Sign in to manage email preferences</a>
<a href="/help">Get help with email preferences</a>
${contact}
</footer>
</main><script>${script}</script></body></html>`;
}

export async function writeOptionalEmailWithdrawalPage(root, options) {
  const file = path.join(root, emailWithdrawalPageFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, optionalEmailWithdrawalHtml(options));
}
